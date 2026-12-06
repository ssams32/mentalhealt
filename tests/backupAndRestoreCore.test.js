import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { createBackupService, checkTargetAvailability } from '../server/backup/backupService.js';
import { createBackupRouter } from '../server/backup/backupRouter.js';
import { hashPassword } from '../server/auth/passwordHash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('backupService & backupRouter target availability, settings validation, and snapshot retention', () => {
    it('validates target availability markers, settings boundaries (including 0=unlimited), router RBAC, and retention pruning', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-core-'));
        try {
            const dataDir = path.join(tmpRoot, 'data');
            const attDir = path.join(tmpRoot, 'attachments');
            const targetDir = path.join(tmpRoot, 'usb-target');
            const missingDir = path.join(tmpRoot, 'missing-target');
            const fileNotDir = path.join(tmpRoot, 'plain-file');

            fs.mkdirSync(dataDir, { recursive: true });
            fs.mkdirSync(path.join(attDir, 'ref-1'), { recursive: true });
            fs.mkdirSync(targetDir, { recursive: true });
            fs.writeFileSync(fileNotDir, 'not-a-dir');

            fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([{ referralId: 'r-1', name: '김백업' }]));
            fs.writeFileSync(path.join(attDir, 'ref-1', 'memo.txt'), 'synthetic-attachment');

            const markerName = '.imhc-backup-target';
            assert.equal(checkTargetAvailability({ path: missingDir }).available, false);
            assert.equal(checkTargetAvailability({ path: fileNotDir }).available, false);
            const missingMarker = checkTargetAvailability({ path: targetDir, marker: markerName });
            assert.equal(missingMarker.available, false);
            assert.match(missingMarker.reason, /\.imhc-backup-target/);

            fs.writeFileSync(path.join(targetDir, markerName), 'ok');
            assert.equal(checkTargetAvailability({ path: targetDir, marker: markerName }).available, true);

            fs.writeFileSync(
                path.join(dataDir, 'BackupSettings.json'),
                JSON.stringify({ autoTime: '03:15', lastAutoRunDate: '2026-10-01' })
            );

            const backupService = createBackupService({
                dataDir,
                attachmentsDir: attDir,
                env: {
                    BACKUP_TARGET_1_NAME: '가짜USB',
                    BACKUP_TARGET_1_PATH: targetDir,
                    BACKUP_TARGET_1_HOST_PATH: '/volumeUSB1/usbshare',
                    BACKUP_TARGET_1_MARKER: markerName,
                    BACKUP_TARGET_2_NAME: '미연결장치',
                    BACKUP_TARGET_2_PATH: missingDir,
                },
            });

            const migrated = backupService.readSettings();
            assert.deepEqual(migrated.autoTimes, ['03:15']);
            assert.deepEqual(migrated.lastAutoRunDates['2026-10-01'], ['03:15']);

            const requireAdminStub = (req, res, next) => {
                const role = req.headers['x-role'];
                if (!role) return res.status(401).json({ success: false, error: '인증 필요' });
                if (role !== 'admin') return res.status(403).json({ success: false, error: '관리자 전용' });
                next();
            };

            const app = express();
            app.use(express.json());
            app.use('/api/backup', createBackupRouter({ backupService, requireAdmin: requireAdminStub }));
            const server = await new Promise((resolve) => {
                const s = app.listen(0, '127.0.0.1', () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${server.address().port}`;

            const call = async (method, urlPath, { role = 'admin', body } = {}) => {
                const headers = {};
                if (role) headers['x-role'] = role;
                if (body !== undefined) headers['Content-Type'] = 'application/json';
                const res = await fetch(`${baseUrl}${urlPath}`, {
                    method,
                    headers,
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });
                return { status: res.status, json: await res.json() };
            };

            try {
                assert.equal((await call('GET', '/api/backup/settings', { role: null })).status, 401);
                assert.equal((await call('GET', '/api/backup/targets', { role: 'user' })).status, 403);

                const targetsRes = await call('GET', '/api/backup/targets');
                assert.equal(targetsRes.status, 200);
                assert.equal(targetsRes.json.targets.find((t) => t.id === 1).available, true);
                assert.equal(targetsRes.json.targets.find((t) => t.id === 2).available, false);

                assert.equal((await call('PUT', '/api/backup/settings', { body: { autoTime: '25:99' } })).status, 400);
                assert.equal((await call('PUT', '/api/backup/settings', { body: { retentionCount: -1 } })).status, 400);
                assert.equal((await call('PUT', '/api/backup/settings', { body: { retentionCount: 366 } })).status, 400);
                assert.equal((await call('PUT', '/api/backup/settings', { body: { activeTargetId: 99 } })).status, 400);
                assert.equal((await call('PUT', '/api/backup/settings', { body: { retentionCount: 0 } })).status, 200);

                await call('PUT', '/api/backup/settings', { body: { activeTargetId: 2 } });
                assert.equal((await call('POST', '/api/backup/run')).status, 400);

                fs.mkdirSync(path.join(targetDir, 'imhc-backup-20260101-000001'), { recursive: true });
                fs.mkdirSync(path.join(targetDir, 'imhc-backup-20260102-000001'), { recursive: true });

                const saveValid = await call('PUT', '/api/backup/settings', {
                    body: { activeTargetId: 1, autoEnabled: false, retentionCount: 2 },
                });
                assert.equal(saveValid.status, 200);

                const runRes = await call('POST', '/api/backup/run');
                assert.equal(runRes.status, 200);
                assert.equal(runRes.json.started, true);

                let status = null;
                for (let i = 0; i < 60; i++) {
                    await new Promise((r) => setTimeout(r, 40));
                    status = (await call('GET', '/api/backup/status')).json.status;
                    if (status.state === 'done' || status.state === 'error') break;
                }
                assert.equal(status.state, 'done');

                const snapshots = fs
                    .readdirSync(targetDir)
                    .filter((n) => n.startsWith('imhc-backup-') && !n.includes('.tmp-'))
                    .sort();
                assert.equal(snapshots.length, 2);
                assert.equal(snapshots.includes('imhc-backup-20260101-000001'), false);
                assert.equal(snapshots.includes('imhc-backup-20260102-000001'), true);
            } finally {
                await new Promise((resolve) => server.close(resolve));
            }
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

describe('Live server.js restore flows, PUT immutable-identifier contract, and ISP achievement auth/tiers', () => {
    it('verifies internal .bak creation, Trash & PendingReferrals restore, PUT identifier protection, and /api/analysis/isp-achievement 401 + tier evaluation', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-restore-isp-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                {
                    id: 'syn_admin',
                    username: 'syn_admin',
                    name: '가짜관리자',
                    password: hashPassword('AdminPass!1234'),
                    role: 'admin',
                    team: '증진팀',
                    status: 'active',
                },
                {
                    id: 'syn_staff',
                    username: 'syn_staff',
                    name: '가짜실무자',
                    password: hashPassword('StaffPass!1234'),
                    role: 'user',
                    team: '증진팀',
                    status: 'active',
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify(
                [
                    {
                        referralId: 'ref-live-1',
                        refNo: 'JJ-26-001',
                        clientId: 'C-live-1',
                        externalReferralId: 'EXT-777',
                        sourceSubmissionId: 'SUB-001',
                        name: '김의뢰',
                        phone: '010-5555-0001',
                        team: '증진팀',
                        problem: '초기문제',
                        closureStatus: '미종결',
                        version: 1,
                        notes: [],
                        attachments: [],
                        createdAt: '2026-09-01T00:00:00.000Z',
                        updatedAt: '2026-09-01T00:00:00.000Z',
                    },
                    {
                        referralId: 'ref-live-2',
                        refNo: 'JJ-26-004',
                        clientId: 'C-live-2',
                        name: '이의뢰',
                        phone: '010-5555-0002',
                        team: '증진팀',
                        problem: '보존확인',
                        closureStatus: '미종결',
                        version: 1,
                        notes: [],
                        attachments: [],
                        createdAt: '2026-09-01T00:00:00.000Z',
                        updatedAt: '2026-09-01T00:00:00.000Z',
                    },
                ],
                null,
                2
            )
        );

        fs.writeFileSync(
            path.join(dataDir, 'Trash.json'),
            JSON.stringify([
                {
                    uid: '2026-001',
                    name: '박자살시도복원',
                    team: '증진팀',
                    _trashSource: 'SuicideAttempters',
                    deletedAt: new Date().toISOString(),
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'PendingReferrals.json'),
            JSON.stringify([
                {
                    id: 'pend-1',
                    name: '최대기복원',
                    phone: '010-5555-0009',
                    source: 'website',
                    dismissedAt: '2026-10-02T00:00:00.000Z',
                    dismissedBy: 'syn_admin',
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'clients.json'),
            JSON.stringify([
                { id: 'c1', name: '홍길동', registrationNo: '2024-001', managementCategory: '집중관리', team: '증진팀' },
                { id: 'c2', name: '김철수', registrationNo: '2024-002', managementCategory: '집중관리', team: '증진팀' },
                { id: 'c3', name: '이영희', registrationNo: '2024-003', managementCategory: '일시관리', team: '증진팀' },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'counseling_records.json'),
            JSON.stringify([
                { clientId: 'c1', date: '2024-05-02', type: 'visit' },
                { clientId: 'c1', date: '2024-05-09', type: 'inOffice' },
                { clientId: 'c1', date: '2024-05-16', type: 'visit' },
                { clientId: 'c1', date: '2024-05-23', type: 'inOffice' },
                { clientId: 'c1', date: '2024-05-30', type: 'visit' },
                { clientId: 'c2', date: '2024-05-03', type: 'visit' },
                { clientId: 'c2', date: '2024-05-10', type: 'inOffice' },
                { clientId: 'c2', date: '2024-05-17', type: 'visit' },
                { clientId: 'c3', date: '2024-05-04', type: 'visit' },
                { clientId: 'c3', date: '2024-05-11', type: 'inOffice' },
                { clientId: 'c3', date: '2024-05-18', type: 'visit' },
                { clientId: 'c3', date: '2024-05-25', type: 'inOffice' },
            ])
        );

        const port = 19100 + Math.floor(Math.random() * 600);
        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: path.join(tmpRoot, 'audio'),
            },
            stdio: 'ignore',
        });

        try {
            const deadline = Date.now() + 15000;
            let ready = false;
            while (Date.now() < deadline) {
                try {
                    const r = await fetch(`${baseUrl}/api/health`);
                    if (r.ok) {
                        ready = true;
                        break;
                    }
                } catch {}
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.equal(ready, true);

            const loginAs = async (username, password) => {
                const res = await fetch(`${baseUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };

            const adminCookie = await loginAs('syn_admin', 'AdminPass!1234');
            const staffCookie = await loginAs('syn_staff', 'StaffPass!1234');

            const unauthIsp = await fetch(`${baseUrl}/api/analysis/isp-achievement?month=2024-05`);
            assert.equal(unauthIsp.status, 401);

            const authIsp = await fetch(`${baseUrl}/api/analysis/isp-achievement?month=2024-05`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(authIsp.status, 200);
            const ispBody = await authIsp.json();
            assert.equal(ispBody.success, true);
            assert.equal(ispBody.data.find((m) => m.memberName === '홍길동').status, 'success');
            assert.equal(ispBody.data.find((m) => m.memberName === '김철수').statusText, '개입 부족 (미달)');
            assert.equal(ispBody.data.find((m) => m.memberName === '이영희').statusText, '과잉 개입 (ISP 점검 요망)');

            for (const badBody of [
                { externalReferralId: 'TAMPERED' },
                { referralId: 'ref-tampered' },
                { refNo: 'JJ-26-999' },
                { sourceSubmissionId: 'SUB-TAMPERED' },
            ]) {
                const putBad = await fetch(`${baseUrl}/api/referrals/ref-live-1`, {
                    method: 'PUT',
                    headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ version: 1, ...badBody }),
                });
                assert.equal(putBad.status, 400);
            }

            const putGood = await fetch(`${baseUrl}/api/referrals/ref-live-1`, {
                method: 'PUT',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    referralId: 'ref-live-1',
                    refNo: 'JJ-26-001',
                    externalReferralId: 'EXT-777',
                    sourceSubmissionId: 'SUB-001',
                    problem: '정상수정완료',
                    __unexpectedField: 'should-be-stripped',
                    createdAt: '1999-01-01T00:00:00.000Z',
                    version: 1,
                }),
            });
            assert.equal(putGood.status, 200);

            const onDiskAfterPut = JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8'));
            const updatedRef = onDiskAfterPut.find((r) => r.referralId === 'ref-live-1');
            assert.equal(updatedRef.problem, '정상수정완료');
            assert.equal('__unexpectedField' in updatedRef, false);
            assert.equal(updatedRef.createdAt, '2026-09-01T00:00:00.000Z');
            assert.equal(updatedRef.version, 2);

            const backupsRoot = path.join(dataDir, 'backups');
            assert.equal(fs.existsSync(backupsRoot), true);
            const backupDates = fs.readdirSync(backupsRoot);
            assert.ok(backupDates.length >= 1);
            const bakFiles = fs.readdirSync(path.join(backupsRoot, backupDates[0]));
            assert.ok(bakFiles.some((f) => f.startsWith('Referrals_') && f.endsWith('.json.bak')));

            const delRes = await fetch(`${baseUrl}/api/referrals/ref-live-1`, {
                method: 'DELETE',
                headers: { Origin: baseUrl, Cookie: adminCookie },
            });
            assert.equal(delRes.status, 200);
            assert.equal(
                JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8')).some((r) => r.referralId === 'ref-live-1'),
                false
            );

            const staffRestoreDenied = await fetch(`${baseUrl}/api/trash/restore`, {
                method: 'POST',
                headers: { Origin: baseUrl, Cookie: staffCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'ref-live-1' }),
            });
            assert.equal(staffRestoreDenied.status, 403);

            const adminRestoreRef = await fetch(`${baseUrl}/api/trash/restore`, {
                method: 'POST',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'ref-live-1' }),
            });
            assert.equal(adminRestoreRef.status, 200);
            const restoredDiskRefs = JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8'));
            const restoredItem = restoredDiskRefs.find((r) => r.referralId === 'ref-live-1');
            assert.ok(restoredItem);
            assert.equal('_trashSource' in restoredItem, false);
            assert.equal('deletedAt' in restoredItem, false);

            const adminRestoreSa = await fetch(`${baseUrl}/api/trash/restore`, {
                method: 'POST',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: '2026-001' }),
            });
            assert.equal(adminRestoreSa.status, 200);
            const restoredSa = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            assert.equal(restoredSa.length, 1);
            assert.equal(restoredSa[0].uid, '2026-001');
            assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'Trash.json'), 'utf8')).length, 0);

            const restorePending = await fetch(`${baseUrl}/api/pending-referrals/pend-1/restore`, {
                method: 'POST',
                headers: { Origin: baseUrl, Cookie: staffCookie },
            });
            assert.equal(restorePending.status, 200);
            const pendingDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'PendingReferrals.json'), 'utf8'));
            assert.equal('dismissedAt' in pendingDisk[0], false);

            const postBody = {
                name: '신규채번검증',
                phone: '010-7777-8888',
                team: '증진팀',
                requestDate: '2026-10-10',
                problem: '결번 비재사용 및 멱등성 확인',
            };
            const create1 = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: {
                    Origin: baseUrl,
                    Cookie: adminCookie,
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'idem-key-seq-1',
                },
                body: JSON.stringify(postBody),
            });
            assert.equal(create1.status, 201);
            const c1Json = await create1.json();
            assert.equal(c1Json.data.refNo, 'JJ-26-005');

            const createReplay = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: {
                    Origin: baseUrl,
                    Cookie: adminCookie,
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'idem-key-seq-1',
                },
                body: JSON.stringify(postBody),
            });
            assert.equal(createReplay.status, 201);
            const replayJson = await createReplay.json();
            assert.equal(replayJson.data.referralId, c1Json.data.referralId);
            assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8')).length, 3);

            const createConflict = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: {
                    Origin: baseUrl,
                    Cookie: adminCookie,
                    'Content-Type': 'application/json',
                    'Idempotency-Key': 'idem-key-seq-1',
                },
                body: JSON.stringify({ ...postBody, name: '다른이름충돌' }),
            });
            assert.equal(createConflict.status, 409);
        } finally {
            child.kill('SIGTERM');
            await new Promise((resolve) => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
