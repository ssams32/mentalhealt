import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { hashPassword } from '../server/auth/passwordHash.js';
import { resolveReferralRefNoYearYY, todayKst } from '../shared/referralDomain.js';
import { OCRO_COMMIT_SHA, OCRO_RUNTIME_FILE_LIST } from '../server/ocro/ocroFiles.js';
import { fetchOcroRuntime } from '../server/ocro/fetchOcroRuntime.js';
import {
    OCRO_AUTH_CHANNEL_NAME,
    OCRO_AUTH_DESTROY_STORAGE_KEY,
    createOcroMiddleware,
    injectStandaloneLogoutGuardIntoHtml,
    inspectOcroBundleCompatibility,
} from '../server/ocro/ocroRouter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const ocroSrcRoot = path.resolve(repoRoot, '../ocro-src');
const hasOcroSrc = fs.existsSync(path.join(ocroSrcRoot, 'index.html'));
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

async function waitForServer(baseUrl, timeoutMs = 30000) {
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

function seedStandardTestDir(dataDir, extraSettings = {}, initialSa = [], initialRefs = []) {
    fs.mkdirSync(dataDir, { recursive: true });
    const users = [
        {
            id: 'u-admin',
            username: 'admin_p5',
            password: hashPassword('AdminPass2027!'),
            name: '김○○',
            role: 'admin',
            team: '자살예방팀',
            status: 'active',
        },
        {
            id: 'u-manager',
            username: 'manager_p5',
            password: hashPassword('ManagerPass2027!'),
            name: '이○○',
            role: 'manager',
            team: '증진팀',
            status: 'active',
        },
        {
            id: 'u-staff',
            username: 'staff_p5',
            password: hashPassword('StaffPass2027!'),
            name: '박○○',
            role: 'user',
            team: '자살예방팀',
            status: 'active',
        },
        {
            id: 'u-other',
            username: 'other_p5',
            password: hashPassword('OtherPass2027!'),
            name: '최○○',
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
            orgName: '검수회귀정신건강복지센터',
            orgShortName: '검수센터',
            suicideAccessScope: 'all_staff',
            anonymizeDestroyedSuicide: true,
            teams: [
                { name: '증진팀', code: 'JJ' },
                { name: '회복팀', code: 'HB' },
                { name: '자살예방팀', code: 'JY' },
            ],
            regions: ['중앙동', '남부동'],
            ...extraSettings,
        }),
    );
    fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify(initialRefs, null, 2));
    fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify(initialSa, null, 2));
}

describe('2027-01-02 전체 검수 우선순위 5개 회귀 테스트 (F-04, F-11·F-12, F-09, F-05·F-13, F-01·F-02·F-03·F-15)', () => {
    it('[F-04] 비관리자 내부 자살시도자 API(목록·요약·단건·충돌·수정)에서 개인정보파기 행 PII를 마스킹하고 PII 덮어쓰기를 403으로 차단하며 관리자·토글 OFF 호환을 유지한다', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'f04-sa-privacy-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(attDir, { recursive: true });

        const destroyedRecord = {
            uid: '2026-501',
            sn: '2026-501',
            requestAgency: '경찰',
            requesterInfo: '경사 이○○ 010-1111-2222',
            privacyAcquisitionDate: '2026-12-10',
            receiptDate: '2026-12-10',
            pic: '26-50100',
            name: '김○○',
            gender: '남성',
            birthDate: '1990-01-01',
            age: 37,
            phoneNumber: '010-9999-8888',
            address: '가짜시 가짜로 101',
            infoTarget: '자살시도자',
            processingStatus: '개인정보파기',
            disposalReason: '서비스거부',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '중앙동',
            team: '자살예방팀',
            assignee: '박○○',
            remarks: '비고 민감 연락처 010-9999-8888',
            notes: [{ id: 'n-secret', content: '파기대상 상담 원문 기록', author: '박○○', createdAt: '2026-12-11' }],
            attachments: [{ id: 'att-1', name: '김○○_의뢰공문.pdf', url: '/attachments/2026-501/att-1.pdf' }],
            version: 2,
        };
        const activeRecord = {
            uid: '2026-502',
            sn: '2026-502',
            requestAgency: '소방',
            requesterInfo: '구급대 최○○',
            receiptDate: '2026-12-15',
            pic: '26-50200',
            name: '박○○',
            gender: '여성',
            birthDate: '1995-05-05',
            age: 31,
            processingStatus: '처리중',
            disposalReason: '',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '남부동',
            team: '자살예방팀',
            assignee: '박○○',
            remarks: '진행중 비고',
            notes: [{ id: 'n-open', content: '진행중 상담 메모', author: '박○○', createdAt: '2026-12-15' }],
            attachments: [],
            version: 1,
        };

        seedStandardTestDir(dataDir, { anonymizeDestroyedSuicide: true, suicideAccessScope: 'all_staff' }, [
            destroyedRecord,
            activeRecord,
        ]);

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
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_p5', 'AdminPass2027!');
            const managerCookie = await loginAndGetCookie(baseUrl, 'manager_p5', 'ManagerPass2027!');
            const staffCookie = await loginAndGetCookie(baseUrl, 'other_p5', 'OtherPass2027!');

            for (const nonAdminCookie of [staffCookie, managerCookie]) {
                const fullList = await (
                    await fetch(`${baseUrl}/api/suicideattempters`, { headers: { Cookie: nonAdminCookie } })
                ).json();
                const maskedRow = fullList.find((r) => r.uid === '2026-501');
                assert.ok(maskedRow);
                assert.equal(maskedRow.name, '');
                assert.equal(maskedRow.gender, '');
                assert.equal(maskedRow.birthDate, '');
                assert.equal(maskedRow.age, '');
                assert.equal(maskedRow.phoneNumber, '');
                assert.equal(maskedRow.address, '');
                assert.equal(maskedRow.requesterInfo, '');
                assert.equal(maskedRow.remarks, '');
                assert.deepEqual(maskedRow.notes, []);
                assert.deepEqual(maskedRow.attachments, []);
                assert.equal(maskedRow.sn, '2026-501');

                const openRow = fullList.find((r) => r.uid === '2026-502');
                assert.equal(openRow.name, '박○○');
                assert.equal(openRow.notes.length, 1);

                const summaryList = await (
                    await fetch(`${baseUrl}/api/suicideattempters?view=summary`, { headers: { Cookie: nonAdminCookie } })
                ).json();
                const maskedSummary = summaryList.find((r) => r.uid === '2026-501');
                assert.equal(maskedSummary.name, '');
                assert.equal(maskedSummary.requesterInfo, '');
                assert.equal(maskedSummary.remarks, '');
                assert.equal(maskedSummary.noteCount, 0);
                assert.equal(maskedSummary.latestNote, '');
                assert.equal(maskedSummary.latestNoteAuthor, '');
                assert.equal(maskedSummary.latestNoteDate, '');
                assert.equal(maskedSummary.attachmentCount, 0);
                assert.deepEqual(maskedSummary.attachments, []);

                const singleRow = await (
                    await fetch(`${baseUrl}/api/suicideattempters/2026-501`, { headers: { Cookie: nonAdminCookie } })
                ).json();
                assert.equal(singleRow.name, '');
                assert.equal(singleRow.phoneNumber, '');
                assert.equal(singleRow.address, '');
                assert.equal(singleRow.remarks, '');
                assert.deepEqual(singleRow.notes, []);
                assert.deepEqual(singleRow.attachments, []);
            }

            const adminSingle = await (
                await fetch(`${baseUrl}/api/suicideattempters/2026-501`, { headers: { Cookie: adminCookie } })
            ).json();
            assert.equal(adminSingle.name, '김○○');
            assert.equal(adminSingle.notes.length, 1);
            assert.equal(adminSingle.attachments.length, 1);

            for (const piiPayload of [
                { name: '최○○', version: 2 },
                { remarks: '덮어쓰기시도', version: 2 },
                { requesterInfo: '덮어쓰기', version: 2 },
                { phoneNumber: '010-0000-0000', version: 2 },
                { notes: [{ id: 'n2', content: '무단주입', author: '최○○', createdAt: '2027-01-02' }], version: 2 },
            ]) {
                const blockedPatch = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                    method: 'PATCH',
                    headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify(piiPayload),
                });
                assert.equal(blockedPatch.status, 403);
                assert.equal((await blockedPatch.json()).code, 'DESTROYED_PII_UPDATE_FORBIDDEN');

                const blockedPut = await fetch(`${baseUrl}/api/suicideattempters`, {
                    method: 'PUT',
                    headers: { Cookie: managerCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uid: '2026-501', ...piiPayload }),
                });
                assert.equal(blockedPut.status, 403);
                assert.equal((await blockedPut.json()).code, 'DESTROYED_PII_UPDATE_FORBIDDEN');
            }

            const conflictRes = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                method: 'PATCH',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ region: '남부동', version: 1 }),
            });
            assert.equal(conflictRes.status, 409);
            const conflictJson = await conflictRes.json();
            assert.equal(conflictJson.code, 'VERSION_CONFLICT');
            assert.equal(conflictJson.latestRecord.name, '');
            assert.equal(conflictJson.latestRecord.remarks, '');
            assert.deepEqual(conflictJson.latestRecord.notes, []);

            const nonPiiPatch = await fetch(`${baseUrl}/api/suicideattempters/2026-501`, {
                method: 'PATCH',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ disposalProofOther: '등기 반송 확인 완료', version: 2 }),
            });
            assert.equal(nonPiiPatch.status, 200);
            const nonPiiJson = await nonPiiPatch.json();
            assert.equal(nonPiiJson.record.disposalProofOther, '등기 반송 확인 완료');
            assert.equal(nonPiiJson.record.name, '');

            const diskAfter = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            const diskDestroyed = diskAfter.find((r) => r.uid === '2026-501');
            assert.equal(diskDestroyed.name, '김○○');
            assert.equal(diskDestroyed.phoneNumber, '010-9999-8888');
            assert.equal(diskDestroyed.notes.length, 1);
            assert.equal(diskDestroyed.disposalProofOther, '등기 반송 확인 완료');

            const toggleOffRes = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ anonymizeDestroyedSuicide: false }),
            });
            assert.equal(toggleOffRes.status, 200);
            const unmaskedAfterToggleOff = await (
                await fetch(`${baseUrl}/api/suicideattempters/2026-501`, { headers: { Cookie: staffCookie } })
            ).json();
            assert.equal(unmaskedAfterToggleOff.name, '김○○');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('[F-09] 자살시도자 수정·삭제·휴지통 복원·공유 링크 동시 저장을 단일 뮤텍스와 필수 version 낙관적 잠금으로 직렬화해 행 유실을 원천 차단한다', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'f09-sa-concurrency-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(attDir, { recursive: true });

        const seededRows = [1, 2, 3, 4, 5].map((n) => ({
            uid: `2026-70${n}`,
            sn: `2026-70${n}`,
            requestAgency: '경찰',
            receiptDate: '2026-12-20',
            pic: `26-70${n}00`,
            name: `김○○`,
            gender: '남성',
            birthDate: '1988-08-08',
            age: 38,
            processingStatus: '처리중',
            disposalReason: '',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '중앙동',
            team: '자살예방팀',
            assignee: '박○○',
            remarks: `초기_${n}`,
            notes: [],
            attachments: [],
            version: 1,
        }));

        seedStandardTestDir(dataDir, { anonymizeDestroyedSuicide: false }, seededRows);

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
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_p5', 'AdminPass2027!');
            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_p5', 'StaffPass2027!');

            const missingVerPatch = await fetch(`${baseUrl}/api/suicideattempters/2026-701`, {
                method: 'PATCH',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ remarks: '버전누락' }),
            });
            assert.equal(missingVerPatch.status, 400);
            assert.equal((await missingVerPatch.json()).code, 'VERSION_REQUIRED');

            const invalidVerPut = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'PUT',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ uid: '2026-701', remarks: '잘못된버전', version: 0 }),
            });
            assert.equal(invalidVerPut.status, 400);
            assert.equal((await invalidVerPut.json()).code, 'INVALID_VERSION');

            const enableShareRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: true, password: 'SharePass2027!', regenerateToken: true }),
            });
            assert.equal(enableShareRes.status, 200);
            const shareToken = (await enableShareRes.json()).token;
            const shareAuthRes = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                method: 'POST',
                headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'SharePass2027!' }),
            });
            assert.equal(shareAuthRes.status, 200);
            const shareSessionToken = (await shareAuthRes.json()).shareSessionToken;

            const [internalPatchRes, sharePatchRes, singleDeleteRes, bulkDeleteRes] = await Promise.all([
                fetch(`${baseUrl}/api/suicideattempters/2026-701`, {
                    method: 'PATCH',
                    headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        remarks: '내부수정완료',
                        __injectedAdminFlag: true,
                        mhisTransferStatus: 'CONFIRMED_SAVED',
                        version: 1,
                    }),
                }),
                fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-702`, {
                    method: 'PATCH',
                    headers: {
                        Origin: baseUrl,
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({ remarks: '공유링크동시수정완료', version: 1 }),
                }),
                fetch(`${baseUrl}/api/suicideattempters/2026-703`, {
                    method: 'DELETE',
                    headers: { Cookie: adminCookie, Origin: baseUrl },
                }),
                fetch(`${baseUrl}/api/suicideattempters/bulk-delete`, {
                    method: 'POST',
                    headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ uids: ['2026-704', '2026-705'] }),
                }),
            ]);

            assert.equal(internalPatchRes.status, 200);
            assert.equal(sharePatchRes.status, 200);
            assert.equal(singleDeleteRes.status, 200);
            assert.equal(bulkDeleteRes.status, 200);

            const diskRows = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            assert.deepEqual(
                diskRows.map((r) => r.uid).sort(),
                ['2026-701', '2026-702'],
            );
            const row701 = diskRows.find((r) => r.uid === '2026-701');
            const row702 = diskRows.find((r) => r.uid === '2026-702');
            assert.equal(row701.remarks, '내부수정완료');
            assert.equal(row701.version, 2);
            assert.equal('__injectedAdminFlag' in row701, false);
            assert.equal('mhisTransferStatus' in row701, false);
            assert.equal(row702.remarks, '공유링크동시수정완료');
            assert.equal(row702.version, 2);

            const trashRows = JSON.parse(fs.readFileSync(path.join(dataDir, 'Trash.json'), 'utf8'));
            assert.deepEqual(
                trashRows.map((r) => r.uid).sort(),
                ['2026-703', '2026-704', '2026-705'],
            );

            const [restore703Res, concurrentPatch701Res] = await Promise.all([
                fetch(`${baseUrl}/api/trash/restore`, {
                    method: 'POST',
                    headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: '2026-703' }),
                }),
                fetch(`${baseUrl}/api/suicideattempters/2026-701`, {
                    method: 'PATCH',
                    headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ region: '남부동', version: 2 }),
                }),
            ]);
            assert.equal(restore703Res.status, 200);
            assert.equal(concurrentPatch701Res.status, 200);

            const finalRows = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            assert.deepEqual(
                finalRows.map((r) => r.uid).sort(),
                ['2026-701', '2026-702', '2026-703'],
            );
            assert.equal(finalRows.find((r) => r.uid === '2026-701').region, '남부동');
            assert.equal(finalRows.find((r) => r.uid === '2026-701').version, 3);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('[F-11 & F-12] 로컬 ocro-src(fc44f384) 런타임 45개 화이트리스트·브리지 정합성과 CI 토큰 누락 실패(fail-closed)를 검증한다', async () => {
        if (hasOcroSrc) {
            const gitHead = spawnSync('git', ['-C', ocroSrcRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
            assert.equal(gitHead.status, 0);
            assert.equal(gitHead.stdout.trim(), OCRO_COMMIT_SHA);

            const compat = inspectOcroBundleCompatibility(ocroSrcRoot);
            assert.equal(compat.ready, true);
            assert.equal(compat.compatible, true);
            assert.deepEqual(compat.missingFiles, []);
            assert.deepEqual(compat.missingBridgeMarkers, []);

            const indexHtml = fs.readFileSync(path.join(ocroSrcRoot, 'index.html'), 'utf8');
            const referencedAssets = [
                'index.html',
                ...[...indexHtml.matchAll(/href="([^"?]+\.css)/g)].map((m) => m[1]),
                ...[...indexHtml.matchAll(/src="([^"?]+\.js)/g)].map((m) => m[1]),
            ];
            assert.deepEqual([...referencedAssets].sort(), [...OCRO_RUNTIME_FILE_LIST].sort());
        }

        const staleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f11-stale-ocro-'));
        try {
            fs.writeFileSync(path.join(staleDir, 'index.html'), '<!doctype html><html><body>stale</body></html>');
            fs.writeFileSync(path.join(staleDir, 'app.js'), 'window.CounselingApp = {};');
            const staleCompat = inspectOcroBundleCompatibility(staleDir);
            assert.equal(staleCompat.ready, true);
            assert.equal(staleCompat.compatible, false);
            assert.equal(staleCompat.missingBridgeMarkers.includes('OCRO_STICKY_ORGANIZE_REQ'), true);

            const warnMessages = [];
            const mw = createOcroMiddleware({
                requireAuth: (_req, _res, next) => next(),
                getOcroDir: () => staleDir,
                logger: { warn: (msg) => warnMessages.push(msg) },
            });
            const fakeRes = {
                headersSent: false,
                setHeader() {},
                status() {
                    return this;
                },
                type() {
                    return this;
                },
                send() {
                    return this;
                },
                sendFile(_p, _o, cb) {
                    if (cb) cb();
                },
            };
            await mw({ method: 'GET', url: '/ocro/', originalUrl: '/ocro/', headers: {} }, fakeRes);
            assert.equal(warnMessages.length, 1);
            assert.match(warnMessages[0], /Runtime compatibility warning/);

            await assert.rejects(
                () => fetchOcroRuntime({ targetDir: path.join(staleDir, 'out'), token: '', tokenFile: '' }),
                /Missing OCRO_GITHUB_TOKEN/,
            );
        } finally {
            fs.rmSync(staleDir, { recursive: true, force: true });
        }
    });

    it('[F-05 & F-13] PIN 복구 브루트포스 제한·감사 로그, ocro-pin/set currentPin 우회 차단, 새 탭 OCRO 로그아웃 즉시 파기 및 포스트잇 no-print를 검증한다', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'f05-f13-pin-print-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(attDir, { recursive: true });
        seedStandardTestDir(dataDir);

        let ocroDir = ocroSrcRoot;
        if (!hasOcroSrc) {
            ocroDir = path.join(tmpRoot, 'ocro-fixture');
            fs.mkdirSync(ocroDir, { recursive: true });
            fs.writeFileSync(
                path.join(ocroDir, 'index.html'),
                '<!doctype html><html><head><title>OCRO Fixture</title></head><body></body></html>',
            );
        }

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
            const staffCookie = await loginAndGetCookie(baseUrl, 'staff_p5', 'StaffPass2027!');
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_p5', 'AdminPass2027!');

            const setInitialPin = await fetch(`${baseUrl}/api/auth/ocro-pin/set`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin: '1357', autoLockMinutes: 5, lockEntireSticky: true }),
            });
            assert.equal(setInitialPin.status, 200);

            const bypassAttempt = await fetch(`${baseUrl}/api/auth/ocro-pin/set`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ autoLockMinutes: 0, lockEntireSticky: false }),
            });
            assert.equal(bypassAttempt.status, 401);
            assert.equal((await bypassAttempt.json()).error.code, 'CURRENT_PIN_MISMATCH');

            const statusAfterBypass = await (
                await fetch(`${baseUrl}/api/auth/ocro-pin/status`, { headers: { Cookie: staffCookie } })
            ).json();
            assert.equal(statusAfterBypass.autoLockMinutes, 5);
            assert.equal(statusAfterBypass.lockEntireSticky, true);

            const authorizedPolicyUpdate = await fetch(`${baseUrl}/api/auth/ocro-pin/set`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ currentPin: '1357', autoLockMinutes: 3, lockEntireSticky: true }),
            });
            assert.equal(authorizedPolicyUpdate.status, 200);
            assert.equal((await authorizedPolicyUpdate.json()).autoLockMinutes, 3);

            for (let attempt = 1; attempt <= 4; attempt += 1) {
                const wrongPw = await fetch(`${baseUrl}/api/auth/ocro-pin/reset-with-password`, {
                    method: 'POST',
                    headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: `WrongPass_${attempt}`, newPin: '2468' }),
                });
                assert.equal(wrongPw.status, 401);
            }
            const fifthWrongPw = await fetch(`${baseUrl}/api/auth/ocro-pin/reset-with-password`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'WrongPass_5', newPin: '2468' }),
            });
            assert.equal(fifthWrongPw.status, 429);
            assert.equal((await fifthWrongPw.json()).error.code, 'LOGIN_LOCKED');

            const blockedRightPw = await fetch(`${baseUrl}/api/auth/ocro-pin/reset-with-password`, {
                method: 'POST',
                headers: { Cookie: staffCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'StaffPass2027!', newPin: '2468' }),
            });
            assert.equal(blockedRightPw.status, 429);

            const activityRes = await fetch(`${baseUrl}/api/activity`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(activityRes.status, 200);
            const activityEntries = (await activityRes.json()).entries || [];
            assert.equal(
                activityEntries.some((e) => String(e.action || '').includes('상담 메모 PIN 복구 실패')),
                true,
            );
            assert.equal(
                activityEntries.some((e) => String(e.action || '').includes('상담 메모 PIN 설정 변경 실패')),
                true,
            );

            const standaloneHtmlRes = await fetch(`${baseUrl}/ocro/?standalone=1&session=u-staff-1`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(standaloneHtmlRes.status, 200);
            const standaloneHtml = await standaloneHtmlRes.text();
            assert.equal(standaloneHtml.includes(OCRO_AUTH_CHANNEL_NAME), true);
            assert.equal(standaloneHtml.includes(OCRO_AUTH_DESTROY_STORAGE_KEY), true);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }

        const guardedHtml = injectStandaloneLogoutGuardIntoHtml('<!doctype html><html><head></head><body>민감상담원문</body></html>');
        const guardScriptMatch = guardedHtml.match(/<script>([\s\S]*?)<\/script>/);
        assert.ok(guardScriptMatch);

        const bcSubscribers = [];
        class FakeBroadcastChannel {
            constructor(name) {
                this.name = name;
                this.onmessage = null;
                bcSubscribers.push(this);
            }
            postMessage(data) {
                for (const sub of bcSubscribers) {
                    if (sub !== this && sub.name === this.name && typeof sub.onmessage === 'function') {
                        sub.onmessage({ data });
                    }
                }
            }
            close() {}
        }

        let standaloneReplacedUrl = '';
        const standaloneDoc = {
            documentElement: { innerHTML: '<body>김○○ 상담원문 30건</body>' },
        };
        const standaloneWindow = {
            BroadcastChannel: FakeBroadcastChannel,
            document: standaloneDoc,
            onbeforeunload: () => 'block',
            location: {
                replace(url) {
                    standaloneReplacedUrl = url;
                },
            },
            postMessage() {},
            addEventListener() {},
        };
        vm.runInNewContext(guardScriptMatch[1], {
            window: standaloneWindow,
            document: standaloneDoc,
            BroadcastChannel: FakeBroadcastChannel,
        });

        const tmpUiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f13-ui-print-'));
        const origBC = globalThis.BroadcastChannel;
        try {
            globalThis.BroadcastChannel = FakeBroadcastChannel;
            const reactUrl = pathToFileURL(require.resolve('react')).href;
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
                    .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, spec) => `from '${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}'`);
                const outPath = path.join(tmpUiDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, rewritten);
                return outPath;
            };
            compileTs('types.ts');
            compileTs('utils/safeLocalStorage.ts');
            const cleanupModPath = compileTs('utils/sessionCleanup.ts');
            const wsModPath = compileTs('components/ocro/OcroOrganizerWorkspace.tsx');

            const cleanupMod = await import(pathToFileURL(cleanupModPath).href);
            const wsMod = await import(pathToFileURL(wsModPath).href);

            let childClosed = false;
            let childReplaced = '';
            const trackedPopup = {
                closed: false,
                document: { documentElement: { innerHTML: '<textarea>상담메모</textarea>' } },
                location: { replace: (u) => { childReplaced = u; } },
                postMessage() {},
                close() { childClosed = true; },
            };
            cleanupMod.registerStandaloneOcroTab(trackedPopup);
            cleanupMod.clearOcroBrowserStorage();

            assert.equal(standaloneDoc.documentElement.innerHTML, '');
            assert.equal(standaloneReplacedUrl, 'about:blank');
            assert.equal(standaloneWindow.onbeforeunload, null);
            assert.equal(trackedPopup.document.documentElement.innerHTML, '');
            assert.equal(childReplaced, 'about:blank');
            assert.equal(childClosed, true);

            const inactiveWsHtml = renderToStaticMarkup(
                React.createElement(wsMod.default, {
                    currentUser: {
                        id: 'u-staff',
                        username: 'staff_p5',
                        name: '박○○',
                        role: 'user',
                        team: '자살예방팀',
                        status: 'active',
                        createdDate: '2027-01-02',
                        lastLogin: '',
                    },
                    active: false,
                    visited: true,
                    sessionEpoch: 1,
                    feedbackConfigured: false,
                    onSubmitFeedback: async () => {},
                }),
            );
            assert.match(inactiveWsHtml, /data-testid="ocro-organizer-workspace"[^>]*class="block no-print"/);

            const stickyHostSrc = fs.readFileSync(
                path.join(repoRoot, 'components/ocro/OcroStickyNoteHost.tsx'),
                'utf8',
            );
            assert.match(stickyHostSrc, /data-testid="ocro-inapp-floating-sticky"[\s\S]{0,120}className="no-print"/);
            assert.match(stickyHostSrc, /data-testid="ocro-parent-pin-recovery-modal"[\s\S]{0,200}no-print/);
        } finally {
            globalThis.BroadcastChannel = origBC;
            fs.rmSync(tmpUiDir, { recursive: true, force: true });
        }
    });

    it('[F-01, F-02, F-03, F-15] 2027년 의뢰 채번(requestDate/KST)·예산 연도 인코딩·병렬 테스트 설정 및 OCRO 정책 테스트를 검증한다', async () => {
        assert.equal(resolveReferralRefNoYearYY('2026-10-10', new Date('2027-01-02T06:00:00+09:00')), '26');
        assert.equal(resolveReferralRefNoYearYY('2027.01.02', new Date('2027-01-02T06:00:00+09:00')), '27');
        assert.equal(resolveReferralRefNoYearYY('', new Date('2026-12-31T15:30:00Z')), '27');
        assert.equal(resolveReferralRefNoYearYY('invalid-date', new Date('2026-12-31T15:30:00Z')), '27');

        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'f01-refno-year-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(attDir, { recursive: true });
        seedStandardTestDir(dataDir, {}, [], [
            {
                referralId: 'ref-2026-1',
                refNo: 'JJ-26-004',
                clientId: 'C_OLD_26',
                name: '김○○',
                team: '증진팀',
                requestDate: '2026-12-20',
                version: 1,
            },
        ]);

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
            const adminCookie = await loginAndGetCookie(baseUrl, 'admin_p5', 'AdminPass2027!');

            const retroRes = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: '이○○',
                    phone: '010-1111-2222',
                    team: '증진팀',
                    requestDate: '2026-12-30',
                }),
            });
            assert.equal(retroRes.status, 201);
            assert.equal((await retroRes.json()).data.refNo, 'JJ-26-005');

            const currentYearYY = todayKst().slice(2, 4);
            const curRes = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: { Cookie: adminCookie, Origin: baseUrl, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: '박○○',
                    phone: '010-3333-4444',
                    team: '증진팀',
                }),
            });
            assert.equal(curRes.status, 201);
            assert.equal((await curRes.json()).data.refNo, `JJ-${currentYearYY}-001`);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }

        const budgetYearSrc = fs.readFileSync(path.join(repoRoot, 'components/budget/budgetYear.ts'), 'utf8');
        const { outputText: budgetYearJs } = ts.transpileModule(budgetYearSrc, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        });
        const tmpByDir = fs.mkdtempSync(path.join(os.tmpdir(), 'f02-budget-year-'));
        try {
            fs.writeFileSync(path.join(tmpByDir, 'types.js'), 'export {};');
            const byModPath = path.join(tmpByDir, 'budgetYear.mjs');
            fs.writeFileSync(byModPath, budgetYearJs.replace(/from\s+['"]\.\.\/\.\.\/types['"]/g, "from './types.js'"));
            const { encodeStoredYear, decodeStoredYear } = await import(pathToFileURL(byModPath).href);
            assert.equal(decodeStoredYear(encodeStoredYear(2026)), 2026);
            assert.equal(decodeStoredYear('2026'), null);
            assert.equal(decodeStoredYear('2026@2025'), null);
        } finally {
            fs.rmSync(tmpByDir, { recursive: true, force: true });
        }

        const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
        assert.match(pkgJson.scripts.test, /--test-concurrency=2/);
        assert.match(pkgJson.scripts['harness:verify'], /--test-concurrency=2/);
        const prePushSrc = fs.readFileSync(path.join(repoRoot, '.githooks/pre-push'), 'utf8');
        assert.match(prePushSrc, /--test-concurrency=2/);

        if (hasOcroSrc) {
            const ocroPolicyRun = spawnSync(process.execPath, [path.join(ocroSrcRoot, 'tests/test-data-policy.js')], {
                encoding: 'utf8',
            });
            assert.equal(ocroPolicyRun.status, 0, ocroPolicyRun.stdout + ocroPolicyRun.stderr);

            const ocroFeedbackRun = spawnSync(process.execPath, [path.join(ocroSrcRoot, 'tests/test-feedback.js')], {
                encoding: 'utf8',
            });
            assert.equal(ocroFeedbackRun.status, 0, ocroFeedbackRun.stdout + ocroFeedbackRun.stderr);
        }
    });
});
