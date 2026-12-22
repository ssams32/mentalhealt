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
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-clear-ts-'));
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
    'components/budget/budgetImport.ts',
    'components/budget/budgetTransactions.ts',
]);

const budgetImport = await import(pathToFileURL(path.join(transpiledDir, 'components/budget/budgetImport.mjs')).href);
const budgetTransactions = await import(pathToFileURL(path.join(transpiledDir, 'components/budget/budgetTransactions.mjs')).href);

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
        type: '지출결의',
        description: '가짜 복사용지 구입',
        amount: 150000,
        balance: 0,
        resolutionLink: '결의완료',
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
        department: '증진팀',
        ...overrides,
    };
}

describe('budgetTransactions CLEAR, single-row delete, edit, and rollback workflows', () => {
    it('clears only the selected year, preserves other years, and keeps uploadDate when other years remain', async () => {
        const tx2025 = makeFakeTx({ id: 'trans_20251110-001_1', approvalNo: '20251110-001', date: '2025-11-10', year: 2025, month: 11, quarter: 4 });
        const tx2026a = makeFakeTx({ id: 'trans_20260315-001_1' });
        const tx2026b = makeFakeTx({ id: 'trans_20260402-002_2', approvalNo: '20260402-002', date: '2026-04-02', month: 4, quarter: 2, amount: 85000 });

        let localTx = [tx2025, tx2026a, tx2026b];
        let localUploadDate = '2026. 12. 7. (업로더: 가짜담당A)';
        let savedOnServer = null;
        let savedMeta = null;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            api: {
                saveTransactions: async (txs) => { savedOnServer = txs; },
                saveMetadata: async (meta) => { savedMeta = meta; },
            },
        });

        assert.equal(result.ok, true);
        assert.equal(result.removedCount, 2);
        assert.equal(result.message, '2026년 내역이 초기화되었습니다.');
        assert.deepEqual(localTx.map(t => t.id), ['trans_20251110-001_1']);
        assert.deepEqual(savedOnServer.map(t => t.id), ['trans_20251110-001_1']);
        assert.equal(localUploadDate, '2026. 12. 7. (업로더: 가짜담당A)');
        assert.equal(savedMeta.recordCount, 1);
    });

    it('warns in the success notice when CLEAR metadata save keeps failing, instead of hiding it', async () => {
        const tx2026 = makeFakeTx();
        let localTx = [tx2026];
        let localUploadDate = '2026. 12. 7. (업로더: 가짜담당A)';
        let metadataAttempts = 0;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            api: {
                saveTransactions: async () => {},
                saveMetadata: async () => {
                    metadataAttempts += 1;
                    throw new Error('메타데이터 저장 실패');
                },
            },
        });

        assert.equal(result.ok, true);
        assert.deepEqual(localTx, []);
        assert.equal(metadataAttempts, 2);
        assert.match(result.message, /초기화되었지만 마지막 업데이트 정보 저장에 실패했습니다/);
    });

    it('retries metadata save once and shows no warning when the retry succeeds', async () => {
        const tx2026 = makeFakeTx();
        let localTx = [tx2026];
        let localUploadDate = '2026. 12. 7. (업로더: 가짜담당A)';
        let metadataAttempts = 0;

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            api: {
                saveTransactions: async () => {},
                saveMetadata: async () => {
                    metadataAttempts += 1;
                    if (metadataAttempts === 1) throw new Error('첫 시도 실패');
                },
            },
        });

        assert.equal(result.ok, true);
        assert.equal(result.message, '2026년 내역이 초기화되었습니다.');
        assert.equal(metadataAttempts, 2);
    });

    it('rolls back screen transactions and uploadDate and returns failure notice when CLEAR server save fails', async () => {
        const tx2026 = makeFakeTx();
        const initialList = [tx2026];
        const initialDate = '2026. 12. 7. (업로더: 가짜담당A)';

        let localTx = initialList;
        let localUploadDate = initialDate;
        const snapshots = [];

        const result = await budgetTransactions.clearYearTransactionsWorkflow({
            transactions: localTx,
            selectedYear: 2026,
            uploadDate: localUploadDate,
            uploaderName: '가짜담당A',
            customEmojis: {},
            customGroupNames: {},
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
                snapshots.push({ count: nextTx.length, uploadDate: nextDate });
            },
            api: {
                saveTransactions: async () => {
                    throw new Error('서버에서 처리하지 못했습니다.');
                },
                saveMetadata: async () => {
                    throw new Error('should not be called');
                },
            },
        });

        assert.equal(result.ok, false);
        assert.match(result.message, /2026년 내역 초기화에 실패했습니다/);
        assert.doesNotMatch(result.message, /초기화되었습니다/);
        assert.deepEqual(localTx, initialList);
        assert.equal(localUploadDate, initialDate);
        assert.deepEqual(snapshots, [
            { count: 0, uploadDate: null },
            { count: 1, uploadDate: initialDate },
        ]);
    });

    it('rolls back single-row delete and single-row edit when server persistence fails', async () => {
        const txA = makeFakeTx({ id: 'tx-a', amount: 150000 });
        const txB = makeFakeTx({ id: 'tx-b', amount: 85000 });
        let localTx = [txA, txB];
        let localUploadDate = '2026. 12. 7. (업로더: 가짜담당A)';

        const delFail = await budgetTransactions.deleteTransactionWorkflow({
            transactions: localTx,
            targetId: 'tx-a',
            uploadDate: localUploadDate,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            api: {
                deleteTransaction: async () => {
                    throw new Error('권한이 없습니다.');
                },
            },
        });

        assert.equal(delFail.ok, false);
        assert.match(delFail.message, /내역 삭제에 실패했습니다: 권한이 없습니다/);
        assert.equal(localTx.length, 2);
        assert.equal(localTx[0].id, 'tx-a');

        const editFail = await budgetTransactions.updateTransactionWorkflow({
            transactions: localTx,
            targetId: 'tx-a',
            draft: {
                date: '2026-08-20',
                writer: '수정실패자',
                department: '자살예방팀',
                budgetItem: '프로그램운영비',
                description: '수정 시도',
                vendor: '가짜업체',
                amount: 999000,
            },
            uploadDate: localUploadDate,
            applyLocal: (nextTx, nextDate) => {
                localTx = nextTx;
                localUploadDate = nextDate;
            },
            api: {
                updateTransaction: async () => {
                    throw new Error('서버 연결 실패');
                },
            },
        });

        assert.equal(editFail.ok, false);
        assert.match(editFail.message, /내역 수정에 실패했습니다: 서버 연결 실패/);
        assert.equal(localTx[0].amount, 150000);
        assert.equal(localTx[0].quarter, 1);
        assert.equal(localTx[0].description, '가짜 복사용지 구입');
    });

    it('parses hyphenated/dotted approval dates and sanitizes slash IDs on import', () => {
        assert.equal(budgetImport.parseApprovalDate('2025-11-20-009'), '2025-11-20');
        assert.equal(budgetImport.parseApprovalDate('2026.03.15-001'), '2026-03-15');
        assert.equal(budgetImport.parseApprovalDate('2026/07/04/02'), '2026-07-04');
        assert.equal(budgetImport.parseApprovalDate('202603150001'), '2026-03-15');
        assert.equal(budgetImport.parseApprovalDate('2026-0001'), '');

        const rows = [
            ['번호', '결의번호', '결의유형', '사업코드', '사업명', '예산과목', '적요', '거래처', '자금원천', '수입금액', '지출금액', '작성자', '승인상태', '결의서상태', '연동구분', '(희망이음)전표번호'],
            [1, '2025/11/20-01', '지출결의', 'P1', '정신건강증진사업', '사무관리비', '가짜 지출', '가짜문구', '구비', 0, 120000, '가짜작성자', '승인완료', '결의완료', '연동', '2025-0001'],
        ];
        const parsed = budgetImport.parseBudgetUploadRows(rows, 'resolution');
        assert.equal(parsed.ok, true);
        assert.equal(parsed.transactions.length, 1);
        assert.equal(parsed.transactions[0].year, 2025);
        assert.equal(parsed.transactions[0].quarter, 4);
        assert.equal(parsed.transactions[0].date, '2025-11-20');
        assert.equal(parsed.transactions[0].id.includes('/'), false);
    });
});

describe('server persistence E2E for budget CLEAR, single-row delete, single-row edit, and year isolation', () => {
    it('persists single-row edit, single-row delete, and year-scoped CLEAR across fresh GET reloads', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-budget-clear-e2e-'));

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

            const initialSeed = [
                makeFakeTx({ id: 'trans_20251010-001_1', approvalNo: '20251010-001', date: '2025-10-10', year: 2025, month: 10, quarter: 4, amount: 50000 }),
                makeFakeTx({ id: 'trans_20260315-001_2', approvalNo: '20260315-001', date: '2026-03-15', year: 2026, month: 3, quarter: 1, amount: 150000 }),
                makeFakeTx({ id: 'trans_20260402-002_3', approvalNo: '20260402-002', date: '2026-04-02', year: 2026, month: 4, quarter: 2, amount: 85000 }),
            ];

            const uploadRes = await fetch(`${origin}/api/budget/transactions`, {
                method: 'POST',
                headers: editorHeaders,
                body: JSON.stringify(initialSeed),
            });
            assert.equal(uploadRes.status, 200);

            const staffDeleteDenied = await fetch(`${origin}/api/budget/transactions/${encodeURIComponent('trans_20260315-001_2')}`, {
                method: 'DELETE',
                headers: staffHeaders,
            });
            assert.equal(staffDeleteDenied.status, 403);

            let localState = initialSeed;
            const editResult = await budgetTransactions.updateTransactionWorkflow({
                transactions: localState,
                targetId: 'trans_20260315-001_2',
                draft: {
                    date: '2026-07-20',
                    writer: '가짜수정자',
                    department: '증진팀',
                    budgetItem: '프로그램운영비',
                    description: '가짜 수정된 적요',
                    vendor: '가짜문구2',
                    amount: 210000,
                },
                uploadDate: '2026. 12. 7.',
                applyLocal: (next) => { localState = next; },
                api: {
                    updateTransaction: async (id, changes) => {
                        const r = await fetch(`${origin}/api/budget/transactions/${encodeURIComponent(id)}`, {
                            method: 'PATCH',
                            headers: editorHeaders,
                            body: JSON.stringify(changes),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });
            assert.equal(editResult.ok, true);

            const afterEditReload = await (await fetch(`${origin}/api/budget/transactions`, { headers: editorHeaders })).json();
            const editedRow = afterEditReload.find(t => t.id === 'trans_20260315-001_2');
            assert.equal(editedRow.amount, 210000);
            assert.equal(editedRow.description, '가짜 수정된 적요');
            assert.equal(editedRow.quarter, 3);
            assert.equal(editedRow.month, 7);

            const deleteResult = await budgetTransactions.deleteTransactionWorkflow({
                transactions: localState,
                targetId: 'trans_20260402-002_3',
                uploadDate: '2026. 12. 7.',
                applyLocal: (next) => { localState = next; },
                api: {
                    deleteTransaction: async (id) => {
                        const r = await fetch(`${origin}/api/budget/transactions/${encodeURIComponent(id)}`, {
                            method: 'DELETE',
                            headers: editorHeaders,
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                },
            });
            assert.equal(deleteResult.ok, true);

            const afterDeleteReload = await (await fetch(`${origin}/api/budget/transactions`, { headers: editorHeaders })).json();
            assert.deepEqual(afterDeleteReload.map(t => t.id), ['trans_20251010-001_1', 'trans_20260315-001_2']);

            const clear2026Result = await budgetTransactions.clearYearTransactionsWorkflow({
                transactions: localState,
                selectedYear: 2026,
                uploadDate: '2026. 12. 7.',
                uploaderName: '가짜예산담당',
                customEmojis: {},
                customGroupNames: {},
                applyLocal: (next) => { localState = next; },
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
            assert.equal(clear2026Result.ok, true);

            const afterClear2026Reload = await (await fetch(`${origin}/api/budget/transactions`, { headers: editorHeaders })).json();
            assert.deepEqual(afterClear2026Reload.map(t => t.id), ['trans_20251010-001_1']);

            const clear2025ToEmpty = await budgetTransactions.clearYearTransactionsWorkflow({
                transactions: localState,
                selectedYear: 2025,
                uploadDate: '2026. 12. 7.',
                uploaderName: '가짜예산담당',
                customEmojis: {},
                customGroupNames: {},
                applyLocal: (next) => { localState = next; },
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
            assert.equal(clear2025ToEmpty.ok, true);

            const afterClearAllReload = await (await fetch(`${origin}/api/budget/transactions`, { headers: editorHeaders })).json();
            assert.deepEqual(afterClearAllReload, []);
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
