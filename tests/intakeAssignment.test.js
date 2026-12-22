import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { canAssignTeam, staffAssignTeams, normalizeSettings } from '../server/intake-assignment/policy.js';
import { createIntakeAssignment } from '../server/intake-assignment/index.js';

const TEAMS = ['증진팀', '회복팀'];
const USERS = [
    { id: 'admin', name: '관리자', role: 'admin', status: 'active', team: '증진팀' },
    { id: 'lead-a', name: '증진팀장', role: 'manager', status: 'active', team: '증진팀' },
    { id: 'lead-b', name: '회복팀장', role: 'manager', status: 'active', team: '회복팀' },
    { id: 'staff-a', name: '김직원', role: 'user', status: 'active', team: '증진팀' },
    { id: 'staff-b', name: '이직원', role: 'user', status: 'active', team: '회복팀' },
    { id: 'gone', name: '퇴사자', role: 'user', status: 'suspended', team: '증진팀' },
];
const user = (id) => USERS.find(u => u.id === id);

describe('assignment policy', () => {
    it('lets admins, and by default managers, assign teams', () => {
        const settings = normalizeSettings(undefined);
        assert.deepEqual(settings, { managersCanAssignTeam: true, teamAssignerIds: [] });
        assert.equal(canAssignTeam(user('admin'), settings), true);
        assert.equal(canAssignTeam(user('lead-a'), settings), true);
        assert.equal(canAssignTeam(user('staff-a'), settings), false);
    });

    it('follows the admin setting: managers off, named staff on', () => {
        const settings = normalizeSettings({ managersCanAssignTeam: false, teamAssignerIds: ['staff-a'] });
        assert.equal(canAssignTeam(user('lead-a'), settings), false);
        assert.equal(canAssignTeam(user('staff-a'), settings), true);
        assert.equal(canAssignTeam(user('admin'), settings), true);
    });

    it('lets a manager hand out cases only within their own team', () => {
        assert.deepEqual(staffAssignTeams(user('admin'), TEAMS), TEAMS);
        assert.deepEqual(staffAssignTeams(user('lead-b'), TEAMS), ['회복팀']);
        assert.deepEqual(staffAssignTeams(user('staff-a'), TEAMS), []);
    });
});

async function serve() {
    const tables = {
        Users: USERS,
        PendingReferrals: [
            { id: 'mail_1', name: '홍길동', source: 'mail', isWebsiteReferral: true },
            { id: 'ext_2', name: '김영희', isWebsiteReferral: true },
        ],
    };
    const sent = [];
    let actor = 'admin';
    const requireAuth = (req, res, next) => { req.auth = user(actor); next(); };
    const requireAdmin = (req, res, next) => (user(actor).role === 'admin' ? requireAuth(req, res, next) : res.status(403).json({ error: 'forbidden' }));
    const intake = createIntakeAssignment({
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        requireAuth,
        requireAdmin,
        getTeams: () => TEAMS,
        notificationRepository: { createNotification: async (n) => { sent.push(n); } },
    });
    const app = express();
    app.use(express.json());
    app.use('/api/intake-assignment', intake.router);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/intake-assignment`;
    const call = async (as, method, route, body) => {
        actor = as;
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, json: await res.json() };
    };
    const pending = (id) => tables.PendingReferrals.find(p => p.id === id);
    return { call, tables, sent, pending, close: () => server.close() };
}

describe('intake assignment API', () => {
    it('tells each user what they may do', async () => {
        const api = await serve();
        try {
            const admin = (await api.call('admin', 'GET', '/settings')).json;
            assert.deepEqual(admin.me, { canAssignTeam: true, staffAssignTeams: TEAMS });
            assert.deepEqual(admin.teams, TEAMS);
            assert.deepEqual((await api.call('lead-b', 'GET', '/settings')).json.me, { canAssignTeam: true, staffAssignTeams: ['회복팀'] });
            assert.deepEqual((await api.call('staff-a', 'GET', '/settings')).json.me, { canAssignTeam: false, staffAssignTeams: [] });
        } finally { api.close(); }
    });

    it('lets only an admin change who assigns teams, and only to active staff', async () => {
        const api = await serve();
        try {
            assert.equal((await api.call('lead-a', 'PUT', '/settings', { managersCanAssignTeam: false, teamAssignerIds: [] })).status, 403);
            assert.equal((await api.call('admin', 'PUT', '/settings', { managersCanAssignTeam: false, teamAssignerIds: ['gone'] })).status, 400);
            const saved = await api.call('admin', 'PUT', '/settings', { managersCanAssignTeam: false, teamAssignerIds: ['staff-a'] });
            assert.equal(saved.status, 200);
            assert.deepEqual(api.tables.IntakeAssignmentSettings, { managersCanAssignTeam: false, teamAssignerIds: ['staff-a'] });
            assert.equal((await api.call('lead-a', 'PUT', '/pending/mail_1/team', { team: '증진팀' })).status, 403);
            assert.equal((await api.call('staff-a', 'PUT', '/pending/mail_1/team', { team: '증진팀' })).status, 200);
        } finally { api.close(); }
    });

    it('assigns a team and notifies that team\'s managers without naming the client', async () => {
        const api = await serve();
        try {
            const res = await api.call('admin', 'PUT', '/pending/mail_1/team', { team: '회복팀' });
            assert.equal(res.status, 200);
            assert.equal(res.json.item.assignedTeam, '회복팀');
            assert.equal(api.pending('mail_1').assignedTeamBy, 'admin');
            assert.ok(api.pending('mail_1').assignedTeamAt);
            assert.deepEqual(api.sent.map(n => [n.recipientUserId, n.type, n.relatedEntityType, n.relatedEntityId]), [['lead-b', 'REFERRAL_TEAM_ASSIGNED', 'pendingReferral', 'mail_1']]);
            assert.match(api.sent[0].safeMessage, /회복팀/);
            assert.equal(JSON.stringify(api.sent).includes('홍길동'), false);
        } finally { api.close(); }
    });

    it('rejects unknown teams, unknown items and people without permission', async () => {
        const api = await serve();
        try {
            assert.equal((await api.call('admin', 'PUT', '/pending/mail_1/team', { team: '없는팀' })).status, 400);
            assert.equal((await api.call('admin', 'PUT', '/pending/nope/team', { team: '증진팀' })).status, 404);
            assert.equal((await api.call('staff-a', 'PUT', '/pending/mail_1/team', { team: '증진팀' })).status, 403);
            assert.equal(api.pending('mail_1').assignedTeam, undefined);
        } finally { api.close(); }
    });

    it('lets the team manager name an active member of that team, and notifies them', async () => {
        const api = await serve();
        try {
            await api.call('admin', 'PUT', '/pending/mail_1/team', { team: '증진팀' });
            api.sent.length = 0;

            assert.equal((await api.call('lead-b', 'PUT', '/pending/mail_1/staff', { userId: 'staff-a' })).status, 403);
            assert.equal((await api.call('lead-a', 'PUT', '/pending/mail_1/staff', { userId: 'staff-b' })).status, 400);
            assert.equal((await api.call('lead-a', 'PUT', '/pending/mail_1/staff', { userId: 'gone' })).status, 400);

            const res = await api.call('lead-a', 'PUT', '/pending/mail_1/staff', { userId: 'staff-a' });
            assert.equal(res.status, 200);
            assert.deepEqual([res.json.item.assignedStaffId, res.json.item.assignedStaffName, res.json.item.assignedStaffBy], ['staff-a', '김직원', 'lead-a']);
            assert.deepEqual(api.sent.map(n => [n.recipientUserId, n.type, n.relatedEntityId]), [['staff-a', 'REFERRAL_STAFF_ASSIGNED', 'mail_1']]);
        } finally { api.close(); }
    });

    it('needs a team before a staff member, and does not notify people about their own action', async () => {
        const api = await serve();
        try {
            assert.equal((await api.call('admin', 'PUT', '/pending/ext_2/staff', { userId: 'staff-a' })).status, 409);
            await api.call('lead-a', 'PUT', '/pending/ext_2/team', { team: '증진팀' });
            await api.call('lead-a', 'PUT', '/pending/ext_2/staff', { userId: 'lead-a' });
            assert.deepEqual(api.sent, []);
        } finally { api.close(); }
    });

    it('clears the staff member when the team changes, and can clear both', async () => {
        const api = await serve();
        try {
            await api.call('admin', 'PUT', '/pending/mail_1/team', { team: '증진팀' });
            await api.call('admin', 'PUT', '/pending/mail_1/staff', { userId: 'staff-a' });
            const moved = (await api.call('admin', 'PUT', '/pending/mail_1/team', { team: '회복팀' })).json.item;
            assert.equal(moved.assignedTeam, '회복팀');
            assert.equal(moved.assignedStaffId, undefined);
            assert.equal(moved.assignedStaffName, undefined);

            await api.call('admin', 'PUT', '/pending/mail_1/staff', { userId: 'staff-b' });
            assert.equal((await api.call('admin', 'PUT', '/pending/mail_1/staff', { userId: null })).json.item.assignedStaffId, undefined);
            const cleared = (await api.call('admin', 'PUT', '/pending/mail_1/team', { team: null })).json.item;
            assert.equal(cleared.assignedTeam, undefined);
            assert.equal(api.pending('mail_1').name, '홍길동');
        } finally { api.close(); }
    });
});
