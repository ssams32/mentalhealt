import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const LOCAL_DUMMY_XLSX = '/home/hatch/workspace/your_files/지출결의서-더미데이터.xlsx';

async function loadBudgetSuiteModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-res-cls-'));
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 };
    const files = [
        'budgetYear.ts',
        'budgetTree.ts',
        'budgetImport.ts',
        'proposalMatch.ts',
        'reconcile.ts',
        'budgetClassification.ts',
    ];
    try {
        for (const file of files) {
            const raw = fs.readFileSync(path.join(REPO_ROOT, 'components/budget', file), 'utf8');
            const rewritten = raw.replace(/from '\.\/([a-zA-Z0-9_]+)'/g, "from './$1.mjs'");
            const { outputText } = ts.transpileModule(rewritten, { compilerOptions });
            fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, '.mjs')), outputText);
        }
        const loaded = {};
        for (const file of files) {
            const name = file.replace(/\.ts$/, '');
            loaded[name] = await import(pathToFileURL(path.join(tmpDir, `${name}.mjs`)).href);
        }
        return loaded;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    budgetYear,
    budgetTree,
    budgetImport,
    proposalMatch,
    reconcile,
    budgetClassification,
} = await loadBudgetSuiteModules();

function readDummyResolutionRows() {
    if (fs.existsSync(LOCAL_DUMMY_XLSX)) {
        const wb = XLSX.read(fs.readFileSync(LOCAL_DUMMY_XLSX), { type: 'buffer' });
        return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    }
    return [
        ['번호', '결의번호', '결의유형', '사업코드', '사업명', '예산과목', '적요', '거래처', '자금원천', '수입금액', '지출금액', '작성자', '승인상태', '결의서상태', null, '연동구분', '(희망이음)전표번호'],
        [1, '20260315-001', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '사무용품 및 복사용지 구입', '(주)예시문구', '시비', 0, 150000, '홍길동', '승인완료', '결의완료', '', '연동', '2026-0001'],
        [2, '20260402-002', '지출결의', 'P002', '중증정신질환관리사업', '프로그램운영비', '주간재활 프로그램 다과 구입', '예시마트', '도비', 0, 85000, '김담당', '승인완료', '결의완료', '', '연동', '2026-0002'],
        [3, '20260518-003', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '인쇄물 및 홍보 리플릿 제작', '예시인쇄소', '시비', 0, 320000, '이대리', '승인완료', '결의완료', '', '연동', '2026-0003'],
        [4, '20260610-004', '지출결의', 'P002', '중증정신질환관리사업', '프로그램운영비', '집단상담 강사비 지급', '박강사', '도비', 0, 400000, '김담당', '결재중', '작성중', '', '미연동', ''],
        [5, '20260722-005', '지출결의', 'P003', '자살예방사업', '여비', '유관기관 방문 출장 여비', '최주임', '국비', 0, 45000, '최주임', '승인완료', '결의완료', '', '연동', '2026-0005'],
        [6, '20260805-006', '지출결의', 'P003', '자살예방사업', '프로그램운영비', '생명지킴이 교육 교재 구입', '예시서점', '국비', 0, 210000, '정사원', '반려', '반려', '', '미연동', ''],
        [7, '20260912-007', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '프린터 토너 교체', '예시테크', '시비', 0, 125000, '홍길동', '승인완료', '결의완료', '', '연동', '2026-0007'],
        [8, '20261003-008', '수입결의', 'P001', '정신건강증진사업', '사업수입', '시비 보조금 3분기 교부금 입금', '시청', '시비', 5000000, 0, '홍길동', '승인완료', '결의완료', '', '연동', '2026-0008'],
        [9, '20251120-009', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '2025년 연말 소모품 정산', '예시문구', '시비', 0, 95000, '홍길동', '승인완료', '결의완료', '', '연동', '2025-0099'],
    ];
}

function makeSampleCenterHierarchy() {
    return [
        {
            id: 'root-jj',
            name: '증진팀',
            type: 'root',
            amount: 2000000,
            children: [
                { id: 'mok-jj-office', name: '사무관리비', type: 'mok', amount: 2000000, children: [] },
            ],
        },
        {
            id: 'root-hb',
            name: '회복팀',
            type: 'root',
            amount: 1000000,
            children: [
                { id: 'mok-hb-prog', name: '프로그램운영비', type: 'mok', amount: 1000000, children: [] },
            ],
        },
        {
            id: 'root-jy',
            name: '자살예방센터',
            type: 'root',
            amount: 1500000,
            children: [
                { id: 'mok-jy-travel', name: '여비', type: 'mok', amount: 500000, children: [] },
                { id: 'mok-jy-prog', name: '프로그램운영비', type: 'mok', amount: 1000000, children: [] },
            ],
        },
    ];
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
            if (res.ok) return;
        } catch { }
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`server did not start on port ${port}`);
}

describe('loose normalization converged in budgetYear and shared by proposalMatch', () => {
    it('normalizes inner/outer spaces, fullwidth characters, 외 N건, and 사업 suffix while keeping 사업비 and 사업 intact', () => {
        assert.equal(budgetYear.normalizeBudgetItem('  사무 관리비  '), '사무관리비');
        assert.equal(budgetYear.normalizeBudgetItem('　프로그램　운영비（주간）　'), '프로그램운영비(주간)');
        assert.equal(budgetYear.normalizeBudgetItem('정신건강증진사업'), '정신건강증진');
        assert.equal(budgetYear.normalizeBudgetItem('정신건강증진 사업 외 2건'), '정신건강증진');
        assert.equal(budgetYear.normalizeBudgetItem('중증정신질환관리사업'), budgetYear.normalizeBudgetItem('중증정신질환관리'));
        assert.equal(budgetYear.normalizeBudgetItem('사업비'), '사업비');
        assert.equal(budgetYear.normalizeBudgetItem('사업'), '사업');

        assert.equal(proposalMatch.normalizeBudgetItem, budgetYear.normalizeBudgetItem);
        assert.equal(proposalMatch.normalizeDepartmentName, budgetYear.normalizeDepartmentName);
        assert.equal(proposalMatch.isSameBudgetItem('프로그램 운영비（１）', '프로그램운영비(1)'), true);
        assert.equal(proposalMatch.isSameBudgetItem('청년마음건강사업', '청년 마음건강'), true);
    });

    it('normalizes department aliases with spaces, fullwidth text, and configured teams', () => {
        const teams = ['증진팀', '회복지원팀', '자살예방센터', '아동청소년'];
        assert.equal(budgetYear.normalizeDepartmentName('　증진 팀　', teams), '증진');
        assert.equal(budgetYear.normalizeDepartmentName('회복 지원팀', teams), '회복');
        assert.equal(budgetYear.normalizeDepartmentName('자살 예방 센터', teams), '자살');
        assert.equal(budgetYear.normalizeDepartmentName('아동·청소년팀', teams), '아동청소년');
        assert.equal(budgetYear.normalizeDepartmentName('공통 부서', teams), '공통');
    });

    it('matches resolution rows despite minor spacing, fullwidth parentheses, or 사업 suffix differences', () => {
        const hierarchy = [
            {
                id: 'root-jj',
                name: '증진팀',
                type: 'root',
                amount: 500000,
                children: [
                    { id: 'mok-1', name: '정신건강증진', type: 'mok', amount: 300000, children: [] },
                    { id: 'mok-2', name: '프로그램운영비(주간)', type: 'mok', amount: 200000, children: [] },
                ],
            },
        ];
        const txs = [
            {
                id: 't1',
                approvalNo: '20260401-001',
                type: '지출결의',
                department: '증진 팀',
                projectName: '',
                budgetItem: '정신건강증진 사업',
                description: '리플릿',
                amount: 100000,
                date: '2026-04-01',
                year: 2026,
                quarter: 2,
            },
            {
                id: 't2',
                approvalNo: '20260402-002',
                type: '지출결의',
                department: '　증진지원팀　',
                projectName: '',
                budgetItem: '프로그램 운영비（주간）',
                description: '다과',
                amount: 50000,
                date: '2026-04-02',
                year: 2026,
                quarter: 2,
            },
        ];

        const cls = budgetClassification.classifyResolutionTransactions(txs, hierarchy, undefined, ['증진팀']);
        assert.equal(cls.matchedCount, 2);
        assert.equal(cls.unclassifiedCount, 0);
        assert.equal(cls.matchedByItemId.get('mok-1').length, 1);
        assert.equal(cls.matchedByItemId.get('mok-2').length, 1);
    });
});

describe('dummy resolution Excel unclassified grouping, totals, assignment, memory, new item, and row override', () => {
    const configuredTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년'];

    function parse2026DummyTransactions() {
        const rawRows = readDummyResolutionRows();
        const parsed = budgetImport.parseBudgetUploadRows(
            rawRows,
            'resolution',
            (projectName, budgetItem) => budgetYear.inferDepartmentFromText(projectName, budgetItem, configuredTeams)
        );
        assert.equal(parsed.ok, true);
        return parsed.transactions.filter(t => budgetYear.getTransactionYear(t) === 2026);
    }

    it('groups the 2 중증정신질환관리사업 rows (85,000 + 400,000) into 1 unclassified bundle, includes them in total spent, and excludes them from item ratios', () => {
        const yearTx = parse2026DummyTransactions();
        const hierarchy = makeSampleCenterHierarchy();
        const cls = budgetClassification.classifyResolutionTransactions(
            yearTx,
            hierarchy,
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            configuredTeams
        );

        assert.equal(cls.totalCount, 7);
        assert.equal(cls.matchedCount, 5);
        assert.equal(cls.unclassifiedCount, 2);
        assert.equal(cls.matchedAmount, 850000);
        assert.equal(cls.unclassifiedAmount, 485000);
        assert.equal(cls.unclassifiedBundles.length, 1);

        const bundle = cls.unclassifiedBundles[0];
        assert.match(bundle.displayTitle, /중증정신질환관리사업/);
        assert.equal(bundle.count, 2);
        assert.equal(bundle.totalAmount, 485000);
        assert.equal(
            budgetClassification.formatResolutionUploadSummary(cls.totalCount, cls.matchedCount, cls.unclassifiedCount),
            '7건 중 5건은 과목에 잡혔고, 2건은 미분류예요 (목록 보기)'
        );

        const hbItemTx = cls.matchedByItemId.get('mok-hb-prog') || [];
        assert.equal(hbItemTx.length, 0);
        const hbMetricsBefore = budgetTree.balanceAndRatio(1000000, 0);
        assert.equal(hbMetricsBefore.ratio, 0);

        const groupRowsBefore = [
            { level: 0, amount: 2000000, execution: 595000, pumiSum: 595000 },
            { level: 0, amount: 1000000, execution: 0, pumiSum: 0 },
            { level: 0, amount: 1500000, execution: 255000, pumiSum: 255000 },
        ];
        const summaryBefore = budgetClassification.computeBudgetSummaryTotals(groupRowsBefore, cls.unclassifiedAmount);
        assert.equal(summaryBefore.totalBudget, 4500000);
        assert.equal(summaryBefore.matchedSpent, 850000);
        assert.equal(summaryBefore.unclassifiedSpent, 485000);
        assert.equal(summaryBefore.totalSpent, 1335000);
        assert.equal(summaryBefore.balance, 3165000);
    });

    it('assigns the entire bundle in one step, updates item ratio without changing total spent, and remembers the rule on subsequent uploads', () => {
        const yearTx = parse2026DummyTransactions();
        const hierarchy = makeSampleCenterHierarchy();
        const before = budgetClassification.classifyResolutionTransactions(
            yearTx,
            hierarchy,
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            configuredTeams
        );
        const bundle = before.unclassifiedBundles[0];

        const savedMappings = budgetClassification.applyBundleMapping(
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            bundle,
            { department: '회복팀', budgetItem: '프로그램운영비' }
        );

        const after = budgetClassification.classifyResolutionTransactions(yearTx, hierarchy, savedMappings, configuredTeams);
        assert.equal(after.unclassifiedCount, 0);
        assert.equal(after.unclassifiedAmount, 0);
        assert.equal(after.matchedCount, 7);
        assert.equal(after.matchedAmount, 1335000);

        const hbMatched = after.matchedByItemId.get('mok-hb-prog') || [];
        assert.equal(hbMatched.length, 2);
        const hbExec = hbMatched.reduce((s, t) => s + t.amount, 0);
        assert.equal(hbExec, 485000);
        assert.deepEqual(budgetTree.balanceAndRatio(1000000, hbExec), { balance: 515000, ratio: 48.5 });

        const jyMatched = after.matchedByItemId.get('mok-jy-prog') || [];
        assert.equal(jyMatched.length, 1);
        assert.equal(jyMatched[0].amount, 210000);

        const groupRowsAfter = [
            { level: 0, amount: 2000000, execution: 595000, pumiSum: 595000 },
            { level: 0, amount: 1000000, execution: 485000, pumiSum: 485000 },
            { level: 0, amount: 1500000, execution: 255000, pumiSum: 255000 },
        ];
        const summaryAfter = budgetClassification.computeBudgetSummaryTotals(groupRowsAfter, after.unclassifiedAmount);
        assert.equal(summaryAfter.totalSpent, 1335000);

        const nextMonthUpload = [
            ...yearTx,
            {
                id: 'trans_20261105-099_50',
                approvalNo: '20261105-099',
                type: '지출결의',
                projectName: '중증정신질환관리 사업',
                budgetItem: '프로그램 운영비',
                description: '하반기 가족교육 다과',
                vendor: '예시베이커리',
                amount: 115000,
                date: '2026-11-05',
                year: 2026,
                month: 11,
                quarter: 4,
                department: '공통',
            },
        ];
        const reuploaded = budgetClassification.classifyResolutionTransactions(nextMonthUpload, hierarchy, savedMappings, configuredTeams);
        assert.equal(reuploaded.unclassifiedCount, 0);
        assert.equal(reuploaded.matchedCount, 8);
        assert.equal(
            (reuploaded.matchedByItemId.get('mok-hb-prog') || []).reduce((s, t) => s + t.amount, 0),
            600000
        );
    });

    it('creates a new budget item with budgetAmount 0 under the chosen department and connects the bundle', () => {
        const yearTx = parse2026DummyTransactions();
        const hierarchy = makeSampleCenterHierarchy();
        const initial = budgetClassification.classifyResolutionTransactions(
            yearTx,
            hierarchy,
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            configuredTeams
        );
        const bundle = initial.unclassifiedBundles[0];

        const created = budgetClassification.appendNewBudgetItemToHierarchy({
            hierarchy,
            plans: {},
            year: 2026,
            department: '회복',
            itemName: '중증정신질환관리사업',
            configuredTeams,
            makeId: (prefix) => `${prefix}-new-1`,
        });

        assert.equal(created.createdNewNode, true);
        assert.equal(created.plans[created.planKey].budgetAmount, 0);
        const hbRoot = created.tree.find(r => r.id === 'root-hb');
        const addedMok = hbRoot.children.find(c => c.id === 'mok-new-1');
        assert.ok(addedMok);
        assert.equal(addedMok.amount, 0);
        assert.equal(addedMok.name, '중증정신질환관리사업');

        const mappings = budgetClassification.applyBundleMapping(
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            bundle,
            { department: created.departmentName, budgetItem: created.itemName }
        );
        const after = budgetClassification.classifyResolutionTransactions(yearTx, created.tree, mappings, configuredTeams);
        assert.equal(after.unclassifiedCount, 0);
        assert.equal((after.matchedByItemId.get('mok-new-1') || []).length, 2);
    });

    it('supports row-level override within a bundle and preserves it even after bundle assignment and re-upload row-index shifts', () => {
        const yearTx = parse2026DummyTransactions();
        const hierarchy = makeSampleCenterHierarchy();
        const initial = budgetClassification.classifyResolutionTransactions(
            yearTx,
            hierarchy,
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            configuredTeams
        );
        const bundle = initial.unclassifiedBundles[0];
        assert.equal(bundle.rows.length, 2);

        const firstRow = bundle.rows[0];
        assert.equal(firstRow.transaction.amount, 85000);

        let mappings = budgetClassification.applyRowOverride(
            budgetClassification.EMPTY_BUDGET_ITEM_MAPPINGS,
            firstRow.rowKey,
            { department: '자살예방센터', budgetItem: '프로그램운영비' },
            '20260402-002 (85,000원)'
        );

        const mid = budgetClassification.classifyResolutionTransactions(yearTx, hierarchy, mappings, configuredTeams);
        assert.equal(mid.unclassifiedCount, 1);
        assert.equal(mid.unclassifiedAmount, 400000);
        assert.equal((mid.matchedByItemId.get('mok-jy-prog') || []).reduce((s, t) => s + t.amount, 0), 210000 + 85000);

        mappings = budgetClassification.applyBundleMapping(
            mappings,
            mid.unclassifiedBundles[0],
            { department: '회복팀', budgetItem: '프로그램운영비' }
        );

        const reuploadedShifted = yearTx.map((t, idx) => ({ ...t, id: `trans_${t.approvalNo}_${idx + 100}` }));
        const finalCls = budgetClassification.classifyResolutionTransactions(reuploadedShifted, hierarchy, mappings, configuredTeams);
        assert.equal(finalCls.unclassifiedCount, 0);
        assert.equal((finalCls.matchedByItemId.get('mok-jy-prog') || []).reduce((s, t) => s + t.amount, 0), 295000);
        assert.equal((finalCls.matchedByItemId.get('mok-hb-prog') || []).reduce((s, t) => s + t.amount, 0), 400000);
    });
});

describe('skipping reconcileBudget in resolution mode without breaking proposal mode', () => {
    it('skips reconcileBudget completely when docType is resolution and runs normally when docType is proposal', () => {
        let accessedCount = 0;
        const rawTx = {
            id: 'tx-1',
            type: '지출품의',
            approvalNo: '20260501-001',
            department: '증진팀',
            budgetItem: '사무관리비',
            date: '2026-05-01',
            amount: 120000,
            year: 2026,
        };
        const trackedTx = new Proxy(rawTx, {
            get(target, prop, receiver) {
                accessedCount += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const plans = [
            {
                department: '증진팀',
                budgetItem: '사무관리비',
                year: 2026,
                manualEntries: [{ id: 'e1', date: '2026-05-01', amount: 120000, description: '[20260501-001] 복사용지' }],
            },
        ];

        const skipped = reconcile.resolveReconcileResult('resolution', 2026, [trackedTx], plans, ['증진팀']);
        assert.equal(accessedCount, 0);
        assert.deepEqual(skipped, { proposals: [], unlinkedSpendings: [] });

        const active = reconcile.resolveReconcileResult('proposal', 2026, [trackedTx], plans, ['증진팀']);
        assert.ok(accessedCount > 0);
        assert.equal(active.proposals.length, 1);
        assert.equal(active.proposals[0].status, 'matched');
        assert.equal(active.proposals[0].spent, 120000);
    });
});

describe('server /api/budget/item-mappings authorization, sanitization, and persistence', () => {
    it('enforces budget editor role, rejects malformed payloads, strips prototype keys, and persists mappings', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-itemmap-'));
        const users = [
            {
                id: 'admin-1',
                username: 'admin',
                password: 'TestPassword1!',
                name: '관리자',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'staff-1',
                username: 'staff',
                password: 'StaffPassword1!',
                name: '일반직원',
                role: 'user',
                team: '회복팀',
                status: 'active',
                budgetEditor: false,
            },
        ];
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));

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

            const staffCookie = await loginAs('staff', 'StaffPassword1!');
            const staffForbidden = await fetch(`${origin}/api/budget/item-mappings`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: staffCookie },
                body: JSON.stringify({ groupRules: { '공통|중증정신질환관리|프로그램운영비': { department: '회복팀', budgetItem: '프로그램운영비' } } }),
            });
            assert.equal(staffForbidden.status, 403);

            const adminCookie = await loginAs('admin', 'TestPassword1!');
            const adminHeaders = { 'Content-Type': 'application/json', Origin: origin, Cookie: adminCookie };

            const badShape = await fetch(`${origin}/api/budget/item-mappings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: JSON.stringify({ groupRules: ['not-an-object'] }),
            });
            assert.equal(badShape.status, 400);

            const saveRes = await fetch(`${origin}/api/budget/item-mappings`, {
                method: 'PUT',
                headers: adminHeaders,
                body: '{"groupRules":{"__proto__":{"department":"악성","budgetItem":"오염"},"공통|중증정신질환관리|프로그램운영비":{"department":"회복팀","budgetItem":"프로그램운영비","sourceLabel":"중증정신질환관리사업 · 프로그램운영비"}},"rowOverrides":{"2026|20260402-002|중증정신질환관리|프로그램운영비|85000|다과":{"department":"자살예방센터","budgetItem":"프로그램운영비"}}}',
            });
            assert.equal(saveRes.status, 200);

            const getRes = await fetch(`${origin}/api/budget/item-mappings`, { headers: adminHeaders });
            assert.equal(getRes.status, 200);
            const loaded = await getRes.json();
            assert.equal(Object.prototype.hasOwnProperty.call(loaded.groupRules, '__proto__'), false);
            assert.deepEqual(loaded.groupRules['공통|중증정신질환관리|프로그램운영비'], {
                department: '회복팀',
                budgetItem: '프로그램운영비',
                sourceLabel: '중증정신질환관리사업 · 프로그램운영비',
            });
            assert.deepEqual(loaded.rowOverrides['2026|20260402-002|중증정신질환관리|프로그램운영비|85000|다과'], {
                department: '자살예방센터',
                budgetItem: '프로그램운영비',
            });
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
