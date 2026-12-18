import express from 'express';
import crypto from 'crypto';
import { wrapAsyncTarget } from '../http/asyncRouter.js';
import { hashPassword, isPasswordHash, verifyPassword } from '../auth/passwordHash.js';
import { createLoginThrottle } from '../auth/loginThrottle.js';
import {
    INVALID_SUICIDE_ASSIGNEE_MESSAGE,
    applyAutomaticSuicideClosedDate,
    canReverseDestroyedSuicideStatus,
    filterSuicideAssigneeUsers,
    getTodayKstDateString,
    isEligibleSuicideAssigneeName,
    maskDestroyedSuicideRecordForExport,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    normalizeSuicideDisposalProofMethods,
    shouldMaskDestroyedSuicideRecord,
    validateNewSuicideSharePassword,
} from '../../shared/suicideAccess.js';
import {
    buildRegionOptionList,
    deriveAgeFromBirthDate,
    validateAndFormatExcelDateInput,
} from '../../shared/suicideExcelDomain.js';

const SHARE_STORE_KEY = 'SuicideShareLink';
const SHARE_SESSION_HEADER = 'x-suicide-share-session';
const SHARE_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_SHARE_SESSIONS = 500;
export const MAX_SHARE_NOTES = 2000;

const ALLOWED_LEDGER_FIELDS = new Set([
    'sn',
    'requestAgency',
    'requesterInfo',
    'privacyAcquisitionDate',
    'receiptDate',
    'pic',
    'name',
    'gender',
    'birthDate',
    'age',
    'infoTarget',
    'processingStatus',
    'disposalReason',
    'interventionStatus',
    'registrationStatus',
    'region',
    'team',
    'assignee',
    'absenceStartDate',
    'absenceTargetCount',
    'absenceCompletedCount',
    'absencePeriodDays',
    'disposalProofMethods',
    'disposalProofOther',
    'remarks',
    'notes',
]);

const DESTROYED_PII_FIELDS = new Set([
    'name',
    'gender',
    'birthDate',
    'age',
    'requesterInfo',
    'remarks',
    'notes',
]);

const LEDGER_FIELD_LABELS = {
    sn: '고유번호',
    requestAgency: '의뢰기관',
    requesterInfo: '의뢰자 정보',
    privacyAcquisitionDate: '정보취득일',
    receiptDate: '접수일자',
    pic: 'PIC',
    name: '이름',
    gender: '성별',
    birthDate: '생년월일',
    age: '연령',
    infoTarget: '정보제공대상',
    processingStatus: '처리구분',
    disposalReason: '파기사유',
    interventionStatus: '개입현황',
    registrationStatus: '등록여부',
    region: '지역',
    team: '담당팀',
    assignee: '담당자',
    absenceStartDate: '부재 시작일',
    absenceTargetCount: '부재 목표 회차',
    absenceCompletedCount: '부재 완료 회차',
    absencePeriodDays: '부재 기간 일수',
    disposalProofMethods: '파기 증빙자료',
    disposalProofOther: '파기 증빙 기타',
    remarks: '비고',
    notes: '상담메모',
};

function formatStoredNotesForShareResponse(rawNotes) {
    if (!Array.isArray(rawNotes)) return [];
    const out = [];
    for (let i = 0; i < rawNotes.length; i++) {
        const item = rawNotes[i];
        if (!item || typeof item !== 'object') continue;
        out.push({
            id: String(item.id ?? ''),
            content: String(item.content ?? ''),
            createdAt: String(item.createdAt ?? ''),
            author: String(item.author ?? ''),
        });
    }
    return out;
}

function sanitizeNewShareNotesArray(rawNotes, currentNow = Date.now(), fallbackAuthor = '팀즈 공유 링크') {
    if (rawNotes === undefined || rawNotes === null) {
        return { notes: [] };
    }
    if (!Array.isArray(rawNotes)) {
        return {
            status: 400,
            code: 'INVALID_NOTES_PAYLOAD',
            error: '상담 메모 형식이 올바르지 않습니다.',
        };
    }
    if (rawNotes.length > MAX_SHARE_NOTES) {
        return {
            status: 400,
            code: 'SHARE_NOTES_LIMIT_EXCEEDED',
            error: `상담 메모는 최대 ${MAX_SHARE_NOTES}건까지 저장할 수 있습니다.`,
        };
    }
    const out = [];
    const seenIds = new Set();
    for (let i = 0; i < rawNotes.length; i++) {
        const item = rawNotes[i];
        if (!item || typeof item !== 'object') continue;
        const content = String(item.content ?? '').trim();
        if (!content) continue;
        const rawId = String(item.id || '').trim().slice(0, 80);
        const finalId = rawId && !seenIds.has(rawId) ? rawId : `share_note_${currentNow}_${i}`;
        seenIds.add(finalId);
        out.push({
            id: finalId,
            content: content.slice(0, 5000),
            createdAt: String(item.createdAt || new Date(currentNow).toLocaleString('ko-KR')).slice(0, 80),
            author: String(item.author || fallbackAuthor).trim().slice(0, 60) || fallbackAuthor,
        });
    }
    return { notes: out };
}

function validateAndBuildAppendedShareNotes(
    currentRawNotes,
    incomingRawNotes,
    currentNow = Date.now(),
    fallbackAuthor = '팀즈 공유 링크',
) {
    if (!Array.isArray(incomingRawNotes)) {
        return {
            status: 400,
            code: 'INVALID_NOTES_PAYLOAD',
            error: '상담 메모 형식이 올바르지 않습니다.',
        };
    }
    if (incomingRawNotes.length > MAX_SHARE_NOTES) {
        return {
            status: 400,
            code: 'SHARE_NOTES_LIMIT_EXCEEDED',
            error: `상담 메모는 최대 ${MAX_SHARE_NOTES}건까지 저장할 수 있습니다.`,
        };
    }
    const currentNotes = Array.isArray(currentRawNotes)
        ? currentRawNotes.filter((item) => item && typeof item === 'object')
        : [];
    if (incomingRawNotes.length < currentNotes.length) {
        return {
            status: 403,
            code: 'SHARE_NOTE_DELETE_FORBIDDEN',
            error: '공유 링크에서는 기존 상담 메모를 삭제할 수 없습니다.',
        };
    }
    for (let i = 0; i < currentNotes.length; i++) {
        const prev = currentNotes[i];
        const next = incomingRawNotes[i];
        if (
            !next ||
            typeof next !== 'object' ||
            String(next.id ?? '') !== String(prev.id ?? '') ||
            String(next.content ?? '') !== String(prev.content ?? '') ||
            String(next.author ?? '') !== String(prev.author ?? '') ||
            String(next.createdAt ?? '') !== String(prev.createdAt ?? '')
        ) {
            return {
                status: 403,
                code: 'SHARE_NOTE_IMMUTABLE',
                error: '공유 링크에서는 기존 상담 메모를 수정할 수 없으며 새 메모 추가만 가능합니다.',
            };
        }
    }
    if (incomingRawNotes.length === currentNotes.length) {
        return { changed: false, notes: currentNotes };
    }
    const existingIds = new Set(currentNotes.map((n) => String(n.id ?? '')).filter(Boolean));
    const appended = [];
    for (let i = currentNotes.length; i < incomingRawNotes.length; i++) {
        const item = incomingRawNotes[i];
        if (!item || typeof item !== 'object') {
            return {
                status: 400,
                code: 'INVALID_NOTES_PAYLOAD',
                error: '추가할 상담 메모 형식이 올바르지 않습니다.',
            };
        }
        const content = String(item.content ?? '').trim();
        if (!content) {
            return {
                status: 400,
                code: 'INVALID_NOTES_PAYLOAD',
                error: '상담 메모 내용을 입력해 주세요.',
            };
        }
        const candidateId = String(item.id || '').trim().slice(0, 80);
        if (candidateId && existingIds.has(candidateId)) {
            return {
                status: 400,
                code: 'DUPLICATE_SHARE_NOTE_ID',
                error: '기존 상담 메모와 동일한 ID로 추가할 수 없습니다.',
            };
        }
        const finalId = candidateId || `share_note_${currentNow}_${i}`;
        existingIds.add(finalId);
        appended.push({
            id: finalId,
            content: content.slice(0, 5000),
            createdAt: String(item.createdAt || new Date(currentNow).toLocaleString('ko-KR')).slice(0, 80),
            author: String(item.author || fallbackAuthor).trim().slice(0, 60) || fallbackAuthor,
        });
    }
    return {
        changed: appended.length > 0,
        notes: [...currentNotes, ...appended],
    };
}

function timingSafeStringMatch(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
        return false;
    }
    const digestA = crypto.createHash('sha256').update(a).digest();
    const digestB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
}

function generateShareToken() {
    return crypto.randomBytes(24).toString('base64url');
}

function generateShareSessionId() {
    return crypto.randomBytes(32).toString('base64url');
}

export function sanitizeRecordForShareResponse(record, anonymizeEnabled = false) {
    if (!record || typeof record !== 'object') return record;
    const normalized = migrateLegacySuicidePicFields(record);
    const masked = maskDestroyedSuicideRecordForExport(normalized, anonymizeEnabled);
    return {
        uid: masked.uid,
        sn: masked.sn || '',
        requestAgency: masked.requestAgency || '',
        requesterInfo: masked.requesterInfo || '',
        privacyAcquisitionDate: masked.privacyAcquisitionDate || '',
        receiptDate: masked.receiptDate || '',
        pic: masked.pic || '',
        name: masked.name || '',
        gender: masked.gender || '',
        birthDate: masked.birthDate || '',
        age: masked.age === '' ? '' : (masked.age ?? ''),
        infoTarget: masked.infoTarget || '',
        processingStatus: masked.processingStatus || '처리중',
        disposalReason: masked.disposalReason || '',
        interventionStatus: masked.interventionStatus || '',
        registrationStatus: masked.registrationStatus || '미등록',
        ...(typeof masked.closedDate === 'string' ? { closedDate: masked.closedDate } : {}),
        region: masked.region || '',
        team: masked.team || '',
        assignee: masked.assignee || '',
        ...(typeof masked.absenceStartDate === 'string' ? { absenceStartDate: masked.absenceStartDate } : {}),
        ...(typeof masked.absenceTargetCount === 'number' ? { absenceTargetCount: masked.absenceTargetCount } : {}),
        ...(typeof masked.absenceCompletedCount === 'number' ? { absenceCompletedCount: masked.absenceCompletedCount } : {}),
        ...(typeof masked.absencePeriodDays === 'number' ? { absencePeriodDays: masked.absencePeriodDays } : {}),
        ...(Array.isArray(masked.disposalProofMethods)
            ? { disposalProofMethods: normalizeSuicideDisposalProofMethods(masked.disposalProofMethods) }
            : {}),
        ...(typeof masked.disposalProofOther === 'string' ? { disposalProofOther: masked.disposalProofOther } : {}),
        remarks: masked.remarks || '',
        version: masked.version ?? 1,
        updatedAt: masked.updatedAt || '',
        notes: formatStoredNotesForShareResponse(masked.notes),
        attachments: [],
    };
}

export function createSuicideShareRouter({
    getData,
    persistData,
    getOrgSettings,
    requireAuth,
    requireAdmin,
    suicideRegistrationLock,
    activityLog,
    now = () => Date.now(),
    throttleOptions = {},
}) {
    const router = wrapAsyncTarget(express.Router());
    const adminAuthMiddleware = typeof requireAdmin === 'function' ? requireAdmin : requireAuth;
    const lockMiddleware =
        typeof suicideRegistrationLock === 'function'
            ? suicideRegistrationLock
            : (_req, _res, next) => next();
    const shareSessions = new Map();
    const shareThrottle = createLoginThrottle(now, {
        maxFailures: 5,
        maxIpFailures: 15,
        lockMs: 5 * 60 * 1000,
        forgetMs: 15 * 60 * 1000,
        ...throttleOptions,
    });

    const readConfig = () => {
        const stored = getData(SHARE_STORE_KEY, null);
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
            return {
                enabled: false,
                token: null,
                passwordHash: null,
                generation: 1,
                expiresAt: null,
                updatedAt: null,
                updatedBy: null,
            };
        }
        return {
            enabled: stored.enabled === true,
            token: typeof stored.token === 'string' && stored.token ? stored.token : null,
            passwordHash: isPasswordHash(stored.passwordHash) ? stored.passwordHash : null,
            generation: Number(stored.generation) > 0 ? Number(stored.generation) : 1,
            expiresAt: typeof stored.expiresAt === 'string' && stored.expiresAt ? stored.expiresAt : null,
            updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : null,
            updatedBy: typeof stored.updatedBy === 'string' ? stored.updatedBy : null,
        };
    };

    const isConfigActiveForToken = (config, candidateToken) => {
        if (!config.enabled || !config.token || !config.passwordHash) {
            return false;
        }
        if (!timingSafeStringMatch(config.token, String(candidateToken || ''))) {
            return false;
        }
        if (config.expiresAt) {
            const expiryMs = Date.parse(config.expiresAt);
            if (!Number.isFinite(expiryMs) || now() >= expiryMs) {
                return false;
            }
        }
        return true;
    };

    const pruneSessions = () => {
        const currentNow = now();
        for (const [sid, session] of shareSessions) {
            if (currentNow >= session.expiresAtMs) {
                shareSessions.delete(sid);
            }
        }
        while (shareSessions.size >= MAX_SHARE_SESSIONS) {
            const oldestKey = shareSessions.keys().next().value;
            if (oldestKey === undefined) break;
            shareSessions.delete(oldestKey);
        }
    };

    const issueShareSession = (config) => {
        pruneSessions();
        const sessionId = generateShareSessionId();
        shareSessions.set(sessionId, {
            token: config.token,
            generation: config.generation,
            createdAtMs: now(),
            expiresAtMs: now() + SHARE_SESSION_TTL_MS,
        });
        return sessionId;
    };

    const requireActiveShareSession = (req, res, next) => {
        const { token } = req.params;
        const config = readConfig();
        if (!isConfigActiveForToken(config, token)) {
            return res.status(403).json({
                success: false,
                code: 'SHARE_LINK_INACTIVE',
                error: '유효하지 않거나 비활성화된 공유 링크입니다.',
            });
        }
        const rawSessionId = String(req.headers[SHARE_SESSION_HEADER] || '').trim();
        if (!rawSessionId) {
            return res.status(401).json({
                success: false,
                code: 'SHARE_SESSION_REQUIRED',
                error: '공유 링크 비밀번호 확인이 필요합니다.',
            });
        }
        const session = shareSessions.get(rawSessionId);
        if (
            !session ||
            now() >= session.expiresAtMs ||
            session.generation !== config.generation ||
            !timingSafeStringMatch(session.token, config.token)
        ) {
            if (session) shareSessions.delete(rawSessionId);
            return res.status(401).json({
                success: false,
                code: 'SHARE_SESSION_EXPIRED',
                error: '공유 세션이 만료되었거나 링크 설정이 변경되었습니다. 비밀번호를 다시 입력해 주세요.',
            });
        }
        req.suicideShare = { token: config.token, generation: config.generation };
        return next();
    };

    const isAllowedAssignee = (assigneeValue, preservedAssignee = '') => {
        if (assigneeValue === undefined || assigneeValue === null) return true;
        if (typeof assigneeValue !== 'string') return false;
        const trimmed = assigneeValue.trim();
        if (!trimmed) return true;
        const preservedTrimmed = typeof preservedAssignee === 'string' ? preservedAssignee.trim() : '';
        if (preservedTrimmed && trimmed === preservedTrimmed) return true;
        const scope = normalizeSuicideAccessScope(getOrgSettings()?.suicideAccessScope);
        return isEligibleSuicideAssigneeName(trimmed, getData('Users', []), scope);
    };

    router.get('/admin', adminAuthMiddleware, (req, res) => {
        if (!req.auth || req.auth.role !== 'admin') {
            return res.status(403).json({
                success: false,
                code: 'ADMIN_REQUIRED',
                error: '팀즈 공유 링크 설정은 관리자만 접근할 수 있습니다.',
            });
        }
        const config = readConfig();
        const isExpired = Boolean(config.expiresAt && now() >= Date.parse(config.expiresAt));
        return res.json({
            success: true,
            enabled: config.enabled && !isExpired,
            hasPassword: Boolean(config.passwordHash),
            token: config.token,
            expiresAt: config.expiresAt,
            isExpired,
            updatedAt: config.updatedAt,
        });
    });

    router.put('/admin', adminAuthMiddleware, async (req, res) => {
        if (!req.auth || req.auth.role !== 'admin') {
            return res.status(403).json({
                success: false,
                code: 'ADMIN_REQUIRED',
                error: '팀즈 공유 링크 설정은 관리자만 변경할 수 있습니다.',
            });
        }
        const current = readConfig();
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : current.enabled;
        const regenerateToken = body.regenerateToken === true;

        let nextPasswordHash = current.passwordHash;
        if (body.password !== undefined && body.password !== null && body.password !== '') {
            if (typeof body.password !== 'string') {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_SHARE_PASSWORD',
                    error: '공유 링크 비밀번호 형식이 올바르지 않습니다.',
                });
            }
            const pwCheck = validateNewSuicideSharePassword(body.password);
            if (!pwCheck.valid) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_SHARE_PASSWORD',
                    error: pwCheck.error,
                });
            }
            nextPasswordHash = hashPassword(body.password);
        }

        if (nextEnabled && !nextPasswordHash) {
            return res.status(400).json({
                success: false,
                code: 'SHARE_PASSWORD_REQUIRED',
                error: '공유 링크를 켜려면 비밀번호를 먼저 설정해 주세요.',
            });
        }

        let nextExpiresAt = current.expiresAt;
        if (body.expiresInDays !== undefined) {
            if (body.expiresInDays === null || body.expiresInDays === '' || Number(body.expiresInDays) === 0) {
                nextExpiresAt = null;
            } else {
                const days = Number(body.expiresInDays);
                if (!Number.isFinite(days) || days < 1 || days > 365) {
                    return res.status(400).json({
                        success: false,
                        code: 'INVALID_SHARE_EXPIRY',
                        error: '링크 만료 기간은 1~365일 사이거나 제한 없음이어야 합니다.',
                    });
                }
                nextExpiresAt = new Date(now() + Math.trunc(days) * 24 * 60 * 60 * 1000).toISOString();
            }
        }

        const shouldRotateToken = regenerateToken || !current.token;
        const nextToken = shouldRotateToken ? generateShareToken() : current.token;
        const shouldBumpGeneration =
            !nextEnabled ||
            regenerateToken ||
            nextPasswordHash !== current.passwordHash ||
            current.enabled !== nextEnabled;

        if (shouldBumpGeneration) {
            shareSessions.clear();
        }

        const updatedConfig = {
            enabled: nextEnabled,
            token: nextToken,
            passwordHash: nextPasswordHash,
            generation: shouldBumpGeneration ? current.generation + 1 : current.generation,
            expiresAt: nextExpiresAt,
            updatedAt: new Date(now()).toISOString(),
            updatedBy: String(req.auth?.id || req.auth?.userId || ''),
        };

        await persistData(SHARE_STORE_KEY, updatedConfig);

        if (activityLog) {
            const actionLabel = nextEnabled
                ? (regenerateToken ? '팀즈 공유 링크 재발급' : '팀즈 공유 링크 설정/활성화')
                : '팀즈 공유 링크 비활성화';
            await activityLog.record(updatedConfig.updatedBy, [
                {
                    menu: '자살시도자',
                    action: actionLabel,
                    target: '공유 링크',
                    details: nextExpiresAt ? `만료 시각: ${nextExpiresAt}` : '수동 끄기 전까지 유효',
                },
            ]);
        }

        const nextIsExpired = Boolean(
            updatedConfig.expiresAt && now() >= Date.parse(updatedConfig.expiresAt),
        );
        return res.json({
            success: true,
            enabled: updatedConfig.enabled && !nextIsExpired,
            hasPassword: Boolean(updatedConfig.passwordHash),
            token: updatedConfig.token,
            expiresAt: updatedConfig.expiresAt,
            isExpired: nextIsExpired,
            updatedAt: updatedConfig.updatedAt,
        });
    });

    router.get('/public/:token/status', (req, res) => {
        const config = readConfig();
        if (!isConfigActiveForToken(config, req.params.token)) {
            return res.status(404).json({
                success: false,
                active: false,
                code: 'SHARE_LINK_INACTIVE',
                error: '유효하지 않거나 비활성화된 공유 링크입니다.',
            });
        }
        const org = getOrgSettings() || {};
        return res.json({
            success: true,
            active: true,
            orgName: org.orgName || '',
            orgShortName: org.orgShortName || '',
        });
    });

    router.post('/public/:token/verify', async (req, res) => {
        const rawToken = String(req.params.token || '');
        const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
        const throttleAccountKey = `suicide-share:${rawToken.slice(0, 16)}`;

        const waitMs = shareThrottle.lockedForMs(throttleAccountKey, clientIp);
        if (waitMs > 0) {
            const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1000));
            res.setHeader('Retry-After', String(retryAfterSeconds));
            return res.status(429).json({
                success: false,
                code: 'SHARE_PASSWORD_LOCKED',
                retryAfterSeconds,
                error: `비밀번호 입력 가능 횟수를 초과했습니다. ${Math.ceil(retryAfterSeconds / 60)}분 후 다시 시도해 주세요.`,
            });
        }

        const config = readConfig();
        if (!isConfigActiveForToken(config, rawToken)) {
            shareThrottle.recordFailure(throttleAccountKey, clientIp);
            return res.status(404).json({
                success: false,
                code: 'SHARE_LINK_INACTIVE',
                error: '유효하지 않거나 비활성화된 공유 링크입니다.',
            });
        }

        const inputPassword = String(req.body?.password ?? '');
        if (!inputPassword || !verifyPassword(config.passwordHash, inputPassword)) {
            const failure = shareThrottle.recordFailure(throttleAccountKey, clientIp);
            if (activityLog) {
                await activityLog.record('share-link', [
                    {
                        kind: 'access',
                        user: '팀즈 공유 링크',
                        menu: '자살시도자(공유링크)',
                        action: '비밀번호 실패(링크 접근)',
                        details: failure.locked ? '시도 횟수 초과로 일시 잠금' : `남은 시도: ${failure.remaining}회`,
                    },
                ]);
            }
            if (failure.locked) {
                return res.status(429).json({
                    success: false,
                    code: 'SHARE_PASSWORD_LOCKED',
                    retryAfterSeconds: 300,
                    error: '비밀번호 입력 가능 횟수를 초과하여 5분간 잠겼습니다.',
                });
            }
            return res.status(401).json({
                success: false,
                code: 'INVALID_SHARE_PASSWORD',
                remainingAttempts: failure.remaining,
                error: `비밀번호가 일치하지 않습니다. (남은 시도 ${failure.remaining}회)`,
            });
        }

        shareThrottle.recordSuccess(throttleAccountKey);
        const shareSessionToken = issueShareSession(config);

        if (activityLog) {
            await activityLog.record('share-link', [
                {
                    kind: 'access',
                    user: '팀즈 공유 링크',
                    menu: '자살시도자(공유링크)',
                    action: '공유 링크 접속',
                    details: '비밀번호 확인 통과',
                },
            ]);
        }

        return res.json({
            success: true,
            shareSessionToken,
            expiresInMs: SHARE_SESSION_TTL_MS,
        });
    });

    router.get('/public/:token/bootstrap', requireActiveShareSession, (req, res) => {
        const org = getOrgSettings() || {};
        const scope = normalizeSuicideAccessScope(org.suicideAccessScope);
        const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(org.anonymizeDestroyedSuicide);
        const eligibleUsers = filterSuicideAssigneeUsers(getData('Users', []), scope).map((u) => ({
            name: String(u.name || '').trim(),
            team: String(u.team || '').trim(),
        }));
        const regions = buildRegionOptionList(org.regions);
        const rawRecords = getData('SuicideAttempters', []);
        const records = rawRecords
            .filter(Boolean)
            .map((r) => sanitizeRecordForShareResponse(r, anonymizeDestroyed));

        return res.json({
            success: true,
            orgName: org.orgName || '',
            orgShortName: org.orgShortName || '',
            suicideAccessScope: scope,
            anonymizeDestroyedSuicide: anonymizeDestroyed,
            regions,
            eligibleUsers,
            records,
        });
    });

    router.get('/public/:token/records/:uid', requireActiveShareSession, (req, res) => {
        const org = getOrgSettings() || {};
        const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(org.anonymizeDestroyedSuicide);
        const target = getData('SuicideAttempters', []).find((r) => r && r.uid === req.params.uid);
        if (!target) {
            return res.status(404).json({
                success: false,
                code: 'RECORD_NOT_FOUND',
                error: '해당 자살시도자 기록을 찾을 수 없습니다.',
            });
        }
        return res.json({
            success: true,
            record: sanitizeRecordForShareResponse(target, anonymizeDestroyed),
        });
    });

    router.post(
        '/public/:token/records',
        requireActiveShareSession,
        lockMiddleware,
        async (req, res) => {
            const rawBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const cleaned = {};
            for (const [k, v] of Object.entries(rawBody)) {
                if (ALLOWED_LEDGER_FIELDS.has(k) && v !== undefined) {
                    cleaned[k] = v;
                }
            }

            if (Object.prototype.hasOwnProperty.call(cleaned, 'assignee') && !isAllowedAssignee(cleaned.assignee)) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_SUICIDE_ASSIGNEE',
                    error: INVALID_SUICIDE_ASSIGNEE_MESSAGE,
                });
            }

            const existingRecords = [...getData('SuicideAttempters', [])];
            const trashed = getData('Trash', []).filter((t) => t && t._trashSource === 'SuicideAttempters');
            const takenUids = new Set([...existingRecords, ...trashed].map((r) => r && r.uid).filter(Boolean));

            const preferredUid = typeof rawBody.uid === 'string' ? rawBody.uid.trim() : '';
            let assignedUid = preferredUid;
            if (!assignedUid || takenUids.has(assignedUid)) {
                const year =
                    (/^(\d{4})/.exec(String(cleaned.receiptDate || preferredUid || '')) || [])[1] ||
                    String(new Date(now()).getFullYear());
                const maxSeq = [...takenUids]
                    .filter((u) => String(u).startsWith(`${year}-`))
                    .reduce((max, u) => Math.max(max, parseInt(String(u).split('-')[1], 10) || 0), 0);
                assignedUid = `${year}-${String(maxSeq + 1).padStart(3, '0')}`;
            }

            const nowDate = new Date(now());
            const nowIso = nowDate.toISOString();
            const todayStr = getTodayKstDateString(nowDate);
            const rawBirthCheck = validateAndFormatExcelDateInput(cleaned.birthDate ?? '', {
                fieldLabel: '생년월일',
                disallowFutureDate: todayStr,
            });
            if (rawBirthCheck.error) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_BIRTH_DATE',
                    error: rawBirthCheck.error,
                });
            }
            const rawReceiptCheck = validateAndFormatExcelDateInput(cleaned.receiptDate ?? todayStr, {
                fieldLabel: '접수일자',
            });
            if (rawReceiptCheck.error) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_RECEIPT_DATE',
                    error: rawReceiptCheck.error,
                });
            }
            const normalizedReceipt = rawReceiptCheck.formatted || todayStr;
            const rawAcqCheck = validateAndFormatExcelDateInput(
                cleaned.privacyAcquisitionDate ?? normalizedReceipt,
                { fieldLabel: '정보취득일' },
            );
            if (rawAcqCheck.error) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_ACQUISITION_DATE',
                    error: rawAcqCheck.error,
                });
            }
            const notesCheck = sanitizeNewShareNotesArray(cleaned.notes, now());
            if (notesCheck.error) {
                return res.status(notesCheck.status || 400).json({
                    success: false,
                    code: notesCheck.code,
                    error: notesCheck.error,
                });
            }
            const normalizedBirth = rawBirthCheck.formatted || '';
            const derivedNewAge = deriveAgeFromBirthDate(normalizedBirth, todayStr);
            const newRecord = applyAutomaticSuicideClosedDate(
                null,
                {
                    uid: assignedUid,
                    sn: String(cleaned.sn ?? ''),
                    requestAgency: String(cleaned.requestAgency ?? '경찰'),
                    requesterInfo: String(cleaned.requesterInfo ?? ''),
                    privacyAcquisitionDate: rawAcqCheck.formatted || normalizedReceipt,
                    receiptDate: normalizedReceipt,
                    pic: String(cleaned.pic ?? ''),
                    name: String(cleaned.name ?? ''),
                    gender: String(cleaned.gender ?? '기타'),
                    birthDate: normalizedBirth,
                    age: derivedNewAge !== null ? derivedNewAge : 0,
                    infoTarget: String(cleaned.infoTarget ?? '자살시도자'),
                    processingStatus: String(cleaned.processingStatus ?? '처리중'),
                    disposalReason: String(cleaned.disposalReason ?? ''),
                    interventionStatus: String(cleaned.interventionStatus ?? '일반상담(미등록)'),
                    registrationStatus: String(cleaned.registrationStatus ?? '미등록'),
                    region: String(cleaned.region ?? ''),
                    team: String(cleaned.team ?? ''),
                    assignee: String(cleaned.assignee ?? ''),
                    ...(typeof cleaned.absenceStartDate === 'string' && cleaned.absenceStartDate.trim()
                        ? { absenceStartDate: String(cleaned.absenceStartDate).trim() }
                        : {}),
                    ...(Number.isFinite(Number(cleaned.absenceTargetCount)) && Number(cleaned.absenceTargetCount) >= 1
                        ? { absenceTargetCount: Math.trunc(Number(cleaned.absenceTargetCount)) }
                        : {}),
                    ...(Number.isFinite(Number(cleaned.absenceCompletedCount)) && Number(cleaned.absenceCompletedCount) >= 0
                        ? { absenceCompletedCount: Math.trunc(Number(cleaned.absenceCompletedCount)) }
                        : {}),
                    ...(Number.isFinite(Number(cleaned.absencePeriodDays)) && Number(cleaned.absencePeriodDays) >= 1
                        ? { absencePeriodDays: Math.trunc(Number(cleaned.absencePeriodDays)) }
                        : {}),
                    ...(Array.isArray(cleaned.disposalProofMethods)
                        ? { disposalProofMethods: normalizeSuicideDisposalProofMethods(cleaned.disposalProofMethods) }
                        : {}),
                    ...(typeof cleaned.disposalProofOther === 'string' && cleaned.disposalProofOther.trim()
                        ? { disposalProofOther: String(cleaned.disposalProofOther).trim() }
                        : {}),
                    remarks: String(cleaned.remarks ?? ''),
                    notes: notesCheck.notes,
                    attachments: [],
                    version: 1,
                    updatedAt: nowIso,
                    lastModifiedBy: 'share-link',
                },
                todayStr,
            );

            existingRecords.push(newRecord);
            await persistData('SuicideAttempters', existingRecords);

            const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(getOrgSettings()?.anonymizeDestroyedSuicide);
            if (activityLog) {
                await activityLog.record('share-link', [
                    {
                        user: '팀즈 공유 링크',
                        menu: '자살시도자(공유링크)',
                        action: '등록(링크 접근)',
                        target: newRecord.sn || newRecord.uid,
                        details: '팀즈 공유 링크에서 신규 행 추가',
                    },
                ]);
            }

            return res.json({
                success: true,
                record: sanitizeRecordForShareResponse(newRecord, anonymizeDestroyed),
            });
        },
    );

    router.patch(
        '/public/:token/records/:uid',
        requireActiveShareSession,
        lockMiddleware,
        async (req, res) => {
            const targetUid = String(req.params.uid || '').trim();
            const rawBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
            if (!targetUid || !rawBody) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_PATCH_PAYLOAD',
                    error: '수정할 자살시도자 항목이 올바르지 않습니다.',
                });
            }

            const rawExpectedVersion = rawBody.version ?? req.headers['x-expected-version'];
            if (
                rawExpectedVersion === undefined ||
                rawExpectedVersion === null ||
                String(rawExpectedVersion).trim() === ''
            ) {
                return res.status(400).json({
                    success: false,
                    code: 'VERSION_REQUIRED',
                    error: '동시 수정 충돌 방지를 위해 version 정보가 필요합니다.',
                });
            }
            const parsedExpectedVersion = Number(rawExpectedVersion);
            if (!Number.isInteger(parsedExpectedVersion) || parsedExpectedVersion < 1) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_VERSION',
                    error: '유효하지 않은 version 값입니다.',
                });
            }

            const records = [...getData('SuicideAttempters', [])];
            const index = records.findIndex((r) => r && r.uid === targetUid);
            if (index === -1) {
                return res.status(404).json({
                    success: false,
                    code: 'RECORD_NOT_FOUND',
                    error: '해당 자살시도자 기록을 찾을 수 없습니다.',
                });
            }

            const current = migrateLegacySuicidePicFields(records[index]);
            const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(getOrgSettings()?.anonymizeDestroyedSuicide);

            const currentVersion = Number(current.version) || 1;
            if (parsedExpectedVersion !== currentVersion) {
                return res.status(409).json({
                    success: false,
                    code: 'VERSION_CONFLICT',
                    error: '다른 직원이 먼저 이 행을 수정했습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.',
                    currentVersion,
                    latestRecord: sanitizeRecordForShareResponse(current, anonymizeDestroyed),
                });
            }

            if (
                Object.prototype.hasOwnProperty.call(rawBody, 'processingStatus') &&
                !canReverseDestroyedSuicideStatus(current, rawBody.processingStatus, { isAdmin: false })
            ) {
                return res.status(403).json({
                    success: false,
                    code: 'DESTROYED_STATUS_REVERSAL_FORBIDDEN',
                    error: '개인정보파기 처리된 기록의 처리구분은 공유 링크에서 되돌릴 수 없습니다.',
                });
            }

            if (
                Object.prototype.hasOwnProperty.call(rawBody, 'assignee') &&
                !isAllowedAssignee(rawBody.assignee, current.assignee)
            ) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_SUICIDE_ASSIGNEE',
                    error: INVALID_SUICIDE_ASSIGNEE_MESSAGE,
                });
            }

            const isCurrentlyMasked = shouldMaskDestroyedSuicideRecord(current, anonymizeDestroyed);
            const changedFieldLabels = [];
            const allowedPatch = {};
            const currentNow = now();

            for (const [k, v] of Object.entries(rawBody)) {
                if (!ALLOWED_LEDGER_FIELDS.has(k) || v === undefined) continue;
                if (isCurrentlyMasked && DESTROYED_PII_FIELDS.has(k)) {
                    continue;
                }
                if (k === 'notes') {
                    const notesResult = validateAndBuildAppendedShareNotes(current.notes, v, currentNow);
                    if (notesResult.error) {
                        return res.status(notesResult.status || 400).json({
                            success: false,
                            code: notesResult.code,
                            error: notesResult.error,
                        });
                    }
                    if (notesResult.changed) {
                        allowedPatch.notes = notesResult.notes;
                        changedFieldLabels.push(LEDGER_FIELD_LABELS.notes);
                    }
                    continue;
                }
            if (k === 'age') {
                const nextAge = v === '' || v === null ? 0 : Number(v);
                if (!Number.isFinite(nextAge) || nextAge < 0 || nextAge > 130) {
                    return res.status(400).json({
                        success: false,
                        code: 'INVALID_AGE',
                        error: '연령은 0~130 사이 숫자여야 합니다.',
                    });
                }
                if (Number(current.age) !== Math.trunc(nextAge)) {
                    allowedPatch.age = Math.trunc(nextAge);
                    changedFieldLabels.push(LEDGER_FIELD_LABELS.age);
                }
                continue;
            }
            if (k === 'birthDate' || k === 'privacyAcquisitionDate' || k === 'receiptDate' || k === 'absenceStartDate') {
                const todayStr = getTodayKstDateString(new Date(currentNow));
                const checked = validateAndFormatExcelDateInput(v, {
                    fieldLabel: LEDGER_FIELD_LABELS[k] || k,
                    disallowFutureDate: k === 'birthDate' ? todayStr : '',
                });
                if (checked.error) {
                    return res.status(400).json({
                        success: false,
                        code: 'INVALID_DATE_INPUT',
                        error: checked.error,
                    });
                }
                const nextDateStr = checked.formatted || '';
                if (String(current[k] ?? '') !== nextDateStr) {
                    allowedPatch[k] = nextDateStr;
                    changedFieldLabels.push(LEDGER_FIELD_LABELS[k] || k);
                }
                if (k === 'birthDate') {
                    const recalculated = deriveAgeFromBirthDate(nextDateStr, todayStr);
                    const nextStoredAge = recalculated !== null ? recalculated : 0;
                    if (Number(current.age ?? 0) !== nextStoredAge) {
                        allowedPatch.age = nextStoredAge;
                    }
                }
                continue;
            }
            if (k === 'absenceTargetCount' || k === 'absencePeriodDays' || k === 'absenceCompletedCount') {
                const minVal = k === 'absenceCompletedCount' ? 0 : 1;
                const nextNum = Number(v);
                if (!Number.isFinite(nextNum) || nextNum < minVal || nextNum > 3650) {
                    return res.status(400).json({
                        success: false,
                        code: 'INVALID_ABSENCE_COUNT',
                        error: `${LEDGER_FIELD_LABELS[k] || k} 값이 올바르지 않습니다.`,
                    });
                }
                const truncated = Math.trunc(nextNum);
                if (Number(current[k]) !== truncated) {
                    allowedPatch[k] = truncated;
                    changedFieldLabels.push(LEDGER_FIELD_LABELS[k] || k);
                }
                continue;
            }
            if (k === 'disposalProofMethods') {
                if (!Array.isArray(v)) {
                    return res.status(400).json({
                        success: false,
                        code: 'INVALID_DISPOSAL_PROOF',
                        error: '파기 증빙자료 형식이 올바르지 않습니다.',
                    });
                }
                const normalizedMethods = normalizeSuicideDisposalProofMethods(v);
                const prevMethods = normalizeSuicideDisposalProofMethods(current.disposalProofMethods);
                if (JSON.stringify(prevMethods) !== JSON.stringify(normalizedMethods)) {
                    allowedPatch.disposalProofMethods = normalizedMethods;
                    changedFieldLabels.push(LEDGER_FIELD_LABELS.disposalProofMethods);
                }
                continue;
            }
            const nextStr = String(v ?? '');
            if (String(current[k] ?? '') !== nextStr) {
                allowedPatch[k] = nextStr;
                changedFieldLabels.push(LEDGER_FIELD_LABELS[k] || k);
            }
            if (k === 'processingStatus' && nextStr && nextStr !== '개인정보파기') {
                if (
                    nextStr !== '거부' &&
                    !Object.prototype.hasOwnProperty.call(rawBody, 'disposalReason') &&
                    String(current.disposalReason || '').trim()
                ) {
                    allowedPatch.disposalReason = '';
                }
                if (
                    !Object.prototype.hasOwnProperty.call(rawBody, 'disposalProofMethods') &&
                    Array.isArray(current.disposalProofMethods) &&
                    current.disposalProofMethods.length > 0
                ) {
                    allowedPatch.disposalProofMethods = [];
                }
                if (
                    !Object.prototype.hasOwnProperty.call(rawBody, 'disposalProofOther') &&
                    String(current.disposalProofOther || '').trim()
                ) {
                    allowedPatch.disposalProofOther = '';
                }
            }
        }

        const nowDate = new Date(now());
        const nextVersion = (Number(current.version) || 1) + 1;
        const updated = applyAutomaticSuicideClosedDate(
            current,
            {
                ...current,
                ...allowedPatch,
                uid: current.uid,
                version: nextVersion,
                updatedAt: nowDate.toISOString(),
                lastModifiedBy: 'share-link',
            },
            getTodayKstDateString(nowDate),
        );

        records[index] = updated;
        await persistData('SuicideAttempters', records);

        if (activityLog && changedFieldLabels.length > 0) {
            await activityLog.record('share-link', [
                {
                    user: '팀즈 공유 링크',
                    menu: '자살시도자(공유링크)',
                    action: '수정(링크 접근)',
                    target: updated.sn || updated.uid,
                    details: `링크 접근 수정 — 변경 항목: ${changedFieldLabels.join(', ')}`,
                },
            ]);
        }

        return res.json({
            success: true,
            record: sanitizeRecordForShareResponse(updated, anonymizeDestroyed),
        });
        },
    );

    return router;
}
