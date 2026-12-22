import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    filterAnalysisForUser,
    mergeAnalysisComments,
    resolveAllowedDepartments,
} from '../server/caseAnalysisFilter.js';
import { withHashedPassword } from '../server/auth/passwordHash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('caseAnalysisFilter unit (C-01 & H-01)', () => {
    it('resolves string[] and object[] subTeams when user belongs to subTeamParent (H-01)', () => {
        const stringSettings = {
            subTeamParent: '남부분소',
            subTeams: ['회복', '아청', '자살', '청년'],
        };
        const allowedFromStrings = resolveAllowedDepartments('남부분소', stringSettings);
        assert.deepEqual([...allowedFromStrings].sort(), ['남부분소', '아청', '자살', '청년', '회복'].sort());

        const objSettings = {
            subTeamParent: '남부분소',
            subTeams: [{ name: '회복' }, { name: '청년' }],
        };
        const allowedFromObjs = resolveAllowedDepartments('남부분소', objSettings);
        assert.deepEqual([...allowedFromObjs].sort(), ['남부분소', '청년', '회복'].sort());
    });

    it('allows empty array in mergeAnalysisComments so deleting the last comment persists (H-01)', () => {
        const existing = {
            briefingComments: {
                'reg:1001': [{ id: 'c1', text: '기존 코멘트', author: '김담당' }],
                'reg:2002': [{ id: 'c2', text: '유지될 코멘트', author: '이담당' }],
            },
        };
        const incoming = {
            counselorPerformance: [],
            briefingComments: {
                'reg:1001': [],
            },
        };
        const merged = mergeAnalysisComments(existing, incoming);
        assert.deepEqual(merged.briefingComments['reg:1001'], []);
        assert.equal(merged.briefingComments['reg:2002'].length, 1);
    });

    it('whitelists fields and filters registrations, briefingComments, caseMeeting, and deregisteredRegNos by team (C-01)', () => {
        const raw = {
            counselorPerformance: [
                { counselorName: '김증진', department: '증진팀', totalSessions: 5 },
                { counselorName: '박회복', department: '회복팀', totalSessions: 8 },
            ],
            memberPerformance: [
                { memberName: '홍길동', registrationNo: '2026-0001', counselorName: '김증진' },
                { memberName: '김테스트', registrationNo: '2026-0002', counselorName: '박회복' },
            ],
            ispExpiringMembers: [
                { memberName: '홍길동', registrationNo: '2026-0001', counselorName: '김증진', daysPassed: 10 },
                { memberName: '김테스트', registrationNo: '2026-0002', counselorName: '박회복', daysPassed: 20 },
            ],
            ispPlans: [
                { memberName: '홍길동', registrationNo: '2026-0001', registrant: '김증진' },
                { memberName: '김테스트', registrationNo: '2026-0002', registrant: '박회복' },
            ],
            briefingMembers: [
                { memberName: '홍길동', registrationNo: '2026-0001', mainCounselor: '김증진' },
                { memberName: '김테스트', registrationNo: '2026-0002', mainCounselor: '박회복' },
            ],
            registrations: [
                { assignee: '김증진', name: '홍0동', birthDate: '1990-01-01', diagnosis: '예시진단A' },
                { assignee: '박회복', name: '김0스트', birthDate: '1985-05-05', diagnosis: '예시진단B' },
            ],
            briefingComments: {
                'reg:20260001': [{ id: 'c1', text: '증진팀 코멘트' }],
                'reg:20260002': [{ id: 'c2', text: '회복팀 코멘트' }],
                'name:홍길동::박회복': [{ id: 'c3', text: '타팀 동명이인 코멘트' }],
            },
            deregisteredRegNos: ['2026-0001', '2026-0002'],
            caseMeeting: {
                contacts: {
                    '2026-09': {
                        adult: { phone: 3, online: 0, visit: 1, walkIn: 0 },
                        suicide: { phone: 9, online: 0, visit: 0, walkIn: 0 },
                    },
                },
                contactsByAssignee: {
                    '2026-09': {
                        김증진: { phone: 3, visit: 1 },
                        박회복: { phone: 9 },
                    },
                },
                roster: [
                    { program: '청년', birthDate: '1998-01-01', gender: '남성' },
                    { program: '자살예방', birthDate: '1991-02-02', gender: '여성' },
                ],
                discharges: [
                    { assignee: '김증진', program: '청년', date: '2026-09-10' },
                    { assignee: '박회복', program: '청년', date: '2026-09-12' },
                    { program: '자살예방', date: '2026-09-11' },
                ],
                emergencies: [
                    { name: '홍0동', assignee: '김증진', date: '2026-09-03' },
                    { name: '김0스트', assignee: '박회복', date: '2026-09-04' },
                ],
            },
            unlistedRawSecret: 'MUST_NOT_LEAK',
        };

        const settings = {
            teams: [
                { name: '증진팀', report: '나이' },
                { name: '회복팀', report: '회복' },
                { name: '자살예방센터', report: '자살' },
            ],
            subTeamParent: '남부분소',
            subTeams: ['회복', '아청', '자살', '청년'],
        };

        const filtered = filterAnalysisForUser(raw, {
            role: 'user',
            userTeam: '증진팀',
            users: [{ id: 'u1', name: '김증진', team: '증진팀' }],
            settings,
        });

        assert.equal('unlistedRawSecret' in filtered, false);
        assert.equal(filtered.counselorPerformance.length, 1);
        assert.equal(filtered.memberPerformance.length, 1);
        assert.equal(filtered.registrations.length, 1);
        assert.equal(filtered.registrations[0].assignee, '김증진');
        assert.deepEqual(Object.keys(filtered.briefingComments), ['reg:20260001']);
        assert.deepEqual(filtered.deregisteredRegNos, ['2026-0001']);
        assert.equal(filtered.caseMeeting.emergencies.length, 1);
        assert.equal(filtered.caseMeeting.emergencies[0].assignee, '김증진');
        assert.equal('suicide' in (filtered.caseMeeting.contacts['2026-09'] || {}), false);
        assert.deepEqual(filtered.caseMeeting.contactsByAssignee, { '2026-09': { 김증진: { phone: 3, visit: 1 } } });
        assert.deepEqual(filtered.caseMeeting.discharges, [{ assignee: '김증진', program: '청년', date: '2026-09-10' }]);
        assert.equal(filtered.caseMeeting.roster.some(r => r.program === '자살예방'), false);

        const staffNoTeam = filterAnalysisForUser(raw, { role: 'staff', userTeam: '', users: [], settings });
        assert.equal(staffNoTeam.counselorPerformance.length, 0);
        assert.equal(staffNoTeam.registrations.length, 0);
        assert.deepEqual(staffNoTeam.briefingComments, {});
    });
});

describe('case analysis HTTP authorization & backup integration (C-01)', () => {
    let tmpRoot;
    let dataDir;
    let attDir;
    let proc;
    let baseUrl;

    const sampleAnalysisPayload = {
        counselorPerformance: [
            { counselorName: '김증진', department: '증진팀', totalSessions: 3 },
            { counselorName: '박회복', department: '회복팀', totalSessions: 4 },
        ],
        memberPerformance: [
            {
                memberName: '홍길동',
                registrationNo: '2026-0001',
                counselorName: '김증진',
                detailedSessions: [{ date: '2026-03-10', month: 3, type: '내소', category: 'individual' }],
            },
            {
                memberName: '김테스트',
                registrationNo: '2026-0002',
                counselorName: '박회복',
                detailedSessions: [{ date: '2026-03-12', month: 3, type: '방문', category: 'individual' }],
            },
        ],
        ispExpiringMembers: [],
        ispPlans: [
            { memberName: '홍길동', registrationNo: '2026-0001', registrant: '김증진', establishedDate: '2026-01-10', managementCategory: '유지관리' },
            { memberName: '김테스트', registrationNo: '2026-0002', registrant: '박회복', establishedDate: '2026-01-10', managementCategory: '집중관리' },
        ],
        briefingMembers: [
            { memberName: '홍길동', registrationNo: '2026-0001', mainCounselor: '김증진' },
            { memberName: '김테스트', registrationNo: '2026-0002', mainCounselor: '박회복' },
        ],
        registrations: [
            { assignee: '김증진', name: '홍0동', birthDate: '1990-01-01', diagnosis: '예시진단A' },
            { assignee: '박회복', name: '김0스트', birthDate: '1988-02-02', diagnosis: '예시진단B' },
        ],
        briefingComments: {
            'reg:20260001': [{ id: 'c1', text: '증진 코멘트', author: '김증진' }],
            'reg:20260002': [{ id: 'c2', text: '회복 코멘트', author: '박회복' }],
        },
    };

    before(async () => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-c01-'));
        dataDir = path.join(tmpRoot, 'data');
        attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            withHashedPassword({ id: 'admin_1', username: 'admin_1', password: 'TestPass!123', name: '가짜관리자', role: 'admin', team: '증진팀', status: 'active' }),
            withHashedPassword({ id: 'mgr_1', username: 'mgr_1', password: 'TestPass!123', name: '가짜팀장', role: 'manager', team: '증진팀', status: 'active' }),
            withHashedPassword({ id: 'user_jj', username: 'user_jj', password: 'TestPass!123', name: '김증진', role: 'user', team: '증진팀', status: 'active' }),
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));

        const port = 19100 + Math.floor(Math.random() * 500);
        baseUrl = `http://127.0.0.1:${port}`;
        proc = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'development',
                SURVEY_TRACK_A_MODE: 'mock',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            try {
                const res = await fetch(`${baseUrl}/api/health`);
                if (res.ok) break;
            } catch {}
            await new Promise(r => setTimeout(r, 150));
        }
    });

    after(async () => {
        if (proc && proc.exitCode === null && proc.signalCode === null) {
            await new Promise(resolve => {
                const timer = setTimeout(() => {
                    try { proc.kill('SIGKILL'); } catch {}
                    resolve();
                }, 5000);
                proc.once('exit', () => {
                    clearTimeout(timer);
                    resolve();
                });
                try {
                    proc.kill('SIGTERM');
                } catch {
                    clearTimeout(timer);
                    resolve();
                }
            });
        }
        if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    async function login(username) {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: baseUrl,
            },
            body: JSON.stringify({ username, password: 'TestPass!123' }),
        });
        assert.equal(res.status, 200);
        const setCookie = res.headers.get('set-cookie') || '';
        return setCookie.split(';')[0];
    }

    async function api(cookie, method, route, body) {
        const headers = { Cookie: cookie, Origin: baseUrl };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(`${baseUrl}${route}`, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: res.status, json: await res.json() };
    }

    it('allows admin and manager to save/read/delete while restricting regular staff to read-only own-team views and backing up snapshots', async () => {
        const adminCookie = await login('admin_1');
        const mgrCookie = await login('mgr_1');
        const userCookie = await login('user_jj');

        assert.equal((await api(userCookie, 'POST', '/api/analysis/current', { data: sampleAnalysisPayload })).status, 403);
        assert.equal((await api(userCookie, 'POST', '/api/analysis-results', { name: '불법저장', data: sampleAnalysisPayload })).status, 403);

        assert.equal((await api(adminCookie, 'POST', '/api/analysis/current', { data: sampleAnalysisPayload })).status, 200);
        assert.equal((await api(mgrCookie, 'POST', '/api/analysis/current', { data: sampleAnalysisPayload })).status, 200);

        const adminCurrent = await api(adminCookie, 'GET', '/api/analysis/current');
        assert.equal(adminCurrent.json.data.memberPerformance.length, 2);
        assert.equal(adminCurrent.json.data.registrations.length, 2);

        const userCurrent = await api(userCookie, 'GET', '/api/analysis/current');
        assert.equal(userCurrent.json.data.memberPerformance.length, 1);
        assert.equal(userCurrent.json.data.memberPerformance[0].memberName, '홍길동');
        assert.equal(userCurrent.json.data.registrations.length, 1);
        assert.deepEqual(Object.keys(userCurrent.json.data.briefingComments), ['reg:20260001']);

        const adminYearly = await api(adminCookie, 'GET', '/api/analysis/isp-achievement-yearly?year=2026');
        assert.equal(adminYearly.json.members.length, 2);

        const userYearly = await api(userCookie, 'GET', '/api/analysis/isp-achievement-yearly?year=2026');
        assert.equal(userYearly.json.members.length, 1);
        assert.equal(userYearly.json.members[0].memberName, '홍길동');

        const savedSnap = await api(mgrCookie, 'POST', '/api/analysis-results', {
            name: '9월 가짜 스냅샷',
            data: sampleAnalysisPayload,
        });
        assert.equal(savedSnap.status, 200);
        const snapId = savedSnap.json.item.id;

        const userList = await api(userCookie, 'GET', '/api/analysis-results');
        assert.equal(userList.json.length, 1);
        assert.equal(userList.json[0].data.memberPerformance.length, 1);

        const userDetail = await api(userCookie, 'GET', `/api/analysis-results/${snapId}`);
        assert.equal(userDetail.json.data.memberPerformance.length, 1);
        assert.equal(userDetail.json.data.registrations.length, 1);

        assert.equal((await api(userCookie, 'DELETE', `/api/analysis-results/${snapId}`)).status, 403);
        assert.equal((await api(adminCookie, 'DELETE', `/api/analysis-results/${snapId}`)).status, 200);

        const backupParent = path.join(dataDir, 'backups');
        assert.equal(fs.existsSync(backupParent), true);
        const allBackups = fs.readdirSync(backupParent).flatMap(day => fs.readdirSync(path.join(backupParent, day)));
        assert.equal(allBackups.some(f => f.startsWith('GlobalCaseAnalysis_')), true);
        assert.equal(allBackups.some(f => f.startsWith('CaseAnalysisSavedResults_')), true);
    });
});
