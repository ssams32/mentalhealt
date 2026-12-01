import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/officeScene.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'office-scene-')), 'officeScene.mjs');
fs.writeFileSync(tmpFile, outputText);
const { FURNITURE_KINDS, furnitureKind, footprintOf, canPlace, firstFreeCell, drawOrder, sceneOf, shade, partsOf } = await import(pathToFileURL(tmpFile).href);

const piece = (id, x, y, width = 1, depth = 1, rotation = 0) => ({ id, kind: 'desk', label: id, x, y, width, depth, rotation });

describe('furniture catalogue', () => {
    it('names every kind in Korean and falls back to a plain box for an unknown kind', () => {
        assert.ok(FURNITURE_KINDS.length >= 8);
        assert.ok(FURNITURE_KINDS.every(k => k.name && k.width >= 1 && k.depth >= 1 && k.height > 0 && /^#[0-9a-f]{6}$/i.test(k.color)));
        assert.equal(furnitureKind('desk').name, '책상');
        assert.equal(furnitureKind('something-else').kind, 'box');
    });
});

describe('placing furniture', () => {
    it('swaps width and depth when a piece is turned a quarter', () => {
        assert.deepEqual(footprintOf(piece('a', 0, 0, 3, 1, 0)), { width: 3, depth: 1 });
        assert.deepEqual(footprintOf(piece('a', 0, 0, 3, 1, 90)), { width: 1, depth: 3 });
        assert.deepEqual(footprintOf(piece('a', 0, 0, 3, 1, 180)), { width: 3, depth: 1 });
    });

    it('keeps a piece inside the room and off other pieces', () => {
        const others = [piece('b', 4, 4, 2, 2)];
        assert.equal(canPlace(piece('a', 0, 0, 2, 1), others, 10, 8), true);
        assert.equal(canPlace(piece('a', 9, 0, 2, 1), others, 10, 8), false);
        assert.equal(canPlace(piece('a', -1, 0), others, 10, 8), false);
        assert.equal(canPlace(piece('a', 5, 5), others, 10, 8), false);
        assert.equal(canPlace(piece('a', 3, 4, 1, 2), others, 10, 8), true);
        assert.equal(canPlace(piece('a', 3, 4, 2, 1, 90), others, 10, 8), true);
        assert.equal(canPlace(piece('a', 3, 4, 2, 1, 0), others, 10, 8), false);
    });

    it('does not count a piece as blocking itself', () => {
        const self = piece('b', 4, 4, 2, 2);
        assert.equal(canPlace({ ...self, x: 5 }, [self], 10, 8), true);
    });

    it('finds the first empty spot for a new piece, or none in a full room', () => {
        assert.deepEqual(firstFreeCell({ width: 2, depth: 1 }, [piece('a', 0, 0, 3, 1)], 4, 4), { x: 0, y: 1 });
        assert.deepEqual(firstFreeCell({ width: 1, depth: 1 }, [piece('a', 0, 0, 3, 1)], 4, 4), { x: 3, y: 0 });
        assert.equal(firstFreeCell({ width: 2, depth: 2 }, [piece('a', 0, 0, 4, 4)], 4, 4), null);
    });
});

describe('drawing the room', () => {
    it('paints pieces at the back before the pieces in front of them', () => {
        const back = piece('back', 0, 0);
        const beside = piece('beside', 0, 2);
        const long = piece('long', 1, 0, 1, 3);
        const front = piece('front', 3, 3);
        for (const shuffled of [[front, long, beside, back], [long, front, back, beside], [beside, back, front, long]]) {
            assert.deepEqual(drawOrder(shuffled).map(o => o.id), ['back', 'beside', 'long', 'front']);
        }
    });

    it('maps a point on the floor back to the cell it was drawn from', () => {
        const scene = sceneOf(10, 8);
        for (const [x, y] of [[0, 0], [3, 5], [9, 7]]) {
            const centre = scene.project(x + 0.5, y + 0.5);
            assert.deepEqual(scene.cellAt(centre.sx, centre.sy), { x, y });
        }
        assert.ok(scene.width > 0 && scene.height > 0);
    });

    it('darkens a colour for the side faces', () => {
        assert.equal(shade('#808080', 1), '#808080');
        assert.equal(shade('#808080', 0.5), '#404040');
    });
});

describe('furniture shapes', () => {
    const at = (kind, rotation = 0) => { const k = furnitureKind(kind); return partsOf({ id: 'p', kind, label: '', x: 3, y: 2, width: k.width, depth: k.depth, rotation }); };

    it('builds every kind from parts that stay on its own floor space and reach its height', () => {
        for (const kind of FURNITURE_KINDS) {
            const parts = at(kind.kind);
            assert.ok(parts.length >= 1, kind.name);
            for (const part of parts) {
                assert.ok(part.x0 >= 3 && part.x1 <= 3 + kind.width && part.y0 >= 2 && part.y1 <= 2 + kind.depth, `${kind.name} stays on its cells`);
                assert.ok(part.x1 > part.x0 && part.y1 > part.y0 && part.z1 > part.z0 && part.z0 >= 0, `${kind.name} parts have volume`);
                assert.match(part.color, /^#[0-9a-f]{6}$/i);
            }
            assert.equal(Math.max(...parts.map(part => part.z1)), kind.height, `${kind.name} height`);
        }
    });

    it('draws more than a plain block for real furniture', () => {
        assert.ok(at('desk').length >= 6);
        assert.ok(at('chair').length >= 3);
        assert.equal(at('box').length, 1);
    });

    it('turns the parts with the piece', () => {
        const upright = at('chair', 0);
        const turned = at('chair', 90);
        const backOf = parts => parts.reduce((tallest, part) => (part.z1 > tallest.z1 ? part : tallest));
        const [a, b] = [backOf(upright), backOf(turned)];
        assert.ok(a.x1 - a.x0 > a.y1 - a.y0, 'the back rest starts wide along x');
        assert.ok(b.y1 - b.y0 > b.x1 - b.x0, 'and runs along y after a quarter turn');
        const desk = at('desk', 90);
        assert.ok(desk.every(part => part.x1 <= 3 + 1 && part.y1 <= 2 + 2), 'a turned desk fills its turned floor space');
    });

    it('lists parts back to front, lower and farther parts first', () => {
        const parts = at('desk');
        const top = parts.findIndex(part => part.x1 - part.x0 > 1.9 && part.z1 - part.z0 < 6);
        const legs = parts.map((part, index) => ({ part, index })).filter(({ part }) => part.z0 === 0);
        assert.ok(legs.length >= 4 && legs.every(({ index }) => index < top), 'legs are painted before the table top');
        const screen = parts.findIndex(part => part.z1 === furnitureKind('desk').height);
        assert.ok(screen > top, 'the monitor is painted after the table top');
    });
});
