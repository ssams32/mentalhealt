import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../server/auth/passwordHash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('staff assignedBusinesses API persistence, RBAC, backward compatibility, and team rename sync', () => {
    it('persists checked businesses across reloads, rejects unauthorized or invalid businesses, preserves legacy users, and updates on team rename', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-business-check-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify(
                {
                    orgName: '가짜정신건강복지센터',
                    orgShortName: '가짜센터',
                    region: '가짜시',
                    setupCompleted: true,
                    teams: [
                        { name: '증진팀', code: 'JJ' },
                        { name: '회복팀', code: 'HB' },
                        { name: '자살예방센터', code: 'JY' },
                        { name: '아동청소년', code: 'AC' },
                        { name: '남부분소', code: 'NB' },
                    ],
                    subTeams: [],
                    subTeamParent: '',
                    regions: ['중리동'],
                    referralPaths: ['기타'],
                    budgetDocType: 'proposal',
                },
                null,
                2
            )
        );

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify(
                [
                    {
                        id: 'syn_admin',
                        username: 'syn_admin',
                        name: '김○○',
                        password: hashPassword('AdminPass!1234'),
                        role: 'admin',
                        team: '증진팀',
                        status: 'active',
                    },
                    {
                        id: 'staff_jj',
                        username: 'staff_jj',
                        name: '이○○',
                        password: hashPassword('StaffPass!1234'),
                        role: 'user',
                        team: '증진팀',
                        status: 'active',
                    },
                    {
                        id: 'staff_nb',
                        username: 'staff_nb',
                        name: '한○○',
                        password: hashPassword('StaffPass!1234'),
                        role: 'user',
                        team: '남부분소',
                        status: 'active',
                    },
                    {
                        id: 'staff_hb',
                        username: 'staff_hb',
                        name: '박○○',
                        password: hashPassword('StaffPass!1234'),
                        role: 'user',
                        team: '회복팀',
                        status: 'active',
                    },
                    {
                        id: 'staff_ac',
                        username: 'staff_ac',
                        name: '조○○',
                        password: hashPassword('StaffPass!1234'),
                        role: 'user',
                        team: '아동청소년',
                        status: 'active',
                    },
                ],
                null,
                2
            )
        );

        const port = 19700 + Math.floor(Math.random() * 500);
        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: path.join(tmpRoot, 'audio'),
                SURVEY_TRACK_A_MODE: 'mock',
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
                await new Promise(r => setTimeout(r, 120));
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
            const staffCookie = await loginAs('staff_jj', 'StaffPass!1234');

            const forbiddenRes = await fetch(`${baseUrl}/api/users/staff_jj/assigned-businesses`, {
                method: 'PATCH',
                headers: { Origin: baseUrl, Cookie: staffCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignedBusinesses: ['아동청소년'] }),
            });
            assert.equal(forbiddenRes.status, 403);

            const invalidTypeRes = await fetch(`${baseUrl}/api/users/staff_jj/assigned-businesses`, {
                method: 'PATCH',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignedBusinesses: '아동청소년' }),
            });
            assert.equal(invalidTypeRes.status, 400);

            const unknownBizRes = await fetch(`${baseUrl}/api/users/staff_jj/assigned-businesses`, {
                method: 'PATCH',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignedBusinesses: ['미등록유령사업'] }),
            });
            assert.equal(unknownBizRes.status, 400);

            const saveJjRes = await fetch(`${baseUrl}/api/users/staff_jj/assigned-businesses`, {
                method: 'PATCH',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignedBusinesses: [' 아동청소년 ', '아동청소년'] }),
            });
            assert.equal(saveJjRes.status, 200);
            const saveJjBody = await saveJjRes.json();
            assert.equal(saveJjBody.success, true);
            assert.deepEqual(saveJjBody.user.assignedBusinesses, ['아동청소년']);
            assert.equal('password' in saveJjBody.user, false);

            const saveNbRes = await fetch(`${baseUrl}/api/users/staff_nb/assigned-businesses`, {
                method: 'PATCH',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ assignedBusinesses: ['아동청소년'] }),
            });
            assert.equal(saveNbRes.status, 200);

            const reloadUsersRes = await fetch(`${baseUrl}/api/users`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(reloadUsersRes.status, 200);
            const reloadedUsers = await reloadUsersRes.json();
            assert.deepEqual(reloadedUsers.find(u => u.id === 'staff_jj').assignedBusinesses, ['아동청소년']);
            assert.deepEqual(reloadedUsers.find(u => u.id === 'staff_nb').assignedBusinesses, ['아동청소년']);
            assert.equal(reloadedUsers.find(u => u.id === 'staff_hb').assignedBusinesses, undefined);

            const putUserRes = await fetch(`${baseUrl}/api/users`, {
                method: 'PUT',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'staff_jj', name: '이○○', team: '증진팀', role: 'manager', status: 'active' }),
            });
            assert.equal(putUserRes.status, 200);
            const putUserBody = await putUserRes.json();
            assert.deepEqual(putUserBody.user.assignedBusinesses, ['아동청소년']);

            const renameTeamRes = await fetch(`${baseUrl}/api/settings`, {
                method: 'PUT',
                headers: { Origin: baseUrl, Cookie: adminCookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    teams: [
                        { name: '증진팀', code: 'JJ', was: '증진팀' },
                        { name: '회복팀', code: 'HB', was: '회복팀' },
                        { name: '자살예방센터', code: 'JY', was: '자살예방센터' },
                        { name: '아동청소년팀', code: 'AC', was: '아동청소년' },
                        { name: '남부분소', code: 'NB', was: '남부분소' },
                    ],
                }),
            });
            assert.equal(renameTeamRes.status, 200);

            const afterRenameUsers = JSON.parse(fs.readFileSync(path.join(dataDir, 'Users.json'), 'utf8'));
            assert.deepEqual(afterRenameUsers.find(u => u.id === 'staff_jj').assignedBusinesses, ['아동청소년팀']);
            assert.deepEqual(afterRenameUsers.find(u => u.id === 'staff_nb').assignedBusinesses, ['아동청소년팀']);
            assert.equal('assignedBusinesses' in afterRenameUsers.find(u => u.id === 'staff_hb'), false);
        } finally {
            child.kill('SIGTERM');
            await new Promise(resolve => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
