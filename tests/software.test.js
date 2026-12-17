import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createSoftwareRouter } from '../server/software/softwareRouter.js';

const USERS = {
    admin: { id: 'admin', name: '관리자', role: 'admin', team: '증진팀' },
    lead: { id: 'lead', name: '증진팀장', role: 'manager', team: '증진팀' },
    staff: { id: 'staff', name: '김직원', role: 'user', team: '증진팀' },
};
const NOBODY = 'nobody';

const CENTRE = 'http://192.168.0.10:3000';
const READ = {
    computerName: 'DESKTOP-KIM01', manufacturer: 'SAMSUNG ELECTRONICS CO., LTD.', model: 'DM500TDA', os: 'Microsoft Windows 11 Pro', osVersion: '10.0.22631',
    cpu: ['12th Gen Intel(R) Core(TM) i5-12400'], memoryGb: 16, disks: [{ model: 'SAMSUNG MZVL2512HCJQ', sizeGb: 512 }, { model: 'WDC WD10EZEX', sizeGb: 1000 }],
    graphics: ['Intel(R) UHD Graphics 730'], antivirus: ['AhnLab V3 Lite'],
    programs: [{ name: '한컴오피스 2022', version: '12.0.0.1' }, { name: 'Microsoft Office Professional Plus 2019 - ko-kr', version: '16.0.10396' }, { name: '7-Zip 23.01 (x64)', version: '23.01' }],
};

async function serve() {
    const tables = {};
    const clock = { now: Date.parse('2026-12-02T03:00:00Z') };
    let actor = 'admin';
    const app = express();
    app.use(express.json());
    app.use('/api/software', createSoftwareRouter({
        requireAuth: (req, res, next) => { if (actor === NOBODY) return res.status(401).json({ error: 'login' }); req.auth = USERS[actor]; return next(); },
        now: () => clock.now,
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const base = `${origin}/api/software`;
    const call = async (as, method, route, body, headers = {}) => {
        actor = as;
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
        const text = await res.text();
        const isJson = (res.headers.get('content-type') || '').includes('json');
        return { status: res.status, text, headers: res.headers, json: isJson ? JSON.parse(text) : null };
    };
    const license = async (input, as = 'admin') => (await call(as, 'POST', '/licenses', { kind: 'OFFICE', name: 'MS 오피스', ...input })).json.data;
    const pc = async (name, input = {}) => (await call('admin', 'POST', '/pcs', { name, ...input })).json.data;
    const install = async (licenseId, pcId, input = {}) => (await call('admin', 'POST', '/installs', { licenseId, pcId, ...input })).json.data;
    const helperToken = async (query, as = 'staff') => /\$token = '([A-Za-z0-9_-]+)'/.exec((await call(as, 'GET', `/helper${query ? `?${query}` : ''}`)).text)[1];
    const helperReport = (token, report) => call(NOBODY, 'POST', '/pcs/helper-report', report, token ? { 'X-Helper-Token': token } : {});
    return { origin, call, tables, clock, license, pc, install, helperToken, helperReport, close: () => server.close() };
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
        const res = await api.call('lead', 'POST', '/pcs', { name: ' PC-01 ', userName: '김직원', place: '1층 사무실', model: '삼성 DM500', os: '윈도우 11', cpu: 'i5-12400', memory: '16GB', storage: 'SSD 512GB', graphics: '내장', purchasedOn: '2023-03-02', notes: '모니터 2대' });
        assert.equal(res.status, 201);
        const [saved] = (await api.call('staff', 'GET', '/pcs')).json.data;
        assert.deepEqual(
            [saved.name, saved.userName, saved.place, saved.model, saved.os, saved.cpu, saved.memory, saved.storage, saved.graphics, saved.purchasedOn, saved.notes],
            ['PC-01', '김직원', '1층 사무실', '삼성 DM500', '윈도우 11', 'i5-12400', '16GB', 'SSD 512GB', '내장', '2023-03-02', '모니터 2대'],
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

describe('a member of staff reporting their own computer', () => {
    const SEEN = { os: 'Windows 10 또는 11', cpu: '논리 코어 12개', graphics: 'Intel(R) UHD Graphics 730' };

    it('adds the computer under their name with what the browser saw', withApi(async (api) => {
        const res = await api.call('staff', 'POST', '/pcs/self-report', { name: ' 김직원 PC ', ...SEEN });
        assert.equal(res.status, 201);
        const [saved] = (await api.call('staff', 'GET', '/pcs')).json.data;
        assert.deepEqual([saved.name, saved.userName, saved.os, saved.cpu, saved.graphics, saved.detectedBy], ['김직원 PC', '김직원', 'Windows 10 또는 11', '논리 코어 12개', 'Intel(R) UHD Graphics 730', '김직원']);
        assert.ok(!Number.isNaN(Date.parse(saved.detectedAt)));
    }));

    it('fills in a computer owned by that staff member without wiping what someone typed, and blocks tampering with another user\'s computer', withApi(async (api) => {
        const ownPc = await api.pc('PC-01', { userName: '김직원', cpu: 'i5-12400', memory: '16GB', graphics: '옛 그래픽' });
        const otherPc = await api.pc('PC-OTHER', { userName: '박직원', cpu: 'i7-12700', memory: '32GB', graphics: '다른 그래픽' });
        const res = await api.call('staff', 'POST', '/pcs/self-report', { pcId: ownPc.id, ...SEEN });
        assert.equal(res.status, 200);
        const saved = api.tables.Software_Pcs.find(p => p.id === ownPc.id);
        assert.deepEqual([saved.name, saved.userName, saved.cpu, saved.memory, saved.os, saved.graphics], ['PC-01', '김직원', 'i5-12400', '16GB', 'Windows 10 또는 11', 'Intel(R) UHD Graphics 730']);
        assert.equal((await api.call('staff', 'POST', '/pcs/self-report', { pcId: otherPc.id, ...SEEN })).status, 403);
        assert.equal((await api.call('lead', 'POST', '/pcs/self-report', { pcId: otherPc.id, ...SEEN })).status, 200);
    }));

    it('takes the memory size the member of staff picked, and keeps the old one when they pick nothing', withApi(async (api) => {
        const pc = await api.pc('PC-01', { userName: '김직원', memory: '8GB' });
        await api.call('staff', 'POST', '/pcs/self-report', { pcId: pc.id, ...SEEN, memory: '' });
        assert.equal(api.tables.Software_Pcs[0].memory, '8GB');
        await api.call('staff', 'POST', '/pcs/self-report', { pcId: pc.id, ...SEEN, memory: ' 16GB ' });
        assert.equal(api.tables.Software_Pcs[0].memory, '16GB');
        const created = await api.call('staff', 'POST', '/pcs/self-report', { name: 'PC-02', ...SEEN, memory: '32GB' });
        assert.equal(created.json.data.memory, '32GB');
        assert.equal((await api.call('staff', 'POST', '/pcs/self-report', { name: 'PC-03', ...SEEN, memory: 'x'.repeat(300) })).status, 400);
    }));

    it('refuses a new computer without a name or with a name already taken, and an unknown computer', withApi(async (api) => {
        await api.pc('PC-01');
        const status = async body => (await api.call('staff', 'POST', '/pcs/self-report', body)).status;
        assert.equal(await status({ name: ' ', ...SEEN }), 400);
        assert.equal(await status({ name: 'pc-01', ...SEEN }), 409);
        assert.equal(await status({ pcId: 'nope', ...SEEN }), 404);
        assert.equal(await status({ name: 'PC-02', os: 'x'.repeat(300) }), 400);
        assert.equal(api.tables.Software_Pcs.length, 1);
    }));

    it('records which of the listed software is on the computer, and takes off what is no longer there', withApi(async (api) => {
        const windows = await api.license({ kind: 'OS', name: '윈도우 11' });
        const office = await api.license({ kind: 'OFFICE', name: 'MS 오피스' });
        const hwp = await api.license({ kind: 'HWP', name: '한글' });
        const first = await api.call('staff', 'POST', '/pcs/self-report', { name: '김직원 PC', ...SEEN, software: { [windows.id]: true, [office.id]: true, [hwp.id]: false } });
        assert.deepEqual([first.status, first.json.addedCount, first.json.removedCount], [201, 2, 0]);
        const pcId = first.json.data.id;
        const again = await api.call('staff', 'POST', '/pcs/self-report', { pcId, ...SEEN, software: { [windows.id]: true, [office.id]: false, [hwp.id]: true } });
        assert.deepEqual([again.json.addedCount, again.json.removedCount], [1, 1]);
        assert.deepEqual(api.tables.Software_Installs.map(i => [i.licenseId, i.pcId]).sort(), [[windows.id, pcId], [hwp.id, pcId]].sort());
    }));

    it('leaves the installs alone when no software list is sent, and those of other computers always', withApi(async (api) => {
        const office = await api.license({ kind: 'OFFICE', name: 'MS 오피스' });
        const mine = await api.pc('PC-01', { userName: '김직원' });
        const other = await api.pc('PC-02', { userName: '박직원' });
        await api.install(office.id, mine.id);
        await api.install(office.id, other.id);
        await api.call('staff', 'POST', '/pcs/self-report', { pcId: mine.id, ...SEEN });
        assert.equal(api.tables.Software_Installs.length, 2);
        assert.equal((await api.call('staff', 'POST', '/pcs/self-report', { pcId: other.id, ...SEEN, software: { [office.id]: false } })).status, 403);
        assert.equal(api.tables.Software_Installs.length, 2);
        await api.call('staff', 'POST', '/pcs/self-report', { pcId: mine.id, ...SEEN, software: { [office.id]: false } });
        assert.deepEqual(api.tables.Software_Installs.map(i => i.pcId), [other.id]);
    }));

    it('refuses a software list that is not a yes or no for licences in the ledger', withApi(async (api) => {
        const office = await api.license({ kind: 'OFFICE', name: 'MS 오피스' });
        const status = async software => (await api.call('staff', 'POST', '/pcs/self-report', { name: `PC-${Math.random()}`, ...SEEN, software })).status;
        assert.equal(await status({ nope: true }), 400);
        assert.equal(await status({ [office.id]: 'yes' }), 400);
        assert.equal(await status([office.id]), 400);
        assert.deepEqual([(api.tables.Software_Pcs || []).length, (api.tables.Software_Installs || []).length], [0, 0]);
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

describe('the helper file that reads a whole computer', () => {
    it('is handed to a signed-in member of staff with the server\'s own verified address and a one-time code', withApi(async (api) => {
        const res = await api.call('staff', 'GET', `/helper?name=${encodeURIComponent('김직원 PC')}`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-disposition'), /attachment; filename="pc-spec-helper\.bat"/);
        assert.ok(res.text.includes(`$base = '${api.origin}'`));
        assert.match(res.text, /\$token = '[A-Za-z0-9_-]{32}'/);
        assert.equal((await api.call(NOBODY, 'GET', '/helper')).status, 401);
    }));

    it('refuses ?base= injection or a computer that does not belong to the caller', withApi(async (api) => {
        const otherPc = await api.pc('PC-OTHER', { userName: '박직원' });
        const status = async query => (await api.call('staff', 'GET', `/helper?${query}`)).status;
        assert.equal(await status(`base=${encodeURIComponent('https://attacker.example.com')}`), 400);
        assert.equal(await status(`base=${encodeURIComponent(CENTRE)}`), 400);
        assert.equal(await status('pcId=nope'), 404);
        assert.equal(await status(`pcId=${otherPc.id}`), 403);
    }));

    it('fills the ledger with what it read: name, model, system, processor, memory, disks, graphics', withApi(async (api) => {
        const res = await api.helperReport(await api.helperToken(`name=${encodeURIComponent('김직원 PC')}`), READ);
        assert.equal(res.status, 200);
        const [pc] = api.tables.Software_Pcs;
        assert.deepEqual(
            [pc.name, pc.userName, pc.computerName, pc.model, pc.os, pc.cpu, pc.memory, pc.storage, pc.graphics, pc.detectedBy],
            ['김직원 PC', '김직원', 'DESKTOP-KIM01', 'SAMSUNG ELECTRONICS CO., LTD. DM500TDA', 'Windows 11 Pro', '12th Gen Intel(R) Core(TM) i5-12400', '16GB', 'SAMSUNG MZVL2512HCJQ 512GB, WDC WD10EZEX 1000GB', 'Intel(R) UHD Graphics 730', '김직원 (도우미 파일)'],
        );
        assert.match(res.json.message, /김직원 PC/);
    }));

    it('keeps the list of installed programs for that computer', withApi(async (api) => {
        await api.helperReport(await api.helperToken('name=PC-01'), READ);
        const pcId = api.tables.Software_Pcs[0].id;
        const res = await api.call('staff', 'GET', `/pcs/${pcId}/programs`);
        assert.deepEqual(res.json.data.programs.map(p => p.name), ['7-Zip 23.01 (x64)', '한컴오피스 2022', 'Microsoft Office Professional Plus 2019 - ko-kr']);
        assert.deepEqual(res.json.data.antivirus, ['AhnLab V3 Lite']);
        assert.equal((await api.call('staff', 'GET', '/pcs/nope/programs')).json.data, null);
    }));

    it('connects the licences it recognises and leaves the installs someone recorded by hand', withApi(async (api) => {
        const windows = await api.license({ kind: 'OS', name: '윈도우 11', version: 'Pro' });
        const hwp = await api.license({ kind: 'HWP', name: '한글', version: '2022' });
        const office = await api.license({ kind: 'OFFICE', name: 'MS 오피스', version: '2019' });
        const v3 = await api.license({ kind: 'ANTIVIRUS', name: 'V3' });
        const other = await api.license({ kind: 'OTHER', name: '포토샵' });
        const pc = await api.pc('PC-01', { userName: '김직원' });
        await api.install(other.id, pc.id);
        await api.install(hwp.id, pc.id);
        const res = await api.helperReport(await api.helperToken(`pcId=${pc.id}`), READ);
        assert.match(res.json.message, /소프트웨어 3개/);
        assert.deepEqual(api.tables.Software_Installs.map(i => i.licenseId).sort(), [windows.id, hwp.id, office.id, v3.id, other.id].sort());
        assert.equal(api.tables.Software_Pcs.length, 1);
    }));

    it('finds the same computer again by its Windows name instead of adding it twice', withApi(async (api) => {
        await api.helperReport(await api.helperToken('name=PC-01'), READ);
        await api.helperReport(await api.helperToken('name=PC-99'), { ...READ, memoryGb: 32 });
        assert.deepEqual(api.tables.Software_Pcs.map(p => [p.name, p.memory]), [['PC-01', '32GB']]);
    }));

    it('names a new computer after its Windows name when no name was chosen', withApi(async (api) => {
        await api.helperReport(await api.helperToken(''), READ);
        assert.equal(api.tables.Software_Pcs[0].name, 'DESKTOP-KIM01');
    }));

    it('accepts each code once, for half an hour, and nothing without one', withApi(async (api) => {
        const token = await api.helperToken('name=PC-01');
        assert.equal((await api.helperReport(null, READ)).status, 401);
        assert.equal((await api.helperReport('wrong-code', READ)).status, 401);
        assert.equal((await api.helperReport(token, READ)).status, 200);
        assert.equal((await api.helperReport(token, READ)).status, 401);
        const late = await api.helperToken('name=PC-02');
        api.clock.now += 31 * 60 * 1000;
        assert.equal((await api.helperReport(late, { ...READ, computerName: 'OTHER' })).status, 401);
        assert.equal(api.tables.Software_Pcs.length, 1);
    }));

    it('refuses a report that is not what the helper sends, and keeps the code for a proper one', withApi(async (api) => {
        const token = await api.helperToken('name=PC-01');
        assert.equal((await api.helperReport(token, { ...READ, programs: 'everything' })).status, 400);
        assert.equal((await api.helperReport(token, { ...READ, computerName: '' })).status, 400);
        assert.equal((await api.helperReport(token, { ...READ, programs: Array.from({ length: 3001 }, (_, i) => ({ name: `p${i}`, version: '1' })) })).status, 400);
        assert.equal((await api.helperReport(token, READ)).status, 200);
    }));

    it('forgets the program list of a computer that is removed', withApi(async (api) => {
        await api.helperReport(await api.helperToken('name=PC-01'), READ);
        const pcId = api.tables.Software_Pcs[0].id;
        await api.call('admin', 'DELETE', `/pcs/${pcId}`);
        assert.deepEqual(api.tables.Software_PcPrograms, {});
    }));

    it('links already-collected helper readings when matching licences are registered afterwards, and keeps specific helper OS on later browser self-report', withApi(async (api) => {
        await api.helperReport(await api.helperToken(`name=${encodeURIComponent('김○○ PC')}`), READ);
        const [savedPc] = api.tables.Software_Pcs;
        assert.equal((api.tables.Software_Installs || []).length, 0);

        const v3 = await api.call('admin', 'POST', '/licenses', { kind: 'ANTIVIRUS', name: 'V3' });
        const hwp = await api.call('admin', 'POST', '/licenses', { kind: 'HWP', name: '한글', version: '2022' });
        const office = await api.call('admin', 'POST', '/licenses', { kind: 'OFFICE', name: 'MS 오피스', version: '2019' });
        assert.deepEqual([v3.json.linkedPcCount, hwp.json.linkedPcCount, office.json.linkedPcCount], [1, 1, 1]);
        assert.deepEqual(
            api.tables.Software_Installs.map(i => i.licenseId).sort(),
            [v3.json.data.id, hwp.json.data.id, office.json.data.id].sort(),
        );

        await api.call('admin', 'POST', '/pcs/self-report', {
            pcId: savedPc.id,
            os: 'Windows 10 또는 11',
            cpu: '논리 코어 12개',
            graphics: 'Intel(R) UHD Graphics 730',
        });
        assert.equal(api.tables.Software_Pcs[0].os, 'Windows 11 Pro');
    }));
});
