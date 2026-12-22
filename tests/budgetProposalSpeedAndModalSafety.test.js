import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as esbuild from 'esbuild';
import { transpileGraph } from './caseMeetingTranspile.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBudgetModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-speed-safety-ts-'));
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
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-speed-modal-bundle-'));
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
    proposalMatch,
    reconcile,
    manualProposalImport,
} = await loadBudgetModules();

const ManualEntryModal = await loadManualEntryModalComponent();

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

function generateFakeBulkDataset({
    proposalCount = 4000,
    resolutionCount = 2000,
    manualCount = 800,
} = {}) {
    const teams = ['증진팀', '회복팀', '자살예방센터', '아동청소년팀'];
    const items = ['사무관리비', '홍보물제작비', '사례관리운영사업', '교육강사료', '집단프로그램운영비', '차량유지비'];
    const writers = ['김○○', '이○○', '박○○', '최○○'];
    const years = [2024, 2025, 2026];

    const proposals = [];
    for (let i = 0; i < proposalCount; i++) {
        const year = years[i % years.length];
        const month = (i % 12) + 1;
        const day = (i % 28) + 1;
        const mm = String(month).padStart(2, '0');
        const dd = String(day).padStart(2, '0');
        const approvalNo = `${year}${mm}${dd}-${String((i % 900) + 100)}`;
        proposals.push({
            id: `fake_prop_${year}_${i}`,
            approvalNo,
            type: '지출품의',
            description: `가짜 품의 물품 구입 ${i} 외 ${(i % 4) + 1}건`,
            amount: ((i % 50) + 1) * 10000,
            balance: 0,
            resolutionLink: '결의완료',
            projectCode: `P${(i % 5) + 1}`,
            projectName: '가짜정신건강사업',
            fundingSource: '구비',
            budgetItem: `${items[i % items.length]} 외 ${(i % 3) + 1}건`,
            approvalStatus: '완료',
            writer: writers[i % writers.length],
            date: `${year}-${mm}-${dd}`,
            year,
            month,
            quarter: Math.floor((month - 1) / 3) + 1,
            vendor: `가짜상사_${i % 40}`,
            department: teams[i % teams.length],
            sourceDocType: 'proposal',
        });
    }

    const resolutions = [];
    for (let i = 0; i < resolutionCount; i++) {
        const month = (i % 12) + 1;
        const day = (i % 28) + 1;
        const mm = String(month).padStart(2, '0');
        const dd = String(day).padStart(2, '0');
        resolutions.push({
            id: `fake_res_2026_${i}`,
            approvalNo: `2026${mm}${dd}-R${String(i).padStart(4, '0')}`,
            type: '지출결의',
            description: `가짜 결의 대금 지급 ${i}`,
            amount: ((i % 50) + 1) * 10000,
            balance: 0,
            resolutionLink: '',
            projectCode: 'P1',
            projectName: '가짜정신건강사업',
            fundingSource: '구비',
            budgetItem: items[i % items.length],
            approvalStatus: '완료',
            writer: writers[i % writers.length],
            date: `2026-${mm}-${dd}`,
            year: 2026,
            month,
            quarter: Math.floor((month - 1) / 3) + 1,
            vendor: `가짜상사_${i % 40}`,
            department: teams[i % teams.length],
            sourceDocType: 'resolution',
        });
    }

    const manualEntries = [];
    for (let i = 0; i < manualCount; i++) {
        const src = proposals[i * 2];
        manualEntries.push({
            id: `fake_manual_${i}`,
            date: src.date,
            writer: writers[i % writers.length],
            amount: src.amount,
            description: src.description,
            isPlaceholder: false,
            approvalNo: i % 3 === 0 ? src.approvalNo : undefined,
            sourceApprovalNo: i % 3 === 0 ? src.approvalNo : undefined,
            sourceProposalId: i % 3 === 0 ? src.id : undefined,
        });
    }

    return { teams, items, proposals, resolutions, manualEntries };
}

describe('품의서 불러오기 대량 데이터 성능 및 인덱스 정합성 회귀 검증', () => {
    const dataset = generateFakeBulkDataset({
        proposalCount: 4500,
        resolutionCount: 2500,
        manualCount: 900,
    });

    it('대량 품의 정렬·후보 생성·반복 검색·1000건 일괄 가져오기가 선형 시간 내에 정확히 동작한다', () => {
        const t0 = performance.now();
        const sortedPool = manualProposalImport.extractSortedProposals(
            [...dataset.proposals, ...dataset.resolutions],
            'proposal'
        );
        const candidates = manualProposalImport.buildProposalCandidatesFromSorted(
            sortedPool,
            dataset.manualEntries
        );
        assert.equal(sortedPool.length, 4500);
        assert.equal(candidates.length, 4500);

        const importedCount = candidates.filter(c => c.alreadyImported).length;
        assert.equal(importedCount, 300);

        const queries = ['가짜상사_12', '사무관리비', '자살예방', '202505', '존재하지않는검색어'];
        for (const q of queries) {
            const filtered = manualProposalImport.filterProposalImportCandidates(candidates, q, dataset.teams);
            if (q === '존재하지않는검색어') {
                assert.equal(filtered.length, 0);
            } else {
                assert.ok(filtered.length > 0);
            }
        }

        const toImport = candidates.filter(c => !c.alreadyImported).slice(0, 1000).map(c => c.proposal);
        const importResult = manualProposalImport.importProposalsIntoManualEntries({
            currentEntries: dataset.manualEntries,
            selectedProposals: [...toImport, dataset.proposals[0]],
            writerName: '김○○',
            candidatePool: sortedPool,
        });

        const elapsedMs = performance.now() - t0;
        assert.equal(importResult.addedEntries.length, 1000);
        assert.equal(importResult.skippedProposals.length, 1);
        assert.equal(importResult.entries.length, dataset.manualEntries.length + 1000);
        assert.ok(elapsedMs < 1500, `대량 품의 후보 생성·검색·1000건 일괄 가져오기가 너무 느립니다: ${elapsedMs.toFixed(1)}ms`);
    });

    it('createProposalMatchIndex + matchManualEntriesWithIndex가 기존 matchManualEntriesToProposals와 동일한 결과를 빠르게 반환한다', () => {
        const sampleEntries = [
            ...dataset.manualEntries.slice(0, 600),
            { id: 'blank_ph', date: '2026-03-01', writer: '김○○', amount: 0, description: '', isPlaceholder: true },
            { id: 'date_only_row', date: dataset.resolutions[0].date, writer: '김○○', amount: 9999999, description: '날짜만 일치 테스트', isPlaceholder: false },
            { id: 'amt_only_row', date: '2026-12-31', writer: '김○○', amount: dataset.resolutions[0].amount, description: '금액만 일치 테스트', isPlaceholder: false },
            { id: 'no_match_row', date: '2020-01-01', writer: '김○○', amount: 7777777, description: '일치 없음 테스트', isPlaceholder: false },
        ];

        const t0 = performance.now();
        const idx = proposalMatch.createProposalMatchIndex(
            dataset.resolutions,
            '사무관리비',
            '증진팀',
            dataset.teams
        );
        const fastResults = proposalMatch.matchManualEntriesWithIndex(sampleEntries, idx, '결의 없음');
        const elapsedMs = performance.now() - t0;

        const directResults = proposalMatch.matchManualEntriesToProposals(
            sampleEntries,
            dataset.resolutions,
            '사무관리비',
            '증진팀',
            dataset.teams,
            '결의 없음'
        );

        assert.equal(fastResults.length, directResults.length);
        for (let i = 0; i < fastResults.length; i++) {
            assert.equal(fastResults[i].status, directResults[i].status);
            assert.equal(fastResults[i].badgeText, directResults[i].badgeText);
            assert.equal(fastResults[i].detailText, directResults[i].detailText);
            assert.equal(fastResults[i].matchedCount, directResults[i].matchedCount);
        }
        assert.ok(elapsedMs < 500, `결의 대조 인덱스 매칭이 너무 느립니다: ${elapsedMs.toFixed(1)}ms`);
    });

    it('reconcileBudget 셀 해시 인덱스가 대량 데이터에서도 빠르게 품의-수기 대조를 완료한다', () => {
        const plans = [];
        for (let t = 0; t < dataset.teams.length; t++) {
            for (let m = 0; m < dataset.items.length; m++) {
                plans.push({
                    department: dataset.teams[t],
                    budgetItem: dataset.items[m],
                    year: 2026,
                    manualEntries: dataset.manualEntries.slice((t * 6 + m) * 20, (t * 6 + m + 1) * 20),
                });
            }
        }

        const t0 = performance.now();
        const res = reconcile.reconcileBudget(2026, dataset.proposals, plans, dataset.teams, 'proposal');
        const elapsedMs = performance.now() - t0;

        assert.equal(res.proposals.length, 1500);
        assert.ok(res.proposals.some(r => r.status === 'matched'));
        assert.ok(res.proposals.every(r => r.hasPlan === true));
        assert.ok(elapsedMs < 800, `대량 품의 검수(reconcileBudget)가 너무 느립니다: ${elapsedMs.toFixed(1)}ms`);
    });
});

describe('수기 관리 모달 창 닫힘(비정상 데이터 크래시) 방지 및 목록 가상화 회귀 검증', () => {
    const fakeUser = {
        id: 'u_safe_1',
        username: 'safe_staff',
        name: '김○○',
        role: 'user',
        team: '증진팀',
        status: 'active',
    };

    it('결측·비문자열(null/undefined/숫자) 필드가 섞인 레거시 수기·품의·결의 데이터에서도 크래시 없이 모달과 가져오기 패널이 렌더링된다', () => {
        const dirtyManualEntries = [
            {
                id: undefined,
                date: null,
                writer: null,
                amount: '150000',
                description: 12345,
                isPlaceholder: false,
                approvalNo: 2026031501,
                sourceApprovalNo: 2026031501,
                sourceProposalId: null,
            },
            {
                id: 'dirty_entry_2',
                date: undefined,
                writer: '이○○',
                amount: undefined,
                description: null,
                isPlaceholder: false,
            },
            null,
        ];

        const dirtyProposals = [
            {
                id: null,
                approvalNo: 2026031501,
                type: '지출품의',
                description: null,
                amount: '150000',
                budgetItem: null,
                writer: null,
                date: null,
                year: 2026,
                department: null,
                vendor: 9988,
                sourceDocType: 'proposal',
            },
            {
                id: 'valid_prop_after_dirty',
                approvalNo: '20260401-007',
                type: '지출품의',
                description: '가짜 정상 품의 내역',
                amount: 85000,
                budgetItem: '사무관리비',
                writer: '박○○',
                date: '2026-04-01',
                year: 2026,
                department: '증진팀',
                vendor: '가짜문구',
                sourceDocType: 'proposal',
            },
        ];

        const dirtyResolutions = [
            {
                id: 'dirty_res_1',
                approvalNo: null,
                type: '지출결의',
                description: undefined,
                amount: '150000',
                budgetItem: undefined,
                date: null,
                year: 2026,
                department: undefined,
                sourceDocType: 'resolution',
            },
        ];

        assert.doesNotThrow(() => {
            reconcile.reconcileBudget(
                2026,
                dirtyProposals,
                [{ department: '증진팀', budgetItem: '사무관리비', year: 2026, manualEntries: dirtyManualEntries }],
                ['증진팀'],
                'proposal'
            );
        });

        let html = '';
        assert.doesNotThrow(() => {
            html = renderToStaticMarkup(
                React.createElement(ManualEntryModal, {
                    isOpen: true,
                    onClose: () => {},
                    title: '증진팀 - 사무관리비',
                    entries: dirtyManualEntries,
                    onSave: async () => {},
                    currentUser: fakeUser,
                    proposalTransactions: dirtyProposals,
                    resolutionTransactions: dirtyResolutions,
                    budgetItem: '사무관리비',
                    department: '증진팀',
                    year: 2026,
                    configuredTeams: ['증진팀', '회복팀'],
                    initialImportOpen: true,
                })
            );
        });

        assert.match(html, /proposal-import-panel/);
        assert.match(html, /20260401-007/);
        assert.match(html, /150,000/);
    });

    it('품의 2,500건·수기 600건에서 목록 가상화가 작동해 초기 DOM 행 수를 제한하면서도 전체 건수·합계는 정확히 표시한다', () => {
        const dataset = generateFakeBulkDataset({
            proposalCount: 2500,
            resolutionCount: 800,
            manualCount: 600,
        });
        const expectedManualTotal = dataset.manualEntries.reduce((sum, e) => sum + Number(e.amount), 0);

        const t0 = performance.now();
        const html = renderToStaticMarkup(
            React.createElement(ManualEntryModal, {
                isOpen: true,
                onClose: () => {},
                title: '증진팀 - 사무관리비',
                entries: dataset.manualEntries,
                onSave: async () => {},
                currentUser: fakeUser,
                proposalTransactions: dataset.proposals,
                resolutionTransactions: dataset.resolutions,
                budgetItem: '사무관리비',
                department: '증진팀',
                year: 2026,
                configuredTeams: dataset.teams,
                initialImportOpen: true,
            })
        );
        const renderMs = performance.now() - t0;

        assert.match(html, /전체 품의 2,500건/);
        assert.ok(html.includes(expectedManualTotal.toLocaleString()), '총 지출액 합계가 전체 수기 행 합계와 일치해야 합니다');

        const renderedProposalRows = (html.match(/data-testid="proposal-import-item-/g) || []).length;
        const renderedManualRows = (html.match(/data-manual-entry-id="/g) || []).length;

        assert.ok(
            renderedProposalRows > 0 && renderedProposalRows <= 40,
            `품의 목록 가상화가 작동해 40행 이하만 렌더링되어야 합니다 (실측: ${renderedProposalRows}행)`
        );
        assert.ok(
            renderedManualRows > 0 && renderedManualRows <= 60,
            `수기 테이블 가상화가 작동해 60행 이하만 렌더링되어야 합니다 (실측: ${renderedManualRows}행)`
        );
        assert.ok(renderMs < 500, `대량 모달 초기 렌더링이 너무 느립니다: ${renderMs.toFixed(1)}ms`);
    });
});

describe('서버 /api/budget/transactions 문서유형(docType) 인덱스 필터 및 apiClient 연동 E2E', () => {
    it('연도+docType+fallbackDocType 조합별 필터링, 잘못된 docType 400 차단, 저장 시 인덱스 캐시 무효화가 정확히 동작한다', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-budget-doctype-idx-'));
        const tmpAttachDir = path.join(tmpDataDir, 'attachments');
        fs.mkdirSync(tmpAttachDir, { recursive: true });

        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([
            {
                id: 'staff-speed-1',
                username: 'speedstaff',
                password: 'TestPassword1!',
                name: '김○○',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
        ], null, 2));

        const seededTransactions = [
            {
                id: 'tx_2025_prop_explicit',
                approvalNo: '20250510-001',
                type: '지출품의',
                description: '가짜 2025 명시적 품의',
                amount: 110000,
                date: '2025-05-10',
                year: 2025,
                department: '증진팀',
                budgetItem: '사무관리비',
                writer: '김○○',
                sourceDocType: 'proposal',
            },
            {
                id: 'tx_2025_legacy_untagged',
                approvalNo: '20250610-002',
                type: '지출품의',
                description: '가짜 2025 구버전 미태그 거래',
                amount: 220000,
                date: '2025-06-10',
                year: 2025,
                department: '증진팀',
                budgetItem: '사무관리비',
                writer: '이○○',
            },
            {
                id: 'tx_2025_res_explicit',
                approvalNo: '20250512-R01',
                type: '지출결의',
                description: '가짜 2025 명시적 결의',
                amount: 110000,
                date: '2025-05-12',
                year: 2025,
                department: '증진팀',
                budgetItem: '사무관리비',
                writer: '김○○',
                sourceDocType: 'resolution',
            },
            {
                id: 'tx_2025_manual',
                approvalNo: '',
                type: '수기입력',
                description: '가짜 2025 직접 수기 거래',
                amount: 50000,
                date: '2025-07-01',
                year: 2025,
                department: '증진팀',
                budgetItem: '사무관리비',
                writer: '박○○',
            },
            {
                id: 'tx_2026_prop_explicit',
                approvalNo: '20260301-001',
                type: '지출품의',
                description: '가짜 2026 명시적 품의',
                amount: 330000,
                date: '2026-03-01',
                year: 2026,
                department: '회복팀',
                budgetItem: '교육강사료',
                writer: '최○○',
                sourceDocType: 'proposal',
            },
        ];
        fs.writeFileSync(path.join(tmpDataDir, 'BudgetTransactions.json'), JSON.stringify(seededTransactions, null, 2));

        const graph = transpileGraph(
            ['utils/clientIdentity.ts', 'services/apiClient.ts'],
            {
                'types.mjs': 'export {};',
                'components/caseAnalysis/types.mjs': 'export {};',
            },
            'budget-api-client-doctype-'
        );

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
                body: JSON.stringify({ username: 'speedstaff', password: 'TestPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const badDocTypeRes = await fetch(`${origin}/api/budget/transactions?year=2025&docType=unknown`, { headers });
            assert.equal(badDocTypeRes.status, 400);

            const propFallbackProp = await (
                await fetch(`${origin}/api/budget/transactions?year=2025&docType=proposal&fallbackDocType=proposal`, { headers })
            ).json();
            assert.deepEqual(
                propFallbackProp.map(t => t.id),
                ['tx_2025_prop_explicit', 'tx_2025_legacy_untagged']
            );

            const propFallbackRes = await (
                await fetch(`${origin}/api/budget/transactions?year=2025&docType=proposal&fallbackDocType=resolution`, { headers })
            ).json();
            assert.deepEqual(propFallbackRes.map(t => t.id), ['tx_2025_prop_explicit']);

            const allProposalsAcrossYears = await (
                await fetch(`${origin}/api/budget/transactions?docType=proposal&fallbackDocType=proposal`, { headers })
            ).json();
            assert.deepEqual(
                allProposalsAcrossYears.map(t => t.id),
                ['tx_2025_prop_explicit', 'tx_2025_legacy_untagged', 'tx_2026_prop_explicit']
            );

            const apiClientMod = await graph.importModule('services/apiClient.mjs');
            const requestedUrls = [];
            const prevWindow = globalThis.window;
            const prevFetch = globalThis.fetch;
            globalThis.window = { location: { hostname: '127.0.0.1', origin } };
            globalThis.fetch = async (url, init = {}) => {
                requestedUrls.push(String(url));
                const mergedHeaders = { ...(init.headers || {}), Cookie: cookie, Origin: origin };
                return prevFetch(String(url).startsWith('http') ? url : `${origin}${url}`, {
                    ...init,
                    headers: mergedHeaders,
                });
            };
            try {
                apiClientMod.apiClient.baseUrl = `${origin}/api`;
                apiClientMod.apiClient.serverAvailable = true;
                const viaClient = await apiClientMod.apiClient.getBudgetTransactions(2025, {
                    docType: 'proposal',
                    fallbackDocType: 'resolution',
                });
                assert.deepEqual(viaClient.map(t => t.id), ['tx_2025_prop_explicit']);
                assert.ok(
                    requestedUrls.some(u => u.includes('/budget/transactions?year=2025&docType=proposal&fallbackDocType=resolution')),
                    `apiClient 요청 쿼리가 예상과 다릅니다: ${requestedUrls.join(', ')}`
                );
            } finally {
                globalThis.fetch = prevFetch;
                globalThis.window = prevWindow;
            }

            const updatedList = [
                ...seededTransactions,
                {
                    id: 'tx_2024_prop_added',
                    approvalNo: '20241105-009',
                    type: '지출품의',
                    description: '가짜 2024 신규 추가 품의',
                    amount: 95000,
                    date: '2024-11-05',
                    year: 2024,
                    department: '증진팀',
                    budgetItem: '사무관리비',
                    writer: '김○○',
                    sourceDocType: 'proposal',
                },
            ];
            const postRes = await fetch(`${origin}/api/budget/transactions`, {
                method: 'POST',
                headers,
                body: JSON.stringify(updatedList),
            });
            assert.equal(postRes.status, 200);

            const yearsAfter = await (await fetch(`${origin}/api/budget/transactions/years`, { headers })).json();
            assert.deepEqual(yearsAfter.years, [2026, 2025, 2024]);
            assert.equal(yearsAfter.countsByYear['2024'], 1);

            const prop2024After = await (
                await fetch(`${origin}/api/budget/transactions?year=2024&docType=proposal`, { headers })
            ).json();
            assert.deepEqual(prop2024After.map(t => t.id), ['tx_2024_prop_added']);
        } catch (err) {
            if (serverStderr) console.error('SERVER_STDERR:', serverStderr);
            throw err;
        } finally {
            graph.cleanup();
            child.kill('SIGTERM');
            await new Promise(r => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
