import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { hashPassword } from '../server/auth/passwordHash.js';
import {
    OCRO_COMMIT_SHA,
    OCRO_GITHUB_REPO,
    OCRO_RUNTIME_FILE_LIST,
} from '../server/ocro/ocroFiles.js';
import { fetchOcroRuntime } from '../server/ocro/fetchOcroRuntime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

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

async function waitForServer(baseUrl, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Server at ${baseUrl} did not start within ${timeoutMs}ms`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) {
        child.kill('SIGKILL');
    }
}

function rawHttpGet(port, rawPath, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: '127.0.0.1',
                port,
                method: 'GET',
                path: rawPath,
                headers,
            },
            (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body: Buffer.concat(chunks),
                    });
                });
            },
        );
        req.on('error', reject);
        req.end();
    });
}

function md5Hex(buf) {
    return crypto.createHash('md5').update(buf).digest('hex');
}

function populateSyntheticOcroBundle(rootDir) {
    const expectedMd5 = new Map();
    for (const relPath of OCRO_RUNTIME_FILE_LIST) {
        const fullPath = path.join(rootDir, ...relPath.split('/'));
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        const content =
            relPath === 'index.html'
                ? Buffer.from('<!DOCTYPE html><html lang="ko"><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'none\';"></head><body>OCRO Test</body></html>\n', 'utf8')
                : Buffer.from(`/* synthetic ${relPath} */\nwindow.__OCRO_FILE__ = ${JSON.stringify(relPath)};\n`, 'utf8');
        fs.writeFileSync(fullPath, content);
        expectedMd5.set(relPath, md5Hex(content));
    }
    return expectedMd5;
}

function seedTestDataDir(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const users = [
        {
            id: 'u-admin',
            username: 'admin_test',
            password: hashPassword('AdminPass2026!'),
            name: '김○○',
            role: 'admin',
            team: '증진팀',
            status: 'active',
        },
        {
            id: 'u-manager',
            username: 'manager_test',
            password: hashPassword('ManagerPass2026!'),
            name: '이○○',
            role: 'manager',
            team: '증진팀',
            status: 'active',
        },
        {
            id: 'u-staff',
            username: 'staff_test',
            password: hashPassword('StaffPass2026!'),
            name: '박○○',
            role: 'user',
            team: '회복팀',
            status: 'active',
        },
    ];
    fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
    fs.writeFileSync(
        path.join(dataDir, 'Settings.json'),
        JSON.stringify({
            setupCompleted: true,
            orgName: '테스트센터',
            teams: [
                { name: '증진팀', code: 'JJ' },
                { name: '회복팀', code: 'HB' },
            ],
        }),
    );
    fs.writeFileSync(path.join(dataDir, 'Referrals.json'), '[]');
    fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), '[]');
}

async function loginAndGetCookie(baseUrl, username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
        },
        body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
}

describe('OCRO admin-only embed (/ocro/, traversal defense, build fetcher, and Sidebar visibility)', () => {
    it('defines the exact 47 whitelisted runtime files and pinned OCRO repository/commit', () => {
        assert.equal(OCRO_GITHUB_REPO, 'ssams32/offline-counseling-record-organizer');
        assert.equal(OCRO_COMMIT_SHA, 'ca3fdc159c825f62f3a06a83d82003439efd3cb6');
        assert.equal(OCRO_RUNTIME_FILE_LIST.length, 47);
        assert.equal(new Set(OCRO_RUNTIME_FILE_LIST).size, 47);
    });

    it('blocks unauthenticated and non-admin requests, serves exact bytes with security/cache headers to admins, and blocks ../ and symlink escapes', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-embed-server-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        const ocroDir = path.join(tmpRoot, 'ocro-public');
        fs.mkdirSync(attDir, { recursive: true });
        fs.mkdirSync(ocroDir, { recursive: true });

        seedTestDataDir(dataDir);
        const expectedMd5 = populateSyntheticOcroBundle(ocroDir);

        fs.writeFileSync(path.join(ocroDir, 'README.md'), 'NON_WHITELISTED_INTERNAL_DOC');
        const outsideSecretPath = path.join(tmpRoot, 'outside-secret.txt');
        fs.writeFileSync(outsideSecretPath, 'OUTSIDE_SECRET_CONTENT');

        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                OCRO_DIR: ocroDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(baseUrl);

            const unauthIndex = await fetch(`${baseUrl}/ocro/`, { redirect: 'manual' });
            assert.equal(unauthIndex.status, 401);
            assert.equal(unauthIndex.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(unauthIndex.headers.get('referrer-policy'), 'no-referrer');

            const unauthAsset = await fetch(`${baseUrl}/ocro/app.js?v=wave33`);
            assert.equal(unauthAsset.status, 401);

            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const managerCookie = await loginAndGetCookie(baseUrl, 'manager_test', 'ManagerPass2026!');
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_test', 'AdminPass2026!');

            for (const cookie of [staffCookie, managerCookie]) {
                const resRoot = await fetch(`${baseUrl}/ocro/`, {
                    headers: { Cookie: cookie },
                    redirect: 'manual',
                });
                assert.equal(resRoot.status, 403);
                const resJs = await fetch(`${baseUrl}/ocro/app.js?v=wave33`, {
                    headers: { Cookie: cookie },
                });
                assert.equal(resJs.status, 403);
            }

            const slashRedirect = await fetch(`${baseUrl}/ocro`, {
                headers: { Cookie: adminCookie },
                redirect: 'manual',
            });
            assert.equal(slashRedirect.status, 302);
            assert.equal(slashRedirect.headers.get('location'), '/ocro/');

            const indexRes = await fetch(`${baseUrl}/ocro/`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(indexRes.status, 200);
            assert.equal(indexRes.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(indexRes.headers.get('referrer-policy'), 'no-referrer');
            assert.equal(indexRes.headers.get('cache-control'), 'no-cache');
            const indexBuf = Buffer.from(await indexRes.arrayBuffer());
            assert.equal(md5Hex(indexBuf), expectedMd5.get('index.html'));

            for (const sampleFile of [
                'styles.css',
                'app.js',
                'data/templates.js',
                'engine/organizer.js',
                'vendor/onnxruntime-web/ort-bundle.js',
            ]) {
                const assetRes = await fetch(`${baseUrl}/ocro/${sampleFile}?v=wave33`, {
                    headers: { Cookie: adminCookie },
                });
                assert.equal(assetRes.status, 200, `Expected 200 for ${sampleFile}`);
                assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');
                assert.equal(assetRes.headers.get('referrer-policy'), 'no-referrer');
                const buf = Buffer.from(await assetRes.arrayBuffer());
                assert.equal(md5Hex(buf), expectedMd5.get(sampleFile));
            }

            const nonWhitelisted = await fetch(`${baseUrl}/ocro/README.md`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(nonWhitelisted.status, 404);
            assert.equal((await nonWhitelisted.text()).includes('NON_WHITELISTED_INTERNAL_DOC'), false);

            const postMethod = await fetch(`${baseUrl}/ocro/`, {
                method: 'POST',
                headers: { Cookie: adminCookie, Origin: baseUrl },
            });
            assert.equal(postMethod.status, 405);

            const traversalPaths = [
                '/ocro/../package.json',
                '/ocro/../index.html',
                '/ocro/data/../../server.js',
                '/ocro/..%2fpackage.json',
                '/ocro/..%2Findex.html',
                '/ocro/%2e%2e/package.json',
                '/ocro/%252e%252e/package.json',
                '/ocro/..%5cpackage.json',
            ];
            for (const badPath of traversalPaths) {
                const rawRes = await rawHttpGet(port, badPath, { Cookie: adminCookie });
                assert.equal(rawRes.status, 403, `Expected 403 for traversal path ${badPath}, got ${rawRes.status}`);
            }

            fs.unlinkSync(path.join(ocroDir, 'styles.css'));
            fs.symlinkSync(outsideSecretPath, path.join(ocroDir, 'styles.css'));
            const symlinkEscape = await fetch(`${baseUrl}/ocro/styles.css`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(symlinkEscape.status, 403);
            assert.equal((await symlinkEscape.text()).includes('OUTSIDE_SECRET_CONTENT'), false);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('returns 404 with OCRO_DIR guidance message for admin when OCRO_DIR is absent while still blocking non-admins', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-missing-dir-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(attDir, { recursive: true });
        seedTestDataDir(dataDir);

        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                OCRO_DIR: path.join(tmpRoot, 'does-not-exist'),
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(baseUrl);

            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const staffRes = await fetch(`${baseUrl}/ocro/`, { headers: { Cookie: staffCookie } });
            assert.equal(staffRes.status, 403);

            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_test', 'AdminPass2026!');
            const adminRes = await fetch(`${baseUrl}/ocro/`, { headers: { Cookie: adminCookie } });
            assert.equal(adminRes.status, 404);
            const text = await adminRes.text();
            assert.match(text, /OCRO_DIR/);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('skips cleanly without OCRO_GITHUB_TOKEN, extracts only the 47 whitelisted files with token, and keeps token out of Dockerfile runner stage', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-build-fetch-'));
        try {
            const warnings = [];
            const emptyOutDir = path.join(tmpRoot, 'empty-out');
            const skippedResult = await fetchOcroRuntime({
                targetDir: emptyOutDir,
                token: '',
                logger: { warn: (m) => warnings.push(m), log: () => {} },
            });
            assert.equal(skippedResult.skipped, true);
            assert.equal(skippedResult.copiedCount, 0);
            assert.equal(warnings.length, 1);
            assert.deepEqual(fs.readdirSync(emptyOutDir), []);

            const archiveSrcRoot = path.join(tmpRoot, 'tar-src', `ssams32-offline-counseling-record-organizer-${OCRO_COMMIT_SHA.slice(0, 7)}`);
            const expectedMd5 = populateSyntheticOcroBundle(archiveSrcRoot);
            fs.writeFileSync(path.join(archiveSrcRoot, 'README.md'), 'SHOULD_NOT_BE_COPIED');
            fs.writeFileSync(path.join(archiveSrcRoot, 'analyze_tables.py'), 'print("exclude")');

            const tarballPath = path.join(tmpRoot, 'repo.tar.gz');
            const tarCreate = spawnSync('tar', ['-czf', tarballPath, '-C', path.join(tmpRoot, 'tar-src'), '.'], {
                encoding: 'utf8',
            });
            assert.equal(tarCreate.status, 0);

            let receivedAuthHeader = '';
            const tarServer = http.createServer((req, res) => {
                receivedAuthHeader = req.headers.authorization || '';
                res.writeHead(200, { 'Content-Type': 'application/gzip' });
                fs.createReadStream(tarballPath).pipe(res);
            });
            await new Promise((resolve) => tarServer.listen(0, '127.0.0.1', resolve));
            const tarPort = tarServer.address().port;

            try {
                const populatedOutDir = path.join(tmpRoot, 'populated-out');
                const fetchedResult = await fetchOcroRuntime({
                    targetDir: populatedOutDir,
                    token: 'fake-build-only-token',
                    tarballUrl: `http://127.0.0.1:${tarPort}/tarball`,
                    logger: { warn: () => {}, log: () => {} },
                });
                assert.equal(fetchedResult.skipped, false);
                assert.equal(fetchedResult.copiedCount, 47);
                assert.equal(receivedAuthHeader, 'Bearer fake-build-only-token');
                assert.equal(fs.existsSync(path.join(populatedOutDir, 'README.md')), false);
                assert.equal(fs.existsSync(path.join(populatedOutDir, 'analyze_tables.py')), false);

                for (const relPath of OCRO_RUNTIME_FILE_LIST) {
                    const copiedPath = path.join(populatedOutDir, ...relPath.split('/'));
                    assert.equal(fs.existsSync(copiedPath), true, `Missing copied file ${relPath}`);
                    assert.equal(md5Hex(fs.readFileSync(copiedPath)), expectedMd5.get(relPath));
                }
            } finally {
                await new Promise((resolve) => tarServer.close(resolve));
            }

            const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
            const runnerSplit = dockerfile.split(/FROM\s+node:20-alpine\s+AS\s+runner/i);
            assert.equal(runnerSplit.length, 2);
            const [builderStage, runnerStage] = runnerSplit;
            assert.match(builderStage, /ARG\s+OCRO_GITHUB_TOKEN/);
            assert.doesNotMatch(runnerStage, /OCRO_GITHUB_TOKEN/);
            assert.match(runnerStage, /COPY\s+--from=builder\s+\/app\/ocro-dist\s+\.\/ocro/);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('renders 상담기록 정리기 inside the 엠히스 보조도구 group with matching style only for admin and hides it for non-admin roles', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-sidebar-test-'));
        try {
            const reactUrl = pathToFileURL(require.resolve('react')).href;
            const lucideUrl = pathToFileURL(require.resolve('lucide-react')).href;

            const stubs = {
                'services/orgConfig.mjs': `
                    export const getOrgShortName = () => '테스트센터';
                    export const getOrgConfig = () => ({ suicideAccessScope: 'all_staff' });
                `,
                'shared/referralDomain.mjs': `
                    export const REFERRAL_PATH_OPTIONS = [];
                `,
                'shared/suicideAccess.mjs': `
                    export const SUICIDE_DISPOSAL_PROOF_OPTIONS = [];
                    export const canViewSuicideOverview = () => true;
                    export const normalizeSuicideAccessScope = (v) => v || 'all_staff';
                `,
                'components/notifications/NotificationBell.mjs': `
                    export function NotificationBell() { return null; }
                `,
            };
            for (const [relStub, code] of Object.entries(stubs)) {
                const stubPath = path.join(tmpDir, relStub);
                fs.mkdirSync(path.dirname(stubPath), { recursive: true });
                fs.writeFileSync(stubPath, code);
            }

            const compileTs = (relPath) => {
                const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
                const { outputText } = ts.transpileModule(src, {
                    compilerOptions: {
                        module: ts.ModuleKind.ESNext,
                        target: ts.ScriptTarget.ES2022,
                        jsx: ts.JsxEmit.React,
                    },
                });
                const rewritten = outputText
                    .replace(/from\s+['"]react['"]/g, `from '${reactUrl}'`)
                    .replace(/from\s+['"]lucide-react['"]/g, `from '${lucideUrl}'`)
                    .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, spec) => `from '${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}'`);
                const outPath = path.join(tmpDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, rewritten);
                return outPath;
            };

            compileTs('types.ts');
            compileTs('constants.ts');
            compileTs('utils/releaseNotes.ts');
            compileTs('utils/permissionFlags.ts');
            const sidebarPath = compileTs('components/layout/Sidebar.tsx');
            const { default: Sidebar } = await import(pathToFileURL(sidebarPath).href);

            const baseProps = {
                activePage: 'home',
                setActivePage: () => {},
                onLogout: () => {},
            };
            const adminUser = {
                id: 'admin-1',
                username: 'admin1',
                name: '김○○',
                role: 'admin',
                team: '증진팀',
                status: 'active',
                createdDate: '2026-12-28',
                lastLogin: '',
            };

            const extractToolsSection = (html) => {
                const match = html.match(/<p[^>]*>엠히스 보조도구<\/p>([\s\S]*?)<\/div>\s*<\/nav>/);
                assert.ok(match, 'Expected 엠히스 보조도구 group inside <nav>');
                return match[1];
            };

            const extractButtonClasses = (sectionHtml) =>
                Array.from(sectionHtml.matchAll(/<button\s+class="([^"]+)"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>\s*<\/button>/g)).map(
                    ([, className, label]) => ({ label, className }),
                );

            const adminHtml = renderToStaticMarkup(
                React.createElement(Sidebar, {
                    ...baseProps,
                    currentUser: adminUser,
                }),
            );
            const adminToolsHtml = extractToolsSection(adminHtml);
            const adminToolButtons = extractButtonClasses(adminToolsHtml);
            assert.deepEqual(
                adminToolButtons.map((b) => b.label),
                ['MSE 보조도구', '가계도 보조도구', '상담기록 정리기'],
            );
            assert.equal(adminToolButtons[2].className, adminToolButtons[0].className);
            assert.equal(adminToolButtons[2].className, adminToolButtons[1].className);

            const afterNavHtml = adminHtml.split('</nav>')[1] || '';
            assert.match(afterNavHtml, /관리자 페이지/);
            assert.doesNotMatch(afterNavHtml, /상담기록 정리기/);

            const activeOcroButtons = extractButtonClasses(
                extractToolsSection(
                    renderToStaticMarkup(
                        React.createElement(Sidebar, {
                            ...baseProps,
                            activePage: 'ocroOrganizer',
                            currentUser: adminUser,
                        }),
                    ),
                ),
            );
            const activeMseButtons = extractButtonClasses(
                extractToolsSection(
                    renderToStaticMarkup(
                        React.createElement(Sidebar, {
                            ...baseProps,
                            activePage: 'mseAssistant',
                            currentUser: adminUser,
                        }),
                    ),
                ),
            );
            assert.equal(activeOcroButtons[2].className, activeMseButtons[0].className);

            for (const role of ['user', 'manager']) {
                const nonAdminHtml = renderToStaticMarkup(
                    React.createElement(Sidebar, {
                        ...baseProps,
                        currentUser: {
                            id: `${role}-1`,
                            username: `${role}1`,
                            name: '박○○',
                            role,
                            team: '회복팀',
                            status: 'active',
                            createdDate: '2026-12-28',
                            lastLogin: '',
                        },
                    }),
                );
                assert.doesNotMatch(nonAdminHtml, /상담기록 정리기/);
                const nonAdminToolButtons = extractButtonClasses(extractToolsSection(nonAdminHtml));
                assert.deepEqual(
                    nonAdminToolButtons.map((b) => b.label),
                    ['MSE 보조도구', '가계도 보조도구'],
                );
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
