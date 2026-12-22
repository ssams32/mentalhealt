import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAssetRouter } from '../server/assets/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'random-id-test-'));

for (const name of ['randomId', 'officeCatalog', 'officeScene']) {
    const src = fs.readFileSync(path.join(rootDir, `utils/${name}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    });
    fs.writeFileSync(
        path.join(tmpDir, `${name}.mjs`),
        outputText.replace("'./officeCatalog'", "'./officeCatalog.mjs'"),
    );
}

const { randomUUID } = await import(pathToFileURL(path.join(tmpDir, 'randomId.mjs')).href);
const { FURNITURE_KINDS, firstFreeCell, sampleLayout } = await import(pathToFileURL(path.join(tmpDir, 'officeScene.mjs')).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function withMockGlobalCrypto(replacement, fn) {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
        value: replacement,
        configurable: true,
        writable: true,
    });
    const restore = () => {
        if (originalDescriptor) {
            Object.defineProperty(globalThis, 'crypto', originalDescriptor);
        } else {
            delete globalThis.crypto;
        }
    };
    try {
        const result = fn();
        if (result && typeof result.then === 'function') {
            return result.finally(restore);
        }
        restore();
        return result;
    } catch (error) {
        restore();
        throw error;
    }
}

function listBrowserFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...listBrowserFiles(fullPath));
        } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
            files.push(fullPath);
        }
    }
    return files;
}

describe('randomUUID helper across browser contexts', () => {
    it('delegates to crypto.randomUUID with crypto bound as this when available', () => {
        const expected = '12345678-1234-4123-8123-123456789abc';
        const strictCrypto = {
            marker: 'web-crypto',
            randomUUID() {
                if (this !== strictCrypto) {
                    throw new TypeError('Illegal invocation');
                }
                return expected;
            },
        };
        withMockGlobalCrypto(strictCrypto, () => {
            assert.equal(randomUUID(), expected);
        });
    });

    it('generates valid unique UUID v4 strings via crypto.getRandomValues when crypto.randomUUID is absent', () => {
        const realGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
        const insecureHttpCrypto = {
            getRandomValues(buffer) {
                return realGetRandomValues(buffer);
            },
        };
        withMockGlobalCrypto(insecureHttpCrypto, () => {
            const generated = Array.from({ length: 200 }, () => randomUUID());
            for (const id of generated) {
                assert.match(id, UUID_V4_PATTERN);
            }
            assert.equal(new Set(generated).size, generated.length);
        });
    });

    it('falls back to Math.random and still generates valid unique UUID v4 strings when crypto is absent', () => {
        withMockGlobalCrypto(undefined, () => {
            const generated = Array.from({ length: 200 }, () => randomUUID());
            for (const id of generated) {
                assert.match(id, UUID_V4_PATTERN);
            }
            assert.equal(new Set(generated).size, generated.length);
        });
    });

    it('adds furniture and saves sample office layouts without crypto.randomUUID on fake room data', async () => {
        const realCrypto = globalThis.crypto;
        const realGetRandomValues = realCrypto.getRandomValues.bind(realCrypto);
        const tables = {
            Asset_Spaces: [
                { id: 'fake-floor-1', kind: 'floor', name: '가짜 1층', code: 'FF1', parentId: 'fake-bldg-1', floorNumber: 1, isActive: true },
                { id: 'fake-room-1', kind: 'room', name: '가짜 1층 사무실', code: 'FR1', parentId: 'fake-floor-1', isActive: true },
            ],
        };
        const fakeAdmin = { id: 'fake-admin', name: '가짜관리자', role: 'admin', team: '테스트팀' };
        const app = express();
        app.use(express.json());
        app.use('/api/assets-v2', createAssetRouter({
            requireAuth: (req, _res, next) => { req.auth = fakeAdmin; next(); },
            requireAdmin: (req, _res, next) => { req.auth = fakeAdmin; next(); },
            getData: (name, fallback = []) => tables[name] ?? fallback,
            persistData: async (name, value) => { tables[name] = value; },
            photoStore: { save: async () => {}, read: async () => null, remove: async () => {} },
        }));
        const server = await new Promise((resolve) => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        });

        try {
            const { objects, added } = withMockGlobalCrypto({ getRandomValues: realGetRandomValues }, () => {
                const sample = sampleLayout(12, 10).map((piece) => ({ ...piece, id: randomUUID() }));
                const spec = FURNITURE_KINDS.find((kind) => kind.kind === 'plant') || FURNITURE_KINDS[0];
                const cell = firstFreeCell({ width: spec.width, depth: spec.depth, level: spec.level }, sample, 12, 10);
                assert.ok(cell);
                const nextPiece = {
                    id: randomUUID(),
                    kind: spec.kind,
                    label: `${spec.name} 1`,
                    x: cell.x,
                    y: cell.y,
                    width: spec.width,
                    depth: spec.depth,
                    rotation: 0,
                    level: spec.level,
                };
                return { objects: [...sample, nextPiece], added: nextPiece };
            });

            assert.match(added.id, UUID_V4_PATTERN);
            for (const item of objects) {
                assert.match(item.id, UUID_V4_PATTERN);
            }
            assert.equal(new Set(objects.map((item) => item.id)).size, objects.length);

            const base = `http://127.0.0.1:${server.address().port}/api/assets-v2`;
            const response = await fetch(`${base}/rooms/fake-room-1/layout`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ gridWidth: 12, gridDepth: 10, objects }),
            });
            const payload = await response.json();
            assert.equal(response.status, 200);
            assert.equal(payload.data.objects.length, objects.length);
        } finally {
            server.close();
        }
    });

    it('forbids direct crypto.randomUUID calls in browser code outside utils/randomId.ts', () => {
        const allowedFile = path.join(rootDir, 'utils/randomId.ts');
        const browserRoots = ['components', 'utils', 'shared', 'services'].filter((dir) => fs.existsSync(path.join(rootDir, dir)));
        const files = [
            ...browserRoots.flatMap((dir) => listBrowserFiles(path.join(rootDir, dir))),
            path.join(rootDir, 'App.tsx'),
            path.join(rootDir, 'index.tsx'),
            path.join(rootDir, 'constants.ts'),
        ].filter((file) => fs.existsSync(file) && file !== allowedFile);

        const offenders = [];
        for (const file of files) {
            const content = fs.readFileSync(file, 'utf8');
            if (/\bcrypto\s*(?:\?\.)?\s*\.\s*randomUUID\b/.test(content)) {
                offenders.push(path.relative(rootDir, file));
            }
        }
        assert.deepEqual(
            offenders,
            [],
            `Direct crypto.randomUUID breaks on plain HTTP origins; import randomUUID from utils/randomId.ts instead (${offenders.join(', ')})`,
        );
    });
});
