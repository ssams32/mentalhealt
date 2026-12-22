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

function transpileTsTreeToTempDir(relPaths) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-manual-clear-ts-'));
    for (const relPath of relPaths) {
        const srcPath = path.join(REPO_ROOT, relPath);
        const raw = fs.readFileSync(srcPath, 'utf8');
        const rewritten = raw.replace(
            /(from\s+['"])(\.[^'"]+)(['"])/g,
            (_, pre, spec, post) => (spec.endsWith('.mjs') ? `${pre}${spec}${post}` : `${pre}${spec}.mjs${post}`)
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
    return tmpDir;
}

const transpiledDir = transpileTsTreeToTempDir([
    'components/budget/budgetYear.ts',
    'components/budget/reconcile.ts',
    'components/budget/budgetTransactions.ts',
]);

const budgetTransactions = await import(
    pathToFileURL(path.join(transpiledDir, 'components/budget/budgetTransactions.mjs')).href
);
const reconcileMod = await import(
    pathToFileURL(path.join(transpiledDir, 'components/budget/reconcile.mjs')).href
);

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(err => (err ? reject(err) : resolve(port)));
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
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`Server on port ${port} did not become ready within ${timeoutMs}ms`);
}

function makeFakeTx(overrides = {}) {
    return {
        id: 'trans_20260315-001_1',
        approvalNo: '20260315-001',
        type: '지출품의',
        description: '가짜 복사용지 구입',
        amount: 150000,
        balance: 0,
        resolutionLink: '',
        projectCode: 'P001',
        projectName: '정신건강증진사업',
        fundingSource: '구비',
        budgetItem: '사무관리비',
        approvalStatus: '승인완료',
        writer: '가짜담당A',
        date: '2026-03-15',
        year: 2026,
        month: 3,
        quarter: 1,
        vendor: '가짜문구',
        department: '증진',
        ...overrides,
    };
}

function makeFakePlan(overrides = {}) {
    return {
        department: '증진',
        budgetItem: '사무관리비',
        categoryGroup: '운영비',
        source: '구비',
        category1: '운영비',
        projectName: '정신건강증진사업',
        category2: '사무관리비',
        budgetAmount: 2000000,
        manualEntries: [],
        order: 0,
        year: 2026,
        version: 1,
        ...overrides,
    };
}

describe('budget CLEAR with manualEntries and single manual entry deletion', () => {
    it('builds CLEAR confirm message with transaction count, manual count, and manual reset notice', () => {
        const msg = budgetTransactions.buildClearYearConfirmMessage(2026, 4, 9, '품의');
        assert.match(msg, /2026년 예산 내역\(품의 4건, 수기 9건\)을 초기화하시겠습니까\?/);
        assert.match(msg, /수기 내역도 함께 초기화됩니다/);
    });

    it('clears selected-year transactions and manualEntries together while keeping plan amounts and other years intact', async () => {
        const tx2025 = makeFakeTx({ id: 'tx_2025_1', approvalNo: '20251110-001', date: '2025-11-10', year: 2025, month: 11, quarter: 4 });
        const tx2026a = makeFakeTx({ id: 'tx_2026_1' });
        const tx2026b = makeFakeTx({ id: 'tx_2026_2', approvalNo: '20260402-002', date: '2026-04-02', month: 4, quarter: 2, amount: 85000 });

        let localTx = [tx2025, tx2026a, tx2026b];
        let localUploadDate = '2026. 12. 8. (업로더: 가짜담당A)';
        let localPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                budgetAmount: 2500000,
                version: 2,
                manualEntries: [
                    { id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '가짜 토너' },
                    { id: 'm2', date: '2026-05-01', writer: '가짜직원2', amount: 90000, description: '가짜 우편' },
                ],
            }),
            '2026_회복_프로그램운영비': makeFakePlan({
                department: '회복',
                budgetItem: '프로그램운영비',
                budgetAmount: 3200000,
                version: 4,
                manualEntries: [
                    { id: 'm3', date: '2026-06-10', writer: '가짜직원3', amount: 200000, description: '가짜 강사료' },
                ],
            }),
            '2026_증진_여비': makeFakePlan({
                budgetItem: '여비',
                budgetAmount: 1000000,
                version: 1,
                manualEntries: [],
            }),
            '2025_증진_사무관리비': makeFakePlan({
                year: 2025,
                budgetAmount: 1800000,
                version: 3,
                manualEntries: [
                    { id: 'm_2025_1', date: '2025-10-05', writer: '가짜직원1', amount: 70000, description: '2025년 가짜 수기' },
                ],
            }),
        };

        const patchedCalls = [];
        let savedTransactions = null;
        let savedMeta = null;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            plans: localPlans,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            applyLocalPlans: (nextPlans) => {
                localPlans = nextPlans;
            },
            api: {
                saveTransactions: async (txs) => {
                    savedTransactions = txs;
                },
                patchPlan: async (key, plan, expectedVersion) => {
                    patchedCalls.push({ key, expectedVersion, manualCount: plan.manualEntries.length, budgetAmount: plan.budgetAmount });
                    return { plan: { ...plan, version: (expectedVersion || 0) + 1 } };
                },
                saveMetadata: async (meta) => {
                    savedMeta = meta;
                },
            },
        });

        assert.equal(result.ok, true);
        assert.equal(result.removedCount, 2);
        assert.equal(result.removedManualCount, 3);
        assert.deepEqual(localTx.map(t => t.id), ['tx_2025_1']);
        assert.deepEqual(savedTransactions.map(t => t.id), ['tx_2025_1']);
        assert.deepEqual(localPlans['2026_증진_사무관리비'].manualEntries, []);
        assert.equal(localPlans['2026_증진_사무관리비'].budgetAmount, 2500000);
        assert.equal(localPlans['2026_증진_사무관리비'].version, 3);
        assert.deepEqual(localPlans['2026_회복_프로그램운영비'].manualEntries, []);
        assert.equal(localPlans['2026_회복_프로그램운영비'].budgetAmount, 3200000);
        assert.equal(localPlans['2026_회복_프로그램운영비'].version, 5);
        assert.equal(localPlans['2025_증진_사무관리비'].manualEntries.length, 1);
        assert.equal(localPlans['2025_증진_사무관리비'].budgetAmount, 1800000);
        assert.equal(patchedCalls.length, 2);
        assert.equal(localUploadDate, '2026. 12. 8. (업로더: 가짜담당A)');
        assert.equal(savedMeta.recordCount, 2);
    });

    it('clears manualEntries and resets metadata when selected year only has manualEntries left and no other years exist', async () => {
        let localTx = [];
        let localUploadDate = '2026. 12. 8. (업로더: 가짜담당A)';
        let localPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                manualEntries: [
                    { id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '남아 있던 수기 1' },
                    { id: 'm2', date: '2026-05-01', writer: '가짜직원2', amount: 90000, description: '남아 있던 수기 2' },
                ],
            }),
        };
        let savedMeta = null;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            plans: localPlans,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            applyLocalPlans: (nextPlans) => {
                localPlans = nextPlans;
            },
            api: {
                saveTransactions: async () => {},
                patchPlan: async (_key, plan, expectedVersion) => ({ plan: { ...plan, version: (expectedVersion || 0) + 1 } }),
                saveMetadata: async (meta) => { savedMeta = meta; },
            },
        });

        assert.equal(result.ok, true);
        assert.equal(result.removedCount, 0);
        assert.equal(result.removedManualCount, 2);
        assert.deepEqual(localPlans['2026_증진_사무관리비'].manualEntries, []);
        assert.equal(localUploadDate, null);
        assert.equal(savedMeta.recordCount, 0);
        assert.equal(savedMeta.uploadDate, '');
        assert.equal(savedMeta.uploader, '');
    });

    it('rolls back both transactions and plans when saveTransactions fails during CLEAR', async () => {
        const initialTx = [makeFakeTx({ id: 'tx_2026_1' })];
        const initialPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                manualEntries: [{ id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '가짜 토너' }],
            }),
        };
        let localTx = initialTx;
        let localPlans = initialPlans;
        let localUploadDate = '2026. 12. 8. (업로더: 가짜담당A)';
        let patchCalled = false;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            plans: localPlans,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            applyLocalPlans: (nextPlans) => {
                localPlans = nextPlans;
            },
            api: {
                saveTransactions: async () => {
                    throw new Error('거래 저장 서버 오류');
                },
                patchPlan: async () => {
                    patchCalled = true;
                },
            },
        });

        assert.equal(result.ok, false);
        assert.equal(patchCalled, false);
        assert.match(result.message, /2026년 내역 초기화에 실패했습니다: 거래 저장 서버 오류/);
        assert.deepEqual(localTx, initialTx);
        assert.equal(localPlans['2026_증진_사무관리비'].manualEntries.length, 1);
        assert.equal(localUploadDate, '2026. 12. 8. (업로더: 가짜담당A)');
    });

    it('rolls back transactions and already-patched plans on server and screen when a plan save fails during CLEAR', async () => {
        const initialTx = [makeFakeTx({ id: 'tx_2026_1' })];
        const initialPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                version: 2,
                manualEntries: [{ id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '가짜 토너' }],
            }),
            '2026_회복_프로그램운영비': makeFakePlan({
                department: '회복',
                budgetItem: '프로그램운영비',
                version: 5,
                manualEntries: [{ id: 'm2', date: '2026-06-10', writer: '가짜직원2', amount: 200000, description: '가짜 강사료' }],
            }),
        };

        let serverTx = [...initialTx];
        const serverPlans = structuredClone(initialPlans);
        let localTx = initialTx;
        let localPlans = initialPlans;
        let localUploadDate = '2026. 12. 8. (업로더: 가짜담당A)';
        let secondPlanAttempts = 0;
        let metadataCalled = false;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            plans: localPlans,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            applyLocalPlans: (nextPlans) => {
                localPlans = nextPlans;
            },
            api: {
                saveTransactions: async (txs) => {
                    serverTx = [...txs];
                },
                patchPlan: async (key, plan, expectedVersion) => {
                    if (key === '2026_회복_프로그램운영비') {
                        secondPlanAttempts += 1;
                        throw new Error('계획 저장 실패');
                    }
                    assert.equal(expectedVersion, serverPlans[key].version);
                    const updated = { ...plan, version: serverPlans[key].version + 1 };
                    serverPlans[key] = updated;
                    return { plan: updated };
                },
                saveMetadata: async () => {
                    metadataCalled = true;
                },
            },
        });

        assert.equal(result.ok, false);
        assert.equal(secondPlanAttempts, 3);
        assert.equal(metadataCalled, false);
        assert.match(result.message, /2026년 내역 초기화에 실패했습니다: 계획 저장 실패/);
        assert.deepEqual(localTx.map(t => t.id), ['tx_2026_1']);
        assert.deepEqual(serverTx.map(t => t.id), ['tx_2026_1']);
        assert.equal(localPlans['2026_증진_사무관리비'].manualEntries.length, 1);
        assert.equal(localPlans['2026_증진_사무관리비'].manualEntries[0].id, 'm1');
        assert.equal(serverPlans['2026_증진_사무관리비'].manualEntries.length, 1);
        assert.equal(localPlans['2026_증진_사무관리비'].version, serverPlans['2026_증진_사무관리비'].version);
        assert.equal(localPlans['2026_회복_프로그램운영비'].manualEntries.length, 1);
        assert.equal(localUploadDate, '2026. 12. 8. (업로더: 가짜담당A)');
    });

    it('retries transient plan patch error and succeeds without rollback when retry passes, while not retrying 409 conflict', async () => {
        let localTx = [];
        let localUploadDate = '2026. 12. 8.';
        let localPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                version: 1,
                manualEntries: [{ id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '가짜 토너' }],
            }),
        };
        let attempts = 0;

        const okRes = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            plans: localPlans,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: (nextTx, nextDate) => { localTx = nextTx; localUploadDate = nextDate; },
            applyLocalPlans: (nextPlans) => { localPlans = nextPlans; },
            api: {
                saveTransactions: async () => {},
                patchPlan: async (_key, plan) => {
                    attempts += 1;
                    if (attempts < 2) throw new Error('일시 오류');
                    return { plan: { ...plan, version: 2 } };
                },
            },
        });

        assert.equal(okRes.ok, true);
        assert.equal(attempts, 2);
        assert.deepEqual(localPlans['2026_증진_사무관리비'].manualEntries, []);

        let conflictAttempts = 0;
        let conflictPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                version: 1,
                manualEntries: [{ id: 'm2', date: '2026-04-01', writer: '가짜직원1', amount: 50000, description: '충돌 테스트' }],
            }),
        };
        const conflictRes = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: [],
            plans: conflictPlans,
            selectedYear: 2026,
            uploadDate: '2026. 12. 8.',
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            retryDelayMs: 0,
            applyLocal: () => {},
            applyLocalPlans: (nextPlans) => { conflictPlans = nextPlans; },
            api: {
                saveTransactions: async () => {},
                patchPlan: async () => {
                    conflictAttempts += 1;
                    const err = new Error('다른 직원이 먼저 수정했습니다.');
                    err.status = 409;
                    throw err;
                },
            },
        });

        assert.equal(conflictRes.ok, false);
        assert.equal(conflictAttempts, 1);
        assert.equal(conflictPlans['2026_증진_사무관리비'].manualEntries.length, 1);
    });

    it('deletes a single manual entry, reduces reconcile spending-only count, and rolls back on failure', async () => {
        let localPlans = {
            '2026_증진_사무관리비': makeFakePlan({
                version: 3,
                manualEntries: [
                    { id: 'm1', date: '2026-03-20', writer: '가짜직원1', amount: 120000, description: '가짜 토너' },
                    { id: 'm2', date: '2026-05-01', writer: '가짜직원2', amount: 90000, description: '가짜 우편' },
                ],
            }),
            '2026_회복_프로그램운영비': makeFakePlan({
                department: '회복',
                budgetItem: '프로그램운영비',
                version: 1,
                manualEntries: [
                    { id: 'm3', date: '2026-06-10', writer: '가짜직원3', amount: 200000, description: '가짜 강사료' },
                ],
            }),
        };

        const beforeReconcile = reconcileMod.reconcileBudget(2026, [], Object.values(localPlans));
        assert.equal(beforeReconcile.unlinkedSpendings.length, 3);

        const failDel = await budgetTransactions.deleteManualEntryWorkflow({
            plans: localPlans,
            transactions: [],
            year: 2026,
            department: '증진',
            budgetItem: '사무관리비',
            entryId: 'm1',
            uploadDate: '2026. 12. 8.',
            applyLocalPlans: (nextPlans) => { localPlans = nextPlans; },
            api: {
                savePlan: async () => {
                    throw new Error('네트워크 끊김');
                },
            },
        });

        assert.equal(failDel.ok, false);
        assert.match(failDel.message, /수기 내역 삭제에 실패했습니다: 네트워크 끊김/);
        assert.equal(localPlans['2026_증진_사무관리비'].manualEntries.length, 2);

        const okDel = await budgetTransactions.deleteManualEntryWorkflow({
            plans: localPlans,
            transactions: [],
            year: 2026,
            department: '증진',
            budgetItem: '사무관리비',
            entryId: 'm1',
            uploadDate: '2026. 12. 8.',
            applyLocalPlans: (nextPlans) => { localPlans = nextPlans; },
            api: {
                savePlan: async ({ nextPlan, prevPlan }) => ({
                    plan: { ...nextPlan, version: (prevPlan.version || 0) + 1 },
                }),
            },
        });

        assert.equal(okDel.ok, true);
        assert.equal(okDel.message, '수기 내역이 삭제되었습니다.');
        assert.deepEqual(
            localPlans['2026_증진_사무관리비'].manualEntries.map(e => e.id),
            ['m2'],
        );
        assert.equal(localPlans['2026_증진_사무관리비'].version, 4);
        assert.equal(localPlans['2026_회복_프로그램운영비'].manualEntries.length, 1);

        const afterReconcile = reconcileMod.reconcileBudget(2026, [], Object.values(localPlans));
        assert.equal(afterReconcile.unlinkedSpendings.length, 2);
        assert.equal(budgetTransactions.countManualEntriesForYear(localPlans, 2026), 2);
    });

    it('persists single manual delete (by regular staff) and full year CLEAR (transactions + manualEntries) on real server.js', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-budget-manual-clear-e2e-'));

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
            {
                id: 'staff-1',
                username: 'staff1',
                password: 'StaffPassword1!',
                name: '가짜일반직원',
                role: 'user',
                team: '증진팀',
                status: 'active',
                budgetEditor: false,
            },
        ], null, 2));

        const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;

            const loginAs = async (username, password) => {
                const res = await fetch(`${origin}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: origin },
                    body: JSON.stringify({ username, password }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };

            const editorCookie = await loginAs('editor1', 'EditorPassword1!');
            const staffCookie = await loginAs('staff1', 'StaffPassword1!');
            const editorHeaders = { 'Content-Type': 'application/json', Origin: origin, Cookie: editorCookie };
            const staffHeaders = { 'Content-Type': 'application/json', Origin: origin, Cookie: staffCookie };

            const seedTx = [
                makeFakeTx({ id: 'tx_2025_1', approvalNo: '20251010-001', date: '2025-10-10', year: 2025, month: 10, quarter: 4, amount: 50000 }),
                makeFakeTx({ id: 'tx_2026_1', approvalNo: '20260315-001', date: '2026-03-15', year: 2026, month: 3, quarter: 1, amount: 150000 }),
            ];
            const seedPlans = {
                '2026_증진_사무관리비': makeFakePlan({
                    budgetAmount: 2000000,
                    year: 2026,
                    manualEntries: [
                        { id: 'm_2026_1', date: '2026-03-20', writer: '가짜일반직원', amount: 120000, description: '가짜 수기 1' },
                        { id: 'm_2026_2', date: '2026-05-10', writer: '가짜일반직원', amount: 90000, description: '가짜 수기 2' },
                    ],
                }),
                '2026_회복_프로그램운영비': makeFakePlan({
                    department: '회복',
                    budgetItem: '프로그램운영비',
                    budgetAmount: 3000000,
                    year: 2026,
                    manualEntries: [
                        { id: 'm_2026_3', date: '2026-06-01', writer: '가짜예산담당', amount: 200000, description: '가짜 수기 3' },
                    ],
                }),
                '2025_증진_사무관리비': makeFakePlan({
                    budgetAmount: 1500000,
                    year: 2025,
                    manualEntries: [
                        { id: 'm_2025_1', date: '2025-11-05', writer: '가짜일반직원', amount: 70000, description: '2025년 가짜 수기' },
                    ],
                }),
            };

            assert.equal((await fetch(`${origin}/api/budget/transactions`, { method: 'POST', headers: editorHeaders, body: JSON.stringify(seedTx) })).status, 200);
            assert.equal((await fetch(`${origin}/api/budget/plans`, { method: 'POST', headers: editorHeaders, body: JSON.stringify(seedPlans) })).status, 200);

            let localTx = seedTx;
            let localPlans = await (await fetch(`${origin}/api/budget/plans`, { headers: editorHeaders })).json();
            let localUploadDate = '2026. 12. 8. (업로더: 가짜예산담당)';

            const staffManualDel = await budgetTransactions.deleteManualEntryWorkflow({
                plans: localPlans,
                transactions: localTx,
                year: 2026,
                department: '증진',
                budgetItem: '사무관리비',
                entryId: 'm_2026_1',
                uploadDate: localUploadDate,
                applyLocalPlans: (nextPlans) => { localPlans = nextPlans; },
                api: {
                    savePlan: async ({ planKey, nextPlan, prevPlan }) => {
                        const r = await fetch(`${origin}/api/budget/plans/${encodeURIComponent(planKey)}`, {
                            method: 'PATCH',
                            headers: staffHeaders,
                            body: JSON.stringify({ ...nextPlan, version: prevPlan.version }),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });
            assert.equal(staffManualDel.ok, true);

            const afterSingleDelPlans = await (await fetch(`${origin}/api/budget/plans`, { headers: editorHeaders })).json();
            assert.deepEqual(afterSingleDelPlans['2026_증진_사무관리비'].manualEntries.map(e => e.id), ['m_2026_2']);

            const clear2026 = await budgetTransactions.clearYearTransactionsWorkflow({
                transactions: localTx,
                plans: localPlans,
                selectedYear: 2026,
                uploadDate: localUploadDate,
                uploaderName: '가짜예산담당',
                customEmojis: {},
                customGroupNames: {},
                retryDelayMs: 0,
                applyLocal: (nextTx, nextDate) => { localTx = nextTx; localUploadDate = nextDate; },
                applyLocalPlans: (nextPlans) => { localPlans = nextPlans; },
                api: {
                    saveTransactions: async (txs) => {
                        const r = await fetch(`${origin}/api/budget/transactions`, {
                            method: 'POST',
                            headers: editorHeaders,
                            body: JSON.stringify(txs),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    patchPlan: async (key, plan, expectedVersion) => {
                        const r = await fetch(`${origin}/api/budget/plans/${encodeURIComponent(key)}`, {
                            method: 'PATCH',
                            headers: editorHeaders,
                            body: JSON.stringify({ ...plan, version: expectedVersion }),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    saveMetadata: async (meta) => {
                        const r = await fetch(`${origin}/api/budget/metadata`, {
                            method: 'POST',
                            headers: editorHeaders,
                            body: JSON.stringify(meta),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });
            assert.equal(clear2026.ok, true);
            assert.equal(clear2026.removedCount, 1);
            assert.equal(clear2026.removedManualCount, 2);

            const reloadedTx = await (await fetch(`${origin}/api/budget/transactions`, { headers: editorHeaders })).json();
            const reloadedPlans = await (await fetch(`${origin}/api/budget/plans`, { headers: editorHeaders })).json();
            const reloadedMeta = await (await fetch(`${origin}/api/budget/metadata`, { headers: editorHeaders })).json();

            assert.deepEqual(reloadedTx.map(t => t.id), ['tx_2025_1']);
            assert.deepEqual(reloadedPlans['2026_증진_사무관리비'].manualEntries, []);
            assert.equal(reloadedPlans['2026_증진_사무관리비'].budgetAmount, 2000000);
            assert.deepEqual(reloadedPlans['2026_회복_프로그램운영비'].manualEntries, []);
            assert.equal(reloadedPlans['2026_회복_프로그램운영비'].budgetAmount, 3000000);
            assert.equal(reloadedPlans['2025_증진_사무관리비'].manualEntries.length, 1);
            assert.equal(reloadedPlans['2025_증진_사무관리비'].budgetAmount, 1500000);
            assert.equal(reloadedMeta.recordCount, 2);
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
