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

async function loadBundledBudgetUi() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-hide-manual-tab-bundle-'));
    const outFile = path.join(tmpDir, 'BudgetBundle.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        xlsx: import.meta.resolve('xlsx'),
    };
    try {
        await esbuild.build({
            stdin: {
                contents: [
                    "export { BudgetPage, ManualEntryModal } from './components/budget/BudgetPage';",
                    "export { refreshOrgConfig } from './services/orgConfig';",
                ].join('\n'),
                resolveDir: REPO_ROOT,
                loader: 'ts',
            },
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
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function loadBudgetDomainModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-hide-manual-tab-domain-'));
    const relPaths = [
        'components/budget/budgetYear.ts',
        'components/budget/reconcile.ts',
        'components/budget/budgetTransactions.ts',
    ];
    try {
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
        const budgetTransactions = await import(
            pathToFileURL(path.join(tmpDir, 'components/budget/budgetTransactions.mjs')).href
        );
        return { budgetTransactions };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const { BudgetPage, ManualEntryModal, refreshOrgConfig } = await loadBundledBudgetUi();
const { budgetTransactions } = await loadBudgetDomainModules();

function extractButtonTexts(html) {
    const buttons = [];
    const buttonRe = /<button\b[^>]*>([\s\S]*?)<\/button>/g;
    let match;
    while ((match = buttonRe.exec(html)) !== null) {
        const plain = match[1]
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (plain) buttons.push(plain);
    }
    return buttons;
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

const fakeAdminUser = {
    id: 'fake-admin-1',
    username: 'fake_admin',
    name: '가짜관리자',
    role: 'admin',
    team: '증진팀',
    status: 'active',
    createdDate: '2026-01-01',
    lastLogin: '2026-12-10',
};

describe('예산관리 기본 화면 수기 내역 탭 제거 및 모달·CLEAR 회귀 검증', () => {
    it('품의 모드 기본 화면에 예산 현황·품의 내역·품의 검수 3개 탭만 렌더링되고 수기 내역 탭 단추는 없다', async () => {
        const origFetch = globalThis.fetch;
        try {
            globalThis.fetch = async () => ({
                ok: true,
                json: async () => ({
                    orgName: '가짜정신건강복지센터',
                    orgShortName: '가짜센터',
                    teams: [{ name: '증진팀', code: 'JJ' }, { name: '회복팀', code: 'HB' }],
                    budgetDocType: 'proposal',
                }),
            });
            await refreshOrgConfig();

            const html = renderToStaticMarkup(
                React.createElement(BudgetPage, {
                    currentUser: fakeAdminUser,
                    showToast: () => {},
                })
            );
            const buttonTexts = extractButtonTexts(html);

            assert.equal(buttonTexts.some(t => t === '예산 현황'), true);
            assert.equal(buttonTexts.some(t => t.startsWith('품의 내역')), true);
            assert.equal(buttonTexts.some(t => t.startsWith('품의 검수')), true);
            assert.equal(buttonTexts.some(t => t.includes('수기 내역')), false);
            assert.doesNotMatch(html, /수기 내역\s*<span/);
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    it('결의서 모드 기본 화면에서도 예산 현황·결의서 내역 2개 탭만 렌더링되고 수기 내역·품의 검수 탭 단추는 없다', async () => {
        const origFetch = globalThis.fetch;
        try {
            globalThis.fetch = async () => ({
                ok: true,
                json: async () => ({
                    orgName: '가짜정신건강복지센터',
                    orgShortName: '가짜센터',
                    teams: [{ name: '증진팀', code: 'JJ' }],
                    budgetDocType: 'resolution',
                }),
            });
            await refreshOrgConfig();

            const html = renderToStaticMarkup(
                React.createElement(BudgetPage, {
                    currentUser: fakeAdminUser,
                    showToast: () => {},
                })
            );
            const buttonTexts = extractButtonTexts(html);

            assert.equal(buttonTexts.some(t => t === '예산 현황'), true);
            assert.equal(buttonTexts.some(t => t.startsWith('결의서 내역')), true);
            assert.equal(buttonTexts.some(t => t.includes('수기 내역')), false);
            assert.equal(buttonTexts.some(t => t.startsWith('품의 검수')), false);

            globalThis.fetch = async () => ({
                ok: true,
                json: async () => ({
                    orgName: '가짜정신건강복지센터',
                    orgShortName: '가짜센터',
                    teams: [{ name: '증진팀', code: 'JJ' }],
                    budgetDocType: 'proposal',
                }),
            });
            await refreshOrgConfig();
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    it('수기 관리 모달이 그대로 열리고 수기 행 수정·추가·저장 및 CLEAR(수기 내역 포함 전체 초기화·타 연도 보존)가 실서버에서 정상 동작한다', async () => {
        const initialEntries = [
            {
                id: 'm_edit_target',
                date: '2026-03-18',
                writer: '가짜담당A',
                amount: 120000,
                description: '가짜 수정 전 소모품',
                isPlaceholder: false,
            },
        ];
        const fakeProposal = {
            id: 'tx_prop_1',
            approvalNo: '20260318-001',
            type: '지출품의',
            description: '가짜 사무용품 품의',
            amount: 120000,
            balance: 0,
            resolutionLink: '결의완료',
            projectCode: 'P01',
            projectName: '정신건강증진사업',
            fundingSource: '구비',
            budgetItem: '사무관리비',
            approvalStatus: '완료',
            writer: '가짜담당A',
            date: '2026-03-18',
            year: 2026,
            month: 3,
            quarter: 1,
            vendor: '가짜문구',
            department: '증진',
            sourceDocType: 'proposal',
        };

        const modalHtml = renderToStaticMarkup(
            React.createElement(ManualEntryModal, {
                isOpen: true,
                onClose: () => {},
                title: '증진팀 - 사무관리비',
                entries: initialEntries,
                onSave: async () => {},
                currentUser: fakeAdminUser,
                proposalTransactions: [fakeProposal],
                resolutionTransactions: [],
                budgetItem: '사무관리비',
                department: '증진팀',
                year: 2026,
                configuredTeams: ['증진팀', '회복팀'],
            })
        );

        assert.match(modalHtml, /증진팀 - 사무관리비/);
        assert.match(modalHtml, /가짜 수정 전 소모품/);
        assert.match(modalHtml, /120,000/);
        assert.match(modalHtml, /open-proposal-import/);
        assert.match(modalHtml, /품의에서 가져오기/);
        assert.match(modalHtml, /th-resolution-crosscheck/);
        assert.match(modalHtml, /delete-manual-entry-m_edit_target/);
        assert.match(modalHtml, /변경사항 저장/);

        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-hide-manual-tab-e2e-'));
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

            const seedTx = [
                fakeProposal,
                {
                    ...fakeProposal,
                    id: 'tx_prop_2025',
                    approvalNo: '20251012-001',
                    date: '2025-10-12',
                    year: 2025,
                    month: 10,
                    quarter: 4,
                    amount: 55000,
                    description: '가짜 2025년 품의',
                },
            ];
            const seedPlans = {
                '2026_증진_사무관리비': {
                    department: '증진',
                    budgetItem: '사무관리비',
                    categoryGroup: '운영비',
                    source: '구비',
                    category1: '운영비',
                    projectName: '정신건강증진사업',
                    category2: '사무관리비',
                    budgetAmount: 2000000,
                    year: 2026,
                    manualEntries: initialEntries.map(({ isPlaceholder, ...rest }) => rest),
                },
                '2025_증진_사무관리비': {
                    department: '증진',
                    budgetItem: '사무관리비',
                    categoryGroup: '운영비',
                    source: '구비',
                    category1: '운영비',
                    projectName: '정신건강증진사업',
                    category2: '사무관리비',
                    budgetAmount: 1500000,
                    year: 2025,
                    manualEntries: [
                        { id: 'm_2025_keep', date: '2025-10-15', writer: '가짜담당A', amount: 55000, description: '가짜 2025년 수기' },
                    ],
                },
            };

            assert.equal((await fetch(`${origin}/api/budget/transactions`, { method: 'POST', headers, body: JSON.stringify(seedTx) })).status, 200);
            assert.equal((await fetch(`${origin}/api/budget/plans`, { method: 'POST', headers, body: JSON.stringify(seedPlans) })).status, 200);

            const loadedBeforeEdit = await (await fetch(`${origin}/api/budget/plans`, { headers })).json();
            const targetPlan = loadedBeforeEdit['2026_증진_사무관리비'];
            const updatedManualEntries = [
                {
                    id: 'm_edit_target',
                    date: '2026-03-18',
                    writer: '가짜담당A',
                    amount: 135000,
                    description: '가짜 모달에서 수정한 소모품',
                },
                {
                    id: 'm_added_in_modal',
                    date: '2026-04-05',
                    writer: '가짜예산담당',
                    amount: 65000,
                    description: '가짜 모달에서 추가한 우편료',
                },
            ];

            const patchRes = await fetch(`${origin}/api/budget/plans/${encodeURIComponent('2026_증진_사무관리비')}`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({
                    ...targetPlan,
                    manualEntries: updatedManualEntries,
                    version: targetPlan.version,
                }),
            });
            assert.equal(patchRes.status, 200);

            let localPlans = await (await fetch(`${origin}/api/budget/plans`, { headers })).json();
            assert.equal(localPlans['2026_증진_사무관리비'].manualEntries.length, 2);
            assert.equal(localPlans['2026_증진_사무관리비'].manualEntries[0].amount, 135000);
            assert.equal(localPlans['2026_증진_사무관리비'].manualEntries[0].description, '가짜 모달에서 수정한 소모품');
            assert.equal(localPlans['2026_증진_사무관리비'].manualEntries[1].description, '가짜 모달에서 추가한 우편료');
            assert.equal(budgetTransactions.countManualEntriesForYear(localPlans, 2026), 2);

            let localTx = seedTx;
            let localUploadDate = '2026. 12. 10. (업로더: 가짜예산담당)';

            const clearResult = await budgetTransactions.clearYearTransactionsWorkflow({
                transactions: localTx,
                plans: localPlans,
                selectedYear: 2026,
                uploadDate: localUploadDate,
                uploaderName: '가짜예산담당',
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
                        const r = await fetch(`${origin}/api/budget/transactions`, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(txs),
                        });
                        assert.equal(r.status, 200);
                        return r.json();
                    },
                    patchPlan: async (key, plan, expectedVersion) => {
                        const r = await fetch(`${origin}/api/budget/plans/${encodeURIComponent(key)}`, {
                            method: 'PATCH',
                            headers,
                            body: JSON.stringify({ ...plan, version: expectedVersion }),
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

            assert.equal(clearResult.ok, true);
            assert.equal(clearResult.removedCount, 1);
            assert.equal(clearResult.removedManualCount, 2);

            const reloadedTx = await (await fetch(`${origin}/api/budget/transactions`, { headers })).json();
            const reloadedPlans = await (await fetch(`${origin}/api/budget/plans`, { headers })).json();

            assert.deepEqual(reloadedTx.map(t => t.id), ['tx_prop_2025']);
            assert.deepEqual(reloadedPlans['2026_증진_사무관리비'].manualEntries, []);
            assert.equal(reloadedPlans['2026_증진_사무관리비'].budgetAmount, 2000000);
            assert.equal(budgetTransactions.countManualEntriesForYear(reloadedPlans, 2026), 0);
            assert.equal(reloadedPlans['2025_증진_사무관리비'].manualEntries.length, 1);
            assert.equal(reloadedPlans['2025_증진_사무관리비'].budgetAmount, 1500000);
        } finally {
            child.kill('SIGTERM');
            await new Promise(r => (child.exitCode !== null ? r() : child.once('exit', r)));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
