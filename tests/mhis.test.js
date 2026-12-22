import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMhisRouter, MHIS_FIELDS } from '../server/mhis/mhisRouter.js';

const USERS = {
    admin: { id: 'admin', name: '관리자', role: 'admin', team: '증진팀' },
    staff: { id: 'staff', name: '김직원', role: 'user', team: '증진팀' },
    other: { id: 'other', name: '박직원', role: 'user', team: '증진팀' },
};
const NOBODY = 'nobody';
const CENTRE = 'http://192.168.0.10:3000';
const REFERRAL = {
    referralId: 'r-1', refNo: '2026-001', name: '홍길동', birthDate: '1980-03-02', age: 46, gender: '남성', phone: '010-1234-5678',
    address: '이천시 중앙로 1', requestDate: '2026-11-30', referralPath: '경찰', requestAgency: '이천경찰서', requestorName: '이순경',
};

async function serve() {
    const tables = { Referrals: [REFERRAL] };
    const clock = { now: Date.parse('2026-12-03T01:00:00Z') };
    let actor = 'admin';
    const app = express();
    app.use(express.json());
    app.use('/api/mhis', createMhisRouter({
        requireAuth: (req, res, next) => { if (actor === NOBODY) return res.status(401).json({ error: 'login' }); req.auth = USERS[actor]; return next(); },
        requireAdmin: (req, res, next) => (USERS[actor]?.role === 'admin' ? (req.auth = USERS[actor], next()) : res.status(403).json({ error: 'admin' })),
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        now: () => clock.now,
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const base = `${origin}/api/mhis`;
    const call = async (as, method, route, body, headers = {}) => {
        actor = as;
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
        const text = await res.text();
        return { status: res.status, text, headers: res.headers, json: (res.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : null };
    };
    const saveSteps = (id, steps, name) => call('admin', 'PUT', `/templates/${id}`, { name: name || (id === 'intake' ? '접수상담' : '개별상담'), steps });
    const helperCode = async (as = 'staff') => /\$code = '([A-Za-z0-9_-]+)'/.exec((await call(as, 'GET', '/helper')).text)[1];
    const session = async (code) => (await call(NOBODY, 'POST', '/helper/session', null, { 'X-Helper-Code': code })).text;
    const takeJob = (sessionToken) => call(NOBODY, 'GET', '/helper/job', null, { 'X-Helper-Session': sessionToken });
    return { origin, call, tables, clock, saveSteps, helperCode, session, takeJob, close: () => server.close() };
}

const withApi = (run) => async () => {
    const api = await serve();
    try { await run(api); } finally { api.close(); }
};

const decodeJob = (text) => {
    const [head, title, ...rows] = text.trim().split('\n');
    const b64 = (value) => Buffer.from(value, 'base64').toString('utf8');
    return { head, title: b64(title), steps: rows.map(row => { const [action, label, value] = row.split('\t'); return [action, b64(label), b64(value)]; }) };
};

const INTAKE = [
    { label: '성명', action: 'fill', source: 'name' },
    { label: '생년월일', action: 'fill', source: 'birthDate', format: 'digits' },
    { label: '성별', action: 'manual' },
    { label: '연락처', action: 'fill', source: 'phone' },
    { label: '비고', action: 'skip' },
    { label: '접수 경로', action: 'fill', source: 'fixed', fixedValue: '기관 의뢰' },
];

describe('the MHIS fill order of each screen', () => {
    it('starts with an empty intake and session screen for everyone to see', withApi(async (api) => {
        const res = await api.call('staff', 'GET', '/templates');
        assert.deepEqual(res.json.data.map(t => [t.id, t.name, t.steps.length]), [['intake', '접수상담', 0], ['session', '개별상담', 0]]);
    }));

    it('offers the referral fields that can be filled, by Korean name', withApi(async (api) => {
        const fields = (await api.call('staff', 'GET', '/fields')).json.data;
        assert.deepEqual(fields, MHIS_FIELDS);
        assert.ok(['name', 'birthDate', 'phone', 'requestDate'].every(key => fields.some(f => f.key === key && f.label)));
    }));

    it('keeps the order an admin writes down', withApi(async (api) => {
        const res = await api.saveSteps('intake', INTAKE);
        assert.equal(res.status, 200);
        const saved = (await api.call('staff', 'GET', '/templates')).json.data.find(t => t.id === 'intake');
        assert.deepEqual(saved.steps.map(s => [s.label, s.action, s.source, s.format, s.fixedValue]), [
            ['성명', 'fill', 'name', 'as-is', null], ['생년월일', 'fill', 'birthDate', 'digits', null], ['성별', 'manual', null, 'as-is', null],
            ['연락처', 'fill', 'phone', 'as-is', null], ['비고', 'skip', null, 'as-is', null], ['접수 경로', 'fill', 'fixed', 'as-is', '기관 의뢰'],
        ]);
    }));

    it('refuses an order it cannot follow, and anyone but an admin', withApi(async (api) => {
        const status = async (steps, as = 'admin', name = '접수상담') => (await api.call(as, 'PUT', '/templates/intake', { name, steps })).status;
        assert.equal(await status([{ label: '성명', action: 'press-enter' }]), 400);
        assert.equal(await status([{ label: '성명', action: 'fill', source: 'password' }]), 400);
        assert.equal(await status([{ label: '', action: 'skip' }]), 400);
        assert.equal(await status([{ label: '접수 경로', action: 'fill', source: 'fixed', fixedValue: '' }]), 400);
        assert.equal(await status(Array.from({ length: 201 }, () => ({ label: '칸', action: 'skip' }))), 400);
        assert.equal(await status(INTAKE, 'admin', ' '), 400);
        assert.equal(await status(INTAKE, 'staff'), 403);
        assert.equal((api.tables.Mhis_Templates || []).length, 0);
    }));

    it('lets an admin add another screen and take it away', withApi(async (api) => {
        const added = await api.call('admin', 'POST', '/templates', { name: '개별 프로그램' });
        assert.equal(added.status, 201);
        assert.equal((await api.call('staff', 'POST', '/templates', { name: '몰래' })).status, 403);
        assert.equal((await api.call('admin', 'POST', '/templates', { name: '접수상담' })).status, 409);
        assert.equal((await api.call('admin', 'DELETE', `/templates/${added.json.data.id}`)).status, 200);
        assert.deepEqual((await api.call('staff', 'GET', '/templates')).json.data.map(t => t.name), ['접수상담', '개별상담']);
        assert.equal((await api.call('admin', 'DELETE', '/templates/nope')).status, 404);
    }));
});

describe('preparing a referral for MHIS', () => {
    it('shows the staff member exactly what will go into each field, in order', withApi(async (api) => {
        await api.saveSteps('intake', INTAKE);
        const res = await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        assert.equal(res.status, 200);
        assert.equal(res.json.data.title, '접수상담 · 홍길동');
        assert.deepEqual(res.json.data.steps.map(s => [s.label, s.action, s.value]), [
            ['성명', 'fill', '홍길동'], ['생년월일', 'fill', '19800302'], ['성별', 'manual', ''], ['연락처', 'fill', '010-1234-5678'], ['비고', 'skip', ''], ['접수 경로', 'fill', '기관 의뢰'],
        ]);
    }));

    it('says which fields the referral has no value for', withApi(async (api) => {
        await api.saveSteps('intake', [{ label: '주소', action: 'fill', source: 'address' }, { label: '보호자', action: 'fill', source: 'guardianName' }]);
        const res = await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: '2026-001' });
        assert.deepEqual(res.json.data.missing, ['보호자']);
    }));

    it('refuses an empty screen, an unknown screen or referral, and a stranger', withApi(async (api) => {
        const status = async (body, as = 'staff') => (await api.call(as, 'POST', '/jobs', body)).status;
        assert.equal(await status({ templateId: 'intake', referralId: 'r-1' }), 400);
        await api.saveSteps('intake', INTAKE);
        assert.equal(await status({ templateId: 'nope', referralId: 'r-1' }), 404);
        assert.equal(await status({ templateId: 'intake', referralId: 'nope' }), 404);
        assert.equal(await status({ templateId: 'intake', referralId: 'r-1' }, NOBODY), 401);
    }));

    it('never writes the prepared values to a file', withApi(async (api) => {
        await api.saveSteps('intake', INTAKE);
        const before = JSON.stringify(Object.keys(api.tables).sort());
        await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        assert.equal(JSON.stringify(Object.keys(api.tables).sort()), before);
        assert.ok(!JSON.stringify(api.tables.Mhis_Templates).includes('홍길동'));
    }));
});

describe('the helper on the staff member\'s computer', () => {
    it('is a batch file for this centre with a one-time code, for signed-in staff only, rejecting ?base= injection', withApi(async (api) => {
        const res = await api.call('staff', 'GET', '/helper');
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-disposition'), /attachment; filename="mhis-fill-helper\.bat"/);
        assert.ok(res.text.includes(`$base = '${api.origin}'`));
        assert.match(res.text, /\$code = '[A-Za-z0-9_-]{32}'/);
        assert.equal((await api.call('staff', 'GET', `/helper?base=${encodeURIComponent('https://attacker.example.com')}`)).status, 400);
        assert.equal((await api.call('staff', 'GET', `/helper?base=${encodeURIComponent(CENTRE)}`)).status, 400);
        assert.equal((await api.call(NOBODY, 'GET', '/helper')).status, 401);
    }));

    it('swaps the one-time code for a working session once, within half an hour', withApi(async (api) => {
        const code = await api.helperCode();
        const first = await api.call(NOBODY, 'POST', '/helper/session', null, { 'X-Helper-Code': code });
        assert.equal(first.status, 200);
        assert.match(first.text, /^[A-Za-z0-9_-]{43}$/);
        assert.equal((await api.call(NOBODY, 'POST', '/helper/session', null, { 'X-Helper-Code': code })).status, 401);
        const late = await api.helperCode();
        api.clock.now += 31 * 60 * 1000;
        assert.equal((await api.call(NOBODY, 'POST', '/helper/session', null, { 'X-Helper-Code': late })).status, 401);
        assert.equal((await api.call(NOBODY, 'POST', '/helper/session')).status, 401);
    }));

    it('hands over the staff member\'s own prepared job once, in a plain format', withApi(async (api) => {
        await api.saveSteps('intake', INTAKE);
        const token = await api.session(await api.helperCode('staff'));
        assert.equal((await api.takeJob(token)).text, 'NONE');
        await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        const res = await api.takeJob(token);
        assert.match(res.headers.get('content-type'), /^text\/plain; charset=utf-8/);
        const job = decodeJob(res.text);
        assert.equal(job.head, 'JOB');
        assert.equal(job.title, '접수상담 · 홍길동');
        assert.deepEqual(job.steps, [['fill', '성명', '홍길동'], ['fill', '생년월일', '19800302'], ['manual', '성별', ''], ['fill', '연락처', '010-1234-5678'], ['skip', '비고', ''], ['fill', '접수 경로', '기관 의뢰']]);
        assert.equal((await api.takeJob(token)).text, 'NONE');
    }));

    it('keeps each person\'s jobs apart, and a new job replaces the one not yet taken', withApi(async (api) => {
        await api.saveSteps('intake', INTAKE);
        await api.saveSteps('session', [{ label: '성명', action: 'fill', source: 'name' }]);
        const mine = await api.session(await api.helperCode('staff'));
        const theirs = await api.session(await api.helperCode('other'));
        await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        await api.call('staff', 'POST', '/jobs', { templateId: 'session', referralId: 'r-1' });
        assert.equal((await api.takeJob(theirs)).text, 'NONE');
        assert.equal(decodeJob((await api.takeJob(mine)).text).title, '개별상담 · 홍길동');
    }));

    it('lets a prepared job be called off, and forgets it after half an hour', withApi(async (api) => {
        await api.saveSteps('intake', INTAKE);
        const token = await api.session(await api.helperCode('staff'));
        await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        assert.equal((await api.call('staff', 'DELETE', '/jobs/mine')).status, 200);
        assert.equal((await api.takeJob(token)).text, 'NONE');
        await api.call('staff', 'POST', '/jobs', { templateId: 'intake', referralId: 'r-1' });
        api.clock.now += 31 * 60 * 1000;
        assert.equal((await api.takeJob(token)).text, 'NONE');
    }));

    it('turns away a helper without a session or after twelve hours', withApi(async (api) => {
        const token = await api.session(await api.helperCode('staff'));
        assert.equal((await api.takeJob('wrong')).status, 401);
        api.clock.now += 12 * 60 * 60 * 1000 + 1000;
        assert.equal((await api.takeJob(token)).status, 401);
    }));
});
