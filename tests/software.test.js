import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createSoftwareRouter } from '../server/software/softwareRouter.js';

const USERS = {
    admin: { id: 'admin', name: '관리자', role: 'admin', team: '증진팀' },
    lead: { id: 'lead', name: '증진팀장', role: 'manager', team: '증진팀' },
    staff: { id: 'staff', name: '김직원', role: 'user', team: '증진팀' },
};

async function serve() {
    const tables = {};
    let actor = 'admin';
    const app = express();
    app.use(express.json());
    app.use('/api/software', createSoftwareRouter({
        requireAuth: (req, res, next) => { req.auth = USERS[actor]; next(); },
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/software`;
    const call = async (as, method, route, body) => {
        actor = as;
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, json: await res.json() };
    };
    const license = async (input, as = 'admin') => (await call(as, 'POST', '/licenses', { kind: 'OFFICE', name: 'MS 오피스', ...input })).json.data;
    const pc = async (name, input = {}) => (await call('admin', 'POST', '/pcs', { name, ...input })).json.data;
    const install = async (licenseId, pcId, input = {}) => (await call('admin', 'POST', '/installs', { licenseId, pcId, ...input })).json.data;
    return { call, tables, license, pc, install, close: () => server.close() };
}

const withApi = (run) => async () => {
    const api = await serve();
    try { await run(api); } finally { api.close(); }
};

describe('the licence ledger', () => {
    it('keeps what the centre owns: kind, name, version, how many, dates, seller and notes', withApi(async (api) => {
        const res = await api.call('lead', 'POST', '/licenses', { kind: 'ANTIVIRUS', name: ' V3 ', version: '9.0', seats: 10, purchasedOn: '2026-01-05', expiresOn: '2027-01-04', vendor: '안랩', notes: '1년 계약' });
        assert.equal(res.status, 201);
        const [saved] = (await api.call('staff', 'GET', '/licenses')).json.data;
        assert.deepEqual(
            [saved.kind, saved.name, saved.version, saved.seats, saved.purchasedOn, saved.expiresOn, saved.vendor, saved.notes],
            ['ANTIVIRUS', 'V3', '9.0', 10, '2026-01-05', '2027-01-04', '안랩', '1년 계약'],
        );
    }));

    it('allows a licence without a seat limit or an end date', withApi(async (api) => {
        const saved = await api.license({ kind: 'OS', name: '윈도우 11' });
        assert.deepEqual([saved.seats, saved.expiresOn, saved.purchasedOn], [null, null, null]);
    }));

    it('refuses a licence it cannot make sense of', withApi(async (api) => {
        const status = async body => (await api.call('admin', 'POST', '/licenses', body)).status;
        assert.equal(await status({ kind: 'OFFICE', name: ' ' }), 400);
        assert.equal(await status({ kind: 'GAME', name: '오피스' }), 400);
        assert.equal(await status({ kind: 'OFFICE', name: '오피스', seats: 0 }), 400);
        assert.equal(await status({ kind: 'OFFICE', name: '오피스', seats: 2.5 }), 400);
        assert.equal(await status({ kind: 'OFFICE', name: '오피스', expiresOn: '내년' }), 400);
        assert.equal((api.tables.Software_Licenses || []).length, 0);
    }));

    it('is changed by admins and team leads only', withApi(async (api) => {
        const saved = await api.license({ seats: 5 });
        assert.equal((await api.call('staff', 'POST', '/licenses', { kind: 'OS', name: '윈도우' })).status, 403);
        assert.equal((await api.call('staff', 'PATCH', `/licenses/${saved.id}`, { seats: 9 })).status, 403);
        const changed = await api.call('lead', 'PATCH', `/licenses/${saved.id}`, { seats: 9, version: '2021', expiresOn: '' });
        assert.deepEqual([changed.status, changed.json.data.seats, changed.json.data.version, changed.json.data.expiresOn], [200, 9, '2021', null]);
        assert.equal((await api.call('admin', 'PATCH', '/licenses/nope', { seats: 1 })).status, 404);
    }));
});

describe('product keys', () => {
    it('are shown to admins only; everyone else just learns that one is kept', withApi(async (api) => {
        await api.license({ productKey: 'ABCDE-12345-FGHIJ' });
        await api.license({ name: '한글', kind: 'HWP' });
        const seenBy = async as => (await api.call(as, 'GET', '/licenses')).json.data.map(l => [l.productKey, l.hasProductKey]);
        assert.deepEqual(await seenBy('admin'), [['ABCDE-12345-FGHIJ', true], [null, false]]);
        assert.deepEqual(await seenBy('lead'), [[undefined, true], [undefined, false]]);
        assert.deepEqual(await seenBy('staff'), [[undefined, true], [undefined, false]]);
    }));

    it('cannot be set, changed or wiped by a team lead', withApi(async (api) => {
        const byLead = await api.license({ productKey: 'LEAD-KEY' }, 'lead');
        assert.equal(api.tables.Software_Licenses.find(l => l.id === byLead.id).productKey, null);
        const saved = await api.license({ name: '한글', kind: 'HWP', productKey: 'REAL-KEY' });
        const res = await api.call('lead', 'PATCH', `/licenses/${saved.id}`, { version: '2024', productKey: '' });
        assert.equal(res.json.data.productKey, undefined);
        assert.deepEqual([api.tables.Software_Licenses.find(l => l.id === saved.id).productKey, res.json.data.version], ['REAL-KEY', '2024']);
        await api.call('admin', 'PATCH', `/licenses/${saved.id}`, { productKey: '' });
        assert.equal(api.tables.Software_Licenses.find(l => l.id === saved.id).productKey, null);
    }));
});

describe('the computer ledger', () => {
    it('keeps each computer with who uses it, where it is and what is inside', withApi(async (api) => {
        const res = await api.call('lead', 'POST', '/pcs', { name: ' PC-01 ', userName: '김직원', place: '1층 사무실', model: '삼성 DM500', cpu: 'i5-12400', memory: '16GB', storage: 'SSD 512GB', purchasedOn: '2023-03-02', notes: '모니터 2대' });
        assert.equal(res.status, 201);
        const [saved] = (await api.call('staff', 'GET', '/pcs')).json.data;
        assert.deepEqual(
            [saved.name, saved.userName, saved.place, saved.model, saved.cpu, saved.memory, saved.storage, saved.purchasedOn, saved.notes],
            ['PC-01', '김직원', '1층 사무실', '삼성 DM500', 'i5-12400', '16GB', 'SSD 512GB', '2023-03-02', '모니터 2대'],
        );
    }));

    it('needs a name no other computer has', withApi(async (api) => {
        await api.pc('PC-01');
        const status = async (body, as = 'admin') => (await api.call(as, 'POST', '/pcs', body)).status;
        assert.equal(await status({ name: 'pc-01' }), 409);
        assert.equal(await status({ name: ' ' }), 400);
        assert.equal(await status({ name: 'PC-02', purchasedOn: '작년' }), 400);
        assert.equal(await status({ name: 'PC-03' }, 'staff'), 403);
        assert.deepEqual(api.tables.Software_Pcs.map(p => p.name), ['PC-01']);
    }));

    it('lets a computer be renamed or its details corrected, but not onto another computer\'s name', withApi(async (api) => {
        const first = await api.pc('PC-01', { memory: '8GB' });
        await api.pc('PC-02');
        const changed = await api.call('lead', 'PATCH', `/pcs/${first.id}`, { name: '상담실 PC', memory: '16GB', userName: '박직원' });
        assert.deepEqual([changed.status, changed.json.data.name, changed.json.data.memory, changed.json.data.userName], [200, '상담실 PC', '16GB', '박직원']);
        assert.equal((await api.call('admin', 'PATCH', `/pcs/${first.id}`, { name: 'pc-02' })).status, 409);
        assert.equal((await api.call('admin', 'PATCH', `/pcs/${first.id}`, { name: '상담실 PC', cpu: 'i7' })).status, 200);
        assert.equal((await api.call('staff', 'PATCH', `/pcs/${first.id}`, { memory: '32GB' })).status, 403);
        assert.equal((await api.call('admin', 'PATCH', '/pcs/nope', { memory: '32GB' })).status, 404);
    }));

    it('takes the installs away with a computer that is removed', withApi(async (api) => {
        const office = await api.license();
        const first = await api.pc('PC-01');
        const second = await api.pc('PC-02');
        await api.install(office.id, first.id);
        await api.install(office.id, second.id);
        assert.equal((await api.call('staff', 'DELETE', `/pcs/${first.id}`)).status, 403);
        const removed = await api.call('admin', 'DELETE', `/pcs/${first.id}`);
        assert.deepEqual([removed.status, removed.json.removedInstallCount], [200, 1]);
        assert.deepEqual((await api.call('staff', 'GET', '/pcs')).json.data.map(p => p.name), ['PC-02']);
        assert.deepEqual((await api.call('staff', 'GET', '/installs')).json.data.map(i => i.pcId), [second.id]);
    }));
});

describe('what is installed on which computer', () => {
    it('records the licence, the computer and when it was installed', withApi(async (api) => {
        const office = await api.license();
        const pc = await api.pc('PC-01');
        const res = await api.call('lead', 'POST', '/installs', { licenseId: office.id, pcId: pc.id, installedOn: '2026-03-02', notes: '재설치' });
        assert.equal(res.status, 201);
        const [saved] = (await api.call('staff', 'GET', '/installs')).json.data;
        assert.deepEqual([saved.licenseId, saved.pcId, saved.installedOn, saved.notes], [office.id, pc.id, '2026-03-02', '재설치']);
    }));

    it('refuses the same licence twice on one computer, and an unknown licence or computer', withApi(async (api) => {
        const office = await api.license();
        const pc = await api.pc('PC-01');
        await api.install(office.id, pc.id);
        const status = async (body, as = 'admin') => (await api.call(as, 'POST', '/installs', body)).status;
        assert.equal(await status({ licenseId: office.id, pcId: pc.id }), 409);
        assert.equal(await status({ licenseId: 'nope', pcId: pc.id }), 404);
        assert.equal(await status({ licenseId: office.id, pcId: 'nope' }), 404);
        assert.equal(await status({ licenseId: office.id, pcId: (await api.pc('PC-02')).id, installedOn: '어제' }), 400);
        assert.equal(await status({ licenseId: office.id, pcId: (await api.pc('PC-03')).id }, 'staff'), 403);
        assert.equal(api.tables.Software_Installs.length, 1);
    }));

    it('still records an install beyond the number of seats owned, so the ledger shows the truth', withApi(async (api) => {
        const office = await api.license({ seats: 1 });
        await api.install(office.id, (await api.pc('PC-01')).id);
        assert.equal((await api.call('admin', 'POST', '/installs', { licenseId: office.id, pcId: (await api.pc('PC-02')).id })).status, 201);
    }));

    it('lets an install be taken off', withApi(async (api) => {
        const office = await api.license();
        const first = await api.install(office.id, (await api.pc('PC-01')).id);
        const second = await api.install(office.id, (await api.pc('PC-02')).id);
        assert.equal((await api.call('staff', 'DELETE', `/installs/${first.id}`)).status, 403);
        assert.equal((await api.call('lead', 'DELETE', `/installs/${first.id}`)).status, 200);
        assert.equal((await api.call('lead', 'DELETE', `/installs/${first.id}`)).status, 404);
        assert.deepEqual(api.tables.Software_Installs.map(i => i.id), [second.id]);
    }));

    it('takes the installs away with a licence that is removed', withApi(async (api) => {
        const office = await api.license();
        const hwp = await api.license({ name: '한글', kind: 'HWP' });
        const pc = await api.pc('PC-01');
        await api.install(office.id, pc.id);
        await api.install(hwp.id, pc.id);
        assert.equal((await api.call('staff', 'DELETE', `/licenses/${office.id}`)).status, 403);
        const removed = await api.call('admin', 'DELETE', `/licenses/${office.id}`);
        assert.deepEqual([removed.status, removed.json.removedInstallCount], [200, 1]);
        assert.deepEqual((await api.call('staff', 'GET', '/licenses')).json.data.map(l => l.name), ['한글']);
        assert.deepEqual((await api.call('staff', 'GET', '/installs')).json.data.map(i => i.licenseId), [hwp.id]);
    }));
});
