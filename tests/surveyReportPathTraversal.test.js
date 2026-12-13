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

describe('#03 Survey report path traversal and directory stream crash protection', () => {
    it('blocks path traversal, cross-folder escape, symlink escape, and directory EISDIR crash while serving valid survey PDFs', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-report-traversal-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const validPdfBytes = '%PDF-1.4\n%Valid fake screening report\n%%EOF\n';
        const otherSecretPdfBytes = '%PDF-1.4\n%SECRET OTHER PATIENT REPORT\n%%EOF\n';

        fs.mkdirSync(path.join(attDir, 'ref-valid-1'), { recursive: true });
        fs.writeFileSync(path.join(attDir, 'ref-valid-1', 'survey-report_valid.pdf'), validPdfBytes);

        fs.mkdirSync(path.join(attDir, 'ref-traverse-1'), { recursive: true });
        fs.mkdirSync(path.join(attDir, 'ref-dot-1'), { recursive: true });

        fs.mkdirSync(path.join(attDir, 'ref-other-secret'), { recursive: true });
        fs.writeFileSync(path.join(attDir, 'ref-other-secret', 'secret.pdf'), otherSecretPdfBytes);

        fs.mkdirSync(path.join(attDir, 'ref-dir-crash', 'nested-dir.pdf'), { recursive: true });

        fs.mkdirSync(path.join(attDir, 'ref-symlink-1'), { recursive: true });

        const users = [
            {
                id: 'u-survey',
                username: 'survey_staff',
                password: hashPassword('Pass1234!'),
                name: '가짜설문담당',
                role: 'user',
                team: '증진팀',
                status: 'active',
                permissions: { onlineSurveyAccess: true },
            },
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '가짜센터',
                teams: [{ name: '증진팀', code: 'JJ' }],
            }),
        );

        fs.symlinkSync(
            path.join(dataDir, 'Users.json'),
            path.join(attDir, 'ref-symlink-1', 'escaped-link.pdf'),
        );

        const submissions = [
            { submissionId: 'sub-valid-1', internalSurveyId: 'isv-valid-1', assignedUserId: 'u-survey', status: 'IMPORTED' },
            { submissionId: 'sub-traverse-data', internalSurveyId: 'isv-traverse-data', assignedUserId: 'u-survey', status: 'IMPORTED' },
            { submissionId: 'sub-cross-folder', internalSurveyId: 'isv-cross-folder', assignedUserId: 'u-survey', status: 'IMPORTED' },
            { submissionId: 'sub-dot-crash', internalSurveyId: 'isv-dot-crash', assignedUserId: 'u-survey', status: 'IMPORTED' },
            { submissionId: 'sub-dir-pdf', internalSurveyId: 'isv-dir-pdf', assignedUserId: 'u-survey', status: 'IMPORTED' },
            { submissionId: 'sub-symlink', internalSurveyId: 'isv-symlink', assignedUserId: 'u-survey', status: 'IMPORTED' },
        ];
        fs.writeFileSync(path.join(dataDir, 'SurveySubmissions.json'), JSON.stringify(submissions, null, 2));

        const referrals = [
            {
                referralId: 'ref-valid-1',
                refNo: 'JJ-26-001',
                name: '가짜정상설문',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-valid-1',
                assignedStaffId: 'u-survey',
                attachments: [{ id: 'survey-report_valid.pdf', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
            {
                referralId: 'ref-traverse-1',
                refNo: 'JJ-26-002',
                name: '가짜상위탈출',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-traverse-data',
                assignedStaffId: 'u-survey',
                attachments: [{ id: '../../data/Users.json', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
            {
                referralId: 'ref-cross-1',
                refNo: 'JJ-26-003',
                name: '가짜타폴더탈출',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-cross-folder',
                assignedStaffId: 'u-survey',
                attachments: [{ id: 'ref-other-secret/secret.pdf', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
            {
                referralId: 'ref-dot-1',
                refNo: 'JJ-26-004',
                name: '가짜현재폴더크래시',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-dot-crash',
                assignedStaffId: 'u-survey',
                attachments: [{ id: '.', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
            {
                referralId: 'ref-dir-crash',
                refNo: 'JJ-26-005',
                name: '가짜디렉토리PDF',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-dir-pdf',
                assignedStaffId: 'u-survey',
                attachments: [{ id: 'nested-dir.pdf', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
            {
                referralId: 'ref-symlink-1',
                refNo: 'JJ-26-006',
                name: '가짜심링크탈출',
                team: '증진팀',
                source: 'ONLINE_SURVEY',
                sourceSubmissionId: 'sub-symlink',
                assignedStaffId: 'u-survey',
                attachments: [{ id: 'escaped-link.pdf', name: '결과보고서.pdf', type: 'application/pdf' }],
            },
        ];
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify(referrals, null, 2));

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
            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'survey_staff', password: 'Pass1234!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

            const traverseRes = await fetch(`${baseUrl}/api/surveys/submissions/sub-traverse-data/report`, {
                headers: { Cookie: cookie },
            });
            const traverseBody = await traverseRes.text();
            assert.equal(traverseRes.status, 403);
            assert.equal(traverseBody.includes('survey_staff'), false);

            const crossRes = await fetch(`${baseUrl}/api/surveys/submissions/sub-cross-folder/report`, {
                headers: { Cookie: cookie },
            });
            const crossBody = await crossRes.text();
            assert.equal(crossRes.status, 403);
            assert.equal(crossBody.includes('SECRET OTHER PATIENT REPORT'), false);

            const symlinkRes = await fetch(`${baseUrl}/api/surveys/submissions/sub-symlink/report`, {
                headers: { Cookie: cookie },
            });
            const symlinkBody = await symlinkRes.text();
            assert.equal(symlinkRes.status, 403);
            assert.equal(symlinkBody.includes('survey_staff'), false);

            const dotRes = await fetch(`${baseUrl}/api/surveys/submissions/sub-dot-crash/report`, {
                headers: { Cookie: cookie },
            });
            assert.equal(dotRes.status, 403);

            const dirPdfRes = await fetch(`${baseUrl}/api/surveys/submissions/sub-dir-pdf/report`, {
                headers: { Cookie: cookie },
            });
            assert.equal([403, 404].includes(dirPdfRes.status), true);

            const healthAfter = await fetch(`${baseUrl}/api/health`);
            assert.equal(healthAfter.status, 200);

            const validRes1 = await fetch(`${baseUrl}/api/surveys/submissions/sub-valid-1/report`, {
                headers: { Cookie: cookie },
            });
            assert.equal(validRes1.status, 200);
            assert.equal(await validRes1.text(), validPdfBytes);

            const validRes2 = await fetch(`${baseUrl}/api/surveys/isv-valid-1/report`, {
                headers: { Cookie: cookie },
            });
            assert.equal(validRes2.status, 200);
            assert.equal(await validRes2.text(), validPdfBytes);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
