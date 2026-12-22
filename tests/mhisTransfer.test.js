import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import express from 'express';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createReferralMutationEngine } from '../server/referralMutationEngine.js';
import {
    MhisQueueService,
    HttpError,
    sanitizeMhisLogMeta,
    createMhisStorageAdapter,
    createMhisTransferSystem,
} from '../server/mhis/index.js';
import {
    calculateCounselingDateTimeRange as srvCalcRange,
    getMhisByteLength as srvByteLen,
    isValidHHMM as srvIsValidHHMM,
} from '../server/mhis/mhisTransferUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

let tmpTsDir = null;
let feUtils;
let feConfig;
let feTransfer;
let feModalModule;
let feWidgetModule;
let feApiModule;

function transpileRepoTsToTemp(relPaths, outDir) {
    for (const rel of relPaths) {
        const absSrc = path.join(repoRoot, rel);
        const raw = fs.readFileSync(absSrc, 'utf8');
        const { outputText } = ts.transpileModule(raw, {
            fileName: absSrc,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React,
            },
        });
        const rewritten = outputText.replace(
            /(from\s+['"])(\.[^'"]+)(['"])/g,
            (_full, p1, spec, p3) => {
                if (spec.endsWith('.js') || spec.endsWith('.mjs')) return `${p1}${spec}${p3}`;
                return `${p1}${spec}.mjs${p3}`;
            },
        );
        const outRel = rel.replace(/\.(tsx|ts)$/, '.mjs');
        const absOut = path.join(outDir, outRel);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, rewritten, 'utf8');
    }
}

before(async () => {
    tmpTsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-ts-test-'));
    fs.writeFileSync(
        path.join(tmpTsDir, 'package.json'),
        JSON.stringify({ type: 'module' }),
        'utf8',
    );
    fs.symlinkSync(
        path.join(repoRoot, 'node_modules'),
        path.join(tmpTsDir, 'node_modules'),
        'dir',
    );

    fs.mkdirSync(path.join(tmpTsDir, 'services'), { recursive: true });
    fs.writeFileSync(
        path.join(tmpTsDir, 'services/apiClient.mjs'),
        'export function notifySessionExpired() {}\n',
        'utf8',
    );

    transpileRepoTsToTemp(
        [
            'types/mhisTransfer.ts',
            'config/mhisDropdownConfig.ts',
            'utils/mhisTransferUtils.ts',
            'utils/handleTransferToReferral.ts',
            'services/mhisTransferApi.ts',
            'components/mhis/MhisTransferModal.tsx',
            'components/mhis/MhisSyncStatusWidget.tsx',
        ],
        tmpTsDir,
    );

    feUtils = await import(pathToFileURL(path.join(tmpTsDir, 'utils/mhisTransferUtils.mjs')).href);
    feConfig = await import(pathToFileURL(path.join(tmpTsDir, 'config/mhisDropdownConfig.mjs')).href);
    feTransfer = await import(
        pathToFileURL(path.join(tmpTsDir, 'utils/handleTransferToReferral.mjs')).href
    );
    feApiModule = await import(
        pathToFileURL(path.join(tmpTsDir, 'services/mhisTransferApi.mjs')).href
    );
    feModalModule = await import(
        pathToFileURL(path.join(tmpTsDir, 'components/mhis/MhisTransferModal.mjs')).href
    );
    feWidgetModule = await import(
        pathToFileURL(path.join(tmpTsDir, 'components/mhis/MhisSyncStatusWidget.mjs')).href
    );
});

after(() => {
    if (tmpTsDir && fs.existsSync(tmpTsDir)) {
        fs.rmSync(tmpTsDir, { recursive: true, force: true });
    }
});

class InMemoryMhisStorage {
    constructor() {
        this.rows = new Map();
        this.queues = new Map();
    }

    seedRow(row) {
        this.rows.set(`${row.ledgerType}:${row.rowId}`, structuredClone(row));
    }

    async runInTransaction(fn) {
        return fn();
    }

    async getRowForUpdate(ledgerType, rowId) {
        return this.rows.get(`${ledgerType}:${rowId}`) ?? null;
    }

    async updateRowMhisFields(ledgerType, rowId, patch) {
        const key = `${ledgerType}:${rowId}`;
        const prev = this.rows.get(key);
        if (!prev) return;
        this.rows.set(key, { ...prev, ...patch, updatedAt: new Date().toISOString() });
    }

    async hasActiveOrCompletedDedupeHash(dedupeHash, excludeRowKey) {
        for (const [key, row] of this.rows.entries()) {
            if (key === excludeRowKey) continue;
            if (
                row.mhisDedupeHash === dedupeHash &&
                row.mhisTransferStatus &&
                row.mhisTransferStatus !== 'CANCELLED'
            ) {
                return true;
            }
        }
        return false;
    }

    async insertQueueRecord(record) {
        this.queues.set(record.queueId, structuredClone(record));
    }

    async getQueueRecordForUpdate(queueId) {
        const rec = this.queues.get(queueId);
        return rec ? structuredClone(rec) : null;
    }

    async updateQueueRecord(queueId, patch) {
        const prev = this.queues.get(queueId);
        if (!prev) return;
        this.queues.set(queueId, { ...prev, ...structuredClone(patch) });
    }

    async findExpiredQueuedRecords(nowIso) {
        const nowMs = new Date(nowIso).getTime();
        return Array.from(this.queues.values()).filter(
            (q) => q.status === 'QUEUED' && new Date(q.expiresAt).getTime() < nowMs,
        );
    }

    async findOldestDueQueuedRecordForUpdate(nowIso) {
        const nowMs = new Date(nowIso).getTime();
        const candidates = Array.from(this.queues.values())
            .filter((q) => q.status === 'QUEUED' && new Date(q.scheduledAt).getTime() <= nowMs)
            .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
        return candidates[0] ?? null;
    }

    async countQueuedRecords() {
        return Array.from(this.queues.values()).filter((q) => q.status === 'QUEUED').length;
    }

    async listIssueRows() {
        return Array.from(this.rows.values()).filter(
            (r) =>
                r.mhisTransferStatus === 'FAILED_BEFORE_SAVE' ||
                r.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK',
        );
    }
}

function createDummyEnqueueRequest(overrides = {}) {
    const dummyAddr = {
        requiresRoadAddressPopupAutomation: true,
        rawAddress: '가상시 가상구 가상대로 1',
        useFallbackMunicipalAddress: true,
        fallbackMunicipalLabel: '관할 시청 기본주소 (더미)',
        resolvedSearchQuery: '가상시 가상구 가상대로 1',
        useDistrictOnlyCheck: false,
    };

    return {
        ledgerType: 'REFERRAL',
        rowId: 'ROW_DUMMY_1',
        counselingTime: '14:30',
        counselingDurationMinutes: 30,
        scheduleMode: 'AFTER_10_MIN',
        dropdowns: {
            urgency: '비응급',
            informantSelfStatus: '본인',
            counselingHistory: '최초상담',
            counselingType: '전화',
            counselingCategory: '',
            problemType: '정신건강,정신질환 상담',
            mentalHealthProblemType: '우울증',
            actionClosureType: '지속상담',
            infoAcquisitionRoute: '지역사회기관',
        },
        informantKind: 'SELF',
        informant: {
            name: '홍길동_테스트',
            gender: 'MALE',
            age: 36,
            homePhone: '',
            mobilePhone: '010-0000-0000',
            address: dummyAddr,
        },
        target: {
            name: '홍길동_테스트',
            gender: 'MALE',
            age: 36,
            homePhone: '',
            mobilePhone: '010-0000-0000',
            nationality: 'DOMESTIC',
            address: dummyAddr,
            useCopyFromInformantCheckbox: true,
        },
        counselingContent: '더미 접수상담 개입 내용입니다.',
        counselingResult: '더미 조치 결과입니다.',
        enableCriScale: false,
        criLevelValue: null,
        enablePreAssessment: false,
        primaryAction: 'CONTINUOUS_COUNSELING',
        secondaryActions: [],
        ...overrides,
    };
}

function createConfiguredDummyPortalConfig() {
    const opt = [{ code: 'DUMMY_CODE_1', label: '더미선택지1' }];
    return {
        ...feConfig.DEFAULT_MHIS_PORTAL_CONFIG,
        dropdownOptions: {
            urgency: opt,
            informantSelfStatus: opt,
            counselingHistory: opt,
            counselingType: opt,
            counselingCategory: opt,
            problemType: opt,
            mentalHealthProblemType: opt,
            actionClosureType: opt,
            infoAcquisitionRoute: opt,
        },
        defaultDropdownCodes: {
            urgency: 'DUMMY_CODE_1',
            informantSelfStatus: 'DUMMY_CODE_1',
            counselingHistory: 'DUMMY_CODE_1',
            counselingType: 'DUMMY_CODE_1',
            counselingCategory: 'DUMMY_CODE_1',
            problemType: 'DUMMY_CODE_1',
            mentalHealthProblemType: 'DUMMY_CODE_1',
            actionClosureType: 'DUMMY_CODE_1',
            infoAcquisitionRoute: 'DUMMY_CODE_1',
        },
        matchingRules: {
            ...feConfig.DEFAULT_MHIS_PORTAL_CONFIG.matchingRules,
            criLevelToUrgencyCode: { c: 'DUMMY_CODE_1' },
            policeInterventionUrgencyCode: 'DUMMY_CODE_1',
            informantKindToSelfStatusCode: { SELF: 'DUMMY_CODE_1' },
            registrationStatusToCounselingHistoryCode: {},
            phoneRequestCounselingTypeCode: 'DUMMY_CODE_1',
            writtenRequestCounselingTypeCode: 'DUMMY_CODE_1',
            websiteReferralCounselingTypeCode: 'DUMMY_CODE_1',
            diagnosisKeywordToMentalProblemCode: [
                {
                    keyword: '우울',
                    problemCode: 'DUMMY_CODE_1',
                    mentalProblemCode: 'DUMMY_CODE_1',
                },
            ],
            ledgerTypeToProblemTypeCode: {},
            referralRouteKeywordToCounselingTypeCode: [
                { keyword: '본인', code: 'DUMMY_CODE_1' },
            ],
            closureStatusToActionClosureCode: {
                미종결: 'DUMMY_CODE_1',
                종결: 'DUMMY_CODE_1',
            },
            referralOrgKeywordToInfoAcquisitionRouteCode: [],
            selfReferralKeywordToInfoAcquisitionRouteCode: [],
            otherAgencyInfoAcquisitionRouteCode: 'DUMMY_CODE_1',
            actionResultKeywordToPrimaryAction: [
                {
                    keyword: '지속',
                    action: 'CONTINUOUS_COUNSELING',
                    closureCode: 'DUMMY_CODE_1',
                },
            ],
        },
    };
}

function createUnconfiguredEmptyPortalConfig() {
    return {
        ...feConfig.DEFAULT_MHIS_PORTAL_CONFIG,
        dropdownOptions: {
            urgency: [],
            informantSelfStatus: [],
            counselingHistory: [],
            counselingType: [],
            counselingCategory: [],
            problemType: [],
            mentalHealthProblemType: [],
            actionClosureType: [],
            infoAcquisitionRoute: [],
        },
        defaultDropdownCodes: {
            urgency: '',
            informantSelfStatus: '',
            counselingHistory: '',
            counselingType: '',
            counselingCategory: '',
            problemType: '',
            mentalHealthProblemType: '',
            actionClosureType: '',
            infoAcquisitionRoute: '',
        },
        matchingRules: {
            diagnosisKeywordToMentalProblemCode: [],
            criLevelToUrgencyCode: {},
            policeInterventionUrgencyCode: '',
            referralOrgKeywordToUrgencyCode: [],
            informantKindToSelfStatusCode: {},
            registrationStatusToCounselingHistoryCode: {},
            referralRouteKeywordToCounselingTypeCode: [],
            phoneRequestCounselingTypeCode: '',
            writtenRequestCounselingTypeCode: '',
            websiteReferralCounselingTypeCode: '',
            teamToCounselingCategoryCode: {},
            ledgerTypeToCounselingCategoryCode: {},
            referralOrgKeywordToCounselingCategoryCode: [],
            teamToProblemTypeCode: {},
            ledgerTypeToProblemTypeCode: {},
            closureStatusToActionClosureCode: {},
            referralOrgKeywordToInfoAcquisitionRouteCode: [],
            selfReferralKeywordToInfoAcquisitionRouteCode: [],
            otherAgencyInfoAcquisitionRouteCode: '',
            actionResultKeywordToPrimaryAction: [],
        },
    };
}

function createDummyReferralRow(overrides = {}) {
    return {
        referralId: 'ROW_DUMMY_1',
        refNo: 'JJ-26-001',
        clientId: 'C_DUMMY_1',
        version: 1,
        name: '홍길동_테스트',
        birthDate: '1990-01-01',
        phone: '010-0000-0000',
        gender: '남성',
        age: 36,
        address: '가상시 가상구 가상대로 1',
        requestDate: '2026-12-15',
        referralPath: '본인',
        requestAgency: '가상기관',
        diagnosisProtectionRequest: false,
        writtenRequest: false,
        phoneRequest: true,
        diagnosisName: '우울증',
        interventionContent: '더미 개입 내용 본문',
        actionResult: '지속상담',
        closureStatus: '미종결',
        policeIntervention: false,
        criLevel: 'c',
        region: '창전동',
        assignee: '더미상담사',
        reply: false,
        team: '증진팀',
        attachments: [],
        notes: [
            {
                id: 'n_latest',
                content: '의뢰관리 최신 메모',
                createdAt: '2026-12-15T10:00:00Z',
                author: '더미상담사',
            },
            {
                id: 'n_older',
                content: '의뢰관리 과거 메모',
                createdAt: '2026-12-14T10:00:00Z',
                author: '더미상담사',
            },
        ],
        ...overrides,
    };
}

describe('[MHIS 옮기기] 핵심 비즈니스 규칙 및 통합 검증', () => {
    it('1. 서버 중복 적재 시 1회만 적재되고 두 번째 요청은 409 Conflict로 거부된다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);

        const first = await service.enqueueFromPopup(createDummyEnqueueRequest());
        assert.equal(first.status, 'QUEUED');

        await assert.rejects(
            () => service.enqueueFromPopup(createDummyEnqueueRequest()),
            (err) => err instanceof HttpError && err.statusCode === 409 && err.code === 'ROW_ALREADY_LOCKED',
        );
        assert.equal(await storage.countQueuedRecords(), 1);
    });

    it('2. 프론트 팝업 [저장] 동기 useRef 잠금으로 연속 더블클릭 시 API가 1회만 호출된다', async () => {
        let enqueueCalls = 0;
        let resolveEnqueue;
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => {
            enqueueCalls += 1;
            return new Promise((resolve) => {
                resolveEnqueue = () =>
                    resolve({
                        ok: true,
                        status: 201,
                        json: async () => ({
                            queueId: 'Q_DBL_1',
                            scheduledAt: '2026-12-15T03:10:00.000Z',
                            status: 'QUEUED',
                        }),
                    });
            });
        };

        try {
            const portalConfig = createConfiguredDummyPortalConfig();
            portalConfig.dropdownOptions.counselingHistory = [{ code: 'H1', label: '신규' }];
            portalConfig.dropdownOptions.counselingCategory = [{ code: 'C1', label: '일반' }];

            const row = createDummyReferralRow({
                counselingTime: '14:30',
                counselingDurationMinutes: 30,
            });

            let capturedSaveOnClick = null;
            const origCreateElement = React.createElement;
            React.createElement = (type, props, ...children) => {
                if (type === 'button' && props && typeof props.onClick === 'function') {
                    const text = JSON.stringify(children);
                    if (text.includes('저장')) {
                        capturedSaveOnClick = props.onClick;
                    }
                }
                return origCreateElement(type, props, ...children);
            };

            try {
                ReactDOMServer.renderToStaticMarkup(
                    origCreateElement(feModalModule.MhisTransferModal, {
                        isOpen: true,
                        ledgerType: 'REFERRAL',
                        row,
                        portalConfig,
                        onClose: () => {},
                        onRowFieldsSync: () => {},
                    }),
                );
            } finally {
                React.createElement = origCreateElement;
            }

            assert.equal(typeof capturedSaveOnClick, 'function');
            const p1 = capturedSaveOnClick();
            const p2 = capturedSaveOnClick();
            assert.equal(enqueueCalls, 1);
            resolveEnqueue();
            await Promise.all([p1, p2]);
            assert.equal(enqueueCalls, 1);
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    it('3. 상담시간 빈칸 시 자동 채움 없이 팝업 [저장]이 비활성화되고 HH:MM 형식 오류를 거부한다', async () => {
        assert.equal(feUtils.isValidHHMM(''), false);
        assert.equal(feUtils.isValidHHMM('9:00'), false);
        assert.equal(feUtils.isValidHHMM('24:00'), false);
        assert.equal(feUtils.isValidHHMM('14:60'), false);
        assert.equal(feUtils.isValidHHMM('14:30'), true);
        assert.equal(srvIsValidHHMM('09:05'), true);
        assert.equal(srvIsValidHHMM('9:05'), false);

        const htmlEmptyTime = ReactDOMServer.renderToStaticMarkup(
            React.createElement(feModalModule.MhisTransferModal, {
                isOpen: true,
                ledgerType: 'REFERRAL',
                row: createDummyReferralRow({
                    counselingTime: undefined,
                    counselingDurationMinutes: 30,
                }),
                portalConfig: createConfiguredDummyPortalConfig(),
                onClose: () => {},
                onRowFieldsSync: () => {},
            }),
        );

        assert.match(htmlEmptyTime, /id="mhis-time"[^>]*value=""/);
        assert.match(htmlEmptyTime, /<button[^>]*disabled=""[^>]*>.*<span>저장<\/span><\/button>/);
        assert.doesNotMatch(htmlEmptyTime, /주민등록번호\s*입력/);

        const htmlInvalidTime = ReactDOMServer.renderToStaticMarkup(
            React.createElement(feModalModule.MhisTransferModal, {
                isOpen: true,
                ledgerType: 'REFERRAL',
                row: createDummyReferralRow({
                    counselingTime: '9:00',
                    counselingDurationMinutes: 30,
                }),
                portalConfig: createConfiguredDummyPortalConfig(),
                onClose: () => {},
                onRowFieldsSync: () => {},
            }),
        );
        assert.match(htmlInvalidTime, /상담시간은 HH:MM 형식/);
        assert.match(htmlInvalidTime, /<button[^>]*disabled=""[^>]*>.*<span>저장<\/span><\/button>/);

        const storage = new InMemoryMhisStorage();
        const service = new MhisQueueService(storage);
        await assert.rejects(
            () => service.enqueueFromPopup(createDummyEnqueueRequest({ counselingTime: '' })),
            (err) => err instanceof HttpError && err.statusCode === 400,
        );
        await assert.rejects(
            () => service.enqueueFromPopup(createDummyEnqueueRequest({ counselingTime: '9:00' })),
            (err) => err instanceof HttpError && err.statusCode === 400,
        );
    });

    it('4 & 5. 대장 간 이전 승계 시 원본 상담일자·잠금·시간·sourceSaUid를 유지하고 재이전을 거부한다', async () => {
        const createdReferrals = [];
        const repo = {
            async existsReferralBySourceSaUid(sourceSaUid) {
                return createdReferrals.some((r) => r.sourceSaUid === sourceSaUid);
            },
            async createReferral(data) {
                const saved = {
                    referralId: `REF_${createdReferrals.length + 1}`,
                    refNo: `JY-26-00${createdReferrals.length + 1}`,
                    clientId: `C_${createdReferrals.length + 1}`,
                    ...data,
                };
                createdReferrals.push(saved);
                return saved;
            },
        };

        const saRow = {
            uid: 'SA_UID_001',
            requestAgency: '가상소방서',
            pic: '더미담당자',
            name: '홍길동_테스트',
            receiptDate: '2026-11-10',
            gender: '남성',
            birthDate: '1990-01-01',
            age: 36,
            phoneNumber: '010-0000-0000',
            address: '가상시 가상구 가상대로 1',
            infoTarget: '자살시도자',
            processingStatus: '서비스동의',
            disposalReason: '',
            interventionStatus: '연계(등록)',
            registrationStatus: '등록',
            region: '창전동',
            assignee: '더미상담사',
            attachments: [],
            counselingTime: '10:15',
            counselingDurationMinutes: 45,
            mhisTransferStatus: 'QUEUED',
            mhisDedupeHash: 'HASH_DUMMY',
            mhisActiveQueueId: 'QUEUE_DUMMY',
            notes: [
                { id: 'm1', content: '과거 메모', createdAt: '2026-11-10T10:00:00Z', author: '상담원' },
                {
                    id: 'm2',
                    content: '최신 자살시도자 상담 메모',
                    createdAt: '2026-11-10T10:15:00Z',
                    author: '상담원',
                },
            ],
        };

        const transferred = await feTransfer.handleTransferToReferral(saRow, repo);
        assert.equal(transferred.requestDate, '2026-11-10');
        assert.equal(transferred.sourceSaUid, 'SA_UID_001');
        assert.equal(transferred.counselingTime, '10:15');
        assert.equal(transferred.counselingDurationMinutes, 45);
        assert.equal(transferred.mhisTransferStatus, 'QUEUED');
        assert.equal(transferred.mhisDedupeHash, 'HASH_DUMMY');
        assert.equal(transferred.mhisActiveQueueId, 'QUEUE_DUMMY');
        assert.equal(transferred.notes[0].content, '최신 자살시도자 상담 메모');

        await assert.rejects(
            () => feTransfer.handleTransferToReferral(saRow, repo),
            (err) => err instanceof feTransfer.DuplicateSaTransferError && err.statusCode === 409,
        );

        assert.throws(
            () =>
                feTransfer.buildTransferredReferralDraft(saRow, {
                    existingReferrals: createdReferrals,
                    combineIntoTransferNote: true,
                }),
            (err) => err instanceof feTransfer.DuplicateSaTransferError,
        );
    });

    it('6 & 7. 실행 예정 시각 전에는 전달되지 않고, 경과 후 원자적 POP 시 중복 폴링에 빈값을 반환한다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const t0 = new Date('2026-12-15T03:00:00.000Z');

        await service.enqueueFromPopup(
            createDummyEnqueueRequest({ scheduleMode: 'AFTER_10_MIN' }),
            t0,
        );

        const beforeDue = await service.popNextDueTransfer(new Date(t0.getTime() + 5 * 60 * 1000));
        assert.equal(beforeDue, null);

        const popped = await service.popNextDueTransfer(new Date(t0.getTime() + 10 * 60 * 1000));
        assert.notEqual(popped, null);
        assert.equal(popped.payload.basicInfoTab.target.name, '홍길동_테스트');

        const secondPoll = await service.popNextDueTransfer(
            new Date(t0.getTime() + 10 * 60 * 1000),
        );
        assert.equal(secondPoll, null);
        assert.equal(storage.queues.get(popped.queueId).payload, null);
    });

    it('8. QUEUED 상태만 취소 가능하며 취소 시 payload가 즉시 삭제되고 전달되지 않는다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const t0 = new Date('2026-12-15T03:00:00.000Z');
        const { queueId } = await service.enqueueFromPopup(createDummyEnqueueRequest(), t0);

        await service.cancelQueuedTransfer(queueId);
        assert.equal(storage.queues.get(queueId).payload, null);
        assert.equal(storage.queues.get(queueId).status, 'CANCELLED');

        const afterCancelPop = await service.popNextDueTransfer(
            new Date(t0.getTime() + 15 * 60 * 1000),
        );
        assert.equal(afterCancelPop, null);
    });

    it('9. FAILED_BEFORE_SAVE 보고 후 담당자 수동 재시도(실행 방식 재선택 포함)가 가능하다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const now = new Date('2026-12-15T03:00:00.000Z');

        await service.enqueueFromPopup(
            createDummyEnqueueRequest({ scheduleMode: 'IMMEDIATE' }),
            now,
        );
        const popped = await service.popNextDueTransfer(now);

        await assert.rejects(
            () =>
                service.reportTransferResult({
                    queueId: popped.queueId,
                    reportToken: 'wrong-token',
                    outcome: 'FAILED_BEFORE_SAVE',
                }),
            (err) => err instanceof HttpError && err.statusCode === 401,
        );

        await service.reportTransferResult({
            queueId: popped.queueId,
            reportToken: popped.reportToken,
            outcome: 'FAILED_BEFORE_SAVE',
            failureReason: 'MHIS 도로명주소 팝업 타임아웃',
        });

        const retried = await service.retryFailedBeforeSave({
            ledgerType: 'REFERRAL',
            rowId: 'ROW_DUMMY_1',
            scheduleMode: 'AFTER_10_MIN',
            now,
        });
        assert.ok(retried.queueId);
        assert.equal(
            retried.scheduledAt,
            new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
        );
    });

    it('10. SAVE_UNCERTAIN_MANUAL_CHECK 상태는 잠기며 담당자 수동 확정/해제로만 풀린다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const now = new Date('2026-12-15T03:00:00.000Z');

        await service.enqueueFromPopup(
            createDummyEnqueueRequest({ scheduleMode: 'IMMEDIATE' }),
            now,
        );
        const popped = await service.popNextDueTransfer(now);

        await service.reportTransferResult({
            queueId: popped.queueId,
            reportToken: popped.reportToken,
            outcome: 'SAVE_UNCERTAIN_MANUAL_CHECK',
            failureReason: '저장 클릭 후 응답 지연',
        });

        await assert.rejects(
            () =>
                service.retryFailedBeforeSave({
                    ledgerType: 'REFERRAL',
                    rowId: 'ROW_DUMMY_1',
                    now,
                }),
            (err) => err instanceof HttpError && err.statusCode === 409,
        );

        await assert.rejects(
            () => service.enqueueFromPopup(createDummyEnqueueRequest(), now),
            (err) => err instanceof HttpError && err.statusCode === 409,
        );

        await service.resolveUncertainRow({
            ledgerType: 'REFERRAL',
            rowId: 'ROW_DUMMY_1',
            decision: 'UNLOCK_UNSAVED',
        });
        const reEnqueued = await service.enqueueFromPopup(createDummyEnqueueRequest(), now);
        assert.equal(reEnqueued.status, 'QUEUED');
    });

    it('11. 대기 24시간 초과 시 만료 처리되고 payload 및 스냅샷 본문이 즉시 삭제된다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const t0 = new Date('2026-12-15T00:00:00.000Z');
        const { queueId } = await service.enqueueFromPopup(createDummyEnqueueRequest(), t0);

        const after24h = new Date(t0.getTime() + 24 * 60 * 60 * 1000 + 1000);
        await service.purgeExpiredItems(after24h);

        assert.equal(storage.queues.get(queueId).status, 'EXPIRED');
        assert.equal(storage.queues.get(queueId).payload, null);
        assert.equal(storage.rows.get('REFERRAL:ROW_DUMMY_1').lastConfirmedRequestSnapshot, null);
        assert.equal(
            storage.rows.get('REFERRAL:ROW_DUMMY_1').mhisTransferStatus,
            'FAILED_BEFORE_SAVE',
        );
    });

    it('12. 에이전트 상태 보고(연결됨/로그인 풀림/로그인 여부) 및 2분 이상 끊김 시 꺼짐(OFFLINE)으로 표시된다', async () => {
        const storage = new InMemoryMhisStorage();
        const service = new MhisQueueService(storage);
        const t0 = new Date('2026-12-15T03:00:00.000Z');

        const initial = await service.getSyncStatusSummary(t0);
        assert.equal(initial.effectiveAgentState, 'OFFLINE');
        assert.equal(initial.mhisLoggedIn, false);

        service.recordAgentHeartbeat('CONNECTED', t0);
        const freshNoLoginField = await service.getSyncStatusSummary(
            new Date(t0.getTime() + 30 * 1000),
        );
        assert.equal(freshNoLoginField.effectiveAgentState, 'CONNECTED');
        assert.equal(freshNoLoginField.mhisLoggedIn, false);

        service.recordAgentHeartbeat('CONNECTED', t0, { mhisLoggedIn: true });
        const freshLoggedIn = await service.getSyncStatusSummary(new Date(t0.getTime() + 60 * 1000));
        assert.equal(freshLoggedIn.effectiveAgentState, 'CONNECTED');
        assert.equal(freshLoggedIn.mhisLoggedIn, true);

        const staleAfterLogin = await service.getSyncStatusSummary(
            new Date(t0.getTime() + 2 * 60 * 1000),
        );
        assert.equal(staleAfterLogin.effectiveAgentState, 'OFFLINE');
        assert.equal(staleAfterLogin.mhisLoggedIn, false);

        service.recordAgentHeartbeat('LOGGED_OUT', new Date(t0.getTime() + 70 * 1000));
        const loggedOut = await service.getSyncStatusSummary(new Date(t0.getTime() + 90 * 1000));
        assert.equal(loggedOut.effectiveAgentState, 'LOGGED_OUT');
        assert.equal(loggedOut.mhisLoggedIn, false);

        const stale = await service.getSyncStatusSummary(
            new Date(t0.getTime() + 70 * 1000 + 2 * 60 * 1000),
        );
        assert.equal(stale.effectiveAgentState, 'OFFLINE');
        assert.equal(stale.mhisLoggedIn, false);
    });

    it('13. MHIS 4000 byte 제한 검증, 자정 이월 일시 계산, 대장별 최신 메모 추출 규칙을 검증한다', async () => {
        const overText = '가'.repeat(1334);
        assert.equal(feUtils.getMhisByteLength(overText, 'UTF-8'), 4002);
        assert.equal(srvByteLen(overText, 'UTF-8'), 4002);

        const range = feUtils.calculateCounselingDateTimeRange('2026-12-15', '23:40', 35);
        assert.deepEqual(range, {
            startDate: '2026-12-15',
            startTime: '23:40',
            endDate: '2026-12-16',
            endTime: '00:15',
            durationMinutes: 35,
        });
        assert.deepEqual(srvCalcRange('2026-12-15', '23:40', 35), range);

        const sampleNotes = [
            { id: '1', content: '맨 앞 메모', createdAt: '2026-12-15T10:00:00Z' },
            { id: '2', content: '맨 뒤 메모', createdAt: '2026-12-15T11:00:00Z' },
        ];
        assert.equal(feUtils.extractLatestMemoContent('REFERRAL', sampleNotes), '맨 앞 메모');
        assert.equal(
            feUtils.extractLatestMemoContent('SUICIDE_ATTEMPTER', sampleNotes),
            '맨 뒤 메모',
        );

        const storage = new InMemoryMhisStorage();
        const service = new MhisQueueService(storage);
        await assert.rejects(
            () =>
                service.enqueueFromPopup(
                    createDummyEnqueueRequest({ counselingContent: overText }),
                ),
            (err) =>
                err instanceof HttpError &&
                err.statusCode === 400 &&
                err.code === 'COUNSELING_CONTENT_BYTE_LIMIT',
        );
    });

    it('14. 차단 복합 해시(대상자+상담일자+지정시간) 동일 시간 중복은 409 차단하고 다른 시간은 허용한다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_A',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        storage.seedRow({
            rowId: 'ROW_B',
            ledgerType: 'SUICIDE_ATTEMPTER',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);

        await service.enqueueFromPopup(
            createDummyEnqueueRequest({ rowId: 'ROW_A', counselingTime: '14:30' }),
        );

        await assert.rejects(
            () =>
                service.enqueueFromPopup(
                    createDummyEnqueueRequest({
                        ledgerType: 'SUICIDE_ATTEMPTER',
                        rowId: 'ROW_B',
                        counselingTime: '14:30',
                    }),
                ),
            (err) =>
                err instanceof HttpError &&
                err.statusCode === 409 &&
                err.code === 'DUPLICATE_DEDUPE_HASH',
        );

        const diffTime = await service.enqueueFromPopup(
            createDummyEnqueueRequest({
                ledgerType: 'SUICIDE_ATTEMPTER',
                rowId: 'ROW_B',
                counselingTime: '16:00',
            }),
        );
        assert.equal(diffTime.status, 'QUEUED');
    });

    it('15. 실패 목록·로그에 상담 본문을 절대 노출하지 않으며 실제 DB 어댑터·HTTP 라우트·대장 간 상태 동기화가 원자적으로 동작한다', async () => {
        const secretCounselingBody = '절대_노출_금지_더미_상담본문_MARKER_999';
        const secretResultBody = '절대_노출_금지_더미_조치결과_MARKER_888';

        const sanitizedLog = sanitizeMhisLogMeta({
            queueId: 'Q1',
            counselingContent: secretCounselingBody,
            counselingResult: secretResultBody,
            payload: { secret: secretCounselingBody },
        });
        assert.equal(JSON.stringify(sanitizedLog).includes(secretCounselingBody), false);
        assert.equal(JSON.stringify(sanitizedLog).includes(secretResultBody), false);

        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-real-adapter-'));
        const memoryCache = {};
        const getData = (name, def = []) => {
            if (memoryCache[name] !== undefined) return memoryCache[name];
            const fp = path.join(tmpDataDir, `${name}.json`);
            if (fs.existsSync(fp)) {
                memoryCache[name] = JSON.parse(fs.readFileSync(fp, 'utf8'));
                return memoryCache[name];
            }
            memoryCache[name] = structuredClone(def);
            return memoryCache[name];
        };
        const persistData = async (name, data) => {
            memoryCache[name] = data;
            fs.writeFileSync(
                path.join(tmpDataDir, `${name}.json`),
                JSON.stringify(data, null, 2),
                'utf8',
            );
            return true;
        };
        const { mutateReferrals } = createReferralMutationEngine({
            getData,
            persistData,
            referralAuditLogger: async () => {},
        });

        await persistData('SuicideAttempters', [
            {
                uid: 'SA_LINK_1',
                name: '홍길동_테스트',
                birthDate: '1990-01-01',
                phoneNumber: '010-0000-0000',
                receiptDate: '2026-12-15',
                notes: [{ id: 'n1', content: '초기 더미 메모', createdAt: '2026-12-15' }],
            },
        ]);
        await persistData('Referrals', [
            createDummyReferralRow({
                referralId: 'REF_LINK_1',
                refNo: 'JY-26-101',
                sourceSaUid: 'SA_LINK_1',
            }),
        ]);

        const requireAuth = (req, res, next) => {
            if (req.headers['x-test-auth'] !== 'staff') {
                return res.status(401).json({ message: 'Unauthorized' });
            }
            req.auth = { id: 'staff1', role: 'user' };
            return next();
        };
        const requireAdmin = (req, res, next) => {
            if (req.headers['x-test-auth'] !== 'admin') {
                return res.status(401).json({ message: 'Admin required' });
            }
            req.auth = { id: 'admin', role: 'admin' };
            return next();
        };

        const mhis = createMhisTransferSystem({
            getData,
            persistData,
            mutateReferrals,
            requireAuth,
            requireAdmin,
            getAgentToken: () => 'test-agent-token-dummy',
        });

        const app = express();
        app.use(express.json());
        app.use('/api/mhis', mhis.router);
        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        const base = `http://127.0.0.1:${port}/api/mhis`;

        try {
            const unauthRes = await fetch(`${base}/status`);
            assert.equal(unauthRes.status, 401);

            const enqRes = await fetch(`${base}/queue`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                },
                body: JSON.stringify(
                    createDummyEnqueueRequest({
                        ledgerType: 'REFERRAL',
                        rowId: 'REF_LINK_1',
                        scheduleMode: 'IMMEDIATE',
                        counselingContent: secretCounselingBody,
                        counselingResult: secretResultBody,
                    }),
                ),
            });
            assert.equal(enqRes.status, 201);

            const dupRes = await fetch(`${base}/queue`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                },
                body: JSON.stringify(
                    createDummyEnqueueRequest({
                        ledgerType: 'SUICIDE_ATTEMPTER',
                        rowId: 'SA_LINK_1',
                        scheduleMode: 'IMMEDIATE',
                    }),
                ),
            });
            assert.equal(dupRes.status, 409);

            const badAgentRes = await fetch(`${base}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': 'wrong-token' },
            });
            assert.equal(badAgentRes.status, 401);

            const [popA, popB] = await Promise.all([
                fetch(`${base}/agent/pop`, {
                    method: 'POST',
                    headers: { 'x-mhis-agent-token': 'test-agent-token-dummy' },
                }).then((r) => r.json()),
                fetch(`${base}/agent/pop`, {
                    method: 'POST',
                    headers: { 'x-mhis-agent-token': 'test-agent-token-dummy' },
                }).then((r) => r.json()),
            ]);
            const nonNullPops = [popA.item, popB.item].filter(Boolean);
            assert.equal(nonNullPops.length, 1);
            const poppedItem = nonNullPops[0];

            const reportRes = await fetch(`${base}/agent/report`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': 'test-agent-token-dummy',
                },
                body: JSON.stringify({
                    queueId: poppedItem.queueId,
                    reportToken: poppedItem.reportToken,
                    outcome: 'FAILED_BEFORE_SAVE',
                    failureReason: '창 포커스 이탈(Kill Switch)',
                }),
            });
            assert.equal(reportRes.status, 200);

            const savedSa = getData('SuicideAttempters', [])[0];
            assert.equal(savedSa.mhisTransferStatus, 'FAILED_BEFORE_SAVE');

            const statusRes = await fetch(`${base}/status`, {
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(statusRes.status, 200);
            const summary = await statusRes.json();
            assert.equal(summary.issues.length, 1);
            const rawSummaryText = JSON.stringify(summary);
            assert.equal(rawSummaryText.includes(secretCounselingBody), false);
            assert.equal(rawSummaryText.includes(secretResultBody), false);

            const widgetHtml = ReactDOMServer.renderToStaticMarkup(
                React.createElement(feWidgetModule.MhisSyncStatusWidget, {
                    pollIntervalMs: 60_000,
                }),
            );
            assert.match(widgetHtml, /MHIS 꺼짐/);
            assert.equal(widgetHtml.includes(secretCounselingBody), false);
        } finally {
            await new Promise((resolve) => server.close(resolve));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });

    it('16. 정해진 시간 실행(AT_TIME) 과거 시각 거부·미래 시각 예약 및 정보제공자(본인 자동 복사 vs 보호자) 규칙을 검증한다', async () => {
        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_AT_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        storage.seedRow({
            rowId: 'ROW_AT_2',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const now = new Date(2026, 11, 15, 14, 0, 0, 0);

        await assert.rejects(
            () =>
                service.enqueueFromPopup(
                    createDummyEnqueueRequest({
                        rowId: 'ROW_AT_1',
                        scheduleMode: 'AT_TIME',
                        scheduledClockTime: '13:30',
                    }),
                    now,
                ),
            (err) =>
                err instanceof HttpError &&
                err.statusCode === 400 &&
                err.code === 'PAST_SCHEDULED_CLOCK_TIME',
        );

        const futureScheduled = await service.enqueueFromPopup(
            createDummyEnqueueRequest({
                rowId: 'ROW_AT_1',
                counselingTime: '11:00',
                scheduleMode: 'AT_TIME',
                scheduledClockTime: '18:30',
                informantKind: 'SELF',
                informant: {
                    name: '잘못된_별도이름',
                    gender: 'FEMALE',
                    age: 99,
                    homePhone: '',
                    mobilePhone: '010-9999-9999',
                    address: createDummyEnqueueRequest().informant.address,
                },
            }),
            now,
        );
        assert.equal(futureScheduled.status, 'QUEUED');

        const earlyPop = await service.popNextDueTransfer(new Date(2026, 11, 15, 18, 0, 0, 0));
        assert.equal(earlyPop, null);

        const duePop = await service.popNextDueTransfer(new Date(2026, 11, 15, 18, 30, 0, 0));
        assert.notEqual(duePop, null);
        assert.equal(duePop.payload.basicInfoTab.informant.name, '홍길동_테스트');
        assert.equal(duePop.payload.basicInfoTab.target.useCopyFromInformantCheckbox, true);

        const guardianQueued = await service.enqueueFromPopup(
            createDummyEnqueueRequest({
                rowId: 'ROW_AT_2',
                counselingTime: '15:00',
                scheduleMode: 'IMMEDIATE',
                informantKind: 'GUARDIAN',
                informant: {
                    name: '보호자_테스트',
                    gender: 'FEMALE',
                    age: 60,
                    homePhone: '',
                    mobilePhone: '010-0000-0001',
                    address: createDummyEnqueueRequest().informant.address,
                },
            }),
            now,
        );
        assert.equal(guardianQueued.status, 'QUEUED');
        const guardianPop = await service.popNextDueTransfer(now);
        assert.equal(guardianPop.payload.basicInfoTab.informant.name, '보호자_테스트');
        assert.equal(guardianPop.payload.basicInfoTab.target.useCopyFromInformantCheckbox, false);
    });

    it('17. 분류 9종 전부 자동 제안(상담이력·상담구분·조치/종결형태·정보취득경로 포함) 및 필수 선택지 미주입 시 저장 잠금을 검증한다', () => {
        const emptyPortalConfig = createUnconfiguredEmptyPortalConfig();
        const unconfiguredRow = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({
                counselingTime: '14:30',
                counselingDurationMinutes: 30,
            }),
        );
        const unconfiguredSuggestions = feConfig.suggestInitialMhisSelections(
            unconfiguredRow,
            emptyPortalConfig,
        );
        for (const key of feUtils.REQUIRED_DROPDOWN_KEYS) {
            assert.equal(unconfiguredSuggestions.suggestedDropdowns[key], '');
        }

        const htmlUnconfigured = ReactDOMServer.renderToStaticMarkup(
            React.createElement(feModalModule.MhisTransferModal, {
                isOpen: true,
                ledgerType: 'REFERRAL',
                row: createDummyReferralRow({
                    counselingTime: '14:30',
                    counselingDurationMinutes: 30,
                }),
                portalConfig: emptyPortalConfig,
                onClose: () => {},
                onRowFieldsSync: () => {},
            }),
        );
        assert.match(htmlUnconfigured, /<button[^>]*disabled=""[^>]*>.*<span>저장<\/span><\/button>/);
        assert.doesNotMatch(htmlUnconfigured, /data-mhis-auto-badge="dropdown:/);

        const configuredPortal = {
            ...emptyPortalConfig,
            dropdownOptions: {
                urgency: [
                    { code: 'URG_NORMAL', label: '일반(더미)' },
                    { code: 'URG_EMERG', label: '응급(더미)' },
                ],
                informantSelfStatus: [
                    { code: 'SELF_YES', label: '본인(더미)' },
                    { code: 'SELF_NO', label: '비본인(더미)' },
                ],
                counselingHistory: [
                    { code: 'HIST_NEW', label: '신규(더미)' },
                    { code: 'HIST_EXISTING', label: '기존(더미)' },
                ],
                counselingType: [
                    { code: 'TYPE_PHONE', label: '전화(더미)' },
                    { code: 'TYPE_WRITTEN', label: '서면(더미)' },
                    { code: 'TYPE_WEB', label: '온라인(더미)' },
                    { code: 'TYPE_VISIT', label: '내소(더미)' },
                ],
                counselingCategory: [
                    { code: 'CAT_REFERRAL', label: '의뢰접수(더미)' },
                    { code: 'CAT_SUICIDE', label: '자살예방(더미)' },
                    { code: 'CAT_POLICE', label: '경찰연계(더미)' },
                ],
                problemType: [
                    { code: 'PROB_MH', label: '정신건강(더미)' },
                    { code: 'PROB_SUICIDE', label: '자살위기(더미)' },
                ],
                mentalHealthProblemType: [
                    { code: 'MH_DEP', label: '우울(더미)' },
                    { code: 'MH_ETC', label: '기타(더미)' },
                ],
                actionClosureType: [
                    { code: 'ACT_OPEN', label: '미종결/진행(더미)' },
                    { code: 'ACT_CLOSED', label: '종결(더미)' },
                    { code: 'ACT_CONT', label: '지속상담(더미)' },
                ],
                infoAcquisitionRoute: [
                    { code: 'ROUTE_COMMUNITY', label: '지역사회(더미)' },
                    { code: 'ROUTE_ETC', label: '기타(더미)' },
                ],
            },
            defaultDropdownCodes: {
                urgency: 'URG_NORMAL',
                informantSelfStatus: 'SELF_YES',
                counselingHistory: 'HIST_NEW',
                counselingType: 'TYPE_VISIT',
                counselingCategory: 'CAT_REFERRAL',
                problemType: 'PROB_MH',
                mentalHealthProblemType: 'MH_ETC',
                actionClosureType: 'ACT_OPEN',
                infoAcquisitionRoute: 'ROUTE_ETC',
            },
            matchingRules: {
                ...emptyPortalConfig.matchingRules,
                criLevelToUrgencyCode: { c: 'URG_NORMAL', a: 'URG_EMERG' },
                informantKindToSelfStatusCode: {
                    SELF: 'SELF_YES',
                    GUARDIAN: 'SELF_NO',
                    OTHER: 'SELF_NO',
                },
                registrationStatusToCounselingHistoryCode: {
                    기등록: 'HIST_EXISTING',
                    기등록자: 'HIST_EXISTING',
                },
                diagnosisKeywordToMentalProblemCode: [
                    { keyword: '우울', problemCode: 'PROB_MH', mentalProblemCode: 'MH_DEP' },
                ],
                closureStatusToActionClosureCode: {
                    종결: 'ACT_CLOSED',
                    미종결: 'ACT_OPEN',
                },
                otherAgencyInfoAcquisitionRouteCode: 'ROUTE_COMMUNITY',
                actionResultKeywordToPrimaryAction: [
                    {
                        keyword: '지속',
                        action: 'CONTINUOUS_COUNSELING',
                        closureCode: 'ACT_CONT',
                    },
                ],
            },
        };

        const openRow = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({
                registrationStatus: '미등록',
                closureStatus: '미종결',
                actionResult: '단순 안내',
                phoneRequest: false,
            }),
        );
        const openSuggestions = feConfig.suggestInitialMhisSelections(openRow, configuredPortal);
        assert.equal(feUtils.areAllRequiredDropdownsSelected(openSuggestions.suggestedDropdowns), true);
        assert.equal(openSuggestions.suggestedDropdowns.counselingHistory, 'HIST_NEW');
        assert.equal(openSuggestions.suggestedDropdowns.counselingCategory, 'CAT_REFERRAL');
        assert.equal(openSuggestions.suggestedDropdowns.actionClosureType, 'ACT_OPEN');

        const closedRow = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({
                registrationStatus: '기등록',
                closureStatus: '종결',
                actionResult: '상담 종료',
            }),
        );
        const closedSuggestions = feConfig.suggestInitialMhisSelections(closedRow, configuredPortal);
        assert.equal(closedSuggestions.suggestedDropdowns.counselingHistory, 'HIST_EXISTING');
        assert.equal(closedSuggestions.suggestedDropdowns.actionClosureType, 'ACT_CLOSED');

        const keywordClosureRow = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({
                closureStatus: '종결',
                actionResult: '지속상담 예정',
            }),
        );
        const keywordSuggestions = feConfig.suggestInitialMhisSelections(
            keywordClosureRow,
            configuredPortal,
        );
        assert.equal(keywordSuggestions.suggestedDropdowns.actionClosureType, 'ACT_CONT');
        assert.equal(keywordSuggestions.suggestedPrimaryAction, 'CONTINUOUS_COUNSELING');
    });

    it('18. 의뢰대장 확장 필드(전화접수·경찰동행·의뢰기관·담당팀·지역)로 제안 정확도를 보강한다', () => {
        const portalConfig = {
            ...feConfig.DEFAULT_MHIS_PORTAL_CONFIG,
            fallbackMunicipalAddresses: [
                {
                    id: 'DUMMY_CITY_HALL',
                    label: '가상시청 (기본)',
                    roadAddress: '가상시 가상구 시청로 1',
                },
                {
                    id: 'DUMMY_SOUTH_OFFICE',
                    label: '가상남부 행정복지센터',
                    roadAddress: '가상시 남부면 행정로 10',
                    regionKeyword: '남부',
                },
            ],
            defaultDropdownCodes: {
                urgency: 'URG_NORMAL',
                informantSelfStatus: 'SELF_YES',
                counselingHistory: 'HIST_NEW',
                counselingType: 'TYPE_VISIT',
                counselingCategory: 'CAT_GENERAL',
                problemType: 'PROB_MH',
                mentalHealthProblemType: 'MH_ETC',
                actionClosureType: 'ACT_OPEN',
                infoAcquisitionRoute: 'ROUTE_ETC',
            },
            matchingRules: {
                ...feConfig.DEFAULT_MHIS_PORTAL_CONFIG.matchingRules,
                criLevelToUrgencyCode: { c: 'URG_NORMAL' },
                policeInterventionUrgencyCode: 'URG_POLICE_EMERG',
                phoneRequestCounselingTypeCode: 'TYPE_PHONE',
                writtenRequestCounselingTypeCode: 'TYPE_WRITTEN',
                websiteReferralCounselingTypeCode: 'TYPE_WEB',
                teamToCounselingCategoryCode: {
                    자살예방센터: 'CAT_SUICIDE',
                },
                referralOrgKeywordToCounselingCategoryCode: [
                    { keyword: '경찰', code: 'CAT_POLICE' },
                ],
                referralOrgKeywordToUrgencyCode: [{ keyword: '응급실', code: 'URG_ER' }],
                teamToProblemTypeCode: {
                    자살예방센터: { problemCode: 'PROB_SUICIDE', mentalProblemCode: 'MH_SUICIDE' },
                },
                ledgerTypeToProblemTypeCode: {},
                closureStatusToActionClosureCode: {
                    종결: 'ACT_CLOSED',
                    미종결: 'ACT_OPEN',
                },
            },
        };

        const policePhoneRow = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({
                phoneRequest: true,
                policeIntervention: true,
                requestAgency: '가상경찰서',
                actionResult: '',
                diagnosisName: '',
                team: '자살예방센터',
                region: '남부면',
            }),
        );
        const policeSuggestions = feConfig.suggestInitialMhisSelections(policePhoneRow, portalConfig);
        assert.equal(policeSuggestions.suggestedDropdowns.urgency, 'URG_POLICE_EMERG');
        assert.equal(policeSuggestions.suggestedDropdowns.counselingType, 'TYPE_PHONE');
        assert.equal(policeSuggestions.suggestedDropdowns.counselingCategory, 'CAT_POLICE');
        assert.equal(policeSuggestions.suggestedDropdowns.problemType, 'PROB_SUICIDE');
        assert.equal(policeSuggestions.suggestedDropdowns.mentalHealthProblemType, 'MH_SUICIDE');
        assert.equal(policeSuggestions.suggestedPrimaryAction, 'POLICE_119_REFERRAL');

        const matchedFallback = feConfig.resolveFallbackMunicipalAddress(
            policePhoneRow.region,
            portalConfig,
        );
        assert.equal(matchedFallback.id, 'DUMMY_SOUTH_OFFICE');

        const saRow = feUtils.normalizeLedgerRowForMhis('SUICIDE_ATTEMPTER', {
            uid: 'SA_DUMMY_18',
            requestAgency: '가상병원 응급실',
            pic: '응급실담당자',
            name: '김더미',
            receiptDate: '2026-12-15',
            gender: '여성',
            birthDate: '1992-05-05',
            age: 34,
            phoneNumber: '010-1111-2222',
            address: '가상시 중구 중앙로 5',
            infoTarget: '자살시도자',
            processingStatus: '거부',
            disposalReason: '서비스거부',
            interventionStatus: '',
            registrationStatus: '종결',
            region: '창전동',
            assignee: '더미상담사',
            attachments: [],
            notes: [],
        });
        const saSuggestions = feConfig.suggestInitialMhisSelections(saRow, portalConfig);
        assert.equal(saSuggestions.suggestedDropdowns.urgency, 'URG_ER');
        assert.equal(saSuggestions.suggestedDropdowns.actionClosureType, 'ACT_CLOSED');
        assert.equal(saSuggestions.suggestedInformantKind, 'OTHER');
    });

    it('19. 자동 제안 표시(자동 배지) 초기화 및 직원 수정 시 배지 소멸 상태 전이를 검증한다', () => {
        const portalConfig = createConfiguredDummyPortalConfig();

        const rawRow = createDummyReferralRow({
            counselingTime: undefined,
            counselingDurationMinutes: undefined,
        });
        const normalized = feUtils.normalizeLedgerRowForMhis('REFERRAL', rawRow);
        const suggestions = feConfig.suggestInitialMhisSelections(normalized, portalConfig);
        const initialContent = feUtils.extractInitialCounselingContent('REFERRAL', normalized);

        const initialSet = feConfig.createInitialAutoFilledFieldSet(
            normalized,
            suggestions,
            portalConfig,
            initialContent,
        );
        for (const key of feUtils.REQUIRED_DROPDOWN_KEYS) {
            assert.equal(initialSet.has(`dropdown:${key}`), true);
        }
        assert.equal(initialSet.has('targetGender'), true);
        assert.equal(initialSet.has('targetAge'), true);
        assert.equal(initialSet.has('targetMobilePhone'), true);
        assert.equal(initialSet.has('targetHomePhone'), false);
        assert.equal(initialSet.has('targetAddress'), true);
        assert.equal(initialSet.has('counselingContent'), true);
        assert.equal(initialSet.has('counselingResult'), true);
        assert.equal(initialSet.has('primaryAction'), true);

        const afterEditOne = feConfig.clearAutoFilledField(initialSet, 'dropdown:counselingHistory');
        assert.equal(afterEditOne.has('dropdown:counselingHistory'), false);
        assert.equal(afterEditOne.has('dropdown:counselingCategory'), true);
        assert.equal(afterEditOne.has('dropdown:infoAcquisitionRoute'), true);
        assert.equal(initialSet.has('dropdown:counselingHistory'), true);

        const afterEditRoute = feConfig.clearAutoFilledField(
            afterEditOne,
            'dropdown:infoAcquisitionRoute',
        );
        assert.equal(afterEditRoute.has('dropdown:infoAcquisitionRoute'), false);

        const afterEditSameAgain = feConfig.clearAutoFilledField(
            afterEditOne,
            'dropdown:counselingHistory',
        );
        assert.equal(afterEditSameAgain.has('dropdown:counselingHistory'), false);
        assert.equal(afterEditSameAgain.size, afterEditOne.size);

        const htmlWithBadges = ReactDOMServer.renderToStaticMarkup(
            React.createElement(feModalModule.MhisTransferModal, {
                isOpen: true,
                ledgerType: 'REFERRAL',
                row: rawRow,
                portalConfig,
                onClose: () => {},
                onRowFieldsSync: () => {},
            }),
        );
        for (const key of feUtils.REQUIRED_DROPDOWN_KEYS) {
            assert.match(htmlWithBadges, new RegExp(`data-mhis-auto-badge="dropdown:${key}"`));
        }
        assert.match(htmlWithBadges, /data-mhis-auto-badge="counselingContent"/);
        assert.match(htmlWithBadges, /data-mhis-auto-badge="primaryAction"/);
        assert.match(htmlWithBadges, /id="mhis-time"[^>]*value=""/);
        assert.match(htmlWithBadges, /id="mhis-duration"[^>]*value=""/);
        assert.doesNotMatch(htmlWithBadges, /data-mhis-auto-badge="counselingTime"/);
    });

    it('20. MHIS 실화면 캡처 선택지(코드=라벨) 주입 무결성 및 실제 선택지 기반 자동 제안 규칙을 검증한다', () => {
        const cfg = feConfig.DEFAULT_MHIS_PORTAL_CONFIG;
        const expectedLabels = {
            urgency: ['비응급', '응급'],
            informantSelfStatus: ['본인', '가족', '지인', '기관종사자', '마을건강주치의', '기타'],
            counselingHistory: ['최초상담', '동일문제 재상담', '타문제 재상담', '기타'],
            counselingType: ['전화', '방문', '내소', '온라인', '이동상담', '문자', '기타'],
            counselingCategory: [],
            problemType: [
                '정신건강,정신질환 상담',
                '자살상담',
                '정신보건기관 문의',
                '정신질환자에 의한 민원(이웃,가정폭력,아동학대 등)',
                '정신보건 서비스문의',
                '정부복지 서비스문의',
                '정신질환자 인권침해, 자해 등 신고',
                '실종아동가족',
                '기타',
                '다문화가정',
                '북한이탈주민',
                '재난관련',
            ],
            mentalHealthProblemType: [
                '조현병',
                '우울증',
                '조울증',
                '물질중독',
                '불안장애',
                '아동기 정신질환,정신건강문제',
                '행위중독',
                '치매',
                '기타질환',
                '구분하기 어려움',
            ],
            actionClosureType: ['지속상담', '일회상담', '종결', '등록'],
            infoAcquisitionRoute: [
                '범정부기관',
                '대중매체',
                '홍보물',
                '행정기관',
                '의료기관',
                '정신보건기관',
                '지역사회기관',
                '기타',
            ],
        };

        for (const [key, labels] of Object.entries(expectedLabels)) {
            assert.deepEqual(
                cfg.dropdownOptions[key],
                labels.map((label) => ({ code: label, label })),
            );
        }

        const suggestReferral = (overrides) =>
            feConfig.suggestInitialMhisSelections(
                feUtils.normalizeLedgerRowForMhis('REFERRAL', createDummyReferralRow(overrides)),
                cfg,
            ).suggestedDropdowns;

        assert.equal(suggestReferral({ criLevel: 'a', policeIntervention: false }).urgency, '응급');
        assert.equal(suggestReferral({ criLevel: 'b', policeIntervention: false }).urgency, '응급');
        assert.equal(suggestReferral({ criLevel: 'c', policeIntervention: true }).urgency, '응급');
        assert.equal(suggestReferral({ criLevel: 'c', policeIntervention: false }).urgency, '비응급');
        assert.equal(suggestReferral({ criLevel: 'e', policeIntervention: false }).urgency, '비응급');

        assert.equal(suggestReferral({ requestorName: '' }).informantSelfStatus, '본인');
        assert.equal(
            suggestReferral({ requestorName: '김가족_더미', requestAgency: '' }).informantSelfStatus,
            '가족',
        );
        assert.equal(
            suggestReferral({ requestorName: '박담당_더미', requestAgency: '가상보건소' })
                .informantSelfStatus,
            '기관종사자',
        );

        assert.equal(suggestReferral({ registrationStatus: '미등록' }).counselingHistory, '최초상담');
        assert.equal(
            suggestReferral({ registrationStatus: '기등록' }).counselingHistory,
            '동일문제 재상담',
        );

        assert.equal(suggestReferral({ phoneRequest: true }).counselingType, '전화');
        assert.equal(
            suggestReferral({ phoneRequest: false, isWebsiteReferral: true }).counselingType,
            '온라인',
        );

        const defaultRef = suggestReferral({
            diagnosisName: '아동기정신질환 및 정신건강문제',
            closureStatus: '미종결',
        });
        assert.equal(defaultRef.problemType, '정신건강,정신질환 상담');
        assert.equal(defaultRef.mentalHealthProblemType, '아동기 정신질환,정신건강문제');
        assert.equal(defaultRef.actionClosureType, '지속상담');
        assert.equal(defaultRef.counselingCategory, '');

        const closedUnknownRef = suggestReferral({
            diagnosisName: '',
            closureStatus: '종결',
            actionResult: '단순 종결',
        });
        assert.equal(closedUnknownRef.mentalHealthProblemType, '구분하기 어려움');
        assert.equal(closedUnknownRef.actionClosureType, '종결');

        const saRow = feUtils.normalizeLedgerRowForMhis('SUICIDE_ATTEMPTER', {
            uid: 'SA_DUMMY_20',
            requestAgency: '가상소방서',
            pic: '소방담당_더미',
            name: '이자살_테스트',
            receiptDate: '2026-12-15',
            gender: '여성',
            birthDate: '1994-03-03',
            age: 32,
            phoneNumber: '010-2222-3333',
            address: '가상시 가상구 가상대로 2',
            infoTarget: '자살시도자',
            processingStatus: '서비스동의',
            disposalReason: '',
            interventionStatus: '연계(등록)',
            registrationStatus: '미등록',
            region: '창전동',
            assignee: '더미상담사',
            attachments: [],
            notes: [{ id: 'n1', content: '더미 자살상담 본문', createdAt: '2026-12-15T09:00:00Z' }],
        });
        const saDropdowns = feConfig.suggestInitialMhisSelections(saRow, cfg).suggestedDropdowns;
        assert.equal(saDropdowns.problemType, '자살상담');
        assert.equal(saDropdowns.counselingHistory, '최초상담');
        assert.equal(saDropdowns.actionClosureType, '지속상담');
        assert.equal(saDropdowns.infoAcquisitionRoute, '범정부기관');
    });

    it('21. 정보취득경로(9번째 필수 칸) 의뢰기관 키워드별 제안·자동 배지 및 누락 시 서버 400 거부를 검증한다', async () => {
        const cfg = feConfig.DEFAULT_MHIS_PORTAL_CONFIG;
        const checkRoute = (requestAgency, referralPath = '의뢰기관') =>
            feConfig.suggestInitialMhisSelections(
                feUtils.normalizeLedgerRowForMhis(
                    'REFERRAL',
                    createDummyReferralRow({ requestAgency, referralPath }),
                ),
                cfg,
            ).suggestedDropdowns.infoAcquisitionRoute;

        assert.equal(checkRoute('가상시 보건소'), '행정기관');
        assert.equal(checkRoute('가상시청 복지과'), '행정기관');
        assert.equal(checkRoute('가상구청'), '행정기관');
        assert.equal(checkRoute('가상동 주민센터'), '행정기관');
        assert.equal(checkRoute('가상읍 행정복지센터'), '행정기관');

        assert.equal(checkRoute('가상종합병원'), '의료기관');
        assert.equal(checkRoute('가상정신건강의학과의원'), '의료기관');

        assert.equal(checkRoute('가상시 정신건강복지센터'), '정신보건기관');
        assert.equal(checkRoute('가상시 자살예방센터'), '정신보건기관');

        assert.equal(checkRoute('가상경찰서'), '범정부기관');
        assert.equal(checkRoute('가상소방서'), '범정부기관');

        assert.equal(checkRoute('가상종합사회복지관'), '지역사회기관');
        assert.equal(checkRoute('가상중학교'), '지역사회기관');

        assert.equal(checkRoute('본인', '본인'), '기타');
        assert.equal(checkRoute('', '본인'), '기타');

        const normalized = feUtils.normalizeLedgerRowForMhis(
            'REFERRAL',
            createDummyReferralRow({ requestAgency: '가상시 보건소' }),
        );
        const suggestions = feConfig.suggestInitialMhisSelections(normalized, cfg);
        const autoSet = feConfig.createInitialAutoFilledFieldSet(
            normalized,
            suggestions,
            cfg,
            '더미 상담 본문',
        );
        assert.equal(autoSet.has('dropdown:infoAcquisitionRoute'), true);
        assert.equal(autoSet.has('dropdown:counselingCategory'), false);

        const afterEdit = feConfig.clearAutoFilledField(autoSet, 'dropdown:infoAcquisitionRoute');
        assert.equal(afterEdit.has('dropdown:infoAcquisitionRoute'), false);

        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const baseReq = createDummyEnqueueRequest();
        await assert.rejects(
            () =>
                service.enqueueFromPopup({
                    ...baseReq,
                    dropdowns: { ...baseReq.dropdowns, infoAcquisitionRoute: '' },
                }),
            (err) =>
                err instanceof HttpError &&
                err.statusCode === 400 &&
                err.code === 'MISSING_REQUIRED_DROPDOWN',
        );
    });

    it('22. 상담구분 미확인 시 팝업 "선택지 확인 필요" 표시 및 저장 잠금 해제·빈값 payload 전달을 검증한다', async () => {
        const rowWithTime = createDummyReferralRow({
            requestAgency: '가상시청',
            counselingTime: '14:30',
            counselingDurationMinutes: 30,
        });

        let capturedSaveOnClick = null;
        let capturedSaveDisabled = null;
        const origCreateElement = React.createElement;
        React.createElement = (type, props, ...children) => {
            if (type === 'button' && props && typeof props.onClick === 'function') {
                const text = JSON.stringify(children);
                if (text.includes('저장')) {
                    capturedSaveOnClick = props.onClick;
                    capturedSaveDisabled = Boolean(props.disabled);
                }
            }
            return origCreateElement(type, props, ...children);
        };

        let html;
        try {
            html = ReactDOMServer.renderToStaticMarkup(
                origCreateElement(feModalModule.MhisTransferModal, {
                    isOpen: true,
                    ledgerType: 'REFERRAL',
                    row: rowWithTime,
                    onClose: () => {},
                    onRowFieldsSync: () => {},
                }),
            );
        } finally {
            React.createElement = origCreateElement;
        }

        assert.match(html, /2\. MHIS 필수 분류 선택 \(9종 \*\)/);
        assert.match(html, /정보취득경로 \(\*\)/);
        assert.match(html, /data-mhis-pending-options="counselingCategory"[^>]*>선택지 확인 필요<\/span>/);
        assert.match(html, /id="mhis-dd-counselingCategory"[^>]*disabled=""/);
        assert.doesNotMatch(html, /설정이? 주입[^<]*저장이 잠깁니다/);
        assert.doesNotMatch(html, /data-mhis-auto-badge="dropdown:counselingCategory"/);
        assert.match(html, /data-mhis-auto-badge="dropdown:infoAcquisitionRoute"/);
        assert.equal(capturedSaveDisabled, false);
        assert.equal(typeof capturedSaveOnClick, 'function');

        const storage = new InMemoryMhisStorage();
        storage.seedRow({
            rowId: 'ROW_DUMMY_1',
            ledgerType: 'REFERRAL',
            name: '홍길동_테스트',
            birthDate: '1990-01-01',
            phone: '010-0000-0000',
            counselingDate: '2026-12-15',
            updatedAt: '2026-12-15T00:00:00.000Z',
        });
        const service = new MhisQueueService(storage);
        const now = new Date('2026-12-15T05:00:00.000Z');

        let interceptedBody = null;
        const origFetch = globalThis.fetch;
        globalThis.fetch = async (_url, init) => {
            interceptedBody = JSON.parse(init.body);
            const result = await service.enqueueFromPopup(
                { ...interceptedBody, scheduleMode: 'IMMEDIATE' },
                now,
            );
            return {
                ok: true,
                status: 201,
                json: async () => result,
            };
        };

        try {
            await capturedSaveOnClick();
        } finally {
            globalThis.fetch = origFetch;
        }

        assert.notEqual(interceptedBody, null);
        assert.equal(interceptedBody.dropdowns.counselingCategory, '');
        assert.equal(interceptedBody.dropdowns.infoAcquisitionRoute, '행정기관');

        const popped = await service.popNextDueTransfer(now);
        assert.notEqual(popped, null);
        assert.equal(popped.payload.counselingInfoTab.counselingCategoryCode, '');
        assert.equal(popped.payload.counselingInfoTab.infoAcquisitionRouteCode, '행정기관');
        assert.equal(popped.payload.basicInfoTab.urgencyCode, '비응급');
        assert.equal(popped.payload.actionInfoTab.actionClosureTypeCode, '지속상담');
    });
});
