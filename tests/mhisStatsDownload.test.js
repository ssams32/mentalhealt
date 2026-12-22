import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import express from 'express';
import ts from 'typescript';
import XLSX from 'xlsx';
import { unzipSync, strFromU8 } from 'fflate';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    createMhisTransferSystem,
    MHIS_AGENT_CONFIG_STORAGE_KEY,
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
} from '../server/mhis/index.js';
import { verifyStateChangingOrigin } from '../server/auth/csrfProtection.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const TEST_AGENT_TOKEN = 'test-stats-agent-token-2026';

let tmpWorkDir = null;
let FileUploadAreaComponent = null;

function createTestHarness() {
    const store = new Map();
    const statsTempDir = fs.mkdtempSync(path.join(tmpWorkDir, 'stats-temp-'));

    const getData = (key, fallback) => {
        if (!store.has(key)) return structuredClone(fallback);
        return structuredClone(store.get(key));
    };

    const persistData = async (key, value) => {
        store.set(key, structuredClone(value));
    };

    const requireAuth = (req, res, next) => {
        if (req.headers['x-test-auth'] !== 'staff' && req.headers['x-test-auth'] !== 'admin') {
            return res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: '인증 필요' });
        }
        req.auth = {
            id: req.headers['x-user-id'] || 'staff-tester',
            role: req.headers['x-test-auth'] === 'admin' ? 'admin' : 'user',
        };
        return next();
    };

    const requireAdmin = (req, res, next) => {
        if (req.headers['x-test-auth'] !== 'admin') {
            return res.status(401).json({ success: false, code: 'ADMIN_REQUIRED', message: '관리자 권한 필요' });
        }
        req.auth = { id: 'admin-tester', role: 'admin' };
        return next();
    };

    const mhis = createMhisTransferSystem({
        getData,
        persistData,
        requireAuth,
        requireAdmin,
        getAgentToken: () => TEST_AGENT_TOKEN,
        statsTempDir,
    });

    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api/mhis', mhis.router);

    return {
        app,
        mhis,
        store,
        getData,
        statsTempDir,
        async listen() {
            const server = http.createServer(app);
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const { port } = server.address();
            return {
                baseUrl: `http://127.0.0.1:${port}/api/mhis`,
                close: () => new Promise((resolve) => server.close(resolve)),
            };
        },
    };
}

before(async () => {
    tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-stats-test-'));
    const tsOutDir = path.join(tmpWorkDir, 'ts-out');
    fs.mkdirSync(path.join(tsOutDir, 'services'), { recursive: true });
    fs.mkdirSync(path.join(tsOutDir, 'components/caseAnalysis'), { recursive: true });

    fs.writeFileSync(
        path.join(tsOutDir, 'package.json'),
        JSON.stringify({ type: 'module' }),
        'utf8',
    );
    fs.symlinkSync(
        path.join(repoRoot, 'node_modules'),
        path.join(tsOutDir, 'node_modules'),
        'dir',
    );
    fs.writeFileSync(
        path.join(tsOutDir, 'services/excelSampleService.mjs'),
        'export function downloadSampleExcelFiles() {}\n',
        'utf8',
    );

    const srcPath = path.join(repoRoot, 'components/caseAnalysis/FileUploadArea.tsx');
    const rawTsx = fs.readFileSync(srcPath, 'utf8');
    const { outputText } = ts.transpileModule(rawTsx, {
        fileName: srcPath,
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
    const outFile = path.join(tsOutDir, 'components/caseAnalysis/FileUploadArea.mjs');
    fs.writeFileSync(outFile, rewritten, 'utf8');

    const mod = await import(pathToFileURL(outFile).href);
    FileUploadAreaComponent = mod.default;
});

after(() => {
    if (tmpWorkDir && fs.existsSync(tmpWorkDir)) {
        fs.rmSync(tmpWorkDir, { recursive: true, force: true });
    }
});

describe('[MHIS 원큐 가져오기] STATS_DOWNLOAD 큐·업로드·부분성공·취소·가짜 에이전트 회귀 검증', () => {
    it('1. 기간 검증: 뒤집힌 기간 및 잘못된 날짜 형식(존재하지 않는 달력일 포함)을 400으로 거부한다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            const reversedRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-12-25',
                    endDate: '2026-12-01',
                }),
            });
            assert.equal(reversedRes.status, 400);
            const reversedBody = await reversedRes.json();
            assert.equal(reversedBody.code, 'INVALID_DATE_RANGE');

            const invalidPayloads = [
                { startDate: '2026/12/01', endDate: '2026/12/20' },
                { startDate: '20261201', endDate: '20261220' },
                { startDate: '2026-02-30', endDate: '2026-03-01' },
                { startDate: '2026-13-01', endDate: '2026-13-10' },
                { startDate: '', endDate: '2026-12-20' },
                { startDate: null, endDate: '2026-12-20' },
            ];

            for (const bad of invalidPayloads) {
                const res = await fetch(`${srv.baseUrl}/queue`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-test-auth': 'staff',
                    },
                    body: JSON.stringify({
                        jobType: STATS_DOWNLOAD_JOB_TYPE,
                        ...bad,
                    }),
                });
                assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(bad)}`);
                const body = await res.json();
                assert.equal(body.code, 'INVALID_DATE_FORMAT');
            }

            const validRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                    'x-user-id': 'staff-kim',
                },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                }),
            });
            assert.equal(validRes.status, 201);
            const validJob = await validRes.json();
            assert.equal(validJob.jobType, 'STATS_DOWNLOAD');
            assert.equal(validJob.status, 'QUEUED');
            assert.equal(validJob.statusLabel, '대기');
            assert.equal(validJob.requestedBy, 'staff-kim');
            assert.deepEqual(
                validJob.files.map((f) => f.slot),
                ['1.개별상담', '2.자원조정', '3.일반상담', '4.등퇴록대장', '5.ISP수립'],
            );
        } finally {
            await srv.close();
        }
    });

    it('2. 슬롯 검증: 고정 5종 외 슬롯(6.팀구별·경로조작·임의 이름)은 업로드와 결과 보고 모두 400으로 거부한다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            assert.deepEqual(STATS_DOWNLOAD_SLOTS, [
                '1.개별상담',
                '2.자원조정',
                '3.일반상담',
                '4.등퇴록대장',
                '5.ISP수립',
            ]);
            assert.equal(STATS_DOWNLOAD_SLOTS.includes('6.팀구별'), false);

            const enqRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-11-01',
                    endDate: '2026-11-30',
                }),
            });
            assert.equal(enqRes.status, 201);

            const popRes = await fetch(`${srv.baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            });
            const { item } = await popRes.json();
            assert.notEqual(item, null);

            const rejectedSlots = ['6.팀구별', '1.개별상담.xlsx', '../1.개별상담', '개별상담', ''];
            for (const badSlot of rejectedSlots) {
                const upRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                    method: 'POST',
                    headers: {
                        'x-mhis-agent-token': TEST_AGENT_TOKEN,
                        'Content-Type': 'application/octet-stream',
                        'x-mhis-queue-id': item.queueId,
                        'x-mhis-report-token': item.reportToken,
                        'x-mhis-slot': encodeURIComponent(badSlot),
                    },
                    body: Buffer.from('dummy-xlsx-bytes'),
                });
                assert.equal(upRes.status, 400, `Slot "${badSlot}" must be rejected with 400`);
                const errBody = await upRes.json();
                assert.equal(errBody.code, 'INVALID_SLOT_NAME');
            }

            const badReportSlotRes = await fetch(`${srv.baseUrl}/agent/report`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    queueId: item.queueId,
                    reportToken: item.reportToken,
                    slotResults: {
                        '6.팀구별': { status: 'NO_DATA' },
                    },
                }),
            });
            assert.equal(badReportSlotRes.status, 400);
            assert.equal((await badReportSlotRes.json()).code, 'INVALID_SLOT_NAME');

            const spoofSuccessRes = await fetch(`${srv.baseUrl}/agent/report`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    queueId: item.queueId,
                    reportToken: item.reportToken,
                    slotResults: {
                        '1.개별상담': { status: 'SUCCESS' },
                    },
                }),
            });
            assert.equal(spoofSuccessRes.status, 400);
            assert.equal((await spoofSuccessRes.json()).code, 'INVALID_SLOT_STATUS');
        } finally {
            await srv.close();
        }
    });

    it('3. 인증 없는 업로드 거부 및 임시 저장소 보관·로그/상태 본문 미노출을 검증한다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        const capturedLogs = [];
        const origInfo = console.info;
        console.info = (...args) => {
            capturedLogs.push(JSON.stringify(args));
        };

        try {
            const enqRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-12-01',
                    endDate: '2026-12-10',
                }),
            });
            const created = await enqRes.json();

            const popRes = await fetch(`${srv.baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            });
            const { item } = await popRes.json();

            const secretMarker = 'FAKE_SECRET_CELL_CONTENT_DO_NOT_LEAK_774411';
            const secretPayloadBuf = Buffer.from(`PK_FAKE_XLSX_${secretMarker}`, 'utf8');
            const expectedSha256 = crypto.createHash('sha256').update(secretPayloadBuf).digest('hex');

            const noAuthRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': item.reportToken,
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                },
                body: secretPayloadBuf,
            });
            assert.equal(noAuthRes.status, 401);

            const wrongAgentTokenRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': 'wrong-agent-token',
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': item.reportToken,
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                },
                body: secretPayloadBuf,
            });
            assert.equal(wrongAgentTokenRes.status, 401);

            const wrongReportTokenRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': 'invalid-one-time-token',
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                },
                body: secretPayloadBuf,
            });
            assert.equal(wrongReportTokenRes.status, 401);

            const okUploadRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': item.reportToken,
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                    'x-mhis-filename': encodeURIComponent('raw_export.xlsx'),
                },
                body: secretPayloadBuf,
            });
            assert.equal(okUploadRes.status, 200);
            const uploadMeta = await okUploadRes.json();
            assert.equal(uploadMeta.fileName, '1.개별상담.xlsx');
            assert.equal(uploadMeta.sizeBytes, secretPayloadBuf.length);
            assert.equal(uploadMeta.sha256, expectedSha256);

            const tempFilePath = path.join(harness.statsTempDir, created.queueId, '1.개별상담.xlsx');
            assert.equal(fs.existsSync(tempFilePath), true);
            assert.equal(Buffer.compare(fs.readFileSync(tempFilePath), secretPayloadBuf), 0);

            const rawQueueJson = JSON.stringify(harness.getData('MhisQueue', []));
            assert.equal(rawQueueJson.includes(secretMarker), false);

            const jobStatusRes = await fetch(`${srv.baseUrl}/queue/${created.queueId}`, {
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(jobStatusRes.status, 200);
            const jobStatusText = await jobStatusRes.text();
            assert.equal(jobStatusText.includes(secretMarker), false);

            const joinedLogs = capturedLogs.join('\n');
            assert.equal(joinedLogs.includes(secretMarker), false);
        } finally {
            console.info = origInfo;
            await srv.close();
        }
    });

    it('4. 부분 성공 허용: 일부 슬롯 실패·데이터 없음이 섞여도 PARTIAL_COMPLETED(부분 완료)로 기록되고 성공 파일은 유지된다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            const enqRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-10-01',
                    endDate: '2026-10-31',
                }),
            });
            const created = await enqRes.json();

            const popRes = await fetch(`${srv.baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            });
            const { item } = await popRes.json();

            const succeededSlots = ['1.개별상담', '2.자원조정', '3.일반상담'];
            for (const slot of succeededSlots) {
                const buf = Buffer.from(`FAKE_EXCEL_DATA_FOR_${slot}`, 'utf8');
                const upRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                    method: 'POST',
                    headers: {
                        'x-mhis-agent-token': TEST_AGENT_TOKEN,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        queueId: item.queueId,
                        reportToken: item.reportToken,
                        slot,
                        fileName: `${slot}.xlsx`,
                        contentBase64: buf.toString('base64'),
                    }),
                });
                assert.equal(upRes.status, 200);
            }

            const reportRes = await fetch(`${srv.baseUrl}/agent/report`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    queueId: item.queueId,
                    reportToken: item.reportToken,
                    slotResults: {
                        '4.등퇴록대장': { status: 'NO_DATA' },
                        '5.ISP수립': {
                            status: 'FAILED',
                            failureReason: 'ISP수립영역 화면 응답 시간 초과',
                        },
                    },
                }),
            });
            assert.equal(reportRes.status, 200);

            const statusRes = await fetch(`${srv.baseUrl}/queue/${created.queueId}`, {
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(statusRes.status, 200);
            const job = await statusRes.json();

            assert.equal(job.status, 'PARTIAL_COMPLETED');
            assert.equal(job.statusLabel, '부분 완료');
            assert.deepEqual(job.summary, {
                totalSlots: 5,
                successCount: 3,
                failedCount: 1,
                noDataCount: 1,
                pendingCount: 0,
            });

            const slot4 = job.files.find((f) => f.slot === '4.등퇴록대장');
            assert.equal(slot4.status, 'NO_DATA');
            assert.equal(slot4.statusLabel, '데이터 없음');

            const slot5 = job.files.find((f) => f.slot === '5.ISP수립');
            assert.equal(slot5.status, 'FAILED');
            assert.equal(slot5.statusLabel, '실패');
            assert.equal(slot5.failureReason, 'ISP수립영역 화면 응답 시간 초과');

            for (const slot of succeededSlots) {
                const dlRes = await fetch(
                    `${srv.baseUrl}/queue/${created.queueId}/files/${encodeURIComponent(slot)}`,
                    { headers: { 'x-test-auth': 'staff' } },
                );
                assert.equal(dlRes.status, 200);
                const downloadedText = Buffer.from(await dlRes.arrayBuffer()).toString('utf8');
                assert.equal(downloadedText, `FAKE_EXCEL_DATA_FOR_${slot}`);
            }

            const missingDlRes = await fetch(
                `${srv.baseUrl}/queue/${created.queueId}/files/${encodeURIComponent('5.ISP수립')}`,
                { headers: { 'x-test-auth': 'staff' } },
            );
            assert.equal(missingDlRes.status, 404);
        } finally {
            await srv.close();
        }
    });

    it('5. 취소 동작: 대기(QUEUED) 및 진행(IN_PROGRESS) 상태에서 취소가 동작하며 이후 업로드·완료 보고가 차단된다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            const enq1 = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-09-01',
                    endDate: '2026-09-30',
                }),
            }).then((r) => r.json());

            const cancel1Res = await fetch(`${srv.baseUrl}/queue/${enq1.queueId}/cancel`, {
                method: 'POST',
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(cancel1Res.status, 200);

            const job1 = await fetch(`${srv.baseUrl}/queue/${enq1.queueId}`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(job1.status, 'CANCELLED');
            assert.equal(job1.statusLabel, '취소');

            const popEmpty = await fetch(`${srv.baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            }).then((r) => r.json());
            assert.equal(popEmpty.item, null);

            const enq2 = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-test-auth': 'staff' },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-09-01',
                    endDate: '2026-09-30',
                }),
            }).then((r) => r.json());

            const { item: popped2 } = await fetch(`${srv.baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            }).then((r) => r.json());
            assert.equal(popped2.queueId, enq2.queueId);

            const inProgressJob = await fetch(`${srv.baseUrl}/queue/${enq2.queueId}`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(inProgressJob.status, 'IN_PROGRESS');
            assert.equal(inProgressJob.statusLabel, '진행');

            const cancel2Res = await fetch(`${srv.baseUrl}/queue/${enq2.queueId}/cancel`, {
                method: 'POST',
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(cancel2Res.status, 200);

            const lateUploadRes = await fetch(`${srv.baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': popped2.queueId,
                    'x-mhis-report-token': popped2.reportToken,
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                },
                body: Buffer.from('late-upload-bytes'),
            });
            assert.equal(lateUploadRes.status, 409);
            assert.equal((await lateUploadRes.json()).code, 'JOB_CANCELLED');

            const lateReportRes = await fetch(`${srv.baseUrl}/agent/report`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    queueId: popped2.queueId,
                    reportToken: popped2.reportToken,
                }),
            });
            assert.equal(lateReportRes.status, 409);
            assert.equal((await lateReportRes.json()).code, 'JOB_CANCELLED');

            const doubleCancelRes = await fetch(`${srv.baseUrl}/queue/${enq2.queueId}/cancel`, {
                method: 'POST',
                headers: { 'x-test-auth': 'staff' },
            });
            assert.equal(doubleCancelRes.status, 409);
        } finally {
            await srv.close();
        }
    });

    it('6. 가짜 수집 프로그램 스크립트(scripts/fake-mhis-stats-agent.mjs) 실프로세스 실행으로 등록→5종 업로드→완료 흐름을 검증한다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            const enqRes = await fetch(`${srv.baseUrl}/queue`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                    'x-user-id': 'case-analyst-1',
                },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                }),
            });
            assert.equal(enqRes.status, 201);
            const enqueued = await enqRes.json();

            const beforeStatus = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(beforeStatus.effectiveAgentState, 'OFFLINE');
            assert.equal(beforeStatus.mhisLoggedIn, false);

            const scriptPath = path.join(repoRoot, 'scripts/fake-mhis-stats-agent.mjs');
            const { stdout } = await execFileAsync(process.execPath, [
                scriptPath,
                '--base-url',
                srv.baseUrl,
                '--token',
                TEST_AGENT_TOKEN,
                '--once',
            ]);

            const cliResult = JSON.parse(stdout.trim());
            assert.equal(cliResult.processed, true);
            assert.equal(cliResult.queueId, enqueued.queueId);
            assert.equal(cliResult.status, 'COMPLETED');
            assert.equal(cliResult.uploadedCount, 5);

            const afterStatus = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(afterStatus.effectiveAgentState, 'CONNECTED');
            assert.equal(afterStatus.mhisLoggedIn, true);

            const finalJob = await fetch(`${srv.baseUrl}/queue/${enqueued.queueId}`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());

            assert.equal(finalJob.status, 'COMPLETED');
            assert.equal(finalJob.statusLabel, '완료');
            assert.equal(finalJob.summary.successCount, 5);
            assert.equal(finalJob.summary.failedCount, 0);

            const expectedSheets = {
                '1.개별상담': '개별상담내역',
                '2.자원조정': '자원조정내역',
                '3.일반상담': '접수상담대장',
                '4.등퇴록대장': '퇴록_리스트',
                '5.ISP수립': '중증정신질환(ISP 수립정보)',
            };

            for (const slot of STATS_DOWNLOAD_SLOTS) {
                const dlRes = await fetch(
                    `${srv.baseUrl}/queue/${enqueued.queueId}/files/${encodeURIComponent(slot)}`,
                    { headers: { 'x-test-auth': 'staff' } },
                );
                assert.equal(dlRes.status, 200);
                const buf = Buffer.from(await dlRes.arrayBuffer());
                const wb = XLSX.read(buf, { type: 'buffer' });
                assert.equal(
                    wb.SheetNames.includes(expectedSheets[slot]),
                    true,
                    `Workbook for ${slot} must contain sheet ${expectedSheets[slot]}`,
                );
            }
        } finally {
            await srv.close();
        }
    });

    it('7. FileUploadArea 화면: 상시 MHIS 로그인 안내, 미로그인 시 가져오기 버튼 비활성화, 로그인 시 활성화 및 기존 수동 업로드·진행·부분 완료 상태를 표시한다', () => {
        const extractImportBtnTag = (html) => {
            const match = html.match(/<button[^>]*data-mhis-import-btn="true"[^>]*>/);
            assert.ok(match, 'MHIS import button must exist in markup');
            return match[0];
        };

        const idleLoggedOutHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
            }),
        );
        assert.match(idleLoggedOutHtml, /파일 선택/);
        assert.match(idleLoggedOutHtml, /샘플 양식 다운로드/);
        assert.match(idleLoggedOutHtml, /MHIS에서 가져오기/);
        assert.match(idleLoggedOutHtml, /data-mhis-start-date="true"/);
        assert.match(idleLoggedOutHtml, /data-mhis-end-date="true"/);
        assert.match(idleLoggedOutHtml, /사무실 PC에서 MHIS에 로그인되어 있어야 합니다/);
        assert.doesNotMatch(idleLoggedOutHtml, /data-mhis-collector-download-btn="true"/);
        assert.doesNotMatch(idleLoggedOutHtml, /수집 프로그램 다운로드/);
        const loggedOutBtnTag = extractImportBtnTag(idleLoggedOutHtml);
        assert.match(loggedOutBtnTag, /\bdisabled(?:="")?/);
        assert.match(loggedOutBtnTag, /data-mhis-logged-in="false"/);

        const adminHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                isAdmin: true,
            }),
        );
        assert.match(adminHtml, /data-mhis-collector-download-btn="true"/);
        assert.match(adminHtml, /수집 프로그램 다운로드/);
        assert.equal(adminHtml.includes(TEST_AGENT_TOKEN), false);

        const idleLoggedInHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                initialMhisLoggedIn: true,
            }),
        );
        assert.match(idleLoggedInHtml, /사무실 PC에서 MHIS에 로그인되어 있어야 합니다/);
        assert.doesNotMatch(idleLoggedInHtml, /data-mhis-hands-off-notice="true"/);
        const loggedInBtnTag = extractImportBtnTag(idleLoggedInHtml);
        assert.doesNotMatch(loggedInBtnTag, /\bdisabled(?:="")?/);
        assert.match(loggedInBtnTag, /data-mhis-logged-in="true"/);

        const explicitLoggedOutStateHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                initialMhisLoggedIn: false,
                initialAgentState: 'LOGGED_OUT',
            }),
        );
        assert.match(explicitLoggedOutStateHtml, /사무실 PC에서 MHIS에 로그인되어 있어야 합니다/);
        assert.match(extractImportBtnTag(explicitLoggedOutStateHtml), /\bdisabled(?:="")?/);

        const queuedHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                initialMhisLoggedIn: true,
                initialStatsJob: {
                    queueId: 'job-queued-1',
                    jobType: 'STATS_DOWNLOAD',
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                    status: 'QUEUED',
                    statusLabel: '대기',
                    requestedBy: 'staff-1',
                    scheduledAt: '2026-12-22T00:00:00.000Z',
                    createdAt: '2026-12-22T00:00:00.000Z',
                    poppedAt: null,
                    completedAt: null,
                    cancelledAt: null,
                    failureReason: null,
                    files: STATS_DOWNLOAD_SLOTS.map((slot) => ({
                        slot,
                        status: 'PENDING',
                        statusLabel: '대기',
                        fileName: null,
                        sizeBytes: null,
                        sha256: null,
                        failureReason: null,
                        updatedAt: null,
                    })),
                    summary: {
                        totalSlots: 5,
                        successCount: 0,
                        failedCount: 0,
                        noDataCount: 0,
                        pendingCount: 5,
                    },
                },
            }),
        );
        assert.match(queuedHtml, /data-mhis-hands-off-notice="true"/);
        assert.match(
            queuedHtml,
            /MHIS 창이 앞으로 올라옵니다\. 끝날 때까지 마우스·키보드를 건드리지 마세요/,
        );

        const inProgressHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                initialMhisLoggedIn: true,
                initialStatsJob: {
                    queueId: 'job-in-progress-1',
                    jobType: 'STATS_DOWNLOAD',
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                    status: 'IN_PROGRESS',
                    statusLabel: '진행',
                    requestedBy: 'staff-1',
                    scheduledAt: '2026-12-22T00:00:00.000Z',
                    createdAt: '2026-12-22T00:00:00.000Z',
                    poppedAt: '2026-12-22T00:00:05.000Z',
                    completedAt: null,
                    cancelledAt: null,
                    failureReason: null,
                    files: STATS_DOWNLOAD_SLOTS.map((slot, idx) => ({
                        slot,
                        status: idx === 0 ? 'SUCCESS' : 'PENDING',
                        statusLabel: idx === 0 ? '성공' : '대기',
                        fileName: idx === 0 ? `${slot}.xlsx` : null,
                        sizeBytes: idx === 0 ? 4096 : null,
                        sha256: idx === 0 ? 'abcd' : null,
                        failureReason: null,
                        updatedAt: null,
                    })),
                    summary: {
                        totalSlots: 5,
                        successCount: 1,
                        failedCount: 0,
                        noDataCount: 0,
                        pendingCount: 4,
                    },
                },
            }),
        );
        assert.match(inProgressHtml, /사무실 PC에서 MHIS에 로그인되어 있어야 합니다/);
        assert.match(
            inProgressHtml,
            /MHIS 창이 앞으로 올라옵니다\. 끝날 때까지 마우스·키보드를 건드리지 마세요/,
        );
        assert.match(extractImportBtnTag(inProgressHtml), /\bdisabled(?:="")?/);
        assert.match(inProgressHtml, /상태: 진행/);
        assert.match(inProgressHtml, /data-mhis-cancel-btn="true"/);
        assert.match(inProgressHtml, /1\.개별상담\.xlsx/);

        const partialHtml = ReactDOMServer.renderToStaticMarkup(
            React.createElement(FileUploadAreaComponent, {
                onFilesUpload: () => {},
                isLoading: false,
                initialMhisLoggedIn: true,
                initialStatsJob: {
                    queueId: 'job-partial-1',
                    jobType: 'STATS_DOWNLOAD',
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                    status: 'PARTIAL_COMPLETED',
                    statusLabel: '부분 완료',
                    requestedBy: 'staff-1',
                    scheduledAt: '2026-12-22T00:00:00.000Z',
                    createdAt: '2026-12-22T00:00:00.000Z',
                    poppedAt: '2026-12-22T00:00:05.000Z',
                    completedAt: '2026-12-22T00:00:20.000Z',
                    cancelledAt: null,
                    failureReason: null,
                    files: [
                        { slot: '1.개별상담', status: 'SUCCESS', statusLabel: '성공', fileName: '1.개별상담.xlsx', sizeBytes: 2048, sha256: 'h1', failureReason: null, updatedAt: null },
                        { slot: '2.자원조정', status: 'SUCCESS', statusLabel: '성공', fileName: '2.자원조정.xlsx', sizeBytes: 2048, sha256: 'h2', failureReason: null, updatedAt: null },
                        { slot: '3.일반상담', status: 'SUCCESS', statusLabel: '성공', fileName: '3.일반상담.xlsx', sizeBytes: 2048, sha256: 'h3', failureReason: null, updatedAt: null },
                        { slot: '4.등퇴록대장', status: 'NO_DATA', statusLabel: '데이터 없음', fileName: null, sizeBytes: null, sha256: null, failureReason: null, updatedAt: null },
                        { slot: '5.ISP수립', status: 'FAILED', statusLabel: '실패', fileName: null, sizeBytes: null, sha256: null, failureReason: '화면 응답 지연', updatedAt: null },
                    ],
                    summary: {
                        totalSlots: 5,
                        successCount: 3,
                        failedCount: 1,
                        noDataCount: 1,
                        pendingCount: 0,
                    },
                },
            }),
        );
        assert.match(partialHtml, /사무실 PC에서 MHIS에 로그인되어 있어야 합니다/);
        assert.match(partialHtml, /상태: 부분 완료/);
        assert.match(partialHtml, /화면 응답 지연/);
        assert.match(partialHtml, /성공한 파일\(3종\)로 분석하기/);
        assert.doesNotMatch(partialHtml, /6\.팀구별/);
    });

    it('8. heartbeat 로그인 상태 보고·조회(mhisLoggedIn) 및 비정상 값 400 거부를 검증한다', async () => {
        const harness = createTestHarness();
        const srv = await harness.listen();
        try {
            const initialStatus = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(initialStatus.effectiveAgentState, 'OFFLINE');
            assert.equal(initialStatus.mhisLoggedIn, false);

            const hbTrueRes = await fetch(`${srv.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbTrueRes.status, 200);
            const hbTrueBody = await hbTrueRes.json();
            assert.equal(hbTrueBody.ok, true);
            assert.equal(hbTrueBody.mhisLoggedIn, true);

            const statusTrue = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(statusTrue.effectiveAgentState, 'CONNECTED');
            assert.equal(statusTrue.mhisLoggedIn, true);

            const hbFalseRes = await fetch(`${srv.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: false }),
            });
            assert.equal(hbFalseRes.status, 200);
            assert.equal((await hbFalseRes.json()).mhisLoggedIn, false);

            const statusFalse = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(statusFalse.effectiveAgentState, 'CONNECTED');
            assert.equal(statusFalse.mhisLoggedIn, false);

            const hbOmittedRes = await fetch(`${srv.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'CONNECTED' }),
            });
            assert.equal(hbOmittedRes.status, 200);
            assert.equal((await hbOmittedRes.json()).mhisLoggedIn, false);

            const hbLoggedOutRes = await fetch(`${srv.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'LOGGED_OUT', mhisLoggedIn: true }),
            });
            assert.equal(hbLoggedOutRes.status, 200);
            assert.equal((await hbLoggedOutRes.json()).mhisLoggedIn, false);

            const statusLoggedOut = await fetch(`${srv.baseUrl}/status`, {
                headers: { 'x-test-auth': 'staff' },
            }).then((r) => r.json());
            assert.equal(statusLoggedOut.effectiveAgentState, 'LOGGED_OUT');
            assert.equal(statusLoggedOut.mhisLoggedIn, false);

            const hbInvalidRes = await fetch(`${srv.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: 'yes' }),
            });
            assert.equal(hbInvalidRes.status, 400);
            assert.equal((await hbInvalidRes.json()).code, 'INVALID_LOGIN_STATUS');
        } finally {
            await srv.close();
        }
    });

    it('9. 운영 환경(NODE_ENV=production) CSRF 미들웨어 결합 시 x-mhis-agent-token 유무에 따른 heartbeat/upload 통과·차단을 검증한다', async () => {
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const store = new Map();
        const statsTempDir = fs.mkdtempSync(path.join(tmpWorkDir, 'stats-csrf-'));
        const getData = (key, fallback) =>
            store.has(key) ? structuredClone(store.get(key)) : structuredClone(fallback);
        const persistData = async (key, value) => {
            store.set(key, structuredClone(value));
        };
        const requireAuth = (req, res, next) => {
            if (req.headers['x-test-auth'] !== 'staff' && req.headers['x-test-auth'] !== 'admin') {
                return res.status(401).json({ success: false, code: 'UNAUTHORIZED' });
            }
            req.auth = {
                id: 'staff-tester',
                role: req.headers['x-test-auth'] === 'admin' ? 'admin' : 'user',
            };
            return next();
        };
        const requireAdmin = (req, res, next) => {
            if (req.headers['x-test-auth'] !== 'admin') {
                return res.status(401).json({ success: false, code: 'ADMIN_REQUIRED' });
            }
            req.auth = { id: 'admin-tester', role: 'admin' };
            return next();
        };

        const mhis = createMhisTransferSystem({
            getData,
            persistData,
            requireAuth,
            requireAdmin,
            getAgentToken: () => TEST_AGENT_TOKEN,
            statsTempDir,
        });

        const app = express();
        app.use('/api', verifyStateChangingOrigin);
        app.use(express.json({ limit: '50mb' }));
        app.use('/api/mhis', mhis.router);

        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const originUrl = `http://127.0.0.1:${server.address().port}`;
        const baseUrl = `${originUrl}/api/mhis`;

        try {
            const blockedHeartbeatNoToken = await fetch(`${baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-auth': 'admin',
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(blockedHeartbeatNoToken.status, 403);
            assert.equal((await blockedHeartbeatNoToken.json()).error?.code, 'ORIGIN_REQUIRED');

            const blockedUploadNoToken = await fetch(`${baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'multipart/form-data; boundary=----TestBoundary',
                    'x-test-auth': 'admin',
                },
                body: Buffer.from('------TestBoundary--\r\n'),
            });
            assert.equal(blockedUploadNoToken.status, 403);
            assert.equal((await blockedUploadNoToken.json()).error?.code, 'ORIGIN_REQUIRED');

            const okHeartbeat = await fetch(`${baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(okHeartbeat.status, 200);
            assert.equal((await okHeartbeat.json()).ok, true);

            const wrongTokenHeartbeat = await fetch(`${baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': 'wrong-token',
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(wrongTokenHeartbeat.status, 401);
            assert.equal((await wrongTokenHeartbeat.json()).code, 'INVALID_AGENT_TOKEN');

            const enqRes = await fetch(`${baseUrl}/queue`, {
                method: 'POST',
                headers: {
                    Origin: originUrl,
                    'Content-Type': 'application/json',
                    'x-test-auth': 'staff',
                },
                body: JSON.stringify({
                    jobType: STATS_DOWNLOAD_JOB_TYPE,
                    startDate: '2026-12-01',
                    endDate: '2026-12-22',
                }),
            });
            assert.equal(enqRes.status, 201);

            const popRes = await fetch(`${baseUrl}/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': TEST_AGENT_TOKEN },
            });
            assert.equal(popRes.status, 200);
            const { item } = await popRes.json();
            assert.ok(item?.queueId && item?.reportToken);

            const octetUploadRes = await fetch(`${baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'application/octet-stream',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': item.reportToken,
                    'x-mhis-slot': encodeURIComponent('1.개별상담'),
                    'x-mhis-filename': encodeURIComponent('1.개별상담.xlsx'),
                },
                body: Buffer.from('PK\x03\x04dummy-xlsx-1'),
            });
            assert.equal(octetUploadRes.status, 200);

            const multipartUploadRes = await fetch(`${baseUrl}/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': TEST_AGENT_TOKEN,
                    'Content-Type': 'multipart/form-data; boundary=----MhisAgentBoundary',
                    'x-mhis-queue-id': item.queueId,
                    'x-mhis-report-token': item.reportToken,
                    'x-mhis-slot': encodeURIComponent('2.자원조정'),
                    'x-mhis-filename': encodeURIComponent('2.자원조정.xlsx'),
                },
                body: Buffer.from('PK\x03\x04dummy-xlsx-2'),
            });
            assert.equal(multipartUploadRes.status, 200);
        } finally {
            process.env.NODE_ENV = prevEnv;
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it('10. 토큰 자동 생성·재시작 유지·환경변수 우선 적용, 관리자 전용 수집기 zip 다운로드(Host 기반 serverBaseUrl·config.json 포함), 비관리자 차단 및 로그·응답 미노출을 검증한다', async () => {
        const store = new Map();
        const statsTempDir = fs.mkdtempSync(path.join(tmpWorkDir, 'stats-pkg-dl-'));
        const getData = (key, fallback) =>
            store.has(key) ? structuredClone(store.get(key)) : structuredClone(fallback);
        const persistData = async (key, value) => {
            store.set(key, structuredClone(value));
        };

        const requireAuth = (req, res, next) => {
            const roleHeader = req.headers['x-test-role'];
            if (!roleHeader) {
                return res.status(401).json({ success: false, code: 'UNAUTHORIZED' });
            }
            req.auth = { id: `user-${roleHeader}`, role: String(roleHeader) };
            return next();
        };
        const requireAdmin = (req, res, next) =>
            requireAuth(req, res, () => {
                if (req.auth?.role !== 'admin') {
                    return res.status(403).json({ success: false, code: 'FORBIDDEN' });
                }
                return next();
            });

        const capturedLogs = [];
        const origLog = console.log;
        const origInfo = console.info;
        const origWarn = console.warn;
        const origError = console.error;
        const capture = (...args) => {
            capturedLogs.push(
                args
                    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
                    .join(' '),
            );
        };
        console.log = capture;
        console.info = capture;
        console.warn = capture;
        console.error = capture;

        const mountServer = async (envObj) => {
            const mhis = createMhisTransferSystem({
                getData,
                persistData,
                requireAuth,
                requireAdmin,
                statsTempDir,
                env: envObj,
            });
            await mhis.tokenProvider.bootstrap();
            const app = express();
            app.use(express.json({ limit: '50mb' }));
            app.use('/api/mhis', mhis.router);
            const server = http.createServer(app);
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const { port } = server.address();
            return {
                mhis,
                port,
                baseUrl: `http://127.0.0.1:${port}/api/mhis`,
                close: () => new Promise((resolve) => server.close(resolve)),
            };
        };

        let srv1 = null;
        let srv2 = null;
        let srv3 = null;
        try {
            srv1 = await mountServer({});

            const storedBefore = store.get(MHIS_AGENT_CONFIG_STORAGE_KEY);
            assert.ok(storedBefore && typeof storedBefore.agentToken === 'string');
            const autoGeneratedToken = storedBefore.agentToken;
            assert.equal(autoGeneratedToken.length >= 32, true);

            const unauthDl = await fetch(`${srv1.baseUrl}/collector/download`);
            assert.equal(unauthDl.status, 401);

            for (const nonAdminRole of ['user', 'staff', 'manager']) {
                const deniedRes = await fetch(`${srv1.baseUrl}/collector/download`, {
                    headers: { 'x-test-role': nonAdminRole },
                });
                assert.equal(
                    deniedRes.status,
                    403,
                    `Role "${nonAdminRole}" must be blocked from downloading collector zip`,
                );
                const deniedText = await deniedRes.text();
                assert.equal(deniedText.includes(autoGeneratedToken), false);
            }

            const agentHeaderAttempt = await fetch(`${srv1.baseUrl}/collector/download`, {
                headers: { 'x-mhis-agent-token': autoGeneratedToken },
            });
            assert.equal(agentHeaderAttempt.status, 401);

            const adminDlRes = await fetch(`${srv1.baseUrl}/collector/download`, {
                headers: { 'x-test-role': 'admin' },
            });
            assert.equal(adminDlRes.status, 200);
            assert.equal(adminDlRes.headers.get('content-type'), 'application/zip');
            assert.match(
                adminDlRes.headers.get('content-disposition') || '',
                /filename="mhis-stats-collector\.zip"/,
            );

            const zipBytes1 = new Uint8Array(await adminDlRes.arrayBuffer());
            const entries1 = unzipSync(zipBytes1);
            const entryNames1 = Object.keys(entries1);
            assert.equal(entryNames1.includes('mhis-stats-collector/config.json'), true);
            assert.equal(entryNames1.includes('mhis-stats-collector/install-collector.bat'), true);
            assert.equal(entryNames1.includes('mhis-stats-collector/install-collector.ps1'), true);
            assert.equal(entryNames1.includes('mhis-stats-collector/MhisStatsCollectorCore.psm1'), true);
            assert.equal(entryNames1.includes('mhis-stats-collector/설치-및-사용-매뉴얼.md'), true);
            assert.equal(entryNames1.length, 12);

            const config1 = JSON.parse(strFromU8(entries1['mhis-stats-collector/config.json']));
            assert.equal(config1.serverBaseUrl, `http://127.0.0.1:${srv1.port}/api/mhis`);
            assert.equal(config1.agentToken, autoGeneratedToken);
            assert.equal(config1.mhisAccountId, '');
            assert.equal(config1.downloadReason, '실적 확인');

            const proxyDlRes = await fetch(`${srv1.baseUrl}/collector/download`, {
                headers: {
                    'x-test-role': 'admin',
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'center-nas.example.org:8889',
                },
            });
            assert.equal(proxyDlRes.status, 200);
            const proxyEntries = unzipSync(new Uint8Array(await proxyDlRes.arrayBuffer()));
            const proxyConfig = JSON.parse(strFromU8(proxyEntries['mhis-stats-collector/config.json']));
            assert.equal(proxyConfig.serverBaseUrl, 'https://center-nas.example.org:8889/api/mhis');
            assert.equal(proxyConfig.agentToken, autoGeneratedToken);

            const spoofQueryRes = await fetch(
                `${srv1.baseUrl}/collector/download?serverBaseUrl=https://evil.invalid`,
                { headers: { 'x-test-role': 'admin' } },
            );
            assert.equal(spoofQueryRes.status, 400);

            const hbWithAutoToken = await fetch(`${srv1.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': config1.agentToken,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbWithAutoToken.status, 200);

            const statusResText = await fetch(`${srv1.baseUrl}/status`, {
                headers: { 'x-test-role': 'admin' },
            }).then((r) => r.text());
            assert.equal(statusResText.includes(autoGeneratedToken), false);

            await srv1.close();
            srv1 = null;

            srv2 = await mountServer({});
            const afterRestartDl = await fetch(`${srv2.baseUrl}/collector/download`, {
                headers: { 'x-test-role': 'admin' },
            });
            assert.equal(afterRestartDl.status, 200);
            const restartEntries = unzipSync(new Uint8Array(await afterRestartDl.arrayBuffer()));
            const restartConfig = JSON.parse(strFromU8(restartEntries['mhis-stats-collector/config.json']));
            assert.equal(restartConfig.agentToken, autoGeneratedToken);
            assert.equal(restartConfig.serverBaseUrl, `http://127.0.0.1:${srv2.port}/api/mhis`);

            const hbAfterRestart = await fetch(`${srv2.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': autoGeneratedToken,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbAfterRestart.status, 200);

            await srv2.close();
            srv2 = null;

            const explicitEnvToken = 'explicit-env-override-mhis-token-20261222';
            srv3 = await mountServer({ MHIS_AGENT_TOKEN: explicitEnvToken });

            const envDlRes = await fetch(`${srv3.baseUrl}/collector/download`, {
                headers: { 'x-test-role': 'admin' },
            });
            assert.equal(envDlRes.status, 200);
            const envEntries = unzipSync(new Uint8Array(await envDlRes.arrayBuffer()));
            const envConfig = JSON.parse(strFromU8(envEntries['mhis-stats-collector/config.json']));
            assert.equal(envConfig.agentToken, explicitEnvToken);
            assert.equal(store.get(MHIS_AGENT_CONFIG_STORAGE_KEY).agentToken, autoGeneratedToken);

            const oldTokenRejected = await fetch(`${srv3.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': autoGeneratedToken,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(oldTokenRejected.status, 401);

            const envTokenAccepted = await fetch(`${srv3.baseUrl}/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-mhis-agent-token': explicitEnvToken,
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(envTokenAccepted.status, 200);

            const allLogsJoined = capturedLogs.join('\n');
            assert.equal(allLogsJoined.includes(autoGeneratedToken), false);
            assert.equal(allLogsJoined.includes(explicitEnvToken), false);
        } finally {
            console.log = origLog;
            console.info = origInfo;
            console.warn = origWarn;
            console.error = origError;
            if (srv1) await srv1.close();
            if (srv2) await srv2.close();
            if (srv3) await srv3.close();
        }
    });

    it('11. 빌드·배포 패키징 경로: Dockerfile 및 배포 스크립트 5종이 agent/mhis-stats-collector 경로를 포함한다', () => {
        const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
        assert.match(
            dockerfile,
            /COPY\s+agent\/mhis-stats-collector\/?\s+\.\/agent\/mhis-stats-collector\/?/,
        );

        const deployScripts = [
            'make_deploy_package.sh',
            'package-nas.ps1',
            'make_deploy_zip.ps1',
            'prepare_nas_release.ps1',
            'create_final_folder.ps1',
        ];
        for (const scriptName of deployScripts) {
            const text = fs.readFileSync(path.join(repoRoot, 'scripts', scriptName), 'utf8');
            assert.match(
                text,
                /mhis-stats-collector/,
                `scripts/${scriptName} must package agent/mhis-stats-collector`,
            );
        }
    });
});
