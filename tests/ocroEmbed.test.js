import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { transpileGraph } from './caseMeetingTranspile.js';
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
                : Buffer.from(`window.__OCRO_FILE__ = ${JSON.stringify(relPath)};\n`, 'utf8');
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
            orgName: '테스트정신건강복지센터',
            orgShortName: '테스트센터',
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

function createAppsScriptRuntime(scriptProperties = {}) {
    const sheets = new Map();
    const driveFiles = new Map();

    const makeSheet = (name) => {
        const rows = [];
        return {
            name,
            rows,
            getLastRow: () => rows.length,
            appendRow: (row) => rows.push([...row]),
        };
    };

    const spreadsheet = {
        getSheetByName: (name) => sheets.get(name) || null,
        insertSheet: (name) => {
            const created = makeSheet(name);
            sheets.set(name, created);
            return created;
        },
    };

    const folder = {
        getFilesByName: (fileName) => {
            let consumed = false;
            const existing = driveFiles.get(fileName);
            return {
                hasNext: () => Boolean(existing && !consumed),
                next: () => {
                    consumed = true;
                    return {
                        getBlob: () => ({
                            getDataAsString: () => driveFiles.get(fileName) || '',
                        }),
                        setContent: (nextContent) => {
                            driveFiles.set(fileName, String(nextContent));
                        },
                    };
                },
            };
        },
        createFile: (fileName, content) => {
            driveFiles.set(fileName, String(content));
        },
    };

    const gsCode = fs.readFileSync(path.join(repoRoot, 'docs/ocro-feedback-collector.gs'), 'utf8');
    const context = vm.createContext({
        JSON,
        Date,
        Math,
        String,
        Number,
        Boolean,
        Array,
        Object,
        RegExp,
        isNaN,
        ContentService: {
            MimeType: { JSON: 'application/json' },
            createTextOutput: (text) => {
                let mime = 'text/plain';
                return {
                    setMimeType(nextMime) {
                        mime = nextMime;
                        return this;
                    },
                    getContent: () => text,
                    getMimeType: () => mime,
                };
            },
        },
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: (k) => (Object.prototype.hasOwnProperty.call(scriptProperties, k) ? scriptProperties[k] : null),
            }),
        },
        SpreadsheetApp: {
            getActiveSpreadsheet: () => spreadsheet,
            openById: () => spreadsheet,
        },
        DriveApp: {
            getFolderById: (id) => {
                if (!id) throw new Error('Missing folder id');
                return folder;
            },
        },
        LockService: {
            getScriptLock: () => ({
                tryLock: () => true,
                releaseLock: () => {},
            }),
        },
    });

    vm.runInContext(gsCode, context, { filename: 'ocro-feedback-collector.gs' });

    return {
        sheets,
        driveFiles,
        invokeDoPost(rawBody, queryParams = {}) {
            const output = context.doPost({
                parameter: queryParams,
                postData: { contents: rawBody, type: 'application/json' },
            });
            return {
                mimeType: output.getMimeType(),
                text: output.getContent(),
                json: JSON.parse(output.getContent()),
            };
        },
    };
}

describe('접수상담 정리기 전체 공개, 세션 격리, 의견 전송 API 및 Apps Script 수집기 검증', () => {
    it('defines the exact 45 whitelisted runtime files and pinned OCRO repository/commit', () => {
        assert.equal(OCRO_GITHUB_REPO, 'ssams32/offline-counseling-record-organizer');
        assert.equal(OCRO_COMMIT_SHA, 'fc44f3848fdccfe24f756d68b7ee87d63006ef5d');
        assert.equal(OCRO_RUNTIME_FILE_LIST.length, 45);
        assert.equal(new Set(OCRO_RUNTIME_FILE_LIST).size, 45);
        assert.equal(OCRO_RUNTIME_FILE_LIST.includes('data/feedback-vocab.js'), false);
        assert.equal(OCRO_RUNTIME_FILE_LIST.includes('engine/feedback.js'), false);
    });

    it('blocks unauthenticated and logged-out requests, allows all logged-in staff roles on /ocro/, removes /api/ocro/error-patterns, and blocks traversal/symlink escapes', async () => {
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

            const unauthAsset = await fetch(`${baseUrl}/ocro/app.js?v=wave44`);
            assert.equal(unauthAsset.status, 401);

            const unauthFixedAssetsRoute = await fetch(`${baseUrl}/ocro/_assets/app.js?v=wave44`);
            assert.equal(unauthFixedAssetsRoute.status, 401);

            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const managerCookie = await loginAndGetCookie(baseUrl, 'manager_test', 'ManagerPass2026!');
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_test', 'AdminPass2026!');

            for (const [roleLabel, cookie] of [
                ['user', staffCookie],
                ['manager', managerCookie],
                ['admin', adminCookie],
            ]) {
                const resRoot = await fetch(`${baseUrl}/ocro/?session=${roleLabel}-1`, {
                    headers: { Cookie: cookie },
                    redirect: 'manual',
                });
                assert.equal(resRoot.status, 200, `Expected 200 on /ocro/ for ${roleLabel}`);
                assert.equal(resRoot.headers.get('x-content-type-options'), 'nosniff');
                assert.equal(resRoot.headers.get('referrer-policy'), 'no-referrer');
                assert.equal(resRoot.headers.get('cache-control'), 'no-cache');
                const indexBuf = Buffer.from(await resRoot.arrayBuffer());
                assert.equal(md5Hex(indexBuf), expectedMd5.get('index.html'));

                const resJs = await fetch(`${baseUrl}/ocro/app.js?v=wave33`, {
                    headers: { Cookie: cookie },
                });
                assert.equal(resJs.status, 200, `Expected 200 on /ocro/app.js for ${roleLabel}`);
                const jsBuf = Buffer.from(await resJs.arrayBuffer());
                assert.equal(md5Hex(jsBuf), expectedMd5.get('app.js'));
            }

            const slashRedirect = await fetch(`${baseUrl}/ocro`, {
                headers: { Cookie: staffCookie },
                redirect: 'manual',
            });
            assert.equal(slashRedirect.status, 302);
            assert.equal(slashRedirect.headers.get('location'), '/ocro/');

            const removedPatternsGet = await fetch(`${baseUrl}/api/ocro/error-patterns`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(removedPatternsGet.status, 404);

            const removedPatternsPost = await fetch(`${baseUrl}/api/ocro/error-patterns`, {
                method: 'POST',
                headers: {
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ eventKind: 'STAGE_FAILURE' }),
            });
            assert.equal(removedPatternsPost.status, 404);

            for (const sampleFile of [
                'styles.css',
                'data/templates.js',
                'engine/organizer.js',
                'vendor/onnxruntime-web/ort-bundle.js',
            ]) {
                const assetRes = await fetch(`${baseUrl}/ocro/${sampleFile}?v=wave33`, {
                    headers: { Cookie: staffCookie },
                });
                assert.equal(assetRes.status, 200, `Expected 200 for ${sampleFile}`);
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
                const rawRes = await rawHttpGet(port, badPath, { Cookie: staffCookie });
                assert.equal(rawRes.status, 403, `Expected 403 for traversal path ${badPath}, got ${rawRes.status}`);
            }

            fs.unlinkSync(path.join(ocroDir, 'styles.css'));
            fs.symlinkSync(outsideSecretPath, path.join(ocroDir, 'styles.css'));
            const symlinkEscape = await fetch(`${baseUrl}/ocro/styles.css`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(symlinkEscape.status, 403);
            assert.equal((await symlinkEscape.text()).includes('OUTSIDE_SECRET_CONTENT'), false);

            // Restore valid styles.css after symlink test so subresource CSS headers & fallback routes can be verified
            fs.unlinkSync(path.join(ocroDir, 'styles.css'));
            fs.writeFileSync(path.join(ocroDir, 'styles.css'), 'body { background: #fdfbf7; color: #1e293b; }\n');

            // Plain LAN HTTP (no Sec-Fetch-Dest header!) with &frame=1 MUST still issue scoped ticket redirect
            const lanHttpNavRes = await fetch(`${baseUrl}/ocro/?session=user-1&frame=1`, {
                headers: { Cookie: staffCookie },
                redirect: 'manual',
            });
            assert.equal(lanHttpNavRes.status, 302);
            assert.match(lanHttpNavRes.headers.get('location') || '', /^\/ocro\/_s\/[0-9a-f]{48}\/\?session=user-1&frame=1$/);

            // Opaque null-origin sandboxed iframe (Sec-Fetch-Dest: iframe) scoped ticket + instant logout revocation
            const iframeNavRes = await fetch(`${baseUrl}/ocro/?session=user-1`, {
                headers: { Cookie: staffCookie, 'Sec-Fetch-Dest': 'iframe' },
                redirect: 'manual',
            });
            assert.equal(iframeNavRes.status, 302);
            const scopedLoc = iframeNavRes.headers.get('location') || '';
            assert.match(scopedLoc, /^\/ocro\/_s\/[0-9a-f]{48}\/\?session=user-1$/);

            // Multi-ticket concurrency within same login session (freshTicket=1 issues second ticket without revoking first)
            const secondTicketNav = await fetch(`${baseUrl}/ocro/?session=user-1&frame=1&freshTicket=1`, {
                headers: { Cookie: staffCookie },
                redirect: 'manual',
            });
            assert.equal(secondTicketNav.status, 302);
            const secondTicketId = (secondTicketNav.headers.get('location') || '').match(/^\/ocro\/_s\/([0-9a-f]{48})\//)?.[1];
            assert.ok(secondTicketId, 'Expected second concurrent ticketId');

            const scopedBase = scopedLoc.split('?')[0];
            const ticketMatch = scopedBase.match(/^\/ocro\/_s\/([0-9a-f]{48})\/$/);
            assert.ok(ticketMatch, 'Expected 48-hex scoped ticketId');
            const scopedTicketId = ticketMatch[1];
            assert.notEqual(secondTicketId, scopedTicketId);

            const scopedIndexRes = await fetch(`${baseUrl}${scopedLoc}`, {
                headers: { Origin: 'null' },
            });
            assert.equal(scopedIndexRes.status, 200);
            assert.equal(scopedIndexRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
            const scopedCspHeader = scopedIndexRes.headers.get('content-security-policy') || '';
            assert.match(scopedCspHeader, /connect-src 'none'/);
            assert.ok(scopedCspHeader.includes(`http://127.0.0.1:${port}/ocro/`));
            assert.ok(scopedCspHeader.includes(`https://127.0.0.1:${port}/ocro/`));
            const scopedIndexHtml = await scopedIndexRes.text();
            assert.match(scopedIndexHtml, new RegExp(`<head>\\s*<base href="/ocro/_assets/${scopedTicketId}/">`));

            // Both Ticket #1 and Ticket #2 serve styles.css via _assets AND _s fallback with exact MIME & CORP
            for (const tid of [scopedTicketId, secondTicketId]) {
                for (const cssPath of [`/ocro/_assets/${tid}/styles.css?v=wave44`, `/ocro/_s/${tid}/styles.css?v=wave44`]) {
                    const cssRes = await fetch(`${baseUrl}${cssPath}`, { headers: { Origin: 'null' } });
                    assert.equal(cssRes.status, 200);
                    assert.equal(cssRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
                    assert.match(cssRes.headers.get('content-type') || '', /^text\/css;\s*charset=utf-8$/i);
                }
            }

            // Missing /ocro/* asset must return 404 text/plain, NEVER SPA index.html
            const missingOcroCss = await fetch(`${baseUrl}/ocro/_assets/${scopedTicketId}/does-not-exist.css`, {
                headers: { Origin: 'null' },
            });
            assert.equal(missingOcroCss.status, 404);
            assert.doesNotMatch(missingOcroCss.headers.get('content-type') || '', /text\/html/i);

            const nullOriginSubresource = await fetch(`${baseUrl}/ocro/_assets/${scopedTicketId}/app.js?v=wave44`, {
                headers: { Origin: 'null' },
            });
            assert.equal(nullOriginSubresource.status, 200);
            assert.equal(nullOriginSubresource.headers.get('cross-origin-resource-policy'), 'cross-origin');
            assert.equal(nullOriginSubresource.headers.get('cache-control'), 'private, max-age=604800, immutable');
            assert.equal(md5Hex(Buffer.from(await nullOriginSubresource.arrayBuffer())), expectedMd5.get('app.js'));

            // >10KB model asset Brotli/Gzip compression verification
            const largeJsPayload = Buffer.from(`window.__OCRO_MODEL__ = "${'A1B2C3D4'.repeat(4096)}";\n`, 'utf8');
            fs.writeFileSync(path.join(ocroDir, 'data', 'organizer-model.js'), largeJsPayload);
            const brRawRes = await rawHttpGet(port, `/ocro/_assets/${scopedTicketId}/data/organizer-model.js?v=wave44`, {
                'Accept-Encoding': 'br, gzip',
                Origin: 'null',
            });
            assert.equal(brRawRes.status, 200);
            assert.equal(brRawRes.headers['content-encoding'], 'br');
            assert.equal(brRawRes.headers['cache-control'], 'private, max-age=604800, immutable');
            assert.ok(brRawRes.body.length < largeJsPayload.length * 0.5, 'Expected >50% Brotli transfer compression on >10KB asset');

            // Plain HTTP LAN Accept-Encoding: gzip (no br token) must serve gzip, never br
            const gzipOnlyRes = await rawHttpGet(port, `/ocro/_assets/${scopedTicketId}/data/organizer-model.js?v=wave44`, {
                'Accept-Encoding': 'gzip, deflate',
                Origin: 'null',
            });
            assert.equal(gzipOnlyRes.status, 200);
            assert.equal(gzipOnlyRes.headers['content-encoding'], 'gzip');

            // Accept-Encoding: identity (or empty) must serve raw uncompressed bytes
            const plainIdentityRes = await rawHttpGet(port, `/ocro/_assets/${scopedTicketId}/data/organizer-model.js?v=wave44`, {
                'Accept-Encoding': 'identity',
                Origin: 'null',
            });
            assert.equal(plainIdentityRes.status, 200);
            assert.equal(plainIdentityRes.headers['content-encoding'], undefined);

            const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl },
            });
            assert.equal(logoutRes.status, 200);

            const afterLogoutRes = await fetch(`${baseUrl}/ocro/`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(afterLogoutRes.status, 401);

            const afterLogoutScopedRes = await fetch(`${baseUrl}${scopedBase}app.js?v=wave44`, {
                headers: { Origin: 'null' },
            });
            assert.equal(afterLogoutScopedRes.status, 401);

            const afterLogoutAssetsRes = await fetch(`${baseUrl}/ocro/_assets/${scopedTicketId}/data/organizer-model.js?v=wave44`, {
                headers: { Origin: 'null' },
            });
            assert.equal(afterLogoutAssetsRes.status, 401);

            const afterLogoutSecondTicketRes = await fetch(`${baseUrl}/ocro/_assets/${secondTicketId}/styles.css?v=wave44`, {
                headers: { Origin: 'null' },
            });
            assert.equal(afterLogoutSecondTicketRes.status, 401);

            const afterLogoutCookieAssetsRes = await fetch(`${baseUrl}/ocro/_assets/app.js?v=wave44`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(afterLogoutCookieAssetsRes.status, 401);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('returns 404 with OCRO_DIR guidance message for logged-in staff when OCRO_DIR is absent while blocking unauthenticated requests', async () => {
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

            const unauthRes = await fetch(`${baseUrl}/ocro/`);
            assert.equal(unauthRes.status, 401);

            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const staffRes = await fetch(`${baseUrl}/ocro/`, { headers: { Cookie: staffCookie } });
            assert.equal(staffRes.status, 404);
            assert.match(await staffRes.text(), /OCRO_DIR/);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('fails closed without OCRO_GITHUB_TOKEN by default, supports BuildKit secret file, extracts only the 45 whitelisted files, and keeps token out of Dockerfile layers', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-build-fetch-'));
        try {
            const failOutDir = path.join(tmpRoot, 'fail-out');
            await assert.rejects(
                () =>
                    fetchOcroRuntime({
                        targetDir: failOutDir,
                        token: '',
                        tokenFile: '',
                    }),
                /Missing OCRO_GITHUB_TOKEN/,
            );

            const cliMissingRun = spawnSync(
                process.execPath,
                [path.join(repoRoot, 'server/ocro/fetchOcroRuntime.js'), '--require-token', failOutDir],
                {
                    env: { ...process.env, OCRO_GITHUB_TOKEN: '', OCRO_GITHUB_TOKEN_FILE: '' },
                    encoding: 'utf8',
                },
            );
            assert.notEqual(cliMissingRun.status, 0);
            assert.match(cliMissingRun.stderr, /Missing OCRO_GITHUB_TOKEN/);

            const warnings = [];
            const emptyOutDir = path.join(tmpRoot, 'empty-out');
            const skippedResult = await fetchOcroRuntime({
                targetDir: emptyOutDir,
                token: '',
                tokenFile: '',
                allowMissingToken: true,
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
                const secretFilePath = path.join(tmpRoot, 'ocro_token_secret');
                fs.writeFileSync(secretFilePath, '  fake-build-only-token\n', 'utf8');
                const populatedOutDir = path.join(tmpRoot, 'populated-out');
                const fetchedResult = await fetchOcroRuntime({
                    targetDir: populatedOutDir,
                    token: '',
                    tokenFile: secretFilePath,
                    tarballUrl: `http://127.0.0.1:${tarPort}/tarball`,
                    logger: { warn: () => {}, log: () => {} },
                });
                assert.equal(fetchedResult.skipped, false);
                assert.equal(fetchedResult.copiedCount, 45);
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
            assert.doesNotMatch(builderStage, /ARG\s+OCRO_GITHUB_TOKEN/);
            assert.match(builderStage, /--mount=type=secret,id=ocro_token/);
            assert.match(builderStage, /--require-token/);
            assert.doesNotMatch(runnerStage, /OCRO_GITHUB_TOKEN/);
            assert.match(runnerStage, /COPY\s+--from=builder\s+\/app\/ocro-dist\s+\.\/ocro/);

            const ciWorkflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/docker-publish.yml'), 'utf8');
            assert.doesNotMatch(ciWorkflow, /build-args:[\s\S]*OCRO_GITHUB_TOKEN/);
            assert.match(ciWorkflow, /secrets:\s*\|\s*\n\s*ocro_token=/);
            assert.match(ciWorkflow, /\/app\/ocro\/index\.html/);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('renders 접수상담 정리기 in Sidebar for all staff roles, isolates iframe session URLs/storage across user switches and logouts, and disables send when URL is unconfigured', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-ui-test-'));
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
            compileTs('utils/safeLocalStorage.ts');
            compileTs('utils/sessionCleanup.ts');
            const sidebarPath = compileTs('components/layout/Sidebar.tsx');
            const workspacePath = compileTs('components/ocro/OcroOrganizerWorkspace.tsx');

            const { default: Sidebar } = await import(pathToFileURL(sidebarPath).href);
            const {
                default: OcroOrganizerWorkspace,
                OCRO_FEEDBACK_PRIVACY_NOTICE,
                buildOcroSessionKey,
                buildOcroIframeSrc,
                buildOcroPrefillFromReferral,
                teardownOcroIframe,
            } = await import(pathToFileURL(workspacePath).href);

            assert.equal(OCRO_FEEDBACK_PRIVACY_NOTICE, '상담기록 내용은 적지 마세요');

            const prefillSample = buildOcroPrefillFromReferral({
                refNo: 'REF-2026-001',
                name: '김영희',
                phone: '010-9876-5432',
                birthDate: '480312-2345678',
                address: '경기도 이천시 중리천로 123',
                age: 78,
                gender: '여성',
                referralPath: '방문보건·이동상담 010-9876-5432',
                requestAgency: '경로당 이동상담',
                phoneRequest: false,
                writtenRequest: true,
                criLevel: 'b',
                suicideRiskLevel: '중',
                registrationStatus: '미등록',
                interventionContent: '실제 상담원문 비공개 메모',
            });
            assert.deepEqual(prefillSample, {
                maskedName: '김○○',
                age: 78,
                gender: '여',
                referralSource: '방문보건·이동상담 · 경로당 이동상담',
                consultMethod: '내소(대면)',
                scaleSummary: 'CRI B등급 · 자살위험도 중',
                modeHint: 'AUTO',
            });
            const serializedPrefill = JSON.stringify(prefillSample);
            assert.equal(serializedPrefill.includes('김영희'), false);
            assert.equal(serializedPrefill.includes('010-9876-5432'), false);
            assert.equal(serializedPrefill.includes('480312'), false);
            assert.equal(serializedPrefill.includes('중리천로'), false);
            assert.equal(serializedPrefill.includes('비공개 메모'), false);

            const extractToolsSection = (html) => {
                const match = html.match(/<p[^>]*>엠히스 보조도구<\/p>([\s\S]*?)<\/div>\s*<\/nav>/);
                assert.ok(match, 'Expected 엠히스 보조도구 group inside <nav>');
                return match[1];
            };

            const extractButtons = (sectionHtml) =>
                Array.from(sectionHtml.matchAll(/<button\s+class="([^"]+)"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>\s*<\/button>/g)).map(
                    ([, className, label]) => ({ label, className }),
                );

            for (const role of ['admin', 'manager', 'user']) {
                const html = renderToStaticMarkup(
                    React.createElement(Sidebar, {
                        activePage: 'home',
                        setActivePage: () => {},
                        onLogout: () => {},
                        currentUser: {
                            id: `${role}-1`,
                            username: `${role}1`,
                            name: '김○○',
                            role,
                            team: '증진팀',
                            status: 'active',
                            createdDate: '2026-12-29',
                            lastLogin: '',
                        },
                    }),
                );
                assert.doesNotMatch(html, /상담기록 정리기/);
                const toolButtons = extractButtons(extractToolsSection(html));
                assert.deepEqual(
                    toolButtons.map((b) => b.label),
                    ['MSE 보조도구', '가계도 보조도구', '접수상담 정리기'],
                );
                assert.equal(toolButtons[2].className, toolButtons[0].className);
            }

            const staffUserA = {
                id: 'u-staff-a',
                username: 'staff_a',
                name: '박○○',
                role: 'user',
                team: '회복팀',
                status: 'active',
                createdDate: '2026-12-29',
                lastLogin: '',
            };
            const staffUserB = {
                ...staffUserA,
                id: 'u-staff-b',
                username: 'staff_b',
                name: '최○○',
            };

            const unconfiguredHtml = renderToStaticMarkup(
                React.createElement(OcroOrganizerWorkspace, {
                    currentUser: staffUserA,
                    active: true,
                    visited: true,
                    sessionEpoch: 1,
                    feedbackConfigured: false,
                    onSubmitFeedback: async () => {},
                }),
            );
            assert.match(unconfiguredHtml, /상담기록 내용은 적지 마세요/);
            assert.match(unconfiguredHtml, /data-testid="ocro-feedback-unconfigured-notice"/);
            assert.match(unconfiguredHtml, /data-testid="ocro-feedback-submit"\s+disabled=""/);
            assert.match(unconfiguredHtml, /src="\/ocro\/\?session=u-staff-a-1&amp;frame=1"/);
            assert.match(unconfiguredHtml, /sandbox="allow-scripts"/);
            assert.doesNotMatch(unconfiguredHtml, /allow-same-origin/);

            const switchedUserHtml = renderToStaticMarkup(
                React.createElement(OcroOrganizerWorkspace, {
                    currentUser: staffUserB,
                    active: true,
                    visited: true,
                    sessionEpoch: 2,
                    feedbackConfigured: true,
                    onSubmitFeedback: async () => {},
                }),
            );
            assert.doesNotMatch(switchedUserHtml, /data-testid="ocro-feedback-unconfigured-notice"/);
            assert.match(switchedUserHtml, /src="\/ocro\/\?session=u-staff-b-2&amp;frame=1"/);

            const reloginSameUserSrc = buildOcroIframeSrc(buildOcroSessionKey('u-staff-a', 3));
            assert.notEqual(reloginSameUserSrc, '/ocro/?session=u-staff-a-1&frame=1');
            assert.equal(reloginSameUserSrc, '/ocro/?session=u-staff-a-3&frame=1');

            const makeStorage = (seed) => {
                const map = new Map(Object.entries(seed));
                return {
                    get length() {
                        return map.size;
                    },
                    key: (i) => Array.from(map.keys())[i] ?? null,
                    getItem: (k) => (map.has(k) ? map.get(k) : null),
                    setItem: (k, v) => map.set(k, String(v)),
                    removeItem: (k) => map.delete(k),
                    keys: () => Array.from(map.keys()),
                };
            };

            const origWindow = globalThis.window;
            const mockLocal = makeStorage({
                'ocro.draft': 'leftover-memo',
                'ocro_state': 'leftover-state',
                'ocro-last': 'leftover-last',
                keep_unrelated: 'ok',
            });
            const mockSession = makeStorage({
                'ocro.temp': 'session-memo',
            });
            let replacedLocation = '';
            const fakeIframe = {
                src: '/ocro/?session=u-staff-a-1',
                contentWindow: {
                    location: {
                        replace: (target) => {
                            replacedLocation = target;
                        },
                    },
                },
            };

            try {
                globalThis.window = { localStorage: mockLocal, sessionStorage: mockSession };
                teardownOcroIframe(fakeIframe);
                assert.equal(replacedLocation, 'about:blank');
                assert.equal(fakeIframe.src, 'about:blank');
                assert.deepEqual(mockLocal.keys(), ['keep_unrelated']);
                assert.deepEqual(mockSession.keys(), []);
            } finally {
                globalThis.window = origWindow;
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('interactively mounts OrgSettingsPanel and OcroOrganizerWorkspace to verify admin URL save, send enablement, feedback submission, and live iframe teardown on account switch', async () => {
        class MiniNode {
            constructor(tag) {
                this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
                this.nodeName = tag.toUpperCase();
                this.tagName = this.nodeType === 1 ? tag.toUpperCase() : undefined;
                this.namespaceURI = 'http://www.w3.org/1999/xhtml';
                this.childNodes = [];
                this.parentNode = null;
                this.attributes = new Map();
                this.style = {};
                this._text = '';
                this.ownerDocument = null;
                this._listeners = new Map();
                this.value = '';
                this.src = '';
            }
            get children() {
                return this.childNodes.filter((c) => c.nodeType === 1);
            }
            get options() {
                return this.children.filter((c) => c.tagName === 'OPTION');
            }
            get firstChild() {
                return this.childNodes[0] || null;
            }
            get nextSibling() {
                if (!this.parentNode) return null;
                const idx = this.parentNode.childNodes.indexOf(this);
                return this.parentNode.childNodes[idx + 1] || null;
            }
            set textContent(v) {
                this.childNodes = [];
                if (this.nodeType === 3) {
                    this._text = String(v ?? '');
                } else if (v !== '' && v != null) {
                    const t = new MiniNode('#text');
                    t._text = String(v);
                    t.ownerDocument = this.ownerDocument;
                    this.appendChild(t);
                }
            }
            get textContent() {
                return this.nodeType === 3 ? this._text : this.childNodes.map((c) => c.textContent).join('');
            }
            appendChild(child) {
                if (child.parentNode) child.parentNode.removeChild(child);
                child.parentNode = this;
                this.childNodes.push(child);
                return child;
            }
            insertBefore(child, ref) {
                if (!ref) return this.appendChild(child);
                if (child.parentNode) child.parentNode.removeChild(child);
                const idx = this.childNodes.indexOf(ref);
                child.parentNode = this;
                if (idx === -1) this.childNodes.push(child);
                else this.childNodes.splice(idx, 0, child);
                return child;
            }
            removeChild(child) {
                const idx = this.childNodes.indexOf(child);
                if (idx !== -1) {
                    this.childNodes.splice(idx, 1);
                    child.parentNode = null;
                }
                return child;
            }
            setAttribute(k, v) {
                this.attributes.set(k, String(v));
                if (k === 'src') this.src = String(v);
            }
            removeAttribute(k) {
                this.attributes.delete(k);
            }
            getAttribute(k) {
                return this.attributes.get(k) ?? null;
            }
            hasAttribute(k) {
                return this.attributes.has(k);
            }
            addEventListener(type, fn) {
                if (!this._listeners.has(type)) this._listeners.set(type, []);
                this._listeners.get(type).push(fn);
            }
            removeEventListener(type, fn) {
                if (!this._listeners.has(type)) return;
                this._listeners.set(type, this._listeners.get(type).filter((f) => f !== fn));
            }
            findAll(pred) {
                const out = [];
                for (const c of this.childNodes) {
                    if (c.nodeType === 1) {
                        if (pred(c)) out.push(c);
                        out.push(...c.findAll(pred));
                    }
                }
                return out;
            }
        }

        const makeStorage = (seed = {}) => {
            const map = new Map(Object.entries(seed));
            return {
                get length() {
                    return map.size;
                },
                key: (i) => Array.from(map.keys())[i] ?? null,
                getItem: (k) => (map.has(k) ? map.get(k) : null),
                setItem: (k, v) => map.set(k, String(v)),
                removeItem: (k) => map.delete(k),
                keys: () => Array.from(map.keys()),
            };
        };

        const savedGlobals = {};
        const globalKeys = ['window', 'document', 'localStorage', 'sessionStorage', 'HTMLElement', 'HTMLIFrameElement', 'Element', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
        for (const k of globalKeys) savedGlobals[k] = globalThis[k];

        class MiniIFrame {}
        const doc = {
            nodeType: 9,
            title: '',
            documentElement: new MiniNode('html'),
            body: new MiniNode('body'),
            activeElement: null,
            defaultView: null,
            createElement(tag) {
                const el = new MiniNode(tag);
                el.ownerDocument = doc;
                return el;
            },
            createElementNS(_ns, tag) {
                return doc.createElement(tag);
            },
            createTextNode(txt) {
                const t = new MiniNode('#text');
                t._text = String(txt ?? '');
                t.ownerDocument = doc;
                return t;
            },
            createComment() {
                const c = new MiniNode('#comment');
                c.ownerDocument = doc;
                return c;
            },
            addEventListener() {},
            removeEventListener() {},
        };
        doc.body.ownerDocument = doc;
        doc.documentElement.ownerDocument = doc;

        const localStore = makeStorage({ 'ocro.cachedDraft': 'sensitive-leftover' });
        const sessionStore = makeStorage({ 'ocro_session_memo': 'sensitive-session' });

        let updatedSettingsPayloads = [];
        const graph = transpileGraph(
            [
                'utils/safeLocalStorage.ts',
                'utils/sessionCleanup.ts',
                'services/orgConfig.ts',
                'components/ocro/OcroOrganizerWorkspace.tsx',
                'components/setup/OrgSettingsPanel.tsx',
            ],
            {
                'types.mjs': 'export {};',
                'constants.mjs': `
                    export const TEAM_CODES = { 증진팀: 'JJ' };
                    export const TEAMS_CONFIG = { 증진팀: { title: '증진팀', icon: 'fa-users' } };
                `,
                'utils/caseMeetingReport.mjs': `
                    export const BY_AGE = 'BY_AGE';
                    export const REPORT_GROUPS = ['회복', '청년', '아동/청소년', '자살', 'BY_AGE', ''];
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getSettings: async () => ({
                            orgName: '테스트정신건강복지센터',
                            orgShortName: '테스트센터',
                            region: '중부',
                            setupCompleted: true,
                            teams: [{ name: '증진팀', code: 'JJ', report: '' }],
                            subTeams: [],
                            subTeamParent: '',
                            subTeamReports: {},
                            regions: ['중리동'],
                            referralPaths: ['보건소'],
                            surveyPublicUrl: '',
                            ocroFeedbackUrl: '',
                            ocroFeedbackConfigured: false,
                        }),
                        getSurveyReadiness: async () => ({
                            mode: 'mock',
                            readiness: {
                                trackAUrlConfigured: true,
                                serviceAuthConfigured: true,
                                privateKeyReadableAndParseable: true,
                                workerIdConfigured: true,
                            },
                        }),
                        getSurveySyncStatus: async () => ({
                            autoSyncEnabled: false,
                            intervalMinutes: 5,
                            lastSyncAt: null,
                            lastResult: null,
                            lastImportedCount: 0,
                            lastFailedCount: 0,
                        }),
                        updateSettings: async (payload) => {
                            globalThis.__ocroSettingsPayloads.push(payload);
                            return {
                                success: true,
                                settings: {
                                    ...payload,
                                    teams: payload.teams.map((t) => ({ name: t.name, code: t.code, report: t.report || '' })),
                                    subTeams: [],
                                    subTeamReports: {},
                                    ocroFeedbackConfigured: Boolean(payload.ocroFeedbackUrl),
                                },
                                renamed: {},
                            };
                        },
                    };
                `,
            },
            'ocro-interactive-dom-',
        );

        globalThis.__ocroSettingsPayloads = updatedSettingsPayloads;
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        globalThis.Node = MiniNode;
        globalThis.Element = MiniNode;
        globalThis.HTMLElement = MiniNode;
        globalThis.HTMLIFrameElement = MiniIFrame;
        globalThis.localStorage = localStore;
        globalThis.sessionStorage = sessionStore;
        globalThis.document = doc;
        globalThis.window = {
            document: doc,
            localStorage: localStore,
            sessionStorage: sessionStore,
            HTMLIFrameElement: MiniIFrame,
            confirm: () => true,
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        doc.defaultView = globalThis.window;

        let settingsRoot = null;
        let workspaceRoot = null;

        try {
            const { default: OrgSettingsPanel } = await graph.importModule('components/setup/OrgSettingsPanel.mjs');
            const { default: OcroOrganizerWorkspace } = await graph.importModule('components/ocro/OcroOrganizerWorkspace.mjs');

            const settingsHost = doc.createElement('div');
            doc.body.appendChild(settingsHost);
            settingsRoot = createRoot(settingsHost);

            await act(async () => {
                settingsRoot.render(React.createElement(OrgSettingsPanel));
            });
            await act(async () => {
                await new Promise((r) => setTimeout(r, 30));
            });

            const urlInput = settingsHost.findAll((n) => n.getAttribute('id') === 'org-ocro-feedback-url')[0];
            assert.ok(urlInput, 'Expected #org-ocro-feedback-url input in OrgSettingsPanel');

            const findReactProps = (node) => {
                const propKey = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
                return propKey ? node[propKey] : null;
            };

            await act(async () => {
                findReactProps(urlInput).onChange({
                    target: { value: '  https://script.google.com/macros/s/deploy-test/exec  ' },
                });
            });

            const saveBtn = settingsHost.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('기관 설정 저장'))[0];
            assert.ok(saveBtn, 'Expected 기관 설정 저장 button');

            await act(async () => {
                await findReactProps(saveBtn).onClick();
            });

            assert.equal(updatedSettingsPayloads.length, 1);
            assert.equal(
                updatedSettingsPayloads[0].ocroFeedbackUrl,
                'https://script.google.com/macros/s/deploy-test/exec',
            );

            const submittedMessages = [];
            const wsHost = doc.createElement('div');
            doc.body.appendChild(wsHost);
            workspaceRoot = createRoot(wsHost);

            const userA = {
                id: 'staff-a',
                username: 'staff_a',
                name: '김○○',
                role: 'user',
                team: '증진팀',
                status: 'active',
                createdDate: '2026-12-29',
                lastLogin: '',
            };
            const userB = {
                ...userA,
                id: 'staff-b',
                username: 'staff_b',
                name: '이○○',
            };

            await act(async () => {
                workspaceRoot.render(
                    React.createElement(OcroOrganizerWorkspace, {
                        currentUser: userA,
                        active: true,
                        visited: true,
                        sessionEpoch: 1,
                        feedbackConfigured: true,
                        onSubmitFeedback: async (msg) => {
                            submittedMessages.push(msg);
                        },
                    }),
                );
            });

            const firstIframe = wsHost.findAll((n) => n.tagName === 'IFRAME')[0];
            assert.ok(firstIframe);
            assert.equal(firstIframe.getAttribute('src'), '/ocro/?session=staff-a-1&frame=1');
            let firstIframeReplacedTo = '';
            firstIframe.contentWindow = {
                location: {
                    replace: (url) => {
                        firstIframeReplacedTo = url;
                    },
                },
            };

            const feedbackInput = wsHost.findAll((n) => n.getAttribute('data-testid') === 'ocro-feedback-input')[0];
            const feedbackForm = wsHost.findAll((n) => n.getAttribute('data-testid') === 'ocro-feedback-form')[0];
            await act(async () => {
                findReactProps(feedbackInput).onChange({
                    target: { value: '  문단 번호 정렬이 깔끔합니다.  ' },
                });
            });
            await act(async () => {
                await findReactProps(feedbackForm).onSubmit({ preventDefault: () => {} });
            });
            assert.deepEqual(submittedMessages, ['문단 번호 정렬이 깔끔합니다.']);
            assert.equal(wsHost.textContent.includes('의견을 보냈습니다'), true);

            await act(async () => {
                findReactProps(feedbackInput).onChange({
                    target: { value: '전환 전 입력 중이던 초안' },
                });
            });

            await act(async () => {
                workspaceRoot.render(
                    React.createElement(OcroOrganizerWorkspace, {
                        currentUser: userB,
                        active: true,
                        visited: true,
                        sessionEpoch: 2,
                        feedbackConfigured: true,
                        onSubmitFeedback: async (msg) => {
                            submittedMessages.push(msg);
                        },
                    }),
                );
            });

            assert.equal(firstIframeReplacedTo, 'about:blank');
            assert.equal(firstIframe.src, 'about:blank');
            assert.deepEqual(localStore.keys(), []);
            assert.deepEqual(sessionStore.keys(), []);

            const secondIframe = wsHost.findAll((n) => n.tagName === 'IFRAME')[0];
            assert.ok(secondIframe);
            assert.notEqual(secondIframe, firstIframe);
            assert.equal(secondIframe.getAttribute('src'), '/ocro/?session=staff-b-2&frame=1');

            const switchedInput = wsHost.findAll((n) => n.getAttribute('data-testid') === 'ocro-feedback-input')[0];
            assert.equal(findReactProps(switchedInput).value, '');
        } finally {
            if (settingsRoot) {
                await act(async () => settingsRoot.unmount());
            }
            if (workspaceRoot) {
                await act(async () => workspaceRoot.unmount());
            }
            delete globalThis.__ocroSettingsPayloads;
            for (const k of globalKeys) {
                if (savedGlobals[k] === undefined) delete globalThis[k];
                else globalThis[k] = savedGlobals[k];
            }
            graph.cleanup();
        }
    });

    it('proxies staff feedback through /api/ocro/feedback to the Google Apps Script collector (including 302 redirect, payload validation, formula escaping, and centerCode separation)', async () => {
        const gasRuntime = createAppsScriptRuntime({
            SHARED_TOKEN: 'secret-collect-token-2026',
            DRIVE_FOLDER_ID: 'folder-drive-mock-1',
        });

        const invalidDirect = gasRuntime.invokeDoPost('not-json', { token: 'secret-collect-token-2026' });
        assert.equal(invalidDirect.json.ok, false);
        assert.match(invalidDirect.json.error, /INVALID_JSON/);

        const wrongTokenDirect = gasRuntime.invokeDoPost(
            JSON.stringify({
                schema: 'OCRO_FEEDBACK_V1',
                centerCode: '테스트센터',
                message: '정상 의견',
            }),
            { token: 'wrong-token' },
        );
        assert.equal(wrongTokenDirect.json.ok, false);
        assert.match(wrongTokenDirect.json.error, /UNAUTHORIZED/);

        const extraFieldDirect = gasRuntime.invokeDoPost(
            JSON.stringify({
                schema: 'OCRO_FEEDBACK_V1',
                centerCode: '테스트센터',
                message: '정상 의견',
                rawCounselingRecord: '절대 허용 안 됨',
            }),
            { token: 'secret-collect-token-2026' },
        );
        assert.equal(extraFieldDirect.json.ok, false);
        assert.match(extraFieldDirect.json.error, /UNEXPECTED_FIELD/);

        const echoPayloads = new Map();
        const gasServer = http.createServer((req, res) => {
            const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'POST' && parsedUrl.pathname === '/macros/s/deployment-1/exec') {
                const chunks = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    const rawBody = Buffer.concat(chunks).toString('utf8');
                    const queryParams = Object.fromEntries(parsedUrl.searchParams.entries());
                    const result = gasRuntime.invokeDoPost(rawBody, queryParams);
                    const echoKey = crypto.randomBytes(8).toString('hex');
                    echoPayloads.set(echoKey, result);
                    res.writeHead(302, {
                        Location: `/macros/echo?user_content_key=${echoKey}`,
                    });
                    res.end();
                });
                return;
            }
            if (req.method === 'GET' && parsedUrl.pathname === '/macros/echo') {
                const key = parsedUrl.searchParams.get('user_content_key') || '';
                const stored = echoPayloads.get(key);
                if (!stored) {
                    res.writeHead(404);
                    res.end('Not found');
                    return;
                }
                echoPayloads.delete(key);
                res.writeHead(200, { 'Content-Type': `${stored.mimeType}; charset=utf-8` });
                res.end(stored.text);
                return;
            }
            res.writeHead(404);
            res.end('Unknown path');
        });

        await new Promise((resolve) => gasServer.listen(0, '127.0.0.1', resolve));
        const gasPort = gasServer.address().port;

        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-feedback-e2e-'));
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
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(baseUrl);

            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_test', 'AdminPass2026!');

            const unauthFeedback = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: '비로그인 전송 차단 확인' }),
            });
            assert.equal(unauthFeedback.status, 401);

            const unconfiguredStaffSettings = await (
                await fetch(`${baseUrl}/api/settings`, { headers: { Cookie: staffCookie } })
            ).json();
            assert.equal(unconfiguredStaffSettings.ocroFeedbackConfigured, false);

            const beforeConfiguredPost = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: {
                    Cookie: staffCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ message: '수집 주소 미등록 상태 테스트' }),
            });
            assert.equal(beforeConfiguredPost.status, 400);
            const beforeConfiguredJson = await beforeConfiguredPost.json();
            assert.equal(beforeConfiguredJson.error.code, 'FEEDBACK_URL_NOT_CONFIGURED');

            const staffPutForbidden = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: {
                    Cookie: staffCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    ocroFeedbackUrl: `http://127.0.0.1:${gasPort}/macros/s/deployment-1/exec`,
                }),
            });
            assert.equal(staffPutForbidden.status, 403);

            for (const badUrl of [
                'ftp://script.google.com/macros/s/abc/exec',
                'http://192.168.0.10/macros/s/abc/exec',
                'http://169.254.169.254/latest/meta-data',
            ]) {
                const badPut = await fetch(`${baseUrl}/api/settings`, {
                    method: 'PUT',
                    headers: {
                        Cookie: adminCookie,
                        Origin: baseUrl,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ ocroFeedbackUrl: badUrl }),
                });
                assert.equal(badPut.status, 400, `Expected 400 for invalid URL ${badUrl}`);
            }

            const collectorUrlCenterA = `http://127.0.0.1:${gasPort}/macros/s/deployment-1/exec?token=secret-collect-token-2026`;
            const saveUrlRes = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: {
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ ocroFeedbackUrl: collectorUrlCenterA }),
            });
            assert.equal(saveUrlRes.status, 200);

            const adminSettingsAfter = await (
                await fetch(`${baseUrl}/api/settings`, { headers: { Cookie: adminCookie } })
            ).json();
            assert.equal(adminSettingsAfter.ocroFeedbackConfigured, true);
            assert.equal(adminSettingsAfter.ocroFeedbackUrl, collectorUrlCenterA);

            const staffSettingsAfter = await (
                await fetch(`${baseUrl}/api/settings`, { headers: { Cookie: staffCookie } })
            ).json();
            assert.equal(staffSettingsAfter.ocroFeedbackConfigured, true);
            assert.equal(staffSettingsAfter.ocroFeedbackUrl, '');

            const emptyPost = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: {
                    Cookie: staffCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ message: '   ' }),
            });
            assert.equal(emptyPost.status, 400);

            const tooLongPost = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: {
                    Cookie: staffCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ message: '가'.repeat(2001) }),
            });
            assert.equal(tooLongPost.status, 400);

            const okPostCenterA = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: {
                    Cookie: staffCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    message: '=HYPERLINK("http://evil","수식주입방지확인") 문단 요약 항목 순서가 자연스럽습니다.',
                    appVersion: '3.4.15',
                }),
            });
            assert.equal(okPostCenterA.status, 200);
            const okJsonA = await okPostCenterA.json();
            assert.equal(okJsonA.ok, true);
            assert.equal(okJsonA.centerCode, '테스트센터');

            const collectorUrlCenterB = `http://127.0.0.1:${gasPort}/macros/s/deployment-1/exec?token=secret-collect-token-2026&centerCode=CENTER_SOUTH`;
            const saveCenterBRes = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: {
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ ocroFeedbackUrl: collectorUrlCenterB }),
            });
            assert.equal(saveCenterBRes.status, 200);

            const okPostCenterB = await fetch(`${baseUrl}/api/ocro/feedback`, {
                method: 'POST',
                headers: {
                    Cookie: adminCookie,
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    message: '복사 버튼 위치가 상단에도 있으면 편하겠습니다.',
                    appVersion: '3.4.15',
                }),
            });
            assert.equal(okPostCenterB.status, 200);
            const okJsonB = await okPostCenterB.json();
            assert.equal(okJsonB.centerCode, 'CENTER_SOUTH');

            const masterSheet = gasRuntime.sheets.get('전체_의견');
            const centerASheet = gasRuntime.sheets.get('센터_테스트센터');
            const centerBSheet = gasRuntime.sheets.get('센터_CENTER_SOUTH');
            assert.ok(masterSheet, 'Expected 전체_의견 sheet to be created');
            assert.ok(centerASheet, 'Expected 센터_테스트센터 sheet to be created');
            assert.ok(centerBSheet, 'Expected 센터_CENTER_SOUTH sheet to be created');

            assert.equal(masterSheet.rows.length, 3);
            assert.equal(centerASheet.rows.length, 2);
            assert.equal(centerBSheet.rows.length, 2);

            assert.equal(centerASheet.rows[1][2], '테스트센터');
            assert.equal(centerASheet.rows[1][4], 'user');
            assert.equal(centerASheet.rows[1][6].startsWith("'=HYPERLINK"), true);
            assert.equal(centerASheet.rows[1].join('|').includes('박○○'), false);
            assert.equal(centerASheet.rows[1].join('|').includes('staff_test'), false);

            assert.equal(centerBSheet.rows[1][2], 'CENTER_SOUTH');
            assert.equal(centerBSheet.rows[1][4], 'admin');

            assert.equal(gasRuntime.driveFiles.has('ocro-feedback-테스트센터.jsonl'), true);
            assert.equal(gasRuntime.driveFiles.has('ocro-feedback-CENTER_SOUTH.jsonl'), true);
            const parsedDriveA = JSON.parse(gasRuntime.driveFiles.get('ocro-feedback-테스트센터.jsonl').trim());
            assert.equal(parsedDriveA.centerCode, '테스트센터');

            const activityRes = await fetch(`${baseUrl}/api/activity`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(activityRes.status, 200);
            const activityJson = await activityRes.json();
            const feedbackLogs = (activityJson.entries || []).filter((entry) =>
                JSON.stringify(entry).includes('/api/ocro/feedback'),
            );
            assert.equal(feedbackLogs.length, 0);
        } finally {
            await stopChild(child);
            await new Promise((resolve) => gasServer.close(resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('isolates per-user general sticky memos across accounts/re-logins, stores salted SHA-256 4-digit PIN hashes without plaintext, enforces 5-fail 30s cooldown, and supports login-password PIN recovery', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocro-sticky-pin-api-'));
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
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(baseUrl);

            // 비로그인 401 차단 검증
            assert.equal((await fetch(`${baseUrl}/api/auth/general-memo`)).status, 401);
            assert.equal(
                (
                    await fetch(`${baseUrl}/api/auth/general-memo`, {
                        method: 'PUT',
                        headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ text: '비로그인 메모' }),
                    })
                ).status,
                401,
            );
            assert.equal((await fetch(`${baseUrl}/api/auth/ocro-pin/status`)).status, 401);

            const staffCookie1 = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const managerCookie = await loginAndGetCookie(baseUrl, 'manager_test', 'ManagerPass2026!');

            // 1) 일반 업무 메모 계정 격리 및 로그아웃 후 재로그인 유지
            const putStaffMemo = await fetch(`${baseUrl}/api/auth/general-memo`, {
                method: 'PUT',
                headers: { Cookie: staffCookie1, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: '내선 402호 · □ 오후 2시 주간 회의 자료 출력' }),
            });
            assert.equal(putStaffMemo.status, 200);

            const managerMemoJson = await (
                await fetch(`${baseUrl}/api/auth/general-memo`, { headers: { Cookie: managerCookie } })
            ).json();
            assert.equal(managerMemoJson.text, '');

            // staff 로그아웃 후 재로그인해도 일반 업무 메모 유지
            await fetch(`${baseUrl}/api/auth/logout`, {
                method: 'POST',
                headers: { Cookie: staffCookie1, Origin: baseUrl },
            });
            assert.equal((await fetch(`${baseUrl}/api/auth/general-memo`, { headers: { Cookie: staffCookie1 } })).status, 401);

            const staffCookie2 = await loginAndGetCookie(baseUrl, 'staff_test', 'StaffPass2026!');
            const reloginMemoJson = await (
                await fetch(`${baseUrl}/api/auth/general-memo`, { headers: { Cookie: staffCookie2 } })
            ).json();
            assert.equal(reloginMemoJson.text, '내선 402호 · □ 오후 2시 주간 회의 자료 출력');
            assert.equal(reloginMemoJson.stickyDefaultTab, null);
            assert.equal(reloginMemoJson.stickyWidth, 330);
            assert.equal(reloginMemoJson.stickyHeight, 440);

            // 다중 메모(최대 5장), 창 크기(최소 240x260 클램핑), 테마·폰트·시작 탭 저장 검증
            const putMultiRes = await fetch(`${baseUrl}/api/auth/general-memo`, {
                method: 'PUT',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notes: [
                        { id: 'n1', title: '할일', content: '☐ 주간 회의', pinned: true },
                        { id: 'n2', title: '내선', content: '405호 회복팀', pinned: false },
                    ],
                    activeNoteId: 'n2',
                    paperTheme: 'mint',
                    fontSize: 15,
                    stickyWidth: 460,
                    stickyHeight: 540,
                    stickyDefaultTab: 'general',
                }),
            });
            assert.equal(putMultiRes.status, 200);
            const multiJson = await putMultiRes.json();
            assert.equal(multiJson.notes.length, 2);
            assert.equal(multiJson.activeNoteId, 'n2');
            assert.equal(multiJson.text, '405호 회복팀');
            assert.equal(multiJson.paperTheme, 'mint');
            assert.equal(multiJson.fontSize, 15);
            assert.equal(multiJson.stickyWidth, 460);
            assert.equal(multiJson.stickyHeight, 540);
            assert.equal(multiJson.stickyDefaultTab, 'general');

            // 6장 초과 거부(400)
            const tooManyNotesRes = await fetch(`${baseUrl}/api/auth/general-memo`, {
                method: 'PUT',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notes: [1, 2, 3, 4, 5, 6].map((k) => ({ id: `n${k}`, title: `${k}`, content: '', pinned: false })),
                }),
            });
            assert.equal(tooManyNotesRes.status, 400);

            // 2) 4자리 PIN 솔트 SHA-256 해시 저장(평문 0자 · 상담 텍스트 필드 거부)
            const rejectExtraField = await fetch(`${baseUrl}/api/auth/ocro-pin/set`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '2580', counselingRawText: '절대 전송 금지' }),
            });
            assert.equal(rejectExtraField.status, 400);

            const setPinRes = await fetch(`${baseUrl}/api/auth/ocro-pin/set`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '2580', autoLockMinutes: 3 }),
            });
            assert.equal(setPinRes.status, 200);
            const setPinJson = await setPinRes.json();
            assert.equal(setPinJson.hasPin, true);
            assert.equal(setPinJson.autoLockMinutes, 3);

            const rawPrefsDisk = fs.readFileSync(path.join(dataDir, 'UserOcroPrefs.json'), 'utf8');
            assert.equal(rawPrefsDisk.includes('2580'), false, 'Plaintext PIN must NEVER be stored on disk');
            const parsedPrefs = JSON.parse(rawPrefsDisk);
            assert.match(parsedPrefs['u-staff'].ocroPinHash, /^[0-9a-f]{64}$/);
            assert.match(parsedPrefs['u-staff'].ocroPinSalt, /^[0-9a-f]{32}$/);

            // 정답 검증
            const okVerify = await fetch(`${baseUrl}/api/auth/ocro-pin/verify`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '2580' }),
            });
            assert.equal(okVerify.status, 200);

            // 5회 연속 오입력 -> 429 30초 쿨다운
            for (let i = 1; i <= 4; i++) {
                const bad = await fetch(`${baseUrl}/api/auth/ocro-pin/verify`, {
                    method: 'POST',
                    headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pin: '0000' }),
                });
                assert.equal(bad.status, 401);
            }
            const fifthBad = await fetch(`${baseUrl}/api/auth/ocro-pin/verify`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '0000' }),
            });
            assert.equal(fifthBad.status, 429);

            // 쿨다운 중에는 정답 PIN(2580)도 429로 차단됨
            const blockedDuringCooldown = await fetch(`${baseUrl}/api/auth/ocro-pin/verify`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '2580' }),
            });
            assert.equal(blockedDuringCooldown.status, 429);

            // 3) 로그인 비밀번호 재인증으로 쿨다운 해제 및 새 PIN(4826) 재설정
            const badPwReset = await fetch(`${baseUrl}/api/auth/ocro-pin/reset-with-password`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'WrongPassword!', newPin: '4826' }),
            });
            assert.equal(badPwReset.status, 401);

            const okPwReset = await fetch(`${baseUrl}/api/auth/ocro-pin/reset-with-password`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'StaffPass2026!', newPin: '4826' }),
            });
            assert.equal(okPwReset.status, 200);

            const verifyNewPin = await fetch(`${baseUrl}/api/auth/ocro-pin/verify`, {
                method: 'POST',
                headers: { Cookie: staffCookie2, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '4826' }),
            });
            assert.equal(verifyNewPin.status, 200);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
