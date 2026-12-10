import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBudgetYearLoadModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-year-load-ts-'));
    const relPaths = [
        'components/budget/budgetYear.ts',
        'components/budget/budgetImport.ts',
        'components/budget/budgetTransactions.ts',
        'components/budget/budgetYearLoad.ts',
    ];
    try {
        for (const relPath of relPaths) {
            const srcPath = path.join(REPO_ROOT, relPath);
            const raw = fs.readFileSync(srcPath, 'utf8');
            const rewritten = raw.replace(
                /(from\s+['"])(\.[^'"]+)(['"])/g,
                (_, pre, spec, post) => (spec.endsWith('.mjs') ? `${pre}${spec}${post}` : `${pre}${spec}.mjs${post}`),
            );
            const transpiled = ts.transpileModule(rewritten, {
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2022,
                },
                fileName: srcPath,
            }).outputText;
            const outPath = path.join(tmpDir, relPath.replace(/\.ts$/, '.mjs'));
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, transpiled, 'utf8');
        }
        return {
            budgetYear: await import(pathToFileURL(path.join(tmpDir, 'components/budget/budgetYear.mjs')).href),
            budgetImport: await import(pathToFileURL(path.join(tmpDir, 'components/budget/budgetImport.mjs')).href),
            budgetTransactions: await import(pathToFileURL(path.join(tmpDir, 'components/budget/budgetTransactions.mjs')).href),
            budgetYearLoad: await import(pathToFileURL(path.join(tmpDir, 'components/budget/budgetYearLoad.mjs')).href),
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    budgetYear,
    budgetImport,
    budgetTransactions,
    budgetYearLoad,
} = await loadBudgetYearLoadModules();

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close((err) => (err ? reject(err) : resolve(port)));
        });
        srv.on('error', reject);
    });
}

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Server on port ${port} did not become ready within ${timeoutMs}ms`);
}

function makeFakeTx(overrides = {}) {
    return {
        id: 'trans_proposal_20260315-001_1',
        approvalNo: '20260315-001',
        type: '지출품의',
        description: '가짜 복사용지 구입',
        amount: 150000,
        balance: 0,
        resolutionLink: '결의완료',
        projectCode: 'P001',
        projectName: '정신건강증진사업',
        fundingSource: '구비',
        budgetItem: '사무관리비',
        approvalStatus: '완료',
        writer: '가짜담당A',
        date: '2026-03-15',
        year: 2026,
        month: 3,
        quarter: 1,
        vendor: '가짜문구',
        department: '증진',
        sourceDocType: 'proposal',
        ...overrides,
    };
}

describe('연도별 캐시 로더 및 연도 목록 유지', () => {
    it('선택 연도만 먼저 불러오고 연도 목록을 완전하게 유지하며 캐시된 연도는 재호출하지 않는다', async () => {
        const serverStore = {
            2024: [makeFakeTx({ id: 'tx_2024_1', approvalNo: '20240501-001', date: '2024-05-01', year: 2024, amount: 40000 })],
            2025: [makeFakeTx({ id: 'tx_2025_1', approvalNo: '20250601-001', date: '2025-06-01', year: 2025, amount: 60000 })],
            2026: [makeFakeTx({ id: 'tx_2026_1', approvalNo: '20260315-001', date: '2026-03-15', year: 2026, amount: 150000 })],
        };
        const serverCounts = { '2024': 1, '2025': 1, '2026': 1 };
        const plansOnly2026 = {
            '2026_증진_사무관리비': {
                department: '증진',
                budgetItem: '사무관리비',
                budgetAmount: 1000000,
                year: 2026,
                manualEntries: [],
            },
        };

        const fetchCalls = [];
        let uiTransactions = [];
        let uiLoadedYears = new Set();

        const cache = budgetYearLoad.createBudgetYearCache({
            fetchYearTransactions: async (year) => {
                fetchCalls.push(year);
                await new Promise((r) => setTimeout(r, 20));
                return serverStore[year] || [];
            },
            onCacheChange: (nextTx, nextLoaded) => {
                uiTransactions = nextTx;
                uiLoadedYears = nextLoaded;
            },
        });

        const [firstLoadA, firstLoadB] = await Promise.all([
            cache.loadYear(2026),
            cache.loadYear(2026),
        ]);
        assert.equal(firstLoadA.ok, true);
        assert.equal(firstLoadB.ok, true);
        assert.deepEqual(fetchCalls, [2026]);
        assert.deepEqual(uiTransactions.map((t) => t.id), ['tx_2026_1']);

        const unloadedAfterInitial = budgetYearLoad.computeUnloadedTransactionYears(
            Object.keys(serverCounts).map(Number),
            uiLoadedYears,
        );
        const yearOptionsInitial = budgetYear.availableYears(uiTransactions, plansOnly2026, unloadedAfterInitial);
        assert.ok(yearOptionsInitial.includes(2026));
        assert.ok(yearOptionsInitial.includes(2025));
        assert.ok(yearOptionsInitial.includes(2024));
        assert.equal(budgetYearLoad.computeUnloadedTransactionCount(serverCounts, uiLoadedYears), 2);

        const switch2024 = await cache.loadYear(2024);
        assert.equal(switch2024.ok, true);
        assert.equal(switch2024.fromCache, false);
        assert.deepEqual(fetchCalls, [2026, 2024]);
        assert.deepEqual(uiTransactions.map((t) => t.id).sort(), ['tx_2024_1', 'tx_2026_1']);

        const unloadedAfter2024 = budgetYearLoad.computeUnloadedTransactionYears(
            Object.keys(serverCounts).map(Number),
            uiLoadedYears,
        );
        const yearOptionsAfter2024 = budgetYear.availableYears(uiTransactions, plansOnly2026, unloadedAfter2024);
        assert.ok(yearOptionsAfter2024.includes(2026));
        assert.ok(yearOptionsAfter2024.includes(2025));
        assert.ok(yearOptionsAfter2024.includes(2024));

        const backTo2026 = await cache.loadYear(2026);
        assert.equal(backTo2026.ok, true);
        assert.equal(backTo2026.fromCache, true);
        assert.deepEqual(fetchCalls, [2026, 2024]);
        assert.deepEqual(backTo2026.yearTransactions.map((t) => t.id), ['tx_2026_1']);
    });

    it('업로드 저장 전 서버 전체 조회가 실패하면 서버 덮어쓰기를 절대 호출하지 않고 기존 상태를 유지한다', async () => {
        const localOnly2026 = [makeFakeTx({ id: 'tx_2026_old' })];
        const incoming2026 = [makeFakeTx({ id: 'tx_2026_new', amount: 250000 })];
        let saveCalled = false;
        let localApplied = false;

        const res = await budgetYearLoad.uploadTransactionsWithServerMerge({
            localTransactions: localOnly2026,
            incomingTransactions: incoming2026,
            uploadDocType: 'proposal',
            fallbackDocType: 'proposal',
            prevUploadDate: '2026. 12. 09. (업로더: 가짜담당A)',
            nowLabel: '2026. 12. 10.',
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            applyLocal: () => {
                localApplied = true;
            },
            api: {
                fetchAllTransactions: async () => {
                    throw new Error('네트워크 일시 오류');
                },
                saveTransactions: async () => {
                    saveCalled = true;
                },
            },
        });

        assert.equal(res.ok, false);
        assert.equal(saveCalled, false);
        assert.equal(localApplied, false);
        assert.deepEqual(res.transactions, localOnly2026);
    });
});

describe('서버 연도 필터 및 한 연도 캐시 상태 업로드·초기화 시 타 연도 보존 E2E', () => {
    it('?year= 필터, 파라미터 없는 전체 반환, 한 연도만 든 상태에서 업로드·CLEAR 시 다른 연도·다른 문서종류·수기입력 보존을 검증한다', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-budget-yearload-e2e-'));

        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([
            {
                id: 'editor-1',
                username: 'editor1',
                password: 'EditorPassword1!',
                name: '가짜예산담당',
                role: 'user',
                team: '증진팀',
                status: 'active',
                budgetEditor: true,
            },
        ], null, 2));

        const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;

            const loginRes = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'editor1', password: 'EditorPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const seedAllYears = [
                makeFakeTx({
                    id: 'tx_2024_prop',
                    approvalNo: '20240410-001',
                    date: '2024-04-10',
                    year: 2024,
                    amount: 70000,
                    sourceDocType: 'proposal',
                }),
                {
                    ...makeFakeTx({
                        id: 'tx_2025_date_only',
                        approvalNo: '20251105-002',
                        date: '2025-11-05',
                        amount: 95000,
                        sourceDocType: 'resolution',
                        type: '지출결의',
                    }),
                    year: undefined,
                },
                makeFakeTx({
                    id: 'tx_2026_prop_old',
                    approvalNo: '20260315-001',
                    date: '2026-03-15',
                    year: 2026,
                    amount: 150000,
                    sourceDocType: 'proposal',
                }),
                makeFakeTx({
                    id: 'tx_2026_res_keep',
                    approvalNo: '20260320-101',
                    date: '2026-03-20',
                    year: 2026,
                    amount: 150000,
                    type: '지출결의',
                    sourceDocType: 'resolution',
                }),
                makeFakeTx({
                    id: 'manual_2026_keep',
                    approvalNo: 'MANUAL-1',
                    date: '2026-04-01',
                    year: 2026,
                    amount: 33000,
                    type: '수기입력',
                    sourceDocType: undefined,
                }),
            ];

            const seedRes = await fetch(`${origin}/api/budget/transactions`, {
                method: 'POST',
                headers,
                body: JSON.stringify(seedAllYears),
            });
            assert.equal(seedRes.status, 200);

            const allNoQuery = await (await fetch(`${origin}/api/budget/transactions`, { headers })).json();
            assert.equal(allNoQuery.length, 5);

            const only2024 = await (await fetch(`${origin}/api/budget/transactions?year=2024`, { headers })).json();
            assert.deepEqual(only2024.map((t) => t.id), ['tx_2024_prop']);

            const only2025 = await (await fetch(`${origin}/api/budget/transactions?year=2025`, { headers })).json();
            assert.deepEqual(only2025.map((t) => t.id), ['tx_2025_date_only']);

            const only2026 = await (await fetch(`${origin}/api/budget/transactions?year=2026`, { headers })).json();
            assert.deepEqual(only2026.map((t) => t.id).sort(), ['manual_2026_keep', 'tx_2026_prop_old', 'tx_2026_res_keep']);

            const invalidYearRes = await fetch(`${origin}/api/budget/transactions?year=invalid`, { headers });
            assert.equal(invalidYearRes.status, 400);

            const yearSummary = await (await fetch(`${origin}/api/budget/transactions/years`, { headers })).json();
            assert.deepEqual(yearSummary.years, [2026, 2025, 2024]);
            assert.deepEqual(yearSummary.countsByYear, { '2024': 1, '2025': 1, '2026': 3 });

            let clientTransactions = only2026;
            let clientUploadDate = '2026. 12. 09.';
            assert.equal(clientTransactions.length, 3);

            const uploadRows2026 = [
                [...budgetImport.BUDGET_UPLOAD_SAMPLE_HEADERS],
                ['20260801-010', '지출품의', '가짜 신규 2026 품의 1', 180000, 0, '결의완료', 'P001', '정신건강증진사업', '구비', '사무관리비', '완료', '가짜담당A', '증진'],
                ['20260815-011', '지출품의', '가짜 신규 2026 품의 2', 220000, 0, '결의대기', 'P001', '정신건강증진사업', '구비', '프로그램운영비', '완료', '가짜담당B', '증진'],
            ];
            const parsedIncoming = budgetImport.parseBudgetUploadRows(uploadRows2026, 'proposal');
            assert.equal(parsedIncoming.ok, true);

            const uploadResult = await budgetYearLoad.uploadTransactionsWithServerMerge({
                localTransactions: clientTransactions,
                incomingTransactions: parsedIncoming.transactions,
                uploadDocType: 'proposal',
                fallbackDocType: 'proposal',
                prevUploadDate: clientUploadDate,
                nowLabel: '2026. 12. 10.',
                uploaderName: '가짜예산담당',
                customEmojis: {},
                customGroupNames: {},
                applyLocal: (nextTx, nextDate) => {
                    clientTransactions = nextTx;
                    clientUploadDate = nextDate;
                },
                api: {
                    fetchAllTransactions: async () => {
                        const r = await fetch(`${origin}/api/budget/transactions`, { headers });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    saveTransactions: async (txs) => {
                        const r = await fetch(`${origin}/api/budget/transactions`, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(txs),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    saveMetadata: async (meta) => {
                        const r = await fetch(`${origin}/api/budget/metadata`, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(meta),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });

            assert.equal(uploadResult.ok, true);
            assert.deepEqual(uploadResult.replacedYears, [2026]);

            const serverAfterUpload = await (await fetch(`${origin}/api/budget/transactions`, { headers })).json();
            const serverIdsAfterUpload = serverAfterUpload.map((t) => t.id);
            assert.equal(serverAfterUpload.length, 6);
            assert.ok(serverIdsAfterUpload.includes('tx_2024_prop'), '2024년 데이터가 보존되어야 한다');
            assert.ok(serverIdsAfterUpload.includes('tx_2025_date_only'), '2025년 데이터가 보존되어야 한다');
            assert.ok(serverIdsAfterUpload.includes('tx_2026_res_keep'), '2026년 지출결의 데이터가 보존되어야 한다');
            assert.ok(serverIdsAfterUpload.includes('manual_2026_keep'), '2026년 수기입력 데이터가 보존되어야 한다');
            assert.equal(serverIdsAfterUpload.includes('tx_2026_prop_old'), false, '기존 2026년 품의는 새 품의로 교체되어야 한다');

            const partial2026Cache = await (await fetch(`${origin}/api/budget/transactions?year=2026`, { headers })).json();
            assert.equal(partial2026Cache.length, 4);
            let clearClientState = partial2026Cache;

            const clearResult = await budgetTransactions.clearYearTransactionsWorkflow({
                transactions: clearClientState,
                selectedYear: 2026,
                uploadDate: clientUploadDate,
                uploaderName: '가짜예산담당',
                customEmojis: {},
                customGroupNames: {},
                unloadedTransactionCount: 2,
                applyLocal: (nextTx) => {
                    clearClientState = nextTx;
                },
                api: {
                    fetchAllTransactions: async () => {
                        const r = await fetch(`${origin}/api/budget/transactions`, { headers });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    saveTransactions: async (txs) => {
                        const r = await fetch(`${origin}/api/budget/transactions`, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(txs),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });

            assert.equal(clearResult.ok, true);
            assert.equal(clearResult.removedCount, 4);

            const serverAfterClear2026 = await (await fetch(`${origin}/api/budget/transactions`, { headers })).json();
            assert.deepEqual(serverAfterClear2026.map((t) => t.id).sort(), ['tx_2024_prop', 'tx_2025_date_only']);
        } finally {
            child.kill('SIGTERM');
            await new Promise((r) => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    });
});
