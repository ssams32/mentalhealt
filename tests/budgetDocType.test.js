import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

async function loadTsModule(relPath, stubs = {}) {
    const src = fs.readFileSync(path.join(__dirname, relPath), 'utf8');
    const { outputText } = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-doctype-'));
    for (const [stubRel, stubCode] of Object.entries(stubs)) {
        const stubPath = path.join(tmpDir, stubRel);
        fs.mkdirSync(path.dirname(stubPath), { recursive: true });
        fs.writeFileSync(stubPath, stubCode);
    }
    const targetSubdir = Object.keys(stubs).some((k) => k.startsWith('../')) ? 'sub' : '';
    const modDir = targetSubdir ? path.join(tmpDir, targetSubdir) : tmpDir;
    fs.mkdirSync(modDir, { recursive: true });
    let code = outputText;
    for (const stubRel of Object.keys(stubs)) {
        const bare = stubRel.replace(/\.mjs$/, '');
        code = code.replaceAll(`'${bare}'`, `'${stubRel}'`).replaceAll(`"${bare}"`, `"${stubRel}"`);
    }
    const tmpFile = path.join(modDir, `${path.basename(relPath, '.ts')}.mjs`);
    fs.writeFileSync(tmpFile, code);
    const mod = await import(pathToFileURL(tmpFile).href);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return mod;
}

const budgetDocType = await loadTsModule('../components/budget/budgetDocType.ts');
const budgetImport = await loadTsModule('../components/budget/budgetImport.ts');

async function loadOrgConfigDirect() {
    const src = fs.readFileSync(path.join(repoRoot, 'services/orgConfig.ts'), 'utf8');
    const patched = src.replace("from '../constants'", "from './constants.mjs'");
    const { outputText } = ts.transpileModule(patched, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgconfig-'));
    fs.writeFileSync(path.join(tmpDir, 'constants.mjs'), `
export const TEAM_CODES = { '증진팀': 'JJ', '회복팀': 'HB' };
export const TEAMS_CONFIG = {};
export const ICHEON_REGIONS = ['기타'];
export const REFERRAL_PATH_OPTIONS = ['기타'];
`);
    const tmpFile = path.join(tmpDir, 'orgConfig.mjs');
    fs.writeFileSync(tmpFile, outputText);
    const mod = await import(pathToFileURL(tmpFile).href);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return mod;
}

const orgConfigMod = await loadOrgConfigDirect();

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
        } catch {
            // retry
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start on port ${port}`);
}

describe('orgConfig budgetDocType defaults and sanitization', () => {
    it('defaults to proposal when budgetDocType is omitted or invalid', () => {
        assert.equal(orgConfigMod.getBudgetDocType(), 'proposal');
        assert.equal(orgConfigMod.normalizeBudgetDocType(undefined), 'proposal');
        assert.equal(orgConfigMod.normalizeBudgetDocType('unknown'), 'proposal');

        const cleaned = orgConfigMod.sanitizeOrgSettings({
            orgName: '정읍센터',
            orgShortName: '정읍',
            teams: [{ name: '증진팀', code: 'JJ' }],
        });
        assert.equal(cleaned.budgetDocType, 'proposal');
    });

    it('preserves explicitly saved resolution value in sanitizeOrgSettings', () => {
        const full = orgConfigMod.sanitizeOrgSettings({
            orgName: '정읍센터',
            orgShortName: '정읍',
            teams: [{ name: '증진팀', code: 'JJ' }],
            budgetDocType: 'resolution',
        });
        assert.equal(full.budgetDocType, 'resolution');

        const minimal = orgConfigMod.sanitizeOrgSettings({
            orgName: '정읍센터',
            orgShortName: '정읍',
            setupCompleted: true,
            budgetDocType: 'resolution',
        });
        assert.equal(minimal.budgetDocType, 'resolution');
    });

    it('updates cached getBudgetDocType when refreshOrgConfig fetches resolution', async () => {
        const origFetch = globalThis.fetch;
        try {
            globalThis.fetch = async () => ({
                ok: true,
                json: async () => ({
                    orgName: '정읍센터',
                    orgShortName: '정읍',
                    teams: [{ name: '증진팀', code: 'JJ' }],
                    budgetDocType: 'resolution',
                }),
            });
            await orgConfigMod.refreshOrgConfig();
            assert.equal(orgConfigMod.getBudgetDocType(), 'resolution');
        } finally {
            globalThis.fetch = origFetch;
        }
    });
});

describe('budgetDocType labels and sample upload rows', () => {
    it('returns proposal and resolution labels and sample filenames', () => {
        const proposal = budgetDocType.getBudgetDocLabels('proposal');
        assert.equal(proposal.historyTab, '품의 내역');
        assert.equal(proposal.sumColumn, '품의 합계');
        assert.equal(proposal.sampleFileName, '예산_품의_업로드_샘플양식.xlsx');

        const resolution = budgetDocType.getBudgetDocLabels('resolution');
        assert.equal(resolution.historyTab, '결의서 내역');
        assert.equal(resolution.sumColumn, '결의서 합계');
        assert.equal(resolution.sampleFileName, '예산_결의서_업로드_샘플양식.xlsx');
        assert.ok(resolution.emptyUploadToast.includes('결의서'));
    });

    it('includes all required columns in sample rows for both proposal and resolution', () => {
        const proposalRows = budgetImport.buildBudgetUploadSampleRows(2026, 'proposal');
        assert.ok(proposalRows.length >= 2);
        const proposalHeaders = proposalRows[0];
        assert.notEqual(proposalHeaders.indexOf('품의번호'), -1);
        assert.notEqual(proposalHeaders.indexOf('품의금액'), -1);
        assert.notEqual(proposalHeaders.indexOf('예산과목'), -1);
        assert.equal(proposalRows[1][proposalHeaders.indexOf('품의유형')], '지출품의');

        const resolutionRows = budgetImport.buildBudgetUploadSampleRows(2026, 'resolution');
        assert.ok(resolutionRows.length >= 2);
        const resolutionHeaders = resolutionRows[0];
        assert.notEqual(resolutionHeaders.indexOf('결의번호'), -1);
        assert.notEqual(resolutionHeaders.indexOf('지출금액'), -1);
        assert.notEqual(resolutionHeaders.indexOf('예산과목'), -1);
        assert.equal(resolutionRows[1][resolutionHeaders.indexOf('결의유형')], '지출결의');
    });
});

describe('resolution mode execution and ratio calculation without manual entries', () => {
    it('uses uploaded resolution totals for execution, balance, and ratio even when manualEntries is empty', () => {
        const metrics = budgetDocType.computeItemBudgetMetrics('resolution', 1000000, 0, 350000);
        assert.equal(metrics.execution, 350000);
        assert.equal(metrics.balance, 650000);
        assert.equal(metrics.ratio, 35);
    });

    it('keeps proposal mode driven by manual execution', () => {
        const metrics = budgetDocType.computeItemBudgetMetrics('proposal', 1000000, 200000, 350000);
        assert.equal(metrics.execution, 200000);
        assert.equal(metrics.balance, 800000);
        assert.equal(metrics.ratio, 20);
    });
});

describe('server /api/settings budgetDocType persistence', () => {
    it('defaults to proposal, saves and reloads resolution, and rejects invalid values', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-settings-'));
        const adminUser = {
            id: 'admin-test',
            username: 'admin',
            password: 'TestPassword1!',
            name: '관리자',
            role: 'admin',
            department: '증진팀',
        };
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([adminUser], null, 2));

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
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
            const setCookie = loginRes.headers.get('set-cookie') || '';
            const sessionCookie = setCookie.split(';')[0];
            assert.ok(sessionCookie.startsWith('mind_session='));

            const authHeaders = {
                'Content-Type': 'application/json',
                Origin: origin,
                Cookie: sessionCookie,
            };

            const initialRes = await fetch(`${origin}/api/settings`, { headers: authHeaders });
            assert.equal(initialRes.status, 200);
            const initial = await initialRes.json();
            assert.equal(initial.budgetDocType, 'proposal');

            const invalidRes = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: authHeaders,
                body: JSON.stringify({ budgetDocType: 'invalid' }),
            });
            assert.equal(invalidRes.status, 400);

            const saveRes = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers: authHeaders,
                body: JSON.stringify({ budgetDocType: 'resolution' }),
            });
            assert.equal(saveRes.status, 200);
            const saved = await saveRes.json();
            assert.equal(saved.settings.budgetDocType, 'resolution');

            const reloadRes = await fetch(`${origin}/api/settings`, { headers: authHeaders });
            assert.equal(reloadRes.status, 200);
            const reloaded = await reloadRes.json();
            assert.equal(reloaded.budgetDocType, 'resolution');
        } finally {
            child.kill('SIGTERM');
            await new Promise((r) => child.once('exit', r));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
