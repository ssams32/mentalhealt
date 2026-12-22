import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/assetListView.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'asset-list-view-')), 'assetListView.mjs');
fs.writeFileSync(tmpFile, outputText);
const { assetsInView, NO_ROOM, EVERYTHING } = await import(pathToFileURL(tmpFile).href);

const asset = (assetNumber, name, extra = {}) => ({ id: assetNumber, assetNumber, name, operationalStatus: 'IN_USE', categoryId: null, location: null, createdAt: '2026-01-01T00:00:00Z', ...extra });
const assets = [
    asset('사-25-0010', '모니터', { location: { roomId: 'r1' }, categoryId: 'pc', createdAt: '2026-03-01T00:00:00Z' }),
    asset('사-25-0002', '노트북', { location: { roomId: 'r2' }, categoryId: 'pc', operationalStatus: 'REPAIRING', createdAt: '2026-02-01T00:00:00Z' }),
    asset('가-24-0001', '의자', { createdAt: '2026-04-01T00:00:00Z' }),
];
const numbers = view => assetsInView(assets, { ...EVERYTHING, ...view }).map(a => a.assetNumber);

describe('choosing which assets to list', () => {
    it('lists everything by asset number, counting the digits as numbers', () => {
        assert.deepEqual(numbers({}), ['가-24-0001', '사-25-0002', '사-25-0010']);
        assert.deepEqual(assetsInView([asset('PC-10', 'a'), asset('PC-9', 'b')], EVERYTHING).map(a => a.assetNumber), ['PC-9', 'PC-10']);
    });

    it('narrows by room, category and state, together', () => {
        assert.deepEqual(numbers({ roomId: 'r1' }), ['사-25-0010']);
        assert.deepEqual(numbers({ categoryId: 'pc' }), ['사-25-0002', '사-25-0010']);
        assert.deepEqual(numbers({ categoryId: 'pc', status: 'REPAIRING' }), ['사-25-0002']);
        assert.deepEqual(numbers({ roomId: 'r1', status: 'REPAIRING' }), []);
    });

    it('can list only the assets that have no room yet', () => {
        assert.deepEqual(numbers({ roomId: NO_ROOM }), ['가-24-0001']);
    });

    it('orders by name or by the most recently registered', () => {
        assert.deepEqual(numbers({ sort: 'name' }), ['사-25-0002', '사-25-0010', '가-24-0001']);
        assert.deepEqual(numbers({ sort: 'newest' }), ['가-24-0001', '사-25-0010', '사-25-0002']);
    });

    it('leaves the list it was given untouched', () => {
        const before = assets.map(a => a.assetNumber);
        assetsInView(assets, { ...EVERYTHING, sort: 'name' });
        assert.deepEqual(assets.map(a => a.assetNumber), before);
    });
});
