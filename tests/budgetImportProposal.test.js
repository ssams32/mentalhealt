import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBudgetImportProposalModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-import-proposal-ts-'));
    const files = [
        'budgetYear.ts',
        'budgetImport.ts',
        'proposalMatch.ts',
        'reconcile.ts',
        'manualEntrySelection.ts',
        'manualProposalImport.ts',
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

async function loadManualEntryModalComponent() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-modal-bundle-'));
    const outFile = path.join(tmpDir, 'BudgetPage.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        xlsx: import.meta.resolve('xlsx'),
    };
    try {
        await esbuild.build({
            entryPoints: [path.join(REPO_ROOT, 'components/budget/BudgetPage.tsx')],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            external: Object.keys(resolvedUrls),
            logLevel: 'silent',
        });
        let bundled = fs.readFileSync(outFile, 'utf8');
        for (const [pkg, url] of Object.entries(resolvedUrls)) {
            bundled = bundled.replaceAll(`"${pkg}"`, JSON.stringify(url)).replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        const mod = await import(pathToFileURL(outFile).href);
        return mod.ManualEntryModal;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    budgetYear,
    budgetImport,
    proposalMatch,
    reconcile,
    manualProposalImport,
} = await loadBudgetImportProposalModules();

const ManualEntryModal = await loadManualEntryModalComponent();

function makeProposal(overrides = {}) {
    return {
        id: 'trans_proposal_20260315-001_1',
        approvalNo: '20260315-001',
        type: '지출품의',
        description: '가짜 복사용지 및 사무용품 구입',
        amount: 150000,
        balance: 0,
        resolutionLink: '결의완료',
        projectCode: 'P01',
        projectName: '정신건강증진사업',
        fundingSource: '구비',
        budgetItem: '사무관리비',
        approvalStatus: '완료',
        writer: '가짜기안자',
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

describe('수기 관리 모달 품의에서 가져오기 도메인 로직', () => {
    const configuredTeams = ['증진팀', '회복팀', '자살예방센터'];

    const mixedTransactions = [
        makeProposal({
            id: 'p_2026_jj_1',
            approvalNo: '20260315-001',
            date: '2026-03-15',
            year: 2026,
            department: '증진',
            budgetItem: '사무관리비',
            amount: 150000,
            description: '가짜 복사용지 구입',
        }),
        makeProposal({
            id: 'p_2026_jj_2',
            approvalNo: '20260410-002',
            date: '2026-04-10',
            year: 2026,
            department: '증진팀',
            budgetItem: '프로그램운영비',
            amount: 120000,
            description: '가짜 프린터 토너 교체',
        }),
        makeProposal({
            id: 'p_2026_hb_1',
            approvalNo: '20260415-003',
            date: '2026-04-15',
            year: 2026,
            department: '회복',
            budgetItem: '사무관리비',
            amount: 85000,
            description: '가짜 회복팀 다과 구입',
        }),
        makeProposal({
            id: 'p_2025_jj_1',
            approvalNo: '20251120-001',
            date: '2025-11-20',
            year: 2025,
            department: '증진',
            budgetItem: '사무관리비',
            amount: 60000,
            description: '가짜 전년도 증진팀 품의',
        }),
        makeProposal({
            id: 'r_2026_jj_1',
            approvalNo: '20260316-101',
            type: '지출결의',
            date: '2026-03-16',
            year: 2026,
            department: '증진',
            budgetItem: '사무관리비',
            amount: 150000,
            description: '가짜 복사용지 지출결의',
            sourceDocType: 'resolution',
        }),
        makeProposal({
            id: 'm_tx_2026_jj_1',
            approvalNo: 'MANUAL-1',
            type: '수기입력',
            date: '2026-03-20',
            year: 2026,
            department: '증진',
            budgetItem: '사무관리비',
            amount: 25000,
            description: '가짜 단독 수기 거래',
        }),
    ];

    it('가져오기 목록에 연도·부서 제한 없이 전체 품의 내역이 날짜 내림차순으로 나오고 지출결의·수기입력은 제외된다', () => {
        const candidates = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            existingEntries: [],
            configuredTeams,
            fallbackDocType: 'proposal',
        });

        assert.deepEqual(
            candidates.map(c => c.proposal.approvalNo),
            ['20260415-003', '20260410-002', '20260315-001', '20251120-001']
        );
        assert.equal(candidates.every(c => c.alreadyImported === false), true);

        const searchedByNo = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            existingEntries: [],
            configuredTeams,
            searchQuery: '0315-001',
        });
        assert.deepEqual(searchedByNo.map(c => c.proposal.approvalNo), ['20260315-001']);

        const searchedByDesc = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            existingEntries: [],
            configuredTeams,
            searchQuery: '토너',
        });
        assert.deepEqual(searchedByDesc.map(c => c.proposal.approvalNo), ['20260410-002']);

        const searchedByDept = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            existingEntries: [],
            configuredTeams,
            searchQuery: '회복',
        });
        assert.deepEqual(searchedByDept.map(c => c.proposal.approvalNo), ['20260415-003']);
    });

    it('품의를 가져오면 날짜·금액·적요가 그대로 복사되고 작성자는 현재 로그인 사용자 이름으로 들어가며 품의번호 연결이 저장된다', () => {
        const targetProposal = mixedTransactions[0];
        const imported = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: [],
            selectedProposals: [targetProposal],
            writerName: '가짜로그인담당자',
            idFactory: (p, idx) => `imp_${p.approvalNo}_${idx}`,
        });

        assert.equal(imported.addedEntries.length, 1);
        assert.equal(imported.skippedProposals.length, 0);
        const created = imported.addedEntries[0];
        assert.equal(created.id, 'imp_20260315-001_0');
        assert.equal(created.date, '2026-03-15');
        assert.equal(created.amount, 150000);
        assert.equal(created.description, '가짜 복사용지 구입');
        assert.equal(created.writer, '가짜로그인담당자');
        assert.equal(created.sourceApprovalNo, '20260315-001');
        assert.equal(created.approvalNo, '20260315-001');
        assert.equal(created.sourceProposalId, 'p_2026_jj_1');
        assert.equal(created.isPlaceholder, false);
        assert.equal(manualProposalImport.getImportedProposalApprovalNo(created), '20260315-001');
    });

    it('이미 가져온 품의는 목록에서 alreadyImported=true로 표시되고, 같은 품의를 두 번 가져오려 해도 수기 행이 1개만 생긴다', () => {
        const p1 = mixedTransactions[0];
        const p2 = mixedTransactions[1];

        const firstImport = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: [],
            selectedProposals: [p1, p1],
            writerName: '가짜담당A',
            idFactory: (p, idx) => `first_${p.approvalNo}_${idx}`,
        });
        assert.equal(firstImport.entries.length, 1);
        assert.equal(firstImport.addedEntries.length, 1);
        assert.equal(firstImport.skippedProposals.length, 1);

        const candidatesAfterFirst = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            year: 2026,
            department: '증진팀',
            existingEntries: firstImport.entries,
            configuredTeams,
        });
        const byNo = new Map(candidatesAfterFirst.map(c => [c.proposal.approvalNo, c.alreadyImported]));
        assert.equal(byNo.get('20260315-001'), true);
        assert.equal(byNo.get('20260410-002'), false);

        const secondAttemptSameProposal = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: firstImport.entries,
            selectedProposals: [p1],
            writerName: '가짜담당A',
        });
        assert.equal(secondAttemptSameProposal.entries.length, 1);
        assert.equal(secondAttemptSameProposal.addedEntries.length, 0);
        assert.equal(secondAttemptSameProposal.skippedProposals.length, 1);

        const reuploadedProposal = { ...p1, id: 'trans_proposal_20260315-001_99' };
        const candidatesAfterReupload = manualProposalImport.buildProposalImportCandidates({
            transactions: [reuploadedProposal, p2],
            year: 2026,
            department: '증진팀',
            existingEntries: firstImport.entries,
            configuredTeams,
        });
        assert.equal(
            candidatesAfterReupload.find(c => c.proposal.approvalNo === '20260315-001').alreadyImported,
            true
        );

        const crossItemAttempt = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: [],
            otherEntries: firstImport.entries,
            selectedProposals: [p1, p2],
            writerName: '가짜담당A',
        });
        assert.equal(crossItemAttempt.addedEntries.length, 1);
        assert.equal(crossItemAttempt.addedEntries[0].sourceApprovalNo, '20260410-002');
        assert.equal(crossItemAttempt.skippedProposals.length, 1);
    });

    it('가져온 수기 행을 삭제하면 가져오기 목록에서 다시 선택 가능해지고 다시 가져올 수 있다', () => {
        const p1 = mixedTransactions[0];
        const firstImport = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: [
                {
                    id: 'typed_1',
                    date: '2026-02-10',
                    writer: '가짜담당A',
                    amount: 35000,
                    description: '가짜 직접 입력 우편료',
                    isPlaceholder: false,
                },
            ],
            selectedProposals: [p1],
            writerName: '가짜담당A',
            idFactory: () => 'imported_row_1',
        });
        assert.equal(firstImport.entries.length, 2);

        const beforeDelete = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            year: 2026,
            department: '증진팀',
            existingEntries: firstImport.entries,
            configuredTeams,
        });
        assert.equal(beforeDelete.find(c => c.proposal.approvalNo === '20260315-001').alreadyImported, true);

        const afterDeleteEntries = firstImport.entries.filter(e => e.id !== 'imported_row_1');
        const afterDeleteCandidates = manualProposalImport.buildProposalImportCandidates({
            transactions: mixedTransactions,
            year: 2026,
            department: '증진팀',
            existingEntries: afterDeleteEntries,
            configuredTeams,
        });
        assert.equal(afterDeleteCandidates.find(c => c.proposal.approvalNo === '20260315-001').alreadyImported, false);

        const reimported = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: afterDeleteEntries,
            selectedProposals: [p1],
            writerName: '가짜담당B',
            idFactory: () => 'imported_row_2',
        });
        assert.equal(reimported.addedEntries.length, 1);
        assert.equal(reimported.addedEntries[0].id, 'imported_row_2');
        assert.equal(reimported.addedEntries[0].writer, '가짜담당B');
        assert.equal(reimported.entries.length, 2);
    });

    it('품의 검수 탭(reconcileBudget)과 1클릭 입력 상태(isProposalEntered)가 sourceApprovalNo로 연결된 수기 행을 정확히 인식하고 결의 행에 영향받지 않는다', () => {
        const p1 = mixedTransactions[0];
        const r1 = mixedTransactions[4];
        const imported = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: [],
            selectedProposals: [p1],
            writerName: '가짜담당A',
        });
        const editedImportedRow = {
            ...imported.addedEntries[0],
            date: '2026-03-18',
            description: '가짜 복사용지 구입 (세부 메모 수정)',
        };

        assert.equal(proposalMatch.isProposalEntered(p1, [editedImportedRow], [p1]), true);

        const reconcileRes = reconcile.resolveReconcileResult(
            'proposal',
            2026,
            [p1, r1],
            [
                {
                    department: '증진',
                    budgetItem: '사무관리비',
                    year: 2026,
                    manualEntries: [editedImportedRow],
                },
            ],
            configuredTeams
        );
        assert.equal(reconcileRes.proposals.length, 1);
        assert.equal(reconcileRes.proposals[0].proposal.approvalNo, '20260315-001');
        assert.equal(reconcileRes.proposals[0].status, 'matched');
        assert.equal(reconcileRes.proposals[0].spendings[0].linkSource, 'linked');
        assert.equal(reconcileRes.unlinkedSpendings.length, 0);
    });
});

describe('ManualEntryModal 실제 컴포넌트 렌더링 및 서버 저장 검증', () => {
    const fakeUser = {
        id: 'u-1',
        username: 'fake_staff',
        name: '가짜담당자',
        role: 'admin',
        team: '증진팀',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-10',
    };

    const proposal1 = makeProposal({
        id: 'p_1',
        approvalNo: '20260315-001',
        date: '2026-03-15',
        year: 2026,
        department: '증진',
        budgetItem: '사무관리비',
        amount: 150000,
        description: '가짜 복사용지 구입',
    });

    const proposal2 = makeProposal({
        id: 'p_2',
        approvalNo: '20260410-002',
        date: '2026-04-10',
        year: 2026,
        department: '증진',
        budgetItem: '사무관리비',
        amount: 120000,
        description: '가짜 프린터 토너 교체',
    });

    const otherDeptProposal = makeProposal({
        id: 'p_other_dept',
        approvalNo: '20260501-099',
        date: '2026-05-01',
        year: 2026,
        department: '회복',
        budgetItem: '사무관리비',
        amount: 77000,
        description: '가짜 회복팀 품의',
    });

    const resolution1 = makeProposal({
        id: 'r_1',
        approvalNo: '20260315-101',
        type: '지출결의',
        date: '2026-03-15',
        year: 2026,
        department: '증진',
        budgetItem: '사무관리비',
        amount: 150000,
        description: '가짜 복사용지 대금 결의',
        sourceDocType: 'resolution',
    });

    it('모달에 품의 대조 열이 없고 지출결의 대조 열·품의에서 가져오기 단추·품의번호 칩·가져오기 목록(이미 가져옴 표시)이 정확히 렌더링된다', () => {
        const existingManualEntries = [
            {
                id: 'm_imported_1',
                date: '2026-03-15',
                writer: '가짜담당자',
                amount: 150000,
                description: '가짜 복사용지 구입',
                isPlaceholder: false,
                approvalNo: '20260315-001',
                sourceApprovalNo: '20260315-001',
                sourceProposalId: 'p_1',
            },
            {
                id: 'm_typed_1',
                date: '2026-02-12',
                writer: '가짜담당자',
                amount: 45000,
                description: '가짜 기존 직접 입력 내역',
                isPlaceholder: false,
            },
        ];

        const html = renderToStaticMarkup(
            React.createElement(ManualEntryModal, {
                isOpen: true,
                onClose: () => {},
                title: '증진팀 - 사무관리비',
                entries: existingManualEntries,
                onSave: async () => {},
                currentUser: fakeUser,
                proposalTransactions: [proposal1, proposal2, otherDeptProposal],
                resolutionTransactions: [resolution1],
                budgetItem: '사무관리비',
                department: '증진팀',
                year: 2026,
                configuredTeams: ['증진팀', '회복팀'],
                initialImportOpen: true,
            })
        );

        assert.doesNotMatch(html, /th-proposal-crosscheck/);
        assert.doesNotMatch(html, /품의 대조/);
        assert.doesNotMatch(html, /proposal-crosscheck-/);

        assert.match(html, /th-resolution-crosscheck/);
        assert.match(html, /지출결의 대조/);
        assert.match(html, /resolution-crosscheck-m_imported_1/);
        assert.match(html, /20260315-101 가짜 복사용지 대금 결의/);

        assert.match(html, /max-w-\[1640px\]/);
        assert.match(html, /open-proposal-import/);
        assert.match(html, /품의에서 가져오기/);
        assert.match(html, /품의 20260315-001에서 가져옴/);
        assert.doesNotMatch(html, /imported-proposal-chip-m_typed_1/);

        assert.match(html, /proposal-import-panel/);
        assert.match(html, /전체 품의 3건/);
        assert.doesNotMatch(html, /2026년 · 증진팀/);
        assert.match(html, /data-testid="proposal-import-item-20260315-001"[^>]*data-already-imported="true"/);
        assert.match(html, /proposal-already-imported-20260315-001/);
        assert.match(html, /이미 가져옴/);
        assert.match(html, /data-testid="proposal-import-item-20260410-002"[^>]*data-already-imported="false"/);
        assert.match(html, /data-testid="proposal-import-item-20260501-099"[^>]*data-already-imported="false"/);
        assert.match(html, /data-testid="proposal-import-dept-20260501-099"[^>]*>회복</);
        assert.match(html, /변경사항 저장/);
    });

    it('가져온 수기 행의 sourceApprovalNo 연결과 종류별 거래 병합이 실서버(server.js) 저장·재조회 후에도 그대로 유지된다', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-import-proposal-e2e-'));
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([
            {
                id: 'staff-1',
                username: 'staff1',
                password: 'TestPassword1!',
                name: '가짜일반직원',
                role: 'user',
                team: '증진팀',
                status: 'active',
            },
        ], null, 2));

        const tmpAttachDir = path.join(tmpDataDir, 'attachments');
        fs.mkdirSync(tmpAttachDir, { recursive: true });
        let serverStderr = '';
        const child = spawn(process.execPath, [path.join(REPO_ROOT, 'server.js')], {
            cwd: REPO_ROOT,
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir, ATTACHMENTS_DIR: tmpAttachDir },
            stdio: ['ignore', 'ignore', 'pipe'],
        });
        child.stderr.on('data', chunk => { serverStderr += chunk.toString(); });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const loginRes = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'staff1', password: 'TestPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const imported = manualProposalImport.importProposalsIntoManualEntries({
                currentEntries: [],
                selectedProposals: [proposal1],
                writerName: '가짜일반직원',
                idFactory: () => 'm_server_1',
            });

            const patchRes = await fetch(`${origin}/api/budget/plans/${encodeURIComponent('2026_증진_사무관리비')}`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({
                    plan: {
                        department: '증진',
                        budgetItem: '사무관리비',
                        categoryGroup: '운영비',
                        source: '구비',
                        category1: '운영비',
                        projectName: '정신건강증진사업',
                        category2: '사무관리비',
                        budgetAmount: 0,
                        year: 2026,
                        manualEntries: imported.entries,
                    },
                }),
            });
            assert.equal(patchRes.status, 200);

            const savedPlans = await (await fetch(`${origin}/api/budget/plans`, { headers })).json();
            const savedEntries = savedPlans['2026_증진_사무관리비'].manualEntries;
            assert.equal(savedEntries.length, 1);
            assert.equal(savedEntries[0].sourceApprovalNo, '20260315-001');
            assert.equal(savedEntries[0].sourceProposalId, 'p_1');
            assert.equal(savedEntries[0].writer, '가짜일반직원');
            assert.equal(savedEntries[0].description, '가짜 복사용지 구입');

            const mergedDocs = budgetImport.mergeTransactionsByYear(
                [proposal1],
                [resolution1],
                budgetYear.getTransactionYear,
                'resolution',
                'proposal'
            );
            assert.equal(mergedDocs.merged.length, 2);
        } catch (err) {
            if (serverStderr) console.error('SERVER_STDERR:', serverStderr);
            throw err;
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
