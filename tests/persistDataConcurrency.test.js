import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { hashPassword } from '../server/auth/passwordHash.js';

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

async function startTestServer({ dataDir, attDir }) {
    const port = await getFreePort();
    const child = spawn(process.execPath, ['server.js'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            PORT: String(port),
            NODE_ENV: 'test',
            DATA_DIR: dataDir,
            ATTACHMENTS_DIR: attDir,
            SURVEY_TRACK_A_MODE: 'mock',
            VOICE_SYSTEM_ENABLED: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    return { child, baseUrl, getStderr: () => stderr };
}

async function waitForServer(baseUrl, getStderr) {
    for (let i = 0; i < 300; i++) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`server failed to start: ${getStderr()}`);
}

async function stopTestServer(child) {
    if (!child || child.killed || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
            resolve();
        }, 3000);
        child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

function seedBaseFiles(dataDir) {
    fs.writeFileSync(
        path.join(dataDir, 'Users.json'),
        JSON.stringify([
            {
                id: 'admin',
                username: 'admin',
                name: '관리자가짜',
                password: hashPassword('adm1234'),
                role: 'admin',
                status: 'active',
                team: '자살예방팀',
                permissions: {},
            },
        ])
    );
    fs.writeFileSync(
        path.join(dataDir, 'Settings.json'),
        JSON.stringify({
            setupCompleted: true,
            orgName: '동시성검증센터',
            suicideAccessScope: 'suicide_team',
            teams: [{ name: '자살예방팀', code: 'JY' }],
        })
    );
    const initialRecords = [];
    for (let i = 1; i <= 400; i++) {
        initialRecords.push({
            uid: `2026-${String(i).padStart(3, '0')}`,
            name: `초기가짜_${i}`,
            team: '자살예방팀',
            assignee: '관리자가짜',
            processingStatus: '처리중',
            registrationStatus: '미등록',
            notes: [{ id: `n-${i}`, content: '가짜초기상담기록'.repeat(80) }],
            attachments: [],
            version: 1,
        });
    }
    fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify(initialRecords, null, 2));
}

async function loginAdmin(baseUrl) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ username: 'admin', password: 'adm1234' }),
    });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
}

describe('#04 persistData concurrency and rollback isolation', () => {
    it('preserves every accepted concurrent save without stale snapshot overwrite', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'persist-concurrency-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });
        seedBaseFiles(dataDir);

        const { child, baseUrl, getStderr } = await startTestServer({ dataDir, attDir });
        try {
            await waitForServer(baseUrl, getStderr);
            const cookie = await loginAdmin(baseUrl);

            const postItem = (idx) =>
                fetch(`${baseUrl}/api/suicideattempters`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                    },
                    body: JSON.stringify({
                        uid: `2026-9${String(idx).padStart(2, '0')}`,
                        name: `동시저장가짜_${idx}`,
                        team: '자살예방팀',
                        assignee: '관리자가짜',
                        processingStatus: '처리중',
                        registrationStatus: '미등록',
                    }),
                }).then(async (r) => ({ status: r.status, body: await r.json() }));

            const wave1 = postItem(1);
            const wave2 = postItem(2);

            const res1 = await wave1;
            assert.equal(res1.status, 200);

            const wave3 = postItem(3);
            const [res2, res3] = await Promise.all([wave2, wave3]);
            assert.equal(res2.status, 200);
            assert.equal(res3.status, 200);

            const listRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                headers: { Cookie: cookie },
            });
            assert.equal(listRes.status, 200);
            const inMemoryList = await listRes.json();
            const inMemoryUids = new Set(inMemoryList.map((r) => r.uid));

            const onDiskList = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            const onDiskUids = new Set(onDiskList.map((r) => r.uid));

            for (const expectedUid of ['2026-901', '2026-902', '2026-903']) {
                assert.equal(inMemoryUids.has(expectedUid), true, `memoryCache missing ${expectedUid}`);
                assert.equal(onDiskUids.has(expectedUid), true, `disk file missing ${expectedUid}`);
            }
        } finally {
            await stopTestServer(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('does not roll back an earlier committed save when a concurrently queued later save fails', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'persist-rollback-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });
        seedBaseFiles(dataDir);

        const saFilePath = path.join(dataDir, 'SuicideAttempters.json');
        const { child, baseUrl, getStderr } = await startTestServer({ dataDir, attDir });
        try {
            await waitForServer(baseUrl, getStderr);
            const cookie = await loginAdmin(baseUrl);

            const warmList = await fetch(`${baseUrl}/api/suicideattempters`, {
                headers: { Cookie: cookie },
            });
            assert.equal(warmList.status, 200);

            const postItem = (uid, name) =>
                fetch(`${baseUrl}/api/suicideattempters`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                    },
                    body: JSON.stringify({
                        uid,
                        name,
                        team: '자살예방팀',
                        assignee: '관리자가짜',
                        processingStatus: '처리중',
                        registrationStatus: '미등록',
                    }),
                }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

            const reqA = postItem('2026-801', '선행성공가짜');
            const reqB = postItem('2026-802', '후행실패가짜');

            const resA = await reqA;
            assert.equal(resA.status, 200);

            const committedBytesAfterA = fs.readFileSync(saFilePath);
            fs.unlinkSync(saFilePath);
            fs.mkdirSync(saFilePath);

            let resB;
            try {
                resB = await reqB;
            } finally {
                fs.rmSync(saFilePath, { recursive: true, force: true });
                fs.writeFileSync(saFilePath, committedBytesAfterA);
            }
            assert.equal(resB.status, 500);

            const afterRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                headers: { Cookie: cookie },
            });
            assert.equal(afterRes.status, 200);
            const afterList = await afterRes.json();
            const afterUids = new Set(afterList.map((r) => r.uid));

            assert.equal(afterUids.has('2026-801'), true, 'committed save 2026-801 must not be rolled back by B failure');
            assert.equal(afterUids.has('2026-802'), false, 'failed save 2026-802 must be rolled back from memoryCache');
        } finally {
            await stopTestServer(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
