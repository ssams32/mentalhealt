import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAssetRouter } from '../server/assets/index.js';
import { nextAssetNumbers } from '../server/assets/assetStateMachine.js';

const USERS = {
    admin: { id: 'admin', name: '관리자', role: 'admin', team: '증진팀' },
    lead: { id: 'lead', name: '증진팀장', role: 'manager', team: '증진팀' },
    staff: { id: 'staff', name: '김직원', role: 'user', team: '증진팀' },
    auditor: { id: 'auditor', name: '조사담당', role: 'user', team: '증진팀', permissions: ['ASSET_AUDIT_ACCESS'] },
};

const ROOM_A = { id: 'room-a', kind: 'room', name: '1층 사무실', code: 'R1', parentId: 'floor-1', isActive: true };
const ROOM_B = { id: 'room-b', kind: 'room', name: '상담실', code: 'R2', parentId: 'floor-1', isActive: true };
const CATEGORY_PC = { id: 'cat-pc', code: 'PC', name: '컴퓨터', isActive: true };

async function serve() {
    const tables = {
        Asset_Spaces: [{ id: 'floor-1', kind: 'floor', name: '1층', code: 'F1', parentId: 'building-1', floorNumber: 1, isActive: true }, ROOM_A, ROOM_B],
        Asset_Categories: [CATEGORY_PC],
    };
    let actor = 'admin';
    const requireAuth = (req, res, next) => { req.auth = USERS[actor]; next(); };
    const requireAdmin = (req, res, next) => (USERS[actor].role === 'admin' ? requireAuth(req, res, next) : res.status(403).json({ error: 'forbidden' }));
    const photos = new Map();
    const photoStore = {
        save: async (assetId, image) => { photos.set(assetId, image); },
        read: async (assetId) => photos.get(assetId) || null,
        remove: async (assetId) => { photos.delete(assetId); },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/assets-v2', createAssetRouter({
        requireAuth,
        requireAdmin,
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        photoStore,
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/assets-v2`;
    const call = async (as, method, route, body) => {
        actor = as;
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        const text = await res.text();
        return { status: res.status, text, type: res.headers.get('content-type') || '', json: (res.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : null };
    };
    const register = async (input) => (await call('admin', 'POST', '/assets', input)).json.data;
    const startPlan = async (input = {}) => {
        const plan = (await call('admin', 'POST', '/inventory-plans', { name: '12월 재물조사', ...input })).json.data;
        return (await call('admin', 'POST', `/inventory-plans/${plan.id}/start`, {})).json.data;
    };
    return { call, base, tables, photos, register, startPlan, close: () => server.close() };
}

const fetchPhoto = async (api, assetId) => {
    const res = await fetch(`${api.base}/assets/${assetId}/photo`);
    return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
};

const withApi = (run) => async () => {
    const api = await serve();
    try { await run(api); } finally { api.close(); }
};

describe('nextAssetNumbers', () => {
    it('continues after the highest number with the same prefix and year', () => {
        const existing = ['PC-2026-001', 'pc-2026-007', 'PC-2025-040', '비품-2026-003', 'PC-2026-메모'];
        assert.deepEqual(nextAssetNumbers({ existingNumbers: existing, prefix: 'PC', year: 2026, count: 2 }), ['PC-2026-008', 'PC-2026-009']);
        assert.deepEqual(nextAssetNumbers({ existingNumbers: existing, prefix: 'PC', year: 2027, count: 1 }), ['PC-2027-001']);
    });

    it('keeps counting past 999', () => {
        assert.deepEqual(nextAssetNumbers({ existingNumbers: ['비품-2026-999'], prefix: '비품', year: 2026, count: 1 }), ['비품-2026-1000']);
    });
});

describe('registering an asset', () => {
    it('numbers the asset from its category and acquisition year when no number is given', withApi(async (api) => {
        const first = await api.call('lead', 'POST', '/assets', { name: '노트북', categoryId: 'cat-pc', acquisitionDate: '2026-03-02' });
        assert.equal(first.status, 201);
        assert.equal(first.json.data.assetNumber, 'PC-2026-001');
        assert.equal((await api.register({ name: '노트북', categoryId: 'cat-pc', acquisitionDate: '2026-05-01' })).assetNumber, 'PC-2026-002');
        assert.match((await api.register({ name: '의자' })).assetNumber, /^비품-\d{4}-001$/);
    }));

    it('keeps a number the institution already uses', withApi(async (api) => {
        assert.equal((await api.register({ name: '프린터', assetNumber: '이천-0042' })).assetNumber, '이천-0042');
    }));

    it('registers several identical items at once, each with its own number and the same room', withApi(async (api) => {
        const res = await api.call('admin', 'POST', '/assets', { name: '접이식 의자', quantity: 3, acquisitionDate: '2026-01-10', location: { roomId: 'room-b' } });
        assert.equal(res.status, 201);
        assert.deepEqual(res.json.created.map(a => a.assetNumber), ['비품-2026-001', '비품-2026-002', '비품-2026-003']);
        assert.deepEqual(res.json.created.map(a => a.roomName), ['상담실', '상담실', '상담실']);
        assert.equal(api.tables.Asset_Assets.length, 3);
    }));

    it('refuses a quantity together with a typed number, and a quantity out of range', withApi(async (api) => {
        assert.equal((await api.call('admin', 'POST', '/assets', { name: '의자', assetNumber: 'X-1', quantity: 2 })).status, 400);
        assert.equal((await api.call('admin', 'POST', '/assets', { name: '의자', quantity: 0 })).status, 400);
        assert.equal((await api.call('admin', 'POST', '/assets', { name: '의자', quantity: 51 })).status, 400);
        assert.equal(api.tables.Asset_Assets, undefined);
    }));
});

describe('the people in charge of an asset', () => {
    it('keeps the first and second person in charge, and lets either be changed', withApi(async (api) => {
        const asset = await api.register({ name: '모니터', custodianName: '홍길동', deputyCustodianName: ' 김테스트 ' });
        assert.deepEqual([asset.custodianName, asset.deputyCustodianName], ['홍길동', '김테스트']);
        await api.call('lead', 'PATCH', `/assets/${asset.id}`, { deputyCustodianName: '박대리' });
        const saved = (await api.call('staff', 'GET', `/assets/${asset.id}`)).json.data;
        assert.deepEqual([saved.custodianName, saved.deputyCustodianName], ['홍길동', '박대리']);
        const plain = await api.register({ name: '의자' });
        assert.deepEqual([plain.custodianName, plain.deputyCustodianName], [null, null]);
    }));

    it('sets the people in charge of many assets at once, leaving a blank name as it was', withApi(async (api) => {
        const monitor = await api.register({ name: '모니터', custodianName: '옛 담당', deputyCustodianName: '김테스트' });
        const chair = await api.register({ name: '의자' });
        const untouched = await api.register({ name: '소파', custodianName: '옛 담당' });
        const res = await api.call('admin', 'POST', '/assets/custodians', { assetIds: [monitor.id, chair.id], custodianName: ' 홍길동 ', deputyCustodianName: '' });
        assert.deepEqual([res.status, res.json.updatedCount], [200, 2]);
        const people = id => { const a = api.tables.Asset_Assets.find(x => x.id === id); return [a.custodianName, a.deputyCustodianName]; };
        assert.deepEqual([people(monitor.id), people(chair.id), people(untouched.id)], [['홍길동', '김테스트'], ['홍길동', null], ['옛 담당', null]]);
    }));

    it('refuses a bulk change with no name, no assets, an unknown asset, or from staff', withApi(async (api) => {
        const chair = await api.register({ name: '의자' });
        const post = (as, body) => api.call(as, 'POST', '/assets/custodians', body).then(r => r.status);
        assert.equal(await post('admin', { assetIds: [chair.id], custodianName: ' ', deputyCustodianName: '' }), 400);
        assert.equal(await post('admin', { assetIds: [], custodianName: '홍길동' }), 400);
        assert.equal(await post('admin', { assetIds: [chair.id, 'nope'], custodianName: '홍길동' }), 404);
        assert.equal(await post('staff', { assetIds: [chair.id], custodianName: '홍길동' }), 403);
        assert.equal(api.tables.Asset_Assets.find(a => a.id === chair.id).custodianName, null);
    }));

    it('lets a team lead change only the assets of their own team', withApi(async (api) => {
        const mine = await api.register({ name: '의자', team: '증진팀' });
        const theirs = await api.register({ name: '소파', team: '재활팀' });
        assert.equal((await api.call('lead', 'POST', '/assets/custodians', { assetIds: [mine.id, theirs.id], custodianName: '홍길동' })).status, 403);
        assert.equal((await api.call('lead', 'POST', '/assets/custodians', { assetIds: [mine.id], custodianName: '홍길동' })).json.updatedCount, 1);
        assert.equal(api.tables.Asset_Assets.find(a => a.id === theirs.id).custodianName, null);
    }));

    it('finds assets by a person in charge, by the room and by the furniture they are kept in', withApi(async (api) => {
        await api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [{ id: 'o-cab', kind: 'cabinet', label: '서류 캐비닛', x: 5, y: 0, width: 1, depth: 1, rotation: 0 }] });
        const cabinetId = (await api.call('admin', 'GET', '/rooms/room-a/layout')).json.data.objects[0].furnitureId;
        await api.register({ name: '모니터', custodianName: '홍길동', deputyCustodianName: '김테스트', location: { roomId: 'room-b' } });
        await api.register({ name: '카메라', location: { roomId: 'room-a', furnitureId: cabinetId } });
        const found = async q => (await api.call('staff', 'GET', `/assets/search?q=${encodeURIComponent(q)}`)).json.data.map(a => a.name);
        assert.deepEqual([await found('홍길동'), await found('김테스트'), await found('상담실'), await found('캐비닛'), await found('없는말')], [['모니터'], ['모니터'], ['모니터'], ['카메라'], []]);
    }));

    it('writes both names in the exported ledger', withApi(async (api) => {
        await api.register({ name: '모니터', custodianName: '홍길동', deputyCustodianName: '김테스트' });
        const csv = (await api.call('admin', 'GET', '/exports?preset=ALL_ASSETS&format=csv')).text;
        const [titles, row] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => line.split(','));
        assert.deepEqual([row[titles.indexOf('관리책임자(정)')], row[titles.indexOf('관리책임자(부)')]], ['홍길동', '김테스트']);
    }));
});

describe('the story of one asset', () => {
    it('lists where it has been and what each survey found, newest first, with names instead of ids', withApi(async (api) => {
        api.tables.Users = Object.values(USERS);
        const asset = await api.register({ name: '노트북', location: { roomId: 'room-a' } });
        await api.call('lead', 'PATCH', `/assets/${asset.id}`, { location: { roomId: 'room-b' } });
        const plan = await api.startPlan();
        await api.call('auditor', 'POST', '/inventory-checks', { planId: plan.id, assetId: asset.id, isQrScanned: true });
        const res = await api.call('staff', 'GET', `/assets/${asset.id}/history`);
        assert.equal(res.status, 200);
        assert.deepEqual(res.json.data.map(e => [e.kind, e.roomName || null, e.reason || e.resultStatus, e.by, e.planName || null]), [
            ['survey', null, 'NORMAL', '조사담당', '12월 재물조사'],
            ['location', '상담실', 'ASSET_UPDATED', '증진팀장', null],
            ['location', '1층 사무실', 'ASSET_CREATED', '관리자', null],
        ]);
        assert.ok(res.json.data.every(e => !Number.isNaN(Date.parse(e.at))));
        assert.equal((await api.call('staff', 'GET', '/assets/nope/history')).status, 404);
    }));
});

describe('a photo of an asset', () => {
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
    const asDataUrl = (bytes, type = 'image/jpeg') => `data:${type};base64,${bytes.toString('base64')}`;

    it('is saved by an admin or team lead and shown to everyone on the team', withApi(async (api) => {
        const asset = await api.register({ name: '노트북' });
        assert.equal(asset.photoUpdatedAt, null);
        assert.equal((await api.call('staff', 'GET', `/assets/${asset.id}/photo`)).status, 404);
        const saved = await api.call('lead', 'PUT', `/assets/${asset.id}/photo`, { image: asDataUrl(JPEG) });
        assert.equal(saved.status, 200);
        assert.ok(saved.json.data.photoUpdatedAt);
        const shown = await fetchPhoto(api, asset.id);
        assert.deepEqual([shown.status, shown.type, shown.bytes.equals(JPEG)], [200, 'image/jpeg', true]);
    }));

    it('refuses anything that is not a JPEG picture, and staff without the right', withApi(async (api) => {
        const asset = await api.register({ name: '노트북' });
        const put = (as, image) => api.call(as, 'PUT', `/assets/${asset.id}/photo`, { image }).then(r => r.status);
        assert.equal(await put('admin', asDataUrl(Buffer.from('<svg onload=alert(1)>'), 'image/svg+xml')), 400);
        assert.equal(await put('admin', asDataUrl(Buffer.from('not a picture'))), 400);
        assert.equal(await put('admin', ''), 400);
        assert.equal(await put('staff', asDataUrl(JPEG)), 403);
        assert.equal(api.photos.size, 0);
    }));

    it('can be taken off again', withApi(async (api) => {
        const asset = await api.register({ name: '노트북' });
        await api.call('admin', 'PUT', `/assets/${asset.id}/photo`, { image: asDataUrl(JPEG) });
        const removed = await api.call('admin', 'DELETE', `/assets/${asset.id}/photo`);
        assert.deepEqual([removed.status, removed.json.data.photoUpdatedAt, api.photos.size], [200, null, 0]);
        assert.equal((await api.call('staff', 'DELETE', `/assets/${asset.id}/photo`)).status, 403);
    }));
});

describe('the overview of all assets', () => {
    it('counts assets by room and by category, largest first, with the ones that have neither', withApi(async (api) => {
        await api.register({ name: '노트북', categoryId: 'cat-pc', location: { roomId: 'room-a' } });
        await api.register({ name: '모니터', categoryId: 'cat-pc', location: { roomId: 'room-a' } });
        await api.register({ name: '소파', location: { roomId: 'room-b' } });
        await api.register({ name: '의자' });
        const metrics = (await api.call('staff', 'GET', '/dashboard/metrics')).json.data;
        assert.deepEqual(metrics.byRoom, [{ name: '1층 사무실', count: 2 }, { name: '상담실', count: 1 }, { name: null, count: 1 }]);
        assert.deepEqual(metrics.byCategory, [{ name: '컴퓨터', count: 2 }, { name: null, count: 2 }]);
    }));
});

describe('issuing QR codes for every asset that has none', () => {
    it('gives each such asset one code and leaves existing codes alone', withApi(async (api) => {
        const a = await api.register({ name: '노트북' });
        const b = await api.register({ name: '의자' });
        const own = (await api.call('admin', 'POST', `/assets/${a.id}/qr-codes`, {})).json.data;
        const res = await api.call('admin', 'POST', '/qr-codes/issue-missing', {});
        assert.equal(res.status, 200);
        assert.equal(res.json.issuedCount, 1);
        const active = api.tables.Asset_QrCodes.filter(q => q.status === 'ACTIVE');
        assert.deepEqual(active.map(q => q.assetId).sort(), [a.id, b.id].sort());
        assert.equal(active.find(q => q.assetId === a.id).publicToken, own.publicToken);
        assert.equal((await api.call('admin', 'POST', '/qr-codes/issue-missing', {})).json.issuedCount, 0);
    }));

    it('lists the active code of each asset for label printing', withApi(async (api) => {
        const a = await api.register({ name: '노트북' });
        await api.register({ name: '의자' });
        await api.call('admin', 'POST', `/assets/${a.id}/qr-codes`, {});
        await api.call('admin', 'POST', `/assets/${a.id}/qr-codes/reissue`, {});
        const listed = (await api.call('lead', 'GET', '/qr-codes/active')).json.data;
        assert.equal(listed.length, 1);
        assert.equal(listed[0].assetId, a.id);
        assert.equal(listed[0].tokenVersion, 2);
    }));

    it('is for admins only', withApi(async (api) => {
        await api.register({ name: '노트북' });
        assert.equal((await api.call('lead', 'POST', '/qr-codes/issue-missing', {})).status, 403);
    }));
});

describe('scanning a QR code', () => {
    const issue = async (api, asset) => (await api.call('admin', 'POST', `/assets/${asset.id}/qr-codes`, {})).json.data.publicToken;

    it('shows the asset and the survey in progress that is waiting for it', withApi(async (api) => {
        const asset = await api.register({ name: '노트북', location: { roomId: 'room-a' } });
        const token = await issue(api, asset);
        const before = await api.call('auditor', 'GET', `/qr/${token}`);
        assert.equal(before.status, 200);
        assert.equal(before.json.data.asset.name, '노트북');
        assert.equal(before.json.data.asset.roomName, '1층 사무실');
        assert.deepEqual(before.json.data.surveys, []);
        assert.equal(before.json.data.canSubmit, true);

        const plan = await api.startPlan();
        const during = (await api.call('auditor', 'GET', `/qr/${token}`)).json.data;
        assert.deepEqual(during.surveys.map(s => [s.planId, s.planName, s.status]), [[plan.id, '12월 재물조사', 'UNCHECKED']]);
        assert.deepEqual(during.surveys[0].remaining, { unchecked: 1, total: 1 });
    }));

    it('tells staff without survey permission that they cannot confirm', withApi(async (api) => {
        const token = await issue(api, await api.register({ name: '노트북' }));
        assert.equal((await api.call('staff', 'GET', `/qr/${token}`)).json.data.canSubmit, false);
    }));

    it('rejects an unknown code and a replaced one', withApi(async (api) => {
        const asset = await api.register({ name: '노트북' });
        const old = await issue(api, asset);
        await api.call('admin', 'POST', `/assets/${asset.id}/qr-codes/reissue`, {});
        assert.equal((await api.call('auditor', 'GET', `/qr/${old}`)).status, 410);
        assert.equal((await api.call('auditor', 'GET', '/qr/AAAAAAAAAAAAAAAAAAAAAAAA')).status, 404);
    }));
});

describe('confirming assets in a survey', () => {
    it('settles a normal confirmation at once, without an admin review, and stamps the location as verified', withApi(async (api) => {
        const asset = await api.register({ name: '노트북', location: { roomId: 'room-a' } });
        const plan = await api.startPlan();
        const res = await api.call('auditor', 'POST', '/inventory-checks', { planId: plan.id, assetId: asset.id, isQrScanned: true });
        assert.equal(res.status, 201);
        assert.equal(res.json.data.approvalStatus, 'APPROVED');
        assert.equal(res.json.data.autoApproved, true);
        assert.equal(api.tables.Asset_InventoryTargets[0].status, 'APPROVED');
        assert.ok(api.tables.Asset_Locations[0].lastVerifiedAt);
        assert.equal(api.tables.Asset_Locations[0].roomId, 'room-a');
    }));

    it('still sends a problem to the admin and never moves the official location by itself', withApi(async (api) => {
        const asset = await api.register({ name: '노트북', location: { roomId: 'room-a' } });
        const plan = await api.startPlan();
        const res = await api.call('auditor', 'POST', '/inventory-checks', {
            planId: plan.id, assetId: asset.id, isLocationMatched: false, resultStatus: 'LOCATION_MISMATCH', actualRoomId: 'room-b',
        });
        assert.equal(res.json.data.approvalStatus, 'PENDING');
        assert.equal(api.tables.Asset_InventoryTargets[0].status, 'SUBMITTED');
        assert.equal(api.tables.Asset_Locations[0].roomId, 'room-a');
        assert.equal(api.tables.Asset_Locations[0].lastVerifiedAt, null);
    }));
});

describe('letting every member of staff take part in a survey', () => {
    it('is off until an admin turns it on, and then staff can confirm assets', withApi(async (api) => {
        const asset = await api.register({ name: '노트북' });
        const plan = await api.startPlan();
        const confirm = () => api.call('staff', 'POST', '/inventory-checks', { planId: plan.id, assetId: asset.id }).then(r => r.status);
        assert.deepEqual((await api.call('staff', 'GET', '/inventory-settings')).json.data, { allStaffCanSubmit: false, canSubmit: false });
        assert.equal(await confirm(), 403);
        assert.equal((await api.call('lead', 'PUT', '/inventory-settings', { allStaffCanSubmit: true })).status, 403);
        assert.equal((await api.call('admin', 'PUT', '/inventory-settings', { allStaffCanSubmit: 'yes' })).status, 400);
        assert.equal((await api.call('admin', 'PUT', '/inventory-settings', { allStaffCanSubmit: true })).status, 200);
        assert.deepEqual((await api.call('staff', 'GET', '/inventory-settings')).json.data, { allStaffCanSubmit: true, canSubmit: true });
        assert.equal(await confirm(), 201);
        await api.call('admin', 'PUT', '/inventory-settings', { allStaffCanSubmit: false });
        assert.equal((await api.call('staff', 'GET', '/inventory-settings')).json.data.canSubmit, false);
    }));
});

describe('closing a survey with assets nobody found', () => {
    it('records every unchecked asset as not found for the admin to review, so the survey can be completed', withApi(async (api) => {
        const found = await api.register({ name: '노트북' });
        await api.register({ name: '의자' });
        await api.register({ name: '빔프로젝터' });
        const plan = await api.startPlan();
        await api.call('auditor', 'POST', '/inventory-checks', { planId: plan.id, assetId: found.id });
        assert.equal((await api.call('admin', 'POST', `/inventory-plans/${plan.id}/complete`, {})).status, 409);

        const marked = await api.call('admin', 'POST', `/inventory-plans/${plan.id}/mark-unfound`, {});
        assert.equal(marked.status, 200);
        assert.equal(marked.json.markedCount, 2);
        const unfound = api.tables.Asset_InventoryChecks.filter(c => c.resultStatus === 'LOST_SUSPECTED');
        assert.equal(unfound.length, 2);
        assert.ok(unfound.every(c => c.approvalStatus === 'PENDING' && c.isQrScanned === false));
        assert.ok(api.tables.Asset_InventoryTargets.every(t => t.status !== 'UNCHECKED'));
        assert.equal((await api.call('admin', 'POST', `/inventory-plans/${plan.id}/complete`, {})).status, 200);
    }));

    it('is for admins only and only while the survey is in progress', withApi(async (api) => {
        await api.register({ name: '노트북' });
        const plan = await api.startPlan();
        assert.equal((await api.call('lead', 'POST', `/inventory-plans/${plan.id}/mark-unfound`, {})).status, 403);
        await api.call('admin', 'POST', `/inventory-plans/${plan.id}/cancel`, {});
        assert.equal((await api.call('admin', 'POST', `/inventory-plans/${plan.id}/mark-unfound`, {})).status, 409);
    }));
});

describe('adding a room by name', () => {
    it('builds the site, building and floor it needs the first time, then reuses them', withApi(async (api) => {
        api.tables.Asset_Spaces = [];
        const first = await api.call('admin', 'POST', '/rooms', { name: '2층 프로그램실' });
        assert.equal(first.status, 201);
        assert.equal(first.json.data.kind, 'room');
        const second = (await api.call('admin', 'POST', '/rooms', { name: '상담실 1' })).json.data;
        assert.equal(second.parentId, first.json.data.parentId);
        assert.notEqual(second.code, first.json.data.code);
        assert.deepEqual(api.tables.Asset_Spaces.map(s => s.kind).sort(), ['building', 'floor', 'room', 'room', 'site']);
        const listed = (await api.call('staff', 'GET', '/spaces?kind=room')).json.data;
        assert.deepEqual(listed.map(r => r.name).sort(), ['2층 프로그램실', '상담실 1']);
    }));

    it('puts the room on the floor that already exists', withApi(async (api) => {
        const room = (await api.call('admin', 'POST', '/rooms', { name: '창고' })).json.data;
        assert.equal(room.parentId, 'floor-1');
        assert.equal(api.tables.Asset_Spaces.filter(s => s.kind === 'site').length, 0);
    }));

    it('refuses an empty or repeated name, and anyone but an admin', withApi(async (api) => {
        assert.equal((await api.call('admin', 'POST', '/rooms', { name: ' ' })).status, 400);
        assert.equal((await api.call('admin', 'POST', '/rooms', { name: '상담실' })).status, 409);
        assert.equal((await api.call('lead', 'POST', '/rooms', { name: '창고' })).status, 403);
    }));
});

describe('room layout', () => {
    const desk = { id: 'o-desk', kind: 'desk', label: '김직원 책상', x: 1, y: 1, width: 2, depth: 1, rotation: 0 };
    const cabinet = { id: 'o-cab', kind: 'cabinet', label: '서류 캐비닛', x: 5, y: 0, width: 1, depth: 2, rotation: 0 };
    const save = (api, objects, grid = { gridWidth: 10, gridDepth: 8 }) => api.call('admin', 'PUT', '/rooms/room-a/layout', { ...grid, objects });
    const layout = async (api, as = 'staff') => (await api.call(as, 'GET', '/rooms/room-a/layout')).json.data;

    it('starts as an empty room of the default size', withApi(async (api) => {
        const data = await layout(api);
        assert.equal(data.room.name, '1층 사무실');
        assert.deepEqual([data.gridWidth, data.gridDepth, data.objects.length], [12, 10, 0]);
    }));

    it('saves furniture in one step and gives each piece a place assets can be put in', withApi(async (api) => {
        const saved = await save(api, [desk, cabinet]);
        assert.equal(saved.status, 200);
        const data = await layout(api);
        assert.deepEqual([data.gridWidth, data.gridDepth], [10, 8]);
        assert.deepEqual(data.objects.map(o => [o.id, o.kind, o.label, o.x, o.y, o.width, o.depth, o.rotation]), [
            ['o-desk', 'desk', '김직원 책상', 1, 1, 2, 1, 0],
            ['o-cab', 'cabinet', '서류 캐비닛', 5, 0, 1, 2, 0],
        ]);
        const furniture = api.tables.Asset_Spaces.filter(s => s.kind === 'furniture' && s.isActive);
        assert.deepEqual(furniture.map(f => [f.name, f.furnitureType, f.parentId]), [['김직원 책상', 'desk', 'room-a'], ['서류 캐비닛', 'cabinet', 'room-a']]);
        assert.deepEqual(data.objects.map(o => o.furnitureId), furniture.map(f => f.id));

        const asset = await api.register({ name: '노트북', location: { roomId: 'room-a', furnitureId: furniture[0].id } });
        assert.deepEqual((await layout(api)).assets.map(a => [a.id, a.furnitureId]), [[asset.id, furniture[0].id]]);
    }));

    it('keeps a piece and what is on it when the piece is moved or renamed', withApi(async (api) => {
        await save(api, [desk]);
        const before = (await layout(api)).objects[0];
        await api.register({ name: '노트북', location: { roomId: 'room-a', furnitureId: before.furnitureId } });
        await save(api, [{ ...before, x: 4, y: 3, rotation: 90, label: '박직원 책상' }]);
        const after = await layout(api);
        assert.deepEqual([after.objects[0].furnitureId, after.objects[0].x, after.objects[0].rotation, after.objects[0].label], [before.furnitureId, 4, 90, '박직원 책상']);
        assert.equal(after.assets[0].furnitureId, before.furnitureId);
        assert.equal(api.tables.Asset_Spaces.filter(s => s.kind === 'furniture' && s.isActive).length, 1);
    }));

    it('leaves the assets in the room when their furniture is removed', withApi(async (api) => {
        await save(api, [desk, cabinet]);
        const [first] = (await layout(api)).objects;
        await api.register({ name: '노트북', location: { roomId: 'room-a', furnitureId: first.furnitureId } });
        await save(api, (await layout(api)).objects.slice(1));
        const after = await layout(api);
        assert.deepEqual(after.objects.map(o => o.label), ['서류 캐비닛']);
        assert.deepEqual(after.assets.map(a => a.furnitureId), [null]);
        assert.equal(api.tables.Asset_Locations[0].roomId, 'room-a');
    }));

    it('refuses overlapping or out-of-room furniture and keeps the last saved layout', withApi(async (api) => {
        await save(api, [desk]);
        const overlapping = await save(api, [desk, { ...cabinet, x: 2, y: 1 }]);
        assert.equal(overlapping.status, 400);
        assert.equal(overlapping.json.code, 'LAYOUT_INVALID');
        assert.equal((await save(api, [{ ...desk, x: 9 }])).status, 400);
        assert.equal((await save(api, [desk], { gridWidth: 2, gridDepth: 2 })).status, 400);
        const data = await layout(api);
        assert.deepEqual(data.objects.map(o => o.label), ['김직원 책상']);
        assert.equal(api.tables.Asset_Spaces.filter(s => s.kind === 'furniture').length, 1);
    }));

    it('is saved by admins only', withApi(async (api) => {
        assert.equal((await api.call('lead', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [desk] })).status, 403);
        assert.equal((await api.call('admin', 'PUT', '/rooms/nope/layout', { gridWidth: 10, gridDepth: 8, objects: [] })).status, 404);
    }));
});

describe('importing the institution ledger', () => {
    const upload = async (api, rows, importMode = 'INSERT_ONLY') => (await api.call('admin', 'POST', '/imports', { rows, importMode, filename: '비품대장.xlsx' })).json.data;
    const preview = async (api, job) => (await api.call('admin', 'GET', `/imports/${job.id}`)).json.data.rows;
    const commit = (api, job) => api.call('admin', 'POST', `/imports/${job.id}/commit`, {});
    const byName = (api, name) => api.tables.Asset_Assets.filter(a => a.name === name && a.isActive);

    it('accepts rows that only have a name, and numbers them when they are registered', withApi(async (api) => {
        const job = await upload(api, [{ name: '회의용 의자' }, { name: '회의용 의자' }]);
        assert.deepEqual([job.totalRows, job.validRows, job.errorRows], [2, 2, 0]);
        const done = await commit(api, job);
        assert.equal(done.status, 200);
        assert.equal(done.json.data.insertedCount, 2);
        const numbers = byName(api, '회의용 의자').map(a => a.assetNumber);
        assert.match(numbers[0], /^비품-\d{4}-001$/);
        assert.match(numbers[1], /^비품-\d{4}-002$/);
        assert.equal(api.tables.Asset_QrCodes.filter(q => q.status === 'ACTIVE').length, 2);
    }));

    it('finds the category and the room by the names written in the file', withApi(async (api) => {
        const job = await upload(api, [{ name: '노트북', categoryName: '컴퓨터', roomName: '상담실', acquisitionDate: '2025.03.02', acquisitionCost: '1,250,000원', notes: '교육용' }]);
        await commit(api, job);
        const [asset] = byName(api, '노트북');
        assert.equal(asset.assetNumber, 'PC-2025-001');
        assert.equal(asset.categoryId, 'cat-pc');
        assert.deepEqual([asset.acquisitionDate, asset.acquisitionCost, asset.notes], ['2025-03-02', 1250000, '교육용']);
        assert.equal(api.tables.Asset_Locations.find(l => l.assetId === asset.id).roomId, 'room-b');
    }));

    it('adds a category or a room the system does not have yet', withApi(async (api) => {
        const job = await upload(api, [
            { name: '빔프로젝터', categoryName: '영상기기', roomName: '2층 프로그램실' },
            { name: '스크린', categoryName: '영상기기', roomName: '2층 프로그램실' },
        ]);
        await commit(api, job);
        const categories = api.tables.Asset_Categories.filter(c => c.name === '영상기기');
        const rooms = api.tables.Asset_Spaces.filter(s => s.kind === 'room' && s.name === '2층 프로그램실');
        assert.deepEqual([categories.length, rooms.length], [1, 1]);
        const [projector, screen] = [byName(api, '빔프로젝터')[0], byName(api, '스크린')[0]];
        assert.deepEqual([projector.categoryId, screen.categoryId], [categories[0].id, categories[0].id]);
        assert.match(projector.assetNumber, /^영상기기-\d{4}-001$/);
        assert.deepEqual(api.tables.Asset_Locations.map(l => l.roomId), [rooms[0].id, rooms[0].id]);
    }));

    it('keeps the numbers the institution already uses and reads the state in Korean', withApi(async (api) => {
        const job = await upload(api, [{ assetNumber: '이천-0042', name: '프린터', operationalStatus: '보관중' }]);
        await commit(api, job);
        const [asset] = byName(api, '프린터');
        assert.deepEqual([asset.assetNumber, asset.operationalStatus], ['이천-0042', 'IN_STORAGE']);
    }));

    it('takes the people in charge from the ledger, and keeps them when a later ledger leaves them out', withApi(async (api) => {
        await commit(api, await upload(api, [{ assetNumber: '사-25-0002', name: '모니터', custodianName: '홍길동', deputyCustodianName: '김테스트' }]));
        const [asset] = byName(api, '모니터');
        assert.deepEqual([asset.custodianName, asset.deputyCustodianName], ['홍길동', '김테스트']);
        await commit(api, await upload(api, [{ assetNumber: '사-25-0002', name: '모니터', custodianName: '이과장' }], 'UPSERT'));
        const [updated] = byName(api, '모니터');
        assert.deepEqual([updated.custodianName, updated.deputyCustodianName], ['이과장', '김테스트']);
    }));

    it('skips rows it cannot register and says why', withApi(async (api) => {
        await api.register({ name: '기존 프린터', assetNumber: '이천-0042' });
        const job = await upload(api, [
            { assetNumber: '이천-0042', name: '프린터' },
            { name: '' , roomName: '상담실' },
            { name: '냉장고', operationalStatus: '모름' },
            { name: '전자레인지', acquisitionDate: '작년 봄', acquisitionCost: '무상' },
        ]);
        assert.deepEqual([job.validRows, job.errorRows], [1, 3]);
        const rows = await preview(api, job);
        assert.deepEqual(rows.map(r => r.validationStatus), ['ERROR', 'ERROR', 'ERROR', 'WARNING']);
        assert.match(rows[3].errorMessages.join(' '), /취득일/);
        assert.match(rows[3].errorMessages.join(' '), /취득가/);
        await commit(api, job);
        const [oven] = byName(api, '전자레인지');
        assert.deepEqual([oven.acquisitionDate, oven.acquisitionCost], [null, null]);
        assert.equal(byName(api, '냉장고').length, 0);
    }));

    it('removes the category and room an upload added when it is undone, unless something else uses them by then', withApi(async (api) => {
        const job = await upload(api, [{ name: '빔프로젝터', categoryName: '영상기기', roomName: '2층 프로그램실' }, { name: '스크린', categoryName: '음향기기', roomName: '강당' }]);
        await commit(api, job);
        const roomOf = name => api.tables.Asset_Spaces.find(s => s.kind === 'room' && s.name === name);
        const categoryOf = name => api.tables.Asset_Categories.find(c => c.name === name);
        await api.register({ name: '마이크', categoryId: categoryOf('음향기기').id, location: { roomId: roomOf('강당').id } });
        const undone = await api.call('admin', 'POST', `/imports/${job.id}/rollback`, {});
        assert.deepEqual([undone.json.data.removedCategoryCount, undone.json.data.removedRoomCount], [1, 1]);
        assert.deepEqual([categoryOf('영상기기').isActive, roomOf('2층 프로그램실').isActive], [false, false]);
        assert.deepEqual([categoryOf('음향기기').isActive, roomOf('강당').isActive], [true, true]);
        assert.deepEqual([categoryOf('컴퓨터').isActive, roomOf('상담실').isActive], [true, true]);
    }));

    it('takes everything back when the upload is undone', withApi(async (api) => {
        const job = await upload(api, [{ name: '노트북', roomName: '상담실' }]);
        await commit(api, job);
        assert.equal((await api.call('admin', 'POST', `/imports/${job.id}/rollback`, {})).status, 200);
        assert.equal(byName(api, '노트북').length, 0);
        assert.equal(api.tables.Asset_QrCodes.filter(q => q.status === 'ACTIVE').length, 0);
    }));
});

describe('changing and removing a category', () => {
    it('renames a category for every asset that uses it', withApi(async (api) => {
        const asset = await api.register({ name: '노트북', categoryId: 'cat-pc' });
        const res = await api.call('admin', 'PATCH', '/categories/cat-pc', { name: '전산기기', code: 'IT' });
        assert.equal(res.status, 200);
        assert.deepEqual([res.json.data.name, res.json.data.code], ['전산기기', 'IT']);
        assert.equal((await api.call('staff', 'GET', `/assets/${asset.id}`)).json.data.categoryName, '전산기기');
        assert.equal((await api.register({ name: '모니터', categoryId: 'cat-pc', acquisitionDate: '2026-02-01' })).assetNumber, 'IT-2026-001');
    }));

    it('refuses an empty name, a code another category uses, and anyone but an admin', withApi(async (api) => {
        await api.call('admin', 'POST', '/categories', { name: '가구', code: 'FN' });
        assert.equal((await api.call('admin', 'PATCH', '/categories/cat-pc', { name: ' ' })).status, 400);
        assert.equal((await api.call('admin', 'PATCH', '/categories/cat-pc', { code: 'fn' })).status, 409);
        assert.equal((await api.call('admin', 'PATCH', '/categories/cat-pc', { code: 'pc', name: '컴퓨터류' })).status, 200);
        assert.equal((await api.call('lead', 'PATCH', '/categories/cat-pc', { name: '전산' })).status, 403);
        assert.equal((await api.call('admin', 'PATCH', '/categories/nope', { name: '전산' })).status, 404);
    }));

    it('removes a category and leaves its assets without one', withApi(async (api) => {
        const asset = await api.register({ name: '노트북', categoryId: 'cat-pc' });
        const other = await api.register({ name: '의자' });
        const res = await api.call('admin', 'DELETE', '/categories/cat-pc');
        assert.equal(res.status, 200);
        assert.equal(res.json.clearedCount, 1);
        assert.deepEqual((await api.call('staff', 'GET', '/categories')).json.data, []);
        assert.equal((await api.call('staff', 'GET', `/assets/${asset.id}`)).json.data.categoryName, null);
        assert.equal(api.tables.Asset_Assets.find(a => a.id === other.id).categoryId, null);
        assert.equal((await api.call('lead', 'DELETE', '/categories/cat-pc')).status, 403);
        assert.equal((await api.call('admin', 'DELETE', '/categories/cat-pc')).status, 404);
    }));
});

describe('stacking furniture in a room', () => {
    const desk = { id: 'o-desk', kind: 'desk-dual', label: '김직원 책상', x: 1, y: 1, width: 2, depth: 1, rotation: 0 };
    const drawer = { id: 'o-drawer', kind: 'drawer-mobile', label: '이동 서랍', x: 1, y: 1, width: 1, depth: 1, rotation: 0, level: 'under' };
    const printer = { id: 'o-printer', kind: 'printer', label: '프린터', x: 2, y: 1, width: 1, depth: 1, rotation: 0, level: 'top' };
    const save = (api, objects) => api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects });
    const layout = async (api) => (await api.call('staff', 'GET', '/rooms/room-a/layout')).json.data;

    it('lets a piece go under or on top of another piece and remembers where it was put', withApi(async (api) => {
        assert.equal((await save(api, [desk, drawer, printer])).status, 200);
        assert.deepEqual((await layout(api)).objects.map(o => [o.label, o.level]), [['김직원 책상', 'floor'], ['이동 서랍', 'under'], ['프린터', 'top']]);
    }));

    it('still refuses two pieces in the same spot on the same level', withApi(async (api) => {
        assert.equal((await save(api, [desk, { ...drawer, level: 'floor' }])).status, 400);
        assert.equal((await save(api, [desk, printer, { ...printer, id: 'o-printer-2' }])).status, 400);
        assert.equal((await save(api, [desk, { ...printer, level: 'somewhere' }])).status, 400);
    }));
});

describe('characters and seats', () => {
    const avatar = { hairStyle: 'ponytail', topColor: 'mint', hat: 'cap' };
    const desk = { id: 'o-desk', kind: 'desk-dual', label: '1번 자리', x: 1, y: 1, width: 2, depth: 1, rotation: 0, userId: 'staff' };
    const other = { id: 'o-desk-2', kind: 'desk-dual', label: '2번 자리', x: 4, y: 1, width: 2, depth: 1, rotation: 0 };
    const save = (api, room, objects) => api.call('admin', 'PUT', `/rooms/${room}/layout`, { gridWidth: 10, gridDepth: 8, objects });
    const layout = async (api, room = 'room-a') => (await api.call('staff', 'GET', `/rooms/${room}/layout`)).json.data;
    const withUsers = (run) => withApi(async (api) => {
        api.tables.Users = Object.values(USERS).map(user => ({ ...user, status: 'active' })).concat([{ id: 'gone', name: '퇴사자', role: 'user', status: 'suspended' }]);
        await run(api);
    });

    it('lets each person save their own character and read it back', withUsers(async (api) => {
        assert.equal((await api.call('staff', 'GET', '/avatars/me')).json.data, null);
        assert.equal((await api.call('staff', 'PUT', '/avatars/me', { avatar })).status, 200);
        assert.deepEqual((await api.call('staff', 'GET', '/avatars/me')).json.data, avatar);
        assert.equal((await api.call('lead', 'GET', '/avatars/me')).json.data, null);
    }));

    it('refuses a character that is not a small set of plain choices', withUsers(async (api) => {
        assert.equal((await api.call('staff', 'PUT', '/avatars/me', { avatar: 'cat' })).status, 400);
        assert.equal((await api.call('staff', 'PUT', '/avatars/me', { avatar: { hairStyle: '<script>' } })).status, 400);
        assert.equal((await api.call('staff', 'PUT', '/avatars/me', { avatar: { hairStyle: ['a'] } })).status, 400);
        assert.equal((await api.call('staff', 'PUT', '/avatars/me', { avatar: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`part${String.fromCharCode(97 + (i % 26))}${i > 25 ? 'x' : ''}`, 'a'])) })).status, 400);
    }));

    it('shows the owner of a seat, with name and character, to everyone who opens the room', withUsers(async (api) => {
        await api.call('staff', 'PUT', '/avatars/me', { avatar });
        assert.equal((await save(api, 'room-a', [desk, other])).status, 200);
        const data = await layout(api);
        assert.deepEqual(data.objects.map(o => [o.label, o.userId]), [['1번 자리', 'staff'], ['2번 자리', null]]);
        assert.deepEqual(data.people, [{ userId: 'staff', name: '김직원', avatar }]);
    }));

    it('gives a person one seat only: assigning a new seat frees the old one, in any room', withUsers(async (api) => {
        await save(api, 'room-a', [desk, other]);
        await save(api, 'room-b', [{ ...desk, id: 'o-b', label: '상담실 자리' }]);
        assert.deepEqual((await layout(api, 'room-a')).objects.map(o => o.userId), [null, null]);
        assert.deepEqual((await layout(api, 'room-b')).objects.map(o => o.userId), ['staff']);
        assert.equal((await save(api, 'room-a', [desk, { ...other, userId: 'staff' }])).status, 400);
    }));

    it('accepts only active staff as seat owners', withUsers(async (api) => {
        assert.equal((await save(api, 'room-a', [{ ...desk, userId: 'gone' }])).status, 400);
        assert.equal((await save(api, 'room-a', [{ ...desk, userId: 'nobody' }])).status, 400);
        assert.equal((await save(api, 'room-a', [{ ...desk, userId: null }])).status, 200);
    }));
});

describe('places: where things are, and checking a whole cabinet at once', () => {
    const cabinet = { id: 'o-cab', kind: 'cabinet', label: '서류 캐비닛', x: 5, y: 0, width: 1, depth: 1, rotation: 0 };
    const desk = { id: 'o-desk', kind: 'desk-dual', label: '1번 자리', x: 1, y: 1, width: 2, depth: 1, rotation: 0 };
    const emptyShelf = { id: 'o-shelf', kind: 'bookshelf', label: '빈 책장', x: 7, y: 3, width: 2, depth: 1, rotation: 0 };
    const furnish = async (api) => {
        await api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [cabinet, desk, emptyShelf] });
        const objects = (await api.call('staff', 'GET', '/rooms/room-a/layout')).json.data.objects;
        const idOf = label => objects.find(o => o.label === label).furnitureId;
        const put = (name, furnitureId, shelfSlot) => api.register({ name, location: { roomId: 'room-a', furnitureId, shelfSlot } });
        return {
            cabinetId: idOf('서류 캐비닛'), deskId: idOf('1번 자리'),
            laptop: await put('노트북', idOf('서류 캐비닛'), '2번째 칸'),
            camera: await put('카메라', idOf('서류 캐비닛')),
            beam: await put('빔프로젝터', idOf('서류 캐비닛')),
            monitor: await put('모니터', idOf('1번 자리')),
            chair: await api.register({ name: '의자', location: { roomId: 'room-a' } }),
            elsewhere: await api.register({ name: '소파', location: { roomId: 'room-b' } }),
        };
    };
    const issueAssetQr = async (api, asset) => (await api.call('admin', 'POST', `/assets/${asset.id}/qr-codes`, {})).json.data.publicToken;
    const placeTokens = async (api) => { await api.call('admin', 'POST', '/place-qr/issue-missing', {}); return (await api.call('staff', 'GET', '/place-qr')).json.data; };

    it('tells which piece of furniture and which shelf an asset is on when its QR is scanned', withApi(async (api) => {
        const things = await furnish(api);
        const scan = (await api.call('auditor', 'GET', `/qr/${await issueAssetQr(api, things.laptop)}`)).json.data;
        assert.equal(scan.kind, 'asset');
        assert.deepEqual(scan.place, { roomId: 'room-a', roomName: '1층 사무실', furnitureId: things.cabinetId, furnitureName: '서류 캐비닛', shelfSlot: '2번째 칸' });
        const loose = (await api.call('auditor', 'GET', `/qr/${await issueAssetQr(api, things.chair)}`)).json.data;
        assert.deepEqual(loose.place, { roomId: 'room-a', roomName: '1층 사무실', furnitureId: null, furnitureName: null, shelfSlot: null });
    }));

    it('lists what is still to be found in the same room during a survey', withApi(async (api) => {
        const things = await furnish(api);
        const plan = await api.startPlan();
        await api.call('auditor', 'POST', '/inventory-checks', { planId: plan.id, assetId: things.camera.id });
        const scan = (await api.call('auditor', 'GET', `/qr/${await issueAssetQr(api, things.laptop)}`)).json.data;
        assert.deepEqual(scan.surveys[0].nearby.map(item => [item.name, item.furnitureName]).sort(), [['모니터', '1번 자리'], ['빔프로젝터', '서류 캐비닛'], ['의자', null]]);
    }));

    it('includes the shelf of each asset in the room layout', withApi(async (api) => {
        const things = await furnish(api);
        const assets = (await api.call('staff', 'GET', '/rooms/room-a/layout')).json.data.assets;
        assert.equal(assets.find(a => a.id === things.laptop.id).shelfSlot, '2번째 칸');
        assert.equal(assets.find(a => a.id === things.camera.id).shelfSlot, null);
    }));

    it('gives a QR code to every piece of furniture that holds assets, once', withApi(async (api) => {
        const things = await furnish(api);
        const first = await api.call('admin', 'POST', '/place-qr/issue-missing', {});
        assert.deepEqual([first.status, first.json.issuedCount], [200, 2]);
        assert.equal((await api.call('admin', 'POST', '/place-qr/issue-missing', {})).json.issuedCount, 0);
        const places = (await api.call('staff', 'GET', '/place-qr')).json.data;
        assert.deepEqual(places.map(p => [p.name, p.roomName, p.assetCount, Boolean(p.publicToken)]).sort(), [['1번 자리', '1층 사무실', 1, true], ['서류 캐비닛', '1층 사무실', 3, true]]);
        assert.equal((await api.call('lead', 'POST', '/place-qr/issue-missing', {})).status, 403);
        assert.equal(things.cabinetId, places.find(p => p.name === '서류 캐비닛').furnitureId);
    }));

    it('shows everything kept in a cabinet when the cabinet QR is scanned', withApi(async (api) => {
        const things = await furnish(api);
        const token = (await placeTokens(api)).find(p => p.name === '서류 캐비닛').publicToken;
        const plan = await api.startPlan();
        await api.call('auditor', 'POST', '/inventory-checks', { planId: plan.id, assetId: things.camera.id });
        const scan = (await api.call('auditor', 'GET', `/qr/${token}`)).json.data;
        assert.equal(scan.kind, 'place');
        assert.deepEqual(scan.place, { roomId: 'room-a', roomName: '1층 사무실', furnitureId: things.cabinetId, furnitureName: '서류 캐비닛', shelfSlot: null });
        assert.deepEqual(scan.items.map(item => [item.name, item.shelfSlot]).sort(), [['노트북', '2번째 칸'], ['빔프로젝터', null], ['카메라', null]]);
        assert.deepEqual(scan.surveys.map(s => [s.planId, s.waitingAssetIds.slice().sort(), s.results]), [[plan.id, [things.laptop.id, things.beam.id].sort(), { [things.camera.id]: 'NORMAL' }]]);
        assert.equal(scan.canSubmit, true);
    }));

    it('confirms a whole cabinet in one go and reports only what is missing', withApi(async (api) => {
        const things = await furnish(api);
        const plan = await api.startPlan();
        const res = await api.call('auditor', 'POST', '/inventory-checks/place', { planId: plan.id, furnitureId: things.cabinetId, missingAssetIds: [things.beam.id] });
        assert.equal(res.status, 200);
        assert.deepEqual([res.json.confirmedCount, res.json.missingCount], [2, 1]);
        const checkOf = asset => api.tables.Asset_InventoryChecks.find(c => c.assetId === asset.id);
        assert.deepEqual([checkOf(things.laptop).resultStatus, checkOf(things.laptop).approvalStatus], ['NORMAL', 'APPROVED']);
        assert.deepEqual([checkOf(things.beam).resultStatus, checkOf(things.beam).approvalStatus], ['LOST_SUSPECTED', 'PENDING']);
        assert.equal(checkOf(things.monitor), undefined);
        assert.ok(api.tables.Asset_Locations.find(l => l.assetId === things.laptop.id).lastVerifiedAt);
        assert.equal(api.tables.Asset_Locations.find(l => l.assetId === things.beam.id).lastVerifiedAt, null);
        const rescan = (await api.call('auditor', 'GET', `/qr/${(await placeTokens(api)).find(p => p.name === '서류 캐비닛').publicToken}`)).json.data;
        assert.deepEqual(rescan.surveys[0].results, { [things.laptop.id]: 'NORMAL', [things.camera.id]: 'NORMAL', [things.beam.id]: 'LOST_SUSPECTED' });
        const again = await api.call('auditor', 'POST', '/inventory-checks/place', { planId: plan.id, furnitureId: things.cabinetId, missingAssetIds: [] });
        assert.deepEqual([again.json.confirmedCount, again.json.missingCount], [0, 0]);
    }));

    it('replaces the QR of a cabinet whose label is damaged, so the old label stops working', withApi(async (api) => {
        const things = await furnish(api);
        const before = (await placeTokens(api)).find(p => p.furnitureId === things.cabinetId).publicToken;
        const res = await api.call('admin', 'POST', `/place-qr/${things.cabinetId}/reissue`, {});
        const after = (await api.call('staff', 'GET', '/place-qr')).json.data.find(p => p.furnitureId === things.cabinetId).publicToken;
        assert.deepEqual([res.status, res.json.data.publicToken === after, after !== before], [200, true, true]);
        assert.deepEqual([(await api.call('staff', 'GET', `/qr/${before}`)).status, (await api.call('staff', 'GET', `/qr/${after}`)).json.data.kind], [410, 'place']);
        assert.equal((await api.call('lead', 'POST', `/place-qr/${things.cabinetId}/reissue`, {})).status, 403);
        assert.equal((await api.call('admin', 'POST', '/place-qr/nope/reissue', {})).status, 404);
    }));

    it('needs survey permission and a survey in progress', withApi(async (api) => {
        const things = await furnish(api);
        const plan = await api.startPlan();
        const body = { planId: plan.id, furnitureId: things.cabinetId, missingAssetIds: [] };
        assert.equal((await api.call('staff', 'POST', '/inventory-checks/place', body)).status, 403);
        assert.equal((await api.call('auditor', 'POST', '/inventory-checks/place', { ...body, furnitureId: 'nope' })).status, 404);
        await api.call('admin', 'POST', `/inventory-plans/${plan.id}/cancel`, {});
        assert.equal((await api.call('auditor', 'POST', '/inventory-checks/place', body)).status, 409);
    }));
});
