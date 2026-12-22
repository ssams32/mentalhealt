import crypto from 'crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    areAllRequiredDropdownsSelected,
    calculateCounselingDateTimeRange,
    computeBlockingDedupeHash,
    computeScheduledAt,
    ENQUEUE_CONFLICT_STATUSES,
    getMhisByteLength,
    issueLockedOneTimeToken,
    isValidHHMM,
    isValidIsoCalendarDate,
    resolveCanonicalSlotFileName,
    sha256BufferHex,
    sha256Hex,
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
    STATS_DOWNLOAD_SLOT_SET,
} from './mhisTransferUtils.js';

const QUEUE_TTL_MS = 24 * 60 * 60 * 1000;
const AGENT_HEARTBEAT_TIMEOUT_MS = 2 * 60 * 1000;
const SAFE_QUEUE_ID_REGEX = /^[A-Za-z0-9_-]+$/;
const DEFAULT_STATS_TEMP_DIR = path.join(os.tmpdir(), 'mhis-stats-downloads');

const STATS_JOB_STATUS_LABELS = Object.freeze({
    QUEUED: '대기',
    IN_PROGRESS: '진행',
    COMPLETED: '완료',
    PARTIAL_COMPLETED: '부분 완료',
    FAILED: '실패',
    CANCELLED: '취소',
    EXPIRED: '만료',
});

const STATS_SLOT_STATUS_LABELS = Object.freeze({
    PENDING: '대기',
    SUCCESS: '성공',
    FAILED: '실패',
    NO_DATA: '데이터 없음',
});

function createInitialStatsSlotMap() {
    const map = {};
    for (const slot of STATS_DOWNLOAD_SLOTS) {
        map[slot] = {
            slot,
            status: 'PENDING',
            statusLabel: STATS_SLOT_STATUS_LABELS.PENDING,
            fileName: null,
            sizeBytes: null,
            sha256: null,
            failureReason: null,
            updatedAt: null,
        };
    }
    return map;
}

function toPublicStatsJobView(rec) {
    const slotMap = rec.files && typeof rec.files === 'object' ? rec.files : {};
    const files = STATS_DOWNLOAD_SLOTS.map((slot) => {
        const entry = slotMap[slot];
        const status = entry?.status || 'PENDING';
        return {
            slot,
            status,
            statusLabel: STATS_SLOT_STATUS_LABELS[status] || status,
            fileName: entry?.fileName ?? null,
            sizeBytes: typeof entry?.sizeBytes === 'number' ? entry.sizeBytes : null,
            sha256: entry?.sha256 ?? null,
            failureReason: entry?.failureReason ?? null,
            updatedAt: entry?.updatedAt ?? null,
        };
    });
    const summary = {
        totalSlots: STATS_DOWNLOAD_SLOTS.length,
        successCount: files.filter((f) => f.status === 'SUCCESS').length,
        failedCount: files.filter((f) => f.status === 'FAILED').length,
        noDataCount: files.filter((f) => f.status === 'NO_DATA').length,
        pendingCount: files.filter((f) => f.status === 'PENDING').length,
    };
    return {
        queueId: rec.queueId,
        jobType: STATS_DOWNLOAD_JOB_TYPE,
        startDate: rec.startDate,
        endDate: rec.endDate,
        status: rec.status,
        statusLabel: STATS_JOB_STATUS_LABELS[rec.status] || rec.status,
        requestedBy: rec.requestedBy ?? null,
        scheduledAt: rec.scheduledAt,
        createdAt: rec.createdAt,
        poppedAt: rec.poppedAt ?? null,
        completedAt: rec.completedAt ?? null,
        cancelledAt: rec.cancelledAt ?? null,
        failureReason: rec.failureReason ?? null,
        files,
        summary,
    };
}

export class HttpError extends Error {
    constructor(statusCode, code, message) {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
        this.code = code;
    }
}

export function sanitizeMhisLogMeta(meta = {}) {
    const {
        payload: _p,
        counselingContent: _c,
        counselingResult: _r,
        counselingBody: _b,
        confirmedCounselingContent: _cc,
        confirmedCounselingResult: _cr,
        lastConfirmedRequestSnapshot: _s,
        fileBuffer: _fb,
        buffer: _buf,
        contentBase64: _b64,
        fileContent: _fc,
        rawBytes: _rb,
        ...safe
    } = meta;
    return safe;
}

function logMhisEventSafe(event, meta) {
    console.info(`[MHIS] ${event}`, sanitizeMhisLogMeta(meta));
}

export class MhisQueueService {
    constructor(storage, maxBytes = 4000, byteEncoding = 'UTF-8', options = {}) {
        if (!storage) {
            throw new Error('MhisQueueService requires a storage port');
        }
        this.storage = storage;
        this.maxBytes = maxBytes;
        this.byteEncoding = byteEncoding;
        this.statsTempDir = options?.statsTempDir || DEFAULT_STATS_TEMP_DIR;
        this.lastAgentState = 'OFFLINE';
        this.lastMhisLoggedIn = false;
        this.lastHeartbeatAt = null;
    }

    async enqueueFromPopup(req, now = new Date()) {
        if (!req || typeof req !== 'object') {
            throw new HttpError(400, 'INVALID_REQUEST', '요청 본문이 올바르지 않습니다.');
        }
        if (req.ledgerType !== 'REFERRAL' && req.ledgerType !== 'SUICIDE_ATTEMPTER') {
            throw new HttpError(400, 'INVALID_LEDGER_TYPE', '유효하지 않은 대장 구분입니다.');
        }
        if (typeof req.rowId !== 'string' || !req.rowId.trim()) {
            throw new HttpError(400, 'MISSING_ROW_ID', '대상 행 식별자가 필요합니다.');
        }
        if (!isValidHHMM(req.counselingTime)) {
            throw new HttpError(400, 'INVALID_COUNSELING_TIME', '지정 상담시간은 HH:MM 형식이어야 합니다.');
        }
        if (!Number.isInteger(req.counselingDurationMinutes) || req.counselingDurationMinutes <= 0) {
            throw new HttpError(400, 'INVALID_DURATION', '소요시간(분)은 1분 이상의 정수여야 합니다.');
        }
        if (!areAllRequiredDropdownsSelected(req.dropdowns)) {
            throw new HttpError(
                400,
                'MISSING_REQUIRED_DROPDOWN',
                '필수 분류 드롭다운(정보취득경로 포함, 미확인 상담구분 제외 8종)을 모두 선택해야 합니다.',
            );
        }

        const counselingContent = typeof req.counselingContent === 'string' ? req.counselingContent : '';
        const counselingResult = typeof req.counselingResult === 'string' ? req.counselingResult : '';
        const contentBytes = getMhisByteLength(counselingContent, this.byteEncoding);
        const resultBytes = getMhisByteLength(counselingResult, this.byteEncoding);

        if (!counselingContent.trim() || contentBytes > this.maxBytes) {
            throw new HttpError(
                400,
                'COUNSELING_CONTENT_BYTE_LIMIT',
                `상담내용은 1~${this.maxBytes} byte 이내여야 합니다.`,
            );
        }
        if (!counselingResult.trim() || resultBytes > this.maxBytes) {
            throw new HttpError(
                400,
                'COUNSELING_RESULT_BYTE_LIMIT',
                `상담결과는 1~${this.maxBytes} byte 이내여야 합니다.`,
            );
        }

        let scheduledAtDate;
        try {
            scheduledAtDate = computeScheduledAt(req.scheduleMode, now, req.scheduledClockTime);
        } catch (err) {
            const code = err instanceof Error ? err.message : 'INVALID_SCHEDULED_CLOCK_TIME';
            const msg =
                code === 'PAST_SCHEDULED_CLOCK_TIME'
                    ? '정해진 시간 실행은 현재 시각 이후의 HH:MM만 지정할 수 있습니다.'
                    : '실행 예정 시각(HH:MM) 형식이 올바르지 않습니다.';
            throw new HttpError(400, code, msg);
        }

        return this.storage.runInTransaction(async () => {
            const row = await this.storage.getRowForUpdate(req.ledgerType, req.rowId);
            if (!row) {
                throw new HttpError(404, 'ROW_NOT_FOUND', '대상 행을 찾을 수 없습니다.');
            }

            if (row.mhisTransferStatus && ENQUEUE_CONFLICT_STATUSES.has(row.mhisTransferStatus)) {
                throw new HttpError(
                    409,
                    'ROW_ALREADY_LOCKED',
                    `이미 처리 중이거나 잠긴 행입니다. (상태: ${row.mhisTransferStatus})`,
                );
            }

            if (!row.counselingDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.counselingDate).trim())) {
                throw new HttpError(400, 'INVALID_COUNSELING_DATE', '원본 행의 상담일자(YYYY-MM-DD)가 올바르지 않습니다.');
            }

            const dedupeHash = await computeBlockingDedupeHash({
                name: row.name,
                birthDate: row.birthDate,
                phone: row.phone,
                counselingDate: row.counselingDate,
                counselingTime: req.counselingTime,
            });

            const rowKey = `${req.ledgerType}:${row.rowId}`;
            if (await this.storage.hasActiveOrCompletedDedupeHash(dedupeHash, rowKey)) {
                throw new HttpError(
                    409,
                    'DUPLICATE_DEDUPE_HASH',
                    '동일 대상자·상담일자·지정 상담시간으로 이미 잠긴 건이 존재합니다.',
                );
            }

            const dateTimeRange = calculateCounselingDateTimeRange(
                row.counselingDate,
                req.counselingTime,
                req.counselingDurationMinutes,
            );

            const effectiveInformant =
                req.informantKind === 'SELF'
                    ? {
                          name: req.target.name,
                          gender: req.target.gender,
                          age: req.target.age,
                          homePhone: req.target.homePhone,
                          mobilePhone: req.target.mobilePhone,
                          address: req.target.address,
                      }
                    : req.informant;

            const payload = {
                meta: {
                    ledgerType: req.ledgerType,
                    rowId: row.rowId,
                    menuPath: '사례관리 > 접수상담 > 접수상담',
                    requiresClickNewButtonFirst: true,
                },
                basicInfoTab: {
                    dateTimeRange,
                    urgencyCode: req.dropdowns.urgency,
                    informantSelfStatusCode: req.dropdowns.informantSelfStatus,
                    informantKind: req.informantKind,
                    informant: effectiveInformant,
                    target: {
                        ...req.target,
                        useCopyFromInformantCheckbox: req.informantKind === 'SELF',
                    },
                },
                counselingInfoTab: {
                    counselingHistoryCode: req.dropdowns.counselingHistory,
                    counselingTypeCode: req.dropdowns.counselingType,
                    // 상담구분은 선택지 미확인 기간 동안 빈 문자열('')로 전달되며 실제 MHIS 입력 단계에서 막힐 수 있음
                    counselingCategoryCode:
                        typeof req.dropdowns.counselingCategory === 'string'
                            ? req.dropdowns.counselingCategory
                            : '',
                    infoAcquisitionRouteCode: req.dropdowns.infoAcquisitionRoute,
                    problemTypeCode: req.dropdowns.problemType,
                    mentalHealthProblemTypeCode: req.dropdowns.mentalHealthProblemType,
                    counselingContent,
                    counselingResult,
                    criScale: {
                        enabled: Boolean(req.enableCriScale),
                        criLevelValue: req.enableCriScale ? (req.criLevelValue ?? null) : null,
                    },
                    preRegistrationAssessment: {
                        enabled: Boolean(req.enablePreAssessment),
                    },
                },
                actionInfoTab: {
                    primaryAction: req.primaryAction,
                    secondaryActions: Array.isArray(req.secondaryActions) ? req.secondaryActions : [],
                    actionClosureTypeCode: req.dropdowns.actionClosureType,
                },
            };

            const { inputSha256, oneTimeTokenHash } = await issueLockedOneTimeToken(payload);
            const queueId = crypto.randomUUID();
            const createdAtIso = now.toISOString();
            const scheduledAtIso = scheduledAtDate.toISOString();
            const expiresAtIso = new Date(now.getTime() + QUEUE_TTL_MS).toISOString();

            const { scheduleMode: _sm, scheduledClockTime: _sc, ...requestSnapshot } = req;
            requestSnapshot.rowId = row.rowId;

            await this.storage.updateRowMhisFields(req.ledgerType, row.rowId, {
                confirmedCounselingContent: counselingContent,
                confirmedCounselingResult: counselingResult,
                counselingTime: req.counselingTime,
                counselingDurationMinutes: req.counselingDurationMinutes,
                mhisTransferStatus: 'QUEUED',
                mhisLastFailureReason: null,
                mhisDedupeHash: dedupeHash,
                mhisActiveQueueId: queueId,
                lastConfirmedRequestSnapshot: requestSnapshot,
            });

            await this.storage.insertQueueRecord({
                queueId,
                ledgerType: req.ledgerType,
                rowId: row.rowId,
                status: 'QUEUED',
                dedupeHash,
                inputSha256,
                oneTimeTokenHash,
                scheduledAt: scheduledAtIso,
                createdAt: createdAtIso,
                expiresAt: expiresAtIso,
                poppedAt: null,
                payload,
            });

            logMhisEventSafe('ENQUEUED', { queueId, rowKey, scheduledAt: scheduledAtIso });

            return { queueId, scheduledAt: scheduledAtIso, status: 'QUEUED' };
        });
    }

    async enqueueStatsDownload(req, now = new Date()) {
        if (!req || typeof req !== 'object') {
            throw new HttpError(400, 'INVALID_REQUEST', '요청 본문이 올바르지 않습니다.');
        }
        if (!isValidIsoCalendarDate(req.startDate) || !isValidIsoCalendarDate(req.endDate)) {
            throw new HttpError(
                400,
                'INVALID_DATE_FORMAT',
                '기간 시작일·종료일은 유효한 YYYY-MM-DD 형식이어야 합니다.',
            );
        }
        if (req.startDate > req.endDate) {
            throw new HttpError(
                400,
                'INVALID_DATE_RANGE',
                '기간 시작일이 종료일보다 늦을 수 없습니다.',
            );
        }

        let scheduledAtDate = new Date(now.getTime());
        if (req.scheduleMode !== undefined) {
            try {
                scheduledAtDate = computeScheduledAt(req.scheduleMode, now, req.scheduledClockTime);
            } catch (err) {
                const code = err instanceof Error ? err.message : 'INVALID_SCHEDULED_CLOCK_TIME';
                const msg =
                    code === 'PAST_SCHEDULED_CLOCK_TIME'
                        ? '정해진 시간 실행은 현재 시각 이후의 HH:MM만 지정할 수 있습니다.'
                        : '실행 예정 시각(HH:MM) 형식이 올바르지 않습니다.';
                throw new HttpError(400, code, msg);
            }
        }

        const payload = {
            jobType: STATS_DOWNLOAD_JOB_TYPE,
            startDate: req.startDate,
            endDate: req.endDate,
            slots: [...STATS_DOWNLOAD_SLOTS],
        };

        const { inputSha256, oneTimeTokenHash } = await issueLockedOneTimeToken(payload);
        const queueId = crypto.randomUUID();
        const createdAtIso = now.toISOString();
        const scheduledAtIso = scheduledAtDate.toISOString();
        const expiresAtIso = new Date(now.getTime() + QUEUE_TTL_MS).toISOString();
        const requestedBy =
            typeof req.requestedBy === 'string' && req.requestedBy.trim()
                ? req.requestedBy.trim()
                : null;

        return this.storage.runInTransaction(async () => {
            const record = {
                queueId,
                jobType: STATS_DOWNLOAD_JOB_TYPE,
                startDate: req.startDate,
                endDate: req.endDate,
                requestedBy,
                status: 'QUEUED',
                inputSha256,
                oneTimeTokenHash,
                scheduledAt: scheduledAtIso,
                createdAt: createdAtIso,
                expiresAt: expiresAtIso,
                poppedAt: null,
                completedAt: null,
                cancelledAt: null,
                failureReason: null,
                files: createInitialStatsSlotMap(),
                payload,
            };

            await this.storage.insertQueueRecord(record);

            logMhisEventSafe('STATS_DOWNLOAD_ENQUEUED', {
                queueId,
                jobType: STATS_DOWNLOAD_JOB_TYPE,
                startDate: req.startDate,
                endDate: req.endDate,
                requestedBy,
            });

            return toPublicStatsJobView(record);
        });
    }

    async purgeExpiredItems(now = new Date()) {
        return this.storage.runInTransaction(async () => {
            const expired = await this.storage.findExpiredQueuedRecords(now.toISOString());
            for (const rec of expired) {
                if (rec.jobType === STATS_DOWNLOAD_JOB_TYPE) {
                    await this.storage.updateQueueRecord(rec.queueId, {
                        status: 'EXPIRED',
                        failureReason: '대기열 24시간 초과 만료',
                        payload: null,
                    });
                    logMhisEventSafe('STATS_DOWNLOAD_EXPIRED', { queueId: rec.queueId });
                    continue;
                }
                await this.storage.updateQueueRecord(rec.queueId, {
                    status: 'EXPIRED',
                    payload: null,
                });
                await this.storage.updateRowMhisFields(rec.ledgerType, rec.rowId, {
                    mhisTransferStatus: 'FAILED_BEFORE_SAVE',
                    mhisLastFailureReason: '대기열 24시간 초과 만료',
                    mhisActiveQueueId: null,
                    lastConfirmedRequestSnapshot: null,
                });
                logMhisEventSafe('EXPIRED_PURGED', { queueId: rec.queueId, rowId: rec.rowId });
            }
            return expired.length;
        });
    }

    async popNextDueTransfer(now = new Date()) {
        await this.purgeExpiredItems(now);

        return this.storage.runInTransaction(async () => {
            const due = await this.storage.findOldestDueQueuedRecordForUpdate(now.toISOString());
            if (!due || !due.payload) return null;

            const deliveredPayload = due.payload;
            const { rawOneTimeToken, oneTimeTokenHash } = await issueLockedOneTimeToken(deliveredPayload);

            if (due.jobType === STATS_DOWNLOAD_JOB_TYPE) {
                await this.storage.updateQueueRecord(due.queueId, {
                    status: 'IN_PROGRESS',
                    poppedAt: now.toISOString(),
                    oneTimeTokenHash,
                    payload: null,
                });

                logMhisEventSafe('STATS_DOWNLOAD_POPPED', {
                    queueId: due.queueId,
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                });

                return {
                    queueId: due.queueId,
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    reportToken: rawOneTimeToken,
                    payload: deliveredPayload,
                };
            }

            await this.storage.updateQueueRecord(due.queueId, {
                status: 'POPPED',
                poppedAt: now.toISOString(),
                oneTimeTokenHash,
                payload: null,
            });

            await this.storage.updateRowMhisFields(due.ledgerType, due.rowId, {
                mhisTransferStatus: 'TRANSFER_IN_PROGRESS',
            });

            logMhisEventSafe('POPPED', { queueId: due.queueId, rowId: due.rowId });

            return {
                queueId: due.queueId,
                reportToken: rawOneTimeToken,
                payload: deliveredPayload,
            };
        });
    }

    async cancelQueuedTransfer(queueId, now = new Date()) {
        await this.storage.runInTransaction(async () => {
            const rec = await this.storage.getQueueRecordForUpdate(queueId);
            if (!rec) throw new HttpError(404, 'QUEUE_NOT_FOUND', '대기열 항목이 없습니다.');

            if (rec.jobType === STATS_DOWNLOAD_JOB_TYPE) {
                if (rec.status !== 'QUEUED' && rec.status !== 'IN_PROGRESS') {
                    throw new HttpError(
                        409,
                        'CANCEL_NOT_ALLOWED',
                        '대기 또는 진행 중인 작업만 취소할 수 있습니다.',
                    );
                }
                await this.storage.updateQueueRecord(queueId, {
                    status: 'CANCELLED',
                    cancelledAt: now.toISOString(),
                    oneTimeTokenHash: '',
                    payload: null,
                });
                logMhisEventSafe('STATS_DOWNLOAD_CANCELLED', { queueId });
                return;
            }

            if (rec.status !== 'QUEUED') {
                throw new HttpError(409, 'CANCEL_ONLY_WHEN_QUEUED', 'QUEUED 상태에서만 취소할 수 있습니다.');
            }

            await this.storage.updateQueueRecord(queueId, {
                status: 'CANCELLED',
                payload: null,
            });

            await this.storage.updateRowMhisFields(rec.ledgerType, rec.rowId, {
                mhisTransferStatus: 'CANCELLED',
                mhisDedupeHash: null,
                mhisActiveQueueId: null,
                lastConfirmedRequestSnapshot: null,
            });

            logMhisEventSafe('CANCELLED', { queueId, rowId: rec.rowId });
        });
    }

    _resolveJobTempDir(queueId) {
        if (typeof queueId !== 'string' || !SAFE_QUEUE_ID_REGEX.test(queueId)) {
            throw new HttpError(400, 'INVALID_QUEUE_ID', '유효하지 않은 작업 식별자입니다.');
        }
        return path.join(this.statsTempDir, queueId);
    }

    _removeSlotTempFiles(queueId, slot) {
        if (!STATS_DOWNLOAD_SLOT_SET.has(slot)) return;
        const jobDir = this._resolveJobTempDir(queueId);
        for (const ext of ['.xlsx', '.xls']) {
            const targetPath = path.join(jobDir, `${slot}${ext}`);
            if (fs.existsSync(targetPath)) {
                fs.rmSync(targetPath, { force: true });
            }
        }
    }

    async uploadStatsFile(params, now = new Date()) {
        if (!params || typeof params !== 'object') {
            throw new HttpError(400, 'INVALID_REQUEST', '업로드 요청 정보가 올바르지 않습니다.');
        }
        if (typeof params.slot !== 'string' || !STATS_DOWNLOAD_SLOT_SET.has(params.slot)) {
            throw new HttpError(
                400,
                'INVALID_SLOT_NAME',
                '허용되지 않은 파일 슬롯입니다. (허용 슬롯: 1.개별상담, 2.자원조정, 3.일반상담, 4.등퇴록대장, 5.ISP수립)',
            );
        }
        if (typeof params.queueId !== 'string' || !SAFE_QUEUE_ID_REGEX.test(params.queueId)) {
            throw new HttpError(400, 'INVALID_QUEUE_ID', '유효한 작업 식별자(queueId)가 필요합니다.');
        }
        if (typeof params.reportToken !== 'string' || !params.reportToken.trim()) {
            throw new HttpError(401, 'INVALID_REPORT_TOKEN', '일회용 토큰 검증에 실패했습니다.');
        }
        if (!Buffer.isBuffer(params.fileBuffer) || params.fileBuffer.length === 0) {
            throw new HttpError(400, 'EMPTY_FILE', '업로드 파일 내용이 비어 있습니다.');
        }

        const canonicalFileName = resolveCanonicalSlotFileName(params.slot, params.fileName);
        const sizeBytes = params.fileBuffer.length;
        const sha256 = sha256BufferHex(params.fileBuffer);

        return this.storage.runInTransaction(async () => {
            const rec = await this.storage.getQueueRecordForUpdate(params.queueId);
            if (!rec || rec.jobType !== STATS_DOWNLOAD_JOB_TYPE) {
                throw new HttpError(404, 'QUEUE_NOT_FOUND', '통계 다운로드 작업을 찾을 수 없습니다.');
            }
            if (rec.status === 'CANCELLED') {
                throw new HttpError(409, 'JOB_CANCELLED', '취소된 작업에는 파일을 업로드할 수 없습니다.');
            }
            if (rec.status !== 'IN_PROGRESS') {
                throw new HttpError(409, 'INVALID_QUEUE_STATE', '진행 중인 통계 다운로드 작업이 아닙니다.');
            }

            const tokenCheck = await sha256Hex(`${params.reportToken}:${rec.inputSha256}`);
            if (!rec.oneTimeTokenHash || tokenCheck !== rec.oneTimeTokenHash) {
                throw new HttpError(401, 'INVALID_REPORT_TOKEN', '일회용 토큰 검증에 실패했습니다.');
            }

            const jobDir = this._resolveJobTempDir(rec.queueId);
            fs.mkdirSync(jobDir, { recursive: true });
            this._removeSlotTempFiles(rec.queueId, params.slot);
            const finalPath = path.join(jobDir, canonicalFileName);
            const tmpPath = `${finalPath}.${crypto.randomUUID()}.tmp`;
            fs.writeFileSync(tmpPath, params.fileBuffer);
            fs.renameSync(tmpPath, finalPath);

            const nowIso = now.toISOString();
            const nextFiles = {
                ...createInitialStatsSlotMap(),
                ...(rec.files || {}),
                [params.slot]: {
                    slot: params.slot,
                    status: 'SUCCESS',
                    statusLabel: STATS_SLOT_STATUS_LABELS.SUCCESS,
                    fileName: canonicalFileName,
                    sizeBytes,
                    sha256,
                    failureReason: null,
                    updatedAt: nowIso,
                },
            };

            await this.storage.updateQueueRecord(rec.queueId, { files: nextFiles });

            logMhisEventSafe('STATS_FILE_UPLOADED', {
                queueId: rec.queueId,
                slot: params.slot,
                fileName: canonicalFileName,
                sizeBytes,
                sha256,
            });

            return {
                ok: true,
                queueId: rec.queueId,
                slot: params.slot,
                fileName: canonicalFileName,
                sizeBytes,
                sha256,
            };
        });
    }

    async readUploadedStatsFile(queueId, slot) {
        if (typeof slot !== 'string' || !STATS_DOWNLOAD_SLOT_SET.has(slot)) {
            throw new HttpError(400, 'INVALID_SLOT_NAME', '허용되지 않은 파일 슬롯입니다.');
        }
        if (typeof queueId !== 'string' || !SAFE_QUEUE_ID_REGEX.test(queueId)) {
            throw new HttpError(400, 'INVALID_QUEUE_ID', '유효하지 않은 작업 식별자입니다.');
        }
        const rec = await this.storage.getQueueRecordForUpdate(queueId);
        if (!rec || rec.jobType !== STATS_DOWNLOAD_JOB_TYPE) {
            throw new HttpError(404, 'QUEUE_NOT_FOUND', '통계 다운로드 작업을 찾을 수 없습니다.');
        }
        const entry = rec.files?.[slot];
        if (!entry || entry.status !== 'SUCCESS' || !entry.fileName) {
            throw new HttpError(404, 'FILE_NOT_AVAILABLE', '업로드된 파일이 없는 슬롯입니다.');
        }
        const filePath = path.join(this._resolveJobTempDir(queueId), entry.fileName);
        if (!fs.existsSync(filePath)) {
            throw new HttpError(404, 'FILE_NOT_AVAILABLE', '임시 저장소에서 파일을 찾을 수 없습니다.');
        }
        const buffer = fs.readFileSync(filePath);
        return {
            fileName: entry.fileName,
            sizeBytes: entry.sizeBytes,
            sha256: entry.sha256,
            buffer,
        };
    }

    async getQueueJobStatus(queueId) {
        const rec = await this.storage.getQueueRecordForUpdate(queueId);
        if (!rec) {
            throw new HttpError(404, 'QUEUE_NOT_FOUND', '대기열 항목이 없습니다.');
        }
        if (rec.jobType === STATS_DOWNLOAD_JOB_TYPE) {
            return toPublicStatsJobView(rec);
        }
        return {
            queueId: rec.queueId,
            jobType: 'INTAKE_TRANSFER',
            ledgerType: rec.ledgerType,
            rowId: rec.rowId,
            status: rec.status,
            scheduledAt: rec.scheduledAt,
            createdAt: rec.createdAt,
            poppedAt: rec.poppedAt ?? null,
        };
    }

    async _reportStatsDownload(rec, params, now = new Date()) {
        if (rec.status === 'CANCELLED') {
            throw new HttpError(409, 'JOB_CANCELLED', '취소된 작업입니다.');
        }
        if (rec.status !== 'IN_PROGRESS') {
            throw new HttpError(409, 'INVALID_QUEUE_STATE', '진행 중인 통계 다운로드 작업이 아닙니다.');
        }
        if (
            params.outcome !== undefined &&
            params.outcome !== 'COMPLETED' &&
            params.outcome !== 'PARTIAL_COMPLETED' &&
            params.outcome !== 'FAILED'
        ) {
            throw new HttpError(400, 'INVALID_OUTCOME', '유효하지 않은 통계 다운로드 결과 상태입니다.');
        }

        const tokenCheck = await sha256Hex(`${params.reportToken}:${rec.inputSha256}`);
        if (!rec.oneTimeTokenHash || tokenCheck !== rec.oneTimeTokenHash) {
            throw new HttpError(401, 'INVALID_REPORT_TOKEN', '일회용 토큰 검증에 실패했습니다.');
        }

        const nowIso = now.toISOString();
        const nextFiles = {
            ...createInitialStatsSlotMap(),
            ...(rec.files || {}),
        };

        if (params.slotResults !== undefined) {
            if (!params.slotResults || typeof params.slotResults !== 'object' || Array.isArray(params.slotResults)) {
                throw new HttpError(400, 'INVALID_SLOT_RESULTS', '파일별 결과 형식이 올바르지 않습니다.');
            }
            for (const [slot, result] of Object.entries(params.slotResults)) {
                if (!STATS_DOWNLOAD_SLOT_SET.has(slot)) {
                    throw new HttpError(400, 'INVALID_SLOT_NAME', `허용되지 않은 파일 슬롯입니다: ${slot}`);
                }
                if (!result || (result.status !== 'FAILED' && result.status !== 'NO_DATA')) {
                    throw new HttpError(
                        400,
                        'INVALID_SLOT_STATUS',
                        '파일 슬롯 보고는 FAILED 또는 NO_DATA만 허용됩니다.',
                    );
                }
                this._removeSlotTempFiles(rec.queueId, slot);
                if (result.status === 'NO_DATA') {
                    nextFiles[slot] = {
                        slot,
                        status: 'NO_DATA',
                        statusLabel: STATS_SLOT_STATUS_LABELS.NO_DATA,
                        fileName: null,
                        sizeBytes: null,
                        sha256: null,
                        failureReason: null,
                        updatedAt: nowIso,
                    };
                } else {
                    const reason =
                        typeof result.failureReason === 'string' && result.failureReason.trim()
                            ? result.failureReason.trim()
                            : '다운로드 실패';
                    nextFiles[slot] = {
                        slot,
                        status: 'FAILED',
                        statusLabel: STATS_SLOT_STATUS_LABELS.FAILED,
                        fileName: null,
                        sizeBytes: null,
                        sha256: null,
                        failureReason: reason,
                        updatedAt: nowIso,
                    };
                }
            }
        }

        if (params.progressOnly === true) {
            await this.storage.updateQueueRecord(rec.queueId, { files: nextFiles });
            logMhisEventSafe('STATS_DOWNLOAD_PROGRESS', { queueId: rec.queueId });
            return toPublicStatsJobView({ ...rec, files: nextFiles });
        }

        const fallbackFailureReason =
            typeof params.failureReason === 'string' && params.failureReason.trim()
                ? params.failureReason.trim()
                : '수집 미완료';

        for (const slot of STATS_DOWNLOAD_SLOTS) {
            if (!nextFiles[slot] || nextFiles[slot].status === 'PENDING') {
                nextFiles[slot] = {
                    slot,
                    status: 'FAILED',
                    statusLabel: STATS_SLOT_STATUS_LABELS.FAILED,
                    fileName: null,
                    sizeBytes: null,
                    sha256: null,
                    failureReason: fallbackFailureReason,
                    updatedAt: nowIso,
                };
            }
        }

        const slotList = STATS_DOWNLOAD_SLOTS.map((s) => nextFiles[s]);
        const successCount = slotList.filter((s) => s.status === 'SUCCESS').length;
        const failedCount = slotList.filter((s) => s.status === 'FAILED').length;

        let finalStatus = 'COMPLETED';
        if (failedCount > 0 && successCount > 0) {
            finalStatus = 'PARTIAL_COMPLETED';
        } else if (failedCount > 0 && successCount === 0) {
            finalStatus = 'FAILED';
        }

        const jobPatch = {
            status: finalStatus,
            files: nextFiles,
            completedAt: nowIso,
            failureReason:
                failedCount > 0
                    ? typeof params.failureReason === 'string' && params.failureReason.trim()
                        ? params.failureReason.trim()
                        : null
                    : null,
            oneTimeTokenHash: '',
            payload: null,
        };

        await this.storage.updateQueueRecord(rec.queueId, jobPatch);

        logMhisEventSafe('STATS_DOWNLOAD_REPORTED', {
            queueId: rec.queueId,
            status: finalStatus,
            successCount,
            failedCount,
        });

        return toPublicStatsJobView({ ...rec, ...jobPatch });
    }

    async reportTransferResult(params, now = new Date()) {
        if (!params || typeof params !== 'object') {
            throw new HttpError(400, 'INVALID_OUTCOME', '유효하지 않은 결과 보고 상태입니다.');
        }

        return this.storage.runInTransaction(async () => {
            const rec =
                typeof params.queueId === 'string' && params.queueId
                    ? await this.storage.getQueueRecordForUpdate(params.queueId)
                    : null;

            if (rec && rec.jobType === STATS_DOWNLOAD_JOB_TYPE) {
                return this._reportStatsDownload(rec, params, now);
            }

            if (
                params.outcome !== 'CONFIRMED_SAVED' &&
                params.outcome !== 'FAILED_BEFORE_SAVE' &&
                params.outcome !== 'SAVE_UNCERTAIN_MANUAL_CHECK'
            ) {
                throw new HttpError(400, 'INVALID_OUTCOME', '유효하지 않은 결과 보고 상태입니다.');
            }

            if (!rec || rec.status !== 'POPPED') {
                throw new HttpError(409, 'INVALID_QUEUE_STATE', '전송 진행 중인 항목이 아닙니다.');
            }

            const tokenCheck = await sha256Hex(`${params.reportToken}:${rec.inputSha256}`);
            if (tokenCheck !== rec.oneTimeTokenHash) {
                throw new HttpError(401, 'INVALID_REPORT_TOKEN', '일회용 토큰 검증에 실패했습니다.');
            }

            const statusMap = {
                CONFIRMED_SAVED: 'COMPLETED',
                FAILED_BEFORE_SAVE: 'FAILED',
                SAVE_UNCERTAIN_MANUAL_CHECK: 'UNCERTAIN',
            };

            await this.storage.updateQueueRecord(params.queueId, {
                status: statusMap[params.outcome],
                payload: null,
                oneTimeTokenHash: '',
            });

            await this.storage.updateRowMhisFields(rec.ledgerType, rec.rowId, {
                mhisTransferStatus: params.outcome,
                mhisLastFailureReason:
                    params.outcome === 'CONFIRMED_SAVED' ? null : (params.failureReason ?? '사유 미상'),
                mhisActiveQueueId: params.outcome === 'CONFIRMED_SAVED' ? null : rec.queueId,
                ...(params.outcome === 'CONFIRMED_SAVED' ? { lastConfirmedRequestSnapshot: null } : {}),
            });

            logMhisEventSafe('REPORTED', { queueId: params.queueId, outcome: params.outcome });
        });
    }

    async resolveUncertainRow(params) {
        if (!params || (params.decision !== 'CONFIRM_SAVED' && params.decision !== 'UNLOCK_UNSAVED')) {
            throw new HttpError(400, 'INVALID_DECISION', '유효하지 않은 확정 결정입니다.');
        }

        await this.storage.runInTransaction(async () => {
            const row = await this.storage.getRowForUpdate(params.ledgerType, params.rowId);
            if (!row) throw new HttpError(404, 'ROW_NOT_FOUND', '대상 행을 찾을 수 없습니다.');
            if (row.mhisTransferStatus !== 'SAVE_UNCERTAIN_MANUAL_CHECK') {
                throw new HttpError(409, 'NOT_UNCERTAIN_STATE', '성공 불확실 상태인 건만 처리할 수 있습니다.');
            }

            if (params.decision === 'CONFIRM_SAVED') {
                await this.storage.updateRowMhisFields(params.ledgerType, row.rowId, {
                    mhisTransferStatus: 'CONFIRMED_SAVED',
                    mhisLastFailureReason: null,
                    mhisActiveQueueId: null,
                    lastConfirmedRequestSnapshot: null,
                });
            } else {
                await this.storage.updateRowMhisFields(params.ledgerType, row.rowId, {
                    mhisTransferStatus: 'CANCELLED',
                    mhisLastFailureReason: null,
                    mhisDedupeHash: null,
                    mhisActiveQueueId: null,
                    lastConfirmedRequestSnapshot: null,
                });
            }

            logMhisEventSafe('UNCERTAIN_RESOLVED', { rowId: row.rowId, decision: params.decision });
        });
    }

    async retryFailedBeforeSave(params) {
        const row = await this.storage.getRowForUpdate(params?.ledgerType, params?.rowId);
        if (!row) throw new HttpError(404, 'ROW_NOT_FOUND', '대상 행을 찾을 수 없습니다.');
        if (row.mhisTransferStatus !== 'FAILED_BEFORE_SAVE') {
            throw new HttpError(409, 'RETRY_NOT_ALLOWED', 'FAILED_BEFORE_SAVE 상태만 수동 재시도할 수 있습니다.');
        }
        if (!row.lastConfirmedRequestSnapshot) {
            throw new HttpError(
                400,
                'SNAPSHOT_MISSING',
                '재시도용 확정 입력 정보가 없습니다. 전용 팝업에서 다시 적재해 주세요.',
            );
        }

        const res = await this.enqueueFromPopup(
            {
                ...row.lastConfirmedRequestSnapshot,
                scheduleMode: params.scheduleMode ?? 'IMMEDIATE',
                scheduledClockTime: params.scheduledClockTime,
            },
            params.now ?? new Date(),
        );
        return { queueId: res.queueId, scheduledAt: res.scheduledAt };
    }

    recordAgentHeartbeat(stateOrPayload, nowOrOptions = new Date(), maybeOptions = undefined) {
        let state;
        let rawLoggedIn;
        let now = new Date();

        if (stateOrPayload && typeof stateOrPayload === 'object') {
            state = stateOrPayload.state;
            rawLoggedIn =
                stateOrPayload.mhisLoggedIn !== undefined
                    ? stateOrPayload.mhisLoggedIn
                    : stateOrPayload.loggedIn;
            if (nowOrOptions instanceof Date) {
                now = nowOrOptions;
            }
        } else {
            state = stateOrPayload;
            if (nowOrOptions instanceof Date) {
                now = nowOrOptions;
                if (maybeOptions && typeof maybeOptions === 'object') {
                    rawLoggedIn =
                        maybeOptions.mhisLoggedIn !== undefined
                            ? maybeOptions.mhisLoggedIn
                            : maybeOptions.loggedIn;
                } else if (typeof maybeOptions === 'boolean') {
                    rawLoggedIn = maybeOptions;
                }
            } else if (nowOrOptions && typeof nowOrOptions === 'object') {
                rawLoggedIn =
                    nowOrOptions.mhisLoggedIn !== undefined
                        ? nowOrOptions.mhisLoggedIn
                        : nowOrOptions.loggedIn;
                if (nowOrOptions.now instanceof Date) {
                    now = nowOrOptions.now;
                }
            } else if (typeof nowOrOptions === 'boolean') {
                rawLoggedIn = nowOrOptions;
            }
        }

        if (state !== 'CONNECTED' && state !== 'LOGGED_OUT' && state !== 'OFFLINE') {
            throw new HttpError(400, 'INVALID_AGENT_STATE', '유효하지 않은 에이전트 상태입니다.');
        }

        if (rawLoggedIn !== undefined && typeof rawLoggedIn !== 'boolean') {
            throw new HttpError(
                400,
                'INVALID_LOGIN_STATUS',
                'MHIS 로그인 상태(mhisLoggedIn)는 boolean 값이어야 합니다.',
            );
        }

        this.lastAgentState = state;
        this.lastMhisLoggedIn = state === 'CONNECTED' && rawLoggedIn === true;
        this.lastHeartbeatAt = now;

        return {
            state: this.lastAgentState,
            mhisLoggedIn: this.lastMhisLoggedIn,
            lastHeartbeatAt: this.lastHeartbeatAt.toISOString(),
        };
    }

    async getSyncStatusSummary(now = new Date()) {
        await this.purgeExpiredItems(now);

        const isStale =
            !this.lastHeartbeatAt ||
            now.getTime() - this.lastHeartbeatAt.getTime() >= AGENT_HEARTBEAT_TIMEOUT_MS;

        const effectiveAgentState = isStale ? 'OFFLINE' : this.lastAgentState;
        const mhisLoggedIn =
            !isStale && effectiveAgentState === 'CONNECTED' && this.lastMhisLoggedIn === true;
        const [queuedCount, issueRows, rawStatsRecords] = await Promise.all([
            this.storage.countQueuedRecords(),
            this.storage.listIssueRows(),
            typeof this.storage.listStatsDownloadRecords === 'function'
                ? this.storage.listStatsDownloadRecords(10)
                : Promise.resolve([]),
        ]);

        const issues = issueRows
            .filter(
                (r) =>
                    r.mhisTransferStatus === 'FAILED_BEFORE_SAVE' ||
                    r.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK',
            )
            .map((r) => ({
                queueId: r.mhisActiveQueueId ?? null,
                ledgerType: r.ledgerType,
                rowId: r.rowId,
                clientName: r.name,
                counselingDate: r.counselingDate,
                counselingTime: r.counselingTime ?? '',
                status: r.mhisTransferStatus,
                failureReason: r.mhisLastFailureReason ?? null,
                updatedAt: r.updatedAt,
            }));

        const statsJobs = Array.isArray(rawStatsRecords)
            ? rawStatsRecords.map((rec) => toPublicStatsJobView(rec))
            : [];

        return {
            effectiveAgentState,
            mhisLoggedIn,
            lastHeartbeatAt: this.lastHeartbeatAt ? this.lastHeartbeatAt.toISOString() : null,
            queuedCount,
            issues,
            statsJobs,
        };
    }
}
