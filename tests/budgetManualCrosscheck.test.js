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

async function loadBudgetCrosscheckModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-crosscheck-ts-'));
    const files = [
        'budgetYear.ts',
        'budgetImport.ts',
        'proposalMatch.ts',
        'reconcile.ts',
        'manualEntrySelection.ts',
    ];
    try {
        for (const file of files) {
            const srcPath = path.join(REPO_ROOT, 'components/budget', file);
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
            fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, '.mjs')), transpiled, 'utf8');
        }
        const loaded = {};
        for (const file of files) {
            const key = file.replace(/\.ts$/, '');
            loaded[key] = await import(pathToFileURL(path.join(tmpDir, `${key}.mjs`)).href);
        }
        return loaded;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    budgetYear,
    budgetImport,
    proposalMatch,
    reconcile,
    manualEntrySelection,
} = await loadBudgetCrosscheckModules();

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

describe('품의·지출결의 2종 업로드 격리 및 옛 행 호환', () => {
    it('한 종류 업로드가 다른 종류 행·다른 연도·수기입력 행을 지우지 않고 같은 종류 해당 연도만 교체한다', async () => {
        const proposalRows2026 = [
            [...budgetImport.BUDGET_UPLOAD_SAMPLE_HEADERS],
            ['20260315-001', '지출품의', '가짜 복사용지 구입', 150000, 0, '결의완료', 'P001', '정신건강증진사업', '구비', '사무관리비', '완료', '가짜담당A', '증진'],
            ['20260410-002', '지출품의', '가짜 토너 구입', 120000, 0, '결의완료', 'P001', '정신건강증진사업', '구비', '사무관리비', '완료', '가짜담당B', '증진'],
        ];
        const resolutionRows2026 = [
            [...budgetImport.RESOLUTION_UPLOAD_SAMPLE_HEADERS],
            [1, '20260315-001', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '가짜 복사용지 대금 지급', '가짜문구', '구비', 0, 150000, '가짜담당A', '승인완료', '결의완료', '연동', '2026-0001'],
            [2, '20260412-003', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '가짜 토너 대금 지급', '가짜OA', '구비', 0, 95000, '가짜담당B', '승인완료', '결의완료', '연동', '2026-0002'],
            [3, '20260520-004', '지출결의', 'P002', '회복지원사업', '프로그램운영비', '가짜 다과 지급', '가짜마트', '구비', 0, 85000, '가짜담당C', '승인완료', '결의완료', '연동', '2026-0003'],
        ];

        const parsedProposals = budgetImport.parseBudgetUploadRows(proposalRows2026, 'proposal');
        const parsedResolutions = budgetImport.parseBudgetUploadRows(resolutionRows2026, 'resolution', (proj) => (proj.includes('회복') ? '회복' : '증진'));
        assert.equal(parsedProposals.ok, true);
        assert.equal(parsedResolutions.ok, true);
        assert.equal(parsedProposals.transactions.every(t => t.sourceDocType === 'proposal'), true);
        assert.equal(parsedResolutions.transactions.every(t => t.sourceDocType === 'resolution'), true);
        assert.notEqual(parsedProposals.transactions[0].id, parsedResolutions.transactions[0].id);

        const seedExisting = [
            {
                id: 'tx_2025_prop',
                approvalNo: '20251101-001',
                type: '지출품의',
                description: '2025년 가짜 품의',
                amount: 60000,
                balance: 0,
                resolutionLink: '',
                projectCode: 'P001',
                projectName: '정신건강증진사업',
                fundingSource: '구비',
                budgetItem: '사무관리비',
                approvalStatus: '완료',
                writer: '가짜담당A',
                date: '2025-11-01',
                year: 2025,
                month: 11,
                quarter: 4,
                vendor: '가짜문구',
                department: '증진',
                sourceDocType: 'proposal',
            },
            {
                id: 'manual_2026_1',
                approvalNo: 'MANUAL-1',
                type: '수기입력',
                description: '가짜 직접 추가 행',
                amount: 30000,
                balance: 0,
                resolutionLink: '',
                projectCode: '',
                projectName: '',
                fundingSource: '',
                budgetItem: '사무관리비',
                approvalStatus: '완료',
                writer: '가짜담당A',
                date: '2026-02-01',
                year: 2026,
                month: 2,
                quarter: 1,
                vendor: '',
                department: '증진',
            },
        ];

        const afterProposalUpload = budgetImport.mergeTransactionsByYear(
            seedExisting,
            parsedProposals.transactions,
            budgetYear.getTransactionYear,
            'proposal',
            'proposal'
        );
        assert.equal(afterProposalUpload.merged.length, 4);

        const afterResolutionUpload = budgetImport.mergeTransactionsByYear(
            afterProposalUpload.merged,
            parsedResolutions.transactions,
            budgetYear.getTransactionYear,
            'resolution',
            'proposal'
        );
        assert.equal(afterResolutionUpload.merged.length, 7);

        const year2026Proposals = afterResolutionUpload.merged.filter(
            t => t.type !== '수기입력' && budgetYear.getTransactionYear(t) === 2026 && budgetYear.resolveTransactionDocType(t, 'proposal') === 'proposal'
        );
        const year2026Resolutions = afterResolutionUpload.merged.filter(
            t => t.type !== '수기입력' && budgetYear.getTransactionYear(t) === 2026 && budgetYear.resolveTransactionDocType(t, 'proposal') === 'resolution'
        );
        assert.equal(year2026Proposals.length, 2);
        assert.equal(year2026Resolutions.length, 3);

        const reuploadProposalRows2026 = [
            [...budgetImport.BUDGET_UPLOAD_SAMPLE_HEADERS],
            ['20260315-001', '지출품의', '가짜 복사용지 수정 품의', 155000, 0, '결의완료', 'P001', '정신건강증진사업', '구비', '사무관리비', '완료', '가짜담당A', '증진'],
        ];
        const reparsedProposals = budgetImport.parseBudgetUploadRows(reuploadProposalRows2026, 'proposal');
        assert.equal(reparsedProposals.ok, true);

        const afterProposalReupload = budgetImport.mergeTransactionsByYear(
            afterResolutionUpload.merged,
            reparsedProposals.transactions,
            budgetYear.getTransactionYear,
            'proposal',
            'proposal'
        );
        const proposalsAfterReupload = afterProposalReupload.merged.filter(
            t => t.type !== '수기입력' && budgetYear.getTransactionYear(t) === 2026 && budgetYear.resolveTransactionDocType(t, 'proposal') === 'proposal'
        );
        const resolutionsAfterReupload = afterProposalReupload.merged.filter(
            t => t.type !== '수기입력' && budgetYear.getTransactionYear(t) === 2026 && budgetYear.resolveTransactionDocType(t, 'proposal') === 'resolution'
        );
        assert.equal(proposalsAfterReupload.length, 1);
        assert.equal(proposalsAfterReupload[0].amount, 155000);
        assert.equal(resolutionsAfterReupload.length, 3);
        assert.equal(afterProposalReupload.merged.some(t => t.id === 'tx_2025_prop'), true);
        assert.equal(afterProposalReupload.merged.some(t => t.id === 'manual_2026_1'), true);

        const reconcileRes = reconcile.resolveReconcileResult(
            'proposal',
            2026,
            afterProposalReupload.merged,
            [
                {
                    department: '증진',
                    budgetItem: '사무관리비',
                    year: 2026,
                    manualEntries: [
                        { id: 'm1', date: '2026-03-15', amount: 155000, description: '가짜 복사용지' },
                    ],
                },
            ],
            ['증진팀', '회복팀']
        );
        assert.equal(reconcileRes.proposals.length, 1);
        assert.equal(reconcileRes.proposals[0].status, 'matched');
        assert.equal(reconcileRes.unlinkedSpendings.length, 0);

        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-crosscheck-e2e-'));
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([
            {
                id: 'admin-1',
                username: 'admin',
                password: 'TestPassword1!',
                name: '가짜관리자',
                role: 'admin',
                team: '증진팀',
                status: 'active',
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
                body: JSON.stringify({ username: 'admin', password: 'TestPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const saveRes = await fetch(`${origin}/api/budget/transactions`, {
                method: 'POST',
                headers,
                body: JSON.stringify(afterResolutionUpload.merged),
            });
            assert.equal(saveRes.status, 200);

            const loaded = await (await fetch(`${origin}/api/budget/transactions`, { headers })).json();
            assert.equal(loaded.filter(t => t.sourceDocType === 'proposal' && t.year === 2026).length, 2);
            assert.equal(loaded.filter(t => t.sourceDocType === 'resolution' && t.year === 2026).length, 3);
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });

    it('종류 표시(sourceDocType)가 없는 옛 행은 기관의 현재 budgetDocType으로 동작하며 다른 종류 업로드 시 보존된다', () => {
        const legacyRow2026 = {
            id: 'legacy_2026_1',
            approvalNo: '20260301-001',
            type: '지출품의',
            description: '옛 데이터 품의',
            amount: 200000,
            date: '2026-03-01',
            year: 2026,
            month: 3,
            quarter: 1,
            budgetItem: '사무관리비',
            department: '증진',
        };

        assert.equal(budgetYear.resolveTransactionDocType(legacyRow2026, 'proposal'), 'proposal');
        assert.equal(budgetYear.resolveTransactionDocType(legacyRow2026, 'resolution'), 'resolution');

        const incomingResolution = [
            {
                id: 'trans_resolution_20260305-001_1',
                approvalNo: '20260305-001',
                type: '지출결의',
                description: '새 결의',
                amount: 200000,
                date: '2026-03-05',
                year: 2026,
                month: 3,
                quarter: 1,
                budgetItem: '사무관리비',
                department: '증진',
                sourceDocType: 'resolution',
            },
        ];

        const mergedInProposalOrg = budgetImport.mergeTransactionsByYear(
            [legacyRow2026],
            incomingResolution,
            budgetYear.getTransactionYear,
            'resolution',
            'proposal'
        );
        assert.equal(mergedInProposalOrg.merged.length, 2);
        const keptLegacy = mergedInProposalOrg.merged.find(t => t.id === 'legacy_2026_1');
        assert.equal(keptLegacy.sourceDocType, 'proposal');

        const replacedInProposalOrg = budgetImport.mergeTransactionsByYear(
            [legacyRow2026],
            [{ ...legacyRow2026, id: 'new_prop_1', amount: 250000, sourceDocType: 'proposal' }],
            budgetYear.getTransactionYear,
            'proposal',
            'proposal'
        );
        assert.equal(replacedInProposalOrg.merged.length, 1);
        assert.equal(replacedInProposalOrg.merged[0].id, 'new_prop_1');

        const legacyInResolutionOrg = { ...legacyRow2026, id: 'legacy_res_1', type: '지출결의' };
        const mergedInResolutionOrg = budgetImport.mergeTransactionsByYear(
            [legacyInResolutionOrg],
            [{ ...legacyRow2026, id: 'new_prop_2', sourceDocType: 'proposal' }],
            budgetYear.getTransactionYear,
            'proposal',
            'resolution'
        );
        assert.equal(mergedInResolutionOrg.merged.length, 2);
        assert.equal(mergedInResolutionOrg.merged.find(t => t.id === 'legacy_res_1').sourceDocType, 'resolution');
    });
});

describe('품의 대조 + 지출결의 대조 동시 배지 판정', () => {
    it('지출결의 대조가 일치·다른 과목·중복 의심·날짜만 맞음·금액만 맞음·결의 없음·빈 행(-)을 정확히 내고 품의 대조와 독립 동작한다', () => {
        const manualEntries = [
            { id: 'blank_1', date: '2026-12-10', amount: 0, description: '', isPlaceholder: true },
            { id: 'm_exact', date: '2026-03-15', amount: 150000, description: '가짜 복사용지 구입' },
            { id: 'm_dup', date: '2026-03-15', amount: 150000, description: '가짜 복사용지 중복 입력' },
            { id: 'm_other_item', date: '2026-04-02', amount: 85000, description: '가짜 다과 구입' },
            { id: 'm_date_only', date: '2026-05-10', amount: 95000, description: '가짜 토너 단가 변경' },
            { id: 'm_amount_only', date: '2026-06-12', amount: 64000, description: '가짜 제본비 결제일 차이' },
            { id: 'm_none', date: '2026-07-01', amount: 33000, description: '가짜 우편요금 미결의' },
        ];

        const proposalTransactions = [
            {
                id: 'p1',
                approvalNo: 'P-2026-001',
                date: '2026-03-15',
                amount: 150000,
                budgetItem: '사무관리비',
                department: '증진',
                description: '복사용지 품의',
                sourceDocType: 'proposal',
            },
            {
                id: 'p2',
                approvalNo: 'P-2026-005',
                date: '2026-07-01',
                amount: 33000,
                budgetItem: '사무관리비',
                department: '증진',
                description: '우편요금 품의 완료',
                sourceDocType: 'proposal',
            },
        ];

        const resolutionTransactions = [
            {
                id: 'r1',
                approvalNo: 'R-2026-101',
                date: '2026-03-15',
                amount: 150000,
                budgetItem: '사무관리비',
                department: '증진',
                description: '복사용지 지출결의',
                sourceDocType: 'resolution',
            },
            {
                id: 'r2',
                approvalNo: 'R-2026-102',
                date: '2026-04-02',
                amount: 85000,
                budgetItem: '프로그램운영비',
                department: '증진',
                description: '프로그램 다과 결의',
                sourceDocType: 'resolution',
            },
            {
                id: 'r3',
                approvalNo: 'R-2026-103',
                date: '2026-05-10',
                amount: 120000,
                budgetItem: '사무관리비',
                department: '증진',
                description: '토너 결의 금액 상이',
                sourceDocType: 'resolution',
            },
            {
                id: 'r4',
                approvalNo: 'R-2026-104',
                date: '2026-06-15',
                amount: 64000,
                budgetItem: '사무관리비',
                department: '증진',
                description: '제본비 결의일 6/15',
                sourceDocType: 'resolution',
            },
        ];

        const teams = ['증진팀', '회복팀'];
        const proposalResults = proposalMatch.matchManualEntriesToProposals(
            manualEntries,
            proposalTransactions,
            '사무관리비',
            '증진',
            teams,
            '품의 없음'
        );
        const resolutionResults = proposalMatch.matchManualEntriesToProposals(
            manualEntries,
            resolutionTransactions,
            '사무관리비',
            '증진',
            teams,
            '결의 없음'
        );

        assert.equal(resolutionResults[0].status, 'skipped');
        assert.equal(resolutionResults[0].badgeText, '-');

        assert.equal(resolutionResults[1].status, 'matched');
        assert.equal(resolutionResults[1].badgeText, '일치');
        assert.equal(resolutionResults[1].detailText, 'R-2026-101 복사용지 지출결의');

        assert.equal(resolutionResults[2].status, 'duplicate');
        assert.equal(resolutionResults[2].badgeText, '중복 의심');

        assert.equal(resolutionResults[3].status, 'other-item');
        assert.equal(resolutionResults[3].badgeText, '다른 과목');
        assert.equal(resolutionResults[3].detailText, 'R-2026-102 (프로그램운영비)');

        assert.equal(resolutionResults[4].status, 'date-only');
        assert.equal(resolutionResults[4].badgeText, '날짜만 맞음');
        assert.equal(resolutionResults[4].detailText, '120,000원');

        assert.equal(resolutionResults[5].status, 'amount-only');
        assert.equal(resolutionResults[5].badgeText, '금액만 맞음');
        assert.equal(resolutionResults[5].detailText, '2026-06-15');

        assert.equal(resolutionResults[6].status, 'no-match');
        assert.equal(resolutionResults[6].badgeText, '결의 없음');

        assert.equal(proposalResults[6].status, 'matched');
        assert.equal(proposalResults[6].badgeText, '일치');
        assert.equal(proposalResults[4].status, 'no-match');
        assert.equal(proposalResults[4].badgeText, '품의 없음');
    });
});

describe('수기 내역 행 선택 및 선택 합계 (단일·체크박스·Ctrl·Shift·필터 유지)', () => {
    const visibleRows = [
        { id: 'empty_1', amount: 0, description: '', isPlaceholder: true },
        { id: 'empty_2', amount: 0, description: '   ', isPlaceholder: true },
        { id: 'm1', amount: 150000, description: '가짜 복사용지' },
        { id: 'm2', amount: 95000, description: '가짜 토너' },
        { id: 'm3', amount: 48000, description: '가짜 등기우편' },
        { id: 'm4', amount: 65000, description: '가짜 회의 자료 제본' },
        { id: 'm5', amount: 110000, description: '가짜 홍보물 인쇄' },
    ];

    it('빈 placeholder 행은 어떤 클릭 모드로도 선택되지 않고 전체 선택에서도 제외된다', () => {
        let state = manualEntrySelection.createEmptyManualSelection();
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'empty_1', 'row');
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'empty_2', 'checkbox');
        assert.equal(state.selectedIds.size, 0);

        const allSelected = manualEntrySelection.toggleSelectAllVisibleManualEntries(state, visibleRows);
        assert.equal(allSelected.selectedIds.has('empty_1'), false);
        assert.equal(allSelected.selectedIds.has('empty_2'), false);
        const summary = manualEntrySelection.computeVisibleSelectionSummary(allSelected.selectedIds, visibleRows);
        assert.equal(summary.count, 5);
        assert.equal(summary.totalAmount, 468000);
        assert.equal(summary.allVisibleSelected, true);
    });

    it('단일 행 클릭, 체크박스 토글, Ctrl 다중 선택, Shift 범위 선택 합계가 정확하다', () => {
        let state = manualEntrySelection.createEmptyManualSelection();

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm1', 'row');
        let summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(summary.count, 1);
        assert.equal(summary.totalAmount, 150000);

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm2', 'row');
        summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(summary.count, 1);
        assert.equal(summary.totalAmount, 95000);

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm4', 'toggle');
        summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(summary.count, 2);
        assert.equal(summary.totalAmount, 95000 + 65000);

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm2', 'checkbox');
        summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(summary.count, 1);
        assert.equal(summary.totalAmount, 65000);

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm2', 'row');
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm5', 'range');
        summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.deepEqual(Array.from(state.selectedIds).sort(), ['m2', 'm3', 'm4', 'm5']);
        assert.equal(summary.count, 4);
        assert.equal(summary.totalAmount, 95000 + 48000 + 65000 + 110000);

        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm3', 'range');
        summary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.deepEqual(Array.from(state.selectedIds).sort(), ['m2', 'm3']);
        assert.equal(summary.count, 2);
        assert.equal(summary.totalAmount, 95000 + 48000);
    });

    it('검색·기간 필터로 목록이 바뀌어도 id 기준 선택은 유지되고 합계는 현재 보이는 선택 행만 더한다', () => {
        let state = manualEntrySelection.createEmptyManualSelection();
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm1', 'row');
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm3', 'toggle');
        state = manualEntrySelection.applyManualRowSelection(state, visibleRows, 'm5', 'toggle');

        const filteredSubset = [visibleRows[2], visibleRows[4]];
        const filteredSummary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, filteredSubset);
        assert.equal(filteredSummary.count, 2);
        assert.equal(filteredSummary.totalAmount, 150000 + 48000);

        const restoredSummary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(restoredSummary.count, 3);
        assert.equal(restoredSummary.totalAmount, 150000 + 48000 + 110000);

        state = manualEntrySelection.removeIdFromManualSelection(state, 'm3');
        const afterDeleteSummary = manualEntrySelection.computeVisibleSelectionSummary(state.selectedIds, visibleRows);
        assert.equal(afterDeleteSummary.count, 2);
        assert.equal(afterDeleteSummary.totalAmount, 150000 + 110000);
    });
});
