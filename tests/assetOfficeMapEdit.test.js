import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAssetRouter } from '../server/assets/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

function transpileWorkspaceModules(files) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-office-map-edit-'));
    fs.symlinkSync(path.join(rootDir, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
    for (const relPath of files) {
        const absIn = path.join(rootDir, relPath);
        const absOut = path.join(tmpDir, relPath.replace(/\.(tsx|ts)$/, '.mjs'));
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        const src = fs.readFileSync(absIn, 'utf8');
        const { outputText } = ts.transpileModule(src, {
            fileName: absIn,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: ts.JsxEmit.ReactJSX,
                esModuleInterop: true,
            },
        });
        const rewritten = outputText.replace(
            /(from\s+['"])(\.\.?\/[^'"]+)(['"])/g,
            (_m, p1, spec, p3) => (/\.(mjs|js|json)$/.test(spec) ? `${p1}${spec}${p3}` : `${p1}${spec}.mjs${p3}`),
        );
        fs.writeFileSync(absOut, rewritten);
    }
    const stubClientPath = path.join(tmpDir, 'services/apiClient.mjs');
    fs.mkdirSync(path.dirname(stubClientPath), { recursive: true });
    fs.writeFileSync(stubClientPath, 'export const apiClient = { getUsers: async () => [] };\n');
    return tmpDir;
}

const tmpDir = transpileWorkspaceModules([
    'utils/officeCatalog.ts',
    'utils/officeScene.ts',
    'utils/avatar.ts',
    'utils/randomId.ts',
    'utils/inventoryReport.ts',
    'components/assets/assetApi.ts',
    'components/assets/assetText.ts',
    'components/assets/officeDrawing.tsx',
    'components/assets/AssetOfficeMap.tsx',
]);

const { footprintOf, canPlace } = await import(pathToFileURL(path.join(tmpDir, 'utils/officeScene.mjs')).href);
const { default: AssetOfficeMap } = await import(pathToFileURL(path.join(tmpDir, 'components/assets/AssetOfficeMap.mjs')).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

const USERS = {
    admin: { id: 'admin', name: '가짜관리자', role: 'admin', team: '증진팀' },
    lead: { id: 'lead', name: '가짜팀장', role: 'manager', team: '증진팀' },
    staff: { id: 'staff', name: '가짜직원', role: 'user', team: '증진팀' },
};

async function serveApi() {
    const tables = {
        Asset_Spaces: [
            { id: 'floor-1', kind: 'floor', name: '1층', code: 'F1', parentId: 'building-1', floorNumber: 1, isActive: true },
            { id: 'room-a', kind: 'room', name: '1층 사무실', code: 'R1', parentId: 'floor-1', gridWidth: 12, gridDepth: 10, isActive: true },
        ],
        Asset_Categories: [],
    };
    let actor = 'admin';
    const requireAuth = (req, _res, next) => { req.auth = USERS[actor]; next(); };
    const requireAdmin = (req, res, next) => (USERS[actor].role === 'admin' ? requireAuth(req, res, next) : res.status(403).json({ error: '관리자 권한이 필요합니다.' }));
    const app = express();
    app.use(express.json());
    app.use('/api/assets-v2', createAssetRouter({
        requireAuth,
        requireAdmin,
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        photoStore: { save: async () => {}, read: async () => null, remove: async () => {} },
    }));
    const server = await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const base = `http://127.0.0.1:${server.address().port}/api/assets-v2`;
    const call = async (as, method, route, body) => {
        actor = as;
        const res = await fetch(base + route, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const json = await res.json().catch(() => null);
        return { status: res.status, json };
    };
    return { call, tables, close: () => server.close() };
}

const withApi = (fn) => async () => {
    const api = await serveApi();
    try { await fn(api); } finally { api.close(); }
};

describe('office map 3D two-column layout and edit-mode sizing', () => {
    it('places the seat inspector beside the map in both 3D and 2.5D views', () => {
        const mapSrc = fs.readFileSync(path.join(rootDir, 'components/assets/AssetOfficeMap.tsx'), 'utf8');
        assert.equal(mapSrc.includes("${view === '2d' ? 'lg:grid-cols-[minmax(0,1fr)_18rem]' : ''}"), false);
        const gridIndex = mapSrc.indexOf('grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]');
        const view3dIndex = mapSrc.indexOf('<OfficeView3D', gridIndex);
        const asideIndex = mapSrc.indexOf('aria-label="자리 정보"', gridIndex);
        assert.ok(gridIndex !== -1, 'shared 2-column grid container exists');
        assert.ok(view3dIndex > gridIndex && asideIndex > view3dIndex, 'OfficeView3D and seat inspector sit inside the same 2-column grid');
    });

    it('lowers 3D canvas maxHeight in editing mode while keeping 74vh in viewing mode', () => {
        const view3dSrc = fs.readFileSync(path.join(rootDir, 'components/assets/three/OfficeView3D.tsx'), 'utf8');
        assert.match(view3dSrc, /maxHeight:\s*props\.editing\s*\?\s*'40vh'\s*:\s*'74vh'/);
        assert.match(view3dSrc, /minHeight:\s*props\.editing\s*\?\s*'15rem'\s*:\s*'20rem'/);
    });

    it('renders the rotation angle readout and nearby alert inside the seat inspector', () => {
        const mapSrc = fs.readFileSync(path.join(rootDir, 'components/assets/AssetOfficeMap.tsx'), 'utf8');
        const asideStart = mapSrc.indexOf('<aside className="space-y-3 text-sm" aria-label="자리 정보">');
        const asideBlock = mapSrc.slice(asideStart);
        assert.ok(asideStart !== -1);
        assert.match(asideBlock, /aria-label="회전 각도">\{selected\.rotation\}°<\/span>/);
        assert.match(asideBlock, /role="alert">\{error\}<\/p>/);
    });
});

describe('furniture rotation footprint and overlap blocking', () => {
    it('turns a 2x1 desk into a 1x2 footprint at 90 and 270 degrees and saves at a room edge where unrotated 2x1 would overflow', withApi(async (api) => {
        const desk0 = { id: 'desk-edge', kind: 'desk', label: '창가 책상', x: 9, y: 0, width: 2, depth: 1, rotation: 0 };
        const desk90 = { ...desk0, rotation: 90 };
        const desk180 = { ...desk0, rotation: 180 };
        const desk270 = { ...desk0, rotation: 270 };

        assert.deepEqual(footprintOf(desk0), { width: 2, depth: 1 });
        assert.deepEqual(footprintOf(desk90), { width: 1, depth: 2 });
        assert.deepEqual(footprintOf(desk180), { width: 2, depth: 1 });
        assert.deepEqual(footprintOf(desk270), { width: 1, depth: 2 });

        assert.equal(canPlace(desk0, [desk0], 10, 8), false);
        assert.equal(canPlace(desk90, [desk0], 10, 8), true);

        const outOfBounds = await api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [desk0] });
        assert.equal(outOfBounds.status, 400);

        const rotatedSave = await api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [desk90] });
        assert.equal(rotatedSave.status, 200);
        const loaded = (await api.call('staff', 'GET', '/rooms/room-a/layout')).json.data;
        assert.equal(loaded.objects.length, 1);
        assert.deepEqual(
            [loaded.objects[0].width, loaded.objects[0].depth, loaded.objects[0].rotation],
            [2, 1, 90],
        );
        assert.deepEqual(footprintOf(loaded.objects[0]), { width: 1, depth: 2 });
    }));

    it('blocks rotation when the turned footprint overlaps another floor piece, leaving saved layout untouched and returning an error', withApi(async (api) => {
        const desk = { id: 'desk-1', kind: 'desk', label: '1번 책상', x: 1, y: 1, width: 2, depth: 1, rotation: 0 };
        const cabinet = { id: 'cab-1', kind: 'cabinet', label: '서류함', x: 1, y: 2, width: 1, depth: 1, rotation: 0 };

        assert.equal(canPlace(desk, [desk, cabinet], 10, 8), true);
        const initialSave = await api.call('admin', 'PUT', '/rooms/room-a/layout', { gridWidth: 10, gridDepth: 8, objects: [desk, cabinet] });
        assert.equal(initialSave.status, 200);

        const rotatedDesk = { ...desk, rotation: 90 };
        assert.equal(canPlace(rotatedDesk, [desk, cabinet], 10, 8), false);

        const collidingSave = await api.call('admin', 'PUT', '/rooms/room-a/layout', {
            gridWidth: 10,
            gridDepth: 8,
            objects: [rotatedDesk, cabinet],
        });
        assert.equal(collidingSave.status, 400);
        assert.equal(collidingSave.json.code, 'LAYOUT_INVALID');
        assert.ok(collidingSave.json.error);

        const reloaded = (await api.call('staff', 'GET', '/rooms/room-a/layout')).json.data;
        assert.equal(reloaded.objects.find((o) => o.id === 'desk-1').rotation, 0);
    }));
});

describe('adding a room with custom dimensions from the office map', () => {
    it('creates a room with specified gridWidth and gridDepth, lists it, and preserves the size on layout reload', withApi(async (api) => {
        const created = await api.call('admin', 'POST', '/rooms', { name: '2층 상담실', gridWidth: 8, gridDepth: 6 });
        assert.equal(created.status, 201);
        assert.equal(created.json.data.name, '2층 상담실');
        assert.deepEqual([created.json.data.gridWidth, created.json.data.gridDepth], [8, 6]);

        const listed = (await api.call('staff', 'GET', '/spaces?kind=room')).json.data;
        const found = listed.find((r) => r.id === created.json.data.id);
        assert.ok(found, 'created room appears in room list');
        assert.deepEqual([found.gridWidth, found.gridDepth], [8, 6]);

        const layout = (await api.call('staff', 'GET', `/rooms/${created.json.data.id}/layout`)).json.data;
        assert.deepEqual([layout.gridWidth, layout.gridDepth, layout.objects.length], [8, 6, 0]);

        const defaultSized = await api.call('admin', 'POST', '/rooms', { name: '비품 창고' });
        assert.equal(defaultSized.status, 201);
        const defaultLayout = (await api.call('staff', 'GET', `/rooms/${defaultSized.json.data.id}/layout`)).json.data;
        assert.deepEqual([defaultLayout.gridWidth, defaultLayout.gridDepth], [12, 10]);
    }));

    it('rejects duplicate room names with 409, out-of-range sizes with 400, and non-admins with 403', withApi(async (api) => {
        const duplicate = await api.call('admin', 'POST', '/rooms', { name: '1층 사무실', gridWidth: 10, gridDepth: 8 });
        assert.equal(duplicate.status, 409);
        assert.equal(duplicate.json.code, 'ROOM_NAME_DUPLICATE');
        assert.match(duplicate.json.error, /같은 이름/);

        assert.equal((await api.call('admin', 'POST', '/rooms', { name: '작은방', gridWidth: 3, gridDepth: 10 })).status, 400);
        assert.equal((await api.call('admin', 'POST', '/rooms', { name: '큰방', gridWidth: 12, gridDepth: 31 })).status, 400);
        assert.equal((await api.call('admin', 'POST', '/rooms', { name: '소수방', gridWidth: 8.5, gridDepth: 10 })).status, 400);

        assert.equal((await api.call('lead', 'POST', '/rooms', { name: '팀장방', gridWidth: 10, gridDepth: 8 })).status, 403);
        assert.equal((await api.call('staff', 'POST', '/rooms', { name: '직원방', gridWidth: 10, gridDepth: 8 })).status, 403);
    }));

    it('shows the "+ 방 추가" button only to admins and hides it from managers and regular users', () => {
        const adminHtml = renderToStaticMarkup(React.createElement(AssetOfficeMap, { currentUser: USERS.admin }));
        const managerHtml = renderToStaticMarkup(React.createElement(AssetOfficeMap, { currentUser: USERS.lead }));
        const staffHtml = renderToStaticMarkup(React.createElement(AssetOfficeMap, { currentUser: USERS.staff }));

        assert.equal(adminHtml.includes('+ 방 추가'), true);
        assert.equal(managerHtml.includes('+ 방 추가'), false);
        assert.equal(staffHtml.includes('+ 방 추가'), false);
    });
});
