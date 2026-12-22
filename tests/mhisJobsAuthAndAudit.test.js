import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../server/auth/passwordHash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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

describe('#02 POST /api/mhis/jobs authorization and zero-PII audit logging', () => {
    it('enforces team scope, unregistered online survey draft permission and assignee checks, and writes zero-PII audit logs', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-jobs-auth-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            { id: 'u-admin', username: 'admin', password: hashPassword('Pass1234!'), name: '가짜관리자', role: 'admin', team: '증진팀', status: 'active' },
            { id: 'u-mgr-jj', username: 'mgr_jj', password: hashPassword('Pass1234!'), name: '가짜증진팀장', role: 'manager', team: '증진팀', status: 'active' },
            { id: 'u-jj-plain', username: 'jj_plain', password: hashPassword('Pass1234!'), name: '가짜증진직원', role: 'user', team: '증진팀', status: 'active', permissions: { onlineSurveyAccess: false } },
            { id: 'u-jj-survey-owner', username: 'jj_survey_owner', password: hashPassword('Pass1234!'), name: '가짜설문담당', role: 'user', team: '증진팀', status: 'active', permissions: { onlineSurveyAccess: true } },
            { id: 'u-jj-survey-other', username: 'jj_survey_other', password: hashPassword('Pass1234!'), name: '가짜설문타직원', role: 'user', team: '증진팀', status: 'active', permissions: { onlineSurveyAccess: true } },
            { id: 'u-hb-staff', username: 'hb_staff', password: hashPassword('Pass1234!'), name: '가짜회복직원', role: 'user', team: '회복팀', status: 'active', permissions: { onlineSurveyAccess: false } },
            { id: 'u-sub-1', username: 'sub1_staff', password: hashPassword('Pass1234!'), name: '가짜분소1직원', role: 'user', team: '분소1팀', status: 'active' },
            { id: 'u-sub-2', username: 'sub2_staff', password: hashPassword('Pass1234!'), name: '가짜분소2직원', role: 'user', team: '분소2팀', status: 'active' },
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '가짜정신건강센터',
                subTeamParent: '남부분소',
                subTeams: [{ name: '분소1팀' }, { name: '분소2팀' }],
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '회복팀', code: 'HB' },
                    { name: '남부분소', code: 'NB' },
                ],
            }),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Mhis_Templates.json'),
            JSON.stringify([
                {
                    id: 'intake',
                    name: '접수상담',
                    steps: [
                        { label: '성명', action: 'fill', source: 'name', format: 'as-is', fixedValue: null },
                        { label: '연락처', action: 'fill', source: 'phone', format: 'as-is', fixedValue: null },
                        { label: '진단명', action: 'fill', source: 'diagnosisName', format: 'as-is', fixedValue: null },
                    ],
                    updatedAt: '2026-12-13T00:00:00.000Z',
                },
            ]),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SurveySubmissions.json'),
            JSON.stringify([
                {
                    submissionId: 'sub-assigned-1',
                    internalSurveyId: 'isv-assigned-1',
                    assignedUserId: 'u-jj-survey-owner',
                    status: 'IMPORTED',
                },
                {
                    submissionId: 'sub-unassigned-1',
                    internalSurveyId: 'isv-unassigned-1',
                    assignedUserId: '',
                    status: 'IMPORTED',
                },
            ]),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify([
                {
                    referralId: 'ref-hb-001',
                    refNo: '2026-001',
                    name: '가짜타팀내담자',
                    phone: '010-0000-1111',
                    diagnosisName: '가짜진단A',
                    team: '회복팀',
                    assignee: '가짜회복직원',
                    assignedStaffId: 'u-hb-staff',
                    registrationStatus: '등록',
                },
                {
                    referralId: 'ref-branch-001',
                    refNo: '2026-002',
                    name: '가짜분소내담자',
                    phone: '010-0000-2222',
                    diagnosisName: '가짜진단B',
                    team: '남부분소',
                    subTeam: '분소1팀',
                    assignee: '가짜분소1직원',
                    assignedStaffId: 'u-sub-1',
                    registrationStatus: '등록',
                },
                {
                    referralId: 'ref-survey-assigned',
                    refNo: '2026-003',
                    name: '가짜설문배정초안',
                    phone: '010-0000-3333',
                    diagnosisName: '가짜설문진단C',
                    team: '증진팀',
                    source: 'ONLINE_SURVEY',
                    sourceSubmissionId: 'sub-assigned-1',
                    referralStatus: 'DRAFT',
                    registrationStatus: '미등록',
                    assignedStaffId: 'u-jj-survey-owner',
                },
                {
                    referralId: 'ref-survey-unassigned',
                    refNo: '2026-004',
                    name: '가짜설문미배정초안',
                    phone: '010-0000-4444',
                    diagnosisName: '가짜설문진단D',
                    team: '증진팀',
                    source: 'ONLINE_SURVEY',
                    sourceSubmissionId: 'sub-unassigned-1',
                    referralStatus: 'DRAFT',
                    registrationStatus: '미등록',
                },
            ]),
        );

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
            const login = async (username) => {
                const res = await fetch(`${baseUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                    body: JSON.stringify({ username, password: 'Pass1234!' }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };

            const adminCookie = await login('admin');
            const mgrJjCookie = await login('mgr_jj');
            const jjPlainCookie = await login('jj_plain');
            const jjSurveyOwnerCookie = await login('jj_survey_owner');
            const jjSurveyOtherCookie = await login('jj_survey_other');
            const hbStaffCookie = await login('hb_staff');
            const sub1Cookie = await login('sub1_staff');
            const sub2Cookie = await login('sub2_staff');

            const createJob = async (cookie, referralId) => {
                const res = await fetch(`${baseUrl}/api/mhis/jobs`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                    },
                    body: JSON.stringify({ templateId: 'intake', referralId }),
                });
                return { status: res.status, json: await res.json().catch(() => null) };
            };

            const crossTeamRes = await createJob(jjPlainCookie, '2026-001');
            assert.equal(crossTeamRes.status, 403);
            assert.equal(JSON.stringify(crossTeamRes.json).includes('가짜타팀내담자'), false);

            const ownTeamRes = await createJob(hbStaffCookie, '2026-001');
            assert.equal(ownTeamRes.status, 200);
            assert.equal(ownTeamRes.json.data.title, '접수상담 · 가짜타팀내담자');

            assert.equal((await createJob(sub1Cookie, '2026-002')).status, 200);
            assert.equal((await createJob(sub2Cookie, '2026-002')).status, 403);

            assert.equal((await createJob(jjPlainCookie, '2026-003')).status, 403);
            assert.equal((await createJob(jjSurveyOtherCookie, '2026-003')).status, 403);
            assert.equal((await createJob(mgrJjCookie, '2026-003')).status, 403);
            assert.equal((await createJob(jjSurveyOwnerCookie, '2026-004')).status, 403);

            const ownerSurveyRes = await createJob(jjSurveyOwnerCookie, '2026-003');
            assert.equal(ownerSurveyRes.status, 200);
            assert.equal(ownerSurveyRes.json.data.title, '접수상담 · 가짜설문배정초안');

            assert.equal((await createJob(adminCookie, '2026-004')).status, 200);

            const helperBatRes = await fetch(`${baseUrl}/api/mhis/helper`, {
                headers: { Cookie: hbStaffCookie },
            });
            assert.equal(helperBatRes.status, 200);
            const helperBatText = await helperBatRes.text();
            const codeMatch = /\$code = '([A-Za-z0-9_-]+)'/.exec(helperBatText);
            assert.ok(codeMatch);

            const sessionRes = await fetch(`${baseUrl}/api/mhis/helper/session`, {
                method: 'POST',
                headers: { 'X-Helper-Code': codeMatch[1] },
            });
            assert.equal(sessionRes.status, 200);
            const helperToken = (await sessionRes.text()).trim();

            const fetchJobRes = await fetch(`${baseUrl}/api/mhis/helper/job`, {
                headers: { 'X-Helper-Session': helperToken },
            });
            assert.equal(fetchJobRes.status, 200);
            const fetchJobText = await fetchJobRes.text();
            assert.match(fetchJobText, /^JOB\n/);

            const auditRaw = fs.readFileSync(path.join(dataDir, 'AuditEntries.json'), 'utf8');
            const auditEntries = JSON.parse(auditRaw);
            assert.equal(auditEntries.some((e) => e.action === 'MHIS_JOB_CREATE_DENIED' && e.actorUserId === 'u-jj-plain' && e.targetId === 'ref-hb-001' && e.result === 'DENIED'), true);
            assert.equal(auditEntries.some((e) => e.action === 'MHIS_JOB_CREATE_DENIED' && e.actorUserId === 'u-jj-survey-other' && e.targetId === 'ref-survey-assigned' && e.result === 'DENIED'), true);
            assert.equal(auditEntries.some((e) => e.action === 'MHIS_JOB_CREATED' && e.actorUserId === 'u-hb-staff' && e.targetId === 'ref-hb-001' && e.result === 'SUCCESS'), true);
            assert.equal(auditEntries.some((e) => e.action === 'MHIS_HELPER_JOB_DELIVERED' && e.actorUserId === 'u-hb-staff' && e.targetId === 'ref-hb-001' && e.result === 'SUCCESS'), true);

            for (const piiSample of ['가짜타팀내담자', '010-0000-1111', '가짜진단A', '가짜설문배정초안', '010-0000-3333']) {
                assert.equal(auditRaw.includes(piiSample), false, `AuditEntries leaked PII: ${piiSample}`);
            }
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
