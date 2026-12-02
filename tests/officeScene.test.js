import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-scene-'));
for (const name of ['officeCatalog', 'officeScene']) {
    const src = fs.readFileSync(path.join(__dirname, `../utils/${name}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
    fs.writeFileSync(path.join(tmpDir, `${name}.mjs`), outputText.replace("'./officeCatalog'", "'./officeCatalog.mjs'"));
}
const { FURNITURE_KINDS, furnitureKind, footprintOf, canPlace, firstFreeCell, drawOrder, sceneOf, shade, partsOf, elevationOf, sceneParts, facesOf, sampleLayout } = await import(pathToFileURL(path.join(tmpDir, 'officeScene.mjs')).href);

const piece = (id, x, y, width = 1, depth = 1, rotation = 0) => ({ id, kind: 'desk', label: id, x, y, width, depth, rotation });

describe('furniture catalogue', () => {
    it('offers at least a hundred kinds, each with its own id and Korean name, in named groups', () => {
        assert.ok(FURNITURE_KINDS.length >= 100, `${FURNITURE_KINDS.length} kinds`);
        assert.equal(new Set(FURNITURE_KINDS.map(k => k.kind)).size, FURNITURE_KINDS.length);
        assert.equal(new Set(FURNITURE_KINDS.map(k => k.name)).size, FURNITURE_KINDS.length);
        assert.ok(FURNITURE_KINDS.every(k => k.name && k.group && k.width >= 1 && k.depth >= 1 && k.height > 0 && /^#[0-9a-f]{6}$/i.test(k.color)));
        assert.ok(new Set(FURNITURE_KINDS.map(k => k.group)).size >= 8);
    });

    it('keeps the kinds rooms were already saved with, and falls back to a plain box for an unknown kind', () => {
        for (const id of ['desk', 'table', 'chair', 'sofa', 'cabinet', 'bookshelf', 'drawer', 'pc', 'printer', 'fridge', 'box']) assert.equal(furnitureKind(id).kind, id);
        assert.equal(furnitureKind('something-else').kind, 'box');
    });

    it('has desks with two monitors, each monitor a lit screen', () => {
        const screens = id => furnitureKind(id).shapes.filter(shape => shape.front === '#7dd3fc').length;
        assert.equal(screens('desk'), 1);
        assert.equal(screens('desk-dual'), 2);
        assert.equal(screens('desk-dual-drawer'), 2);
        assert.equal(screens('monitor-dual'), 2);
        assert.equal(screens('desk-triple'), 3);
    });

    it('puts small desktop things on top of furniture by default and floor mats underneath it', () => {
        assert.equal(furnitureKind('monitor-dual').level, 'top');
        assert.equal(furnitureKind('laptop').level, 'top');
        assert.equal(furnitureKind('rug').level, 'under');
        assert.equal(furnitureKind('desk-dual').level, 'floor');
        assert.ok(furnitureKind('drawer-mobile').height < furnitureKind('desk-dual').surface, 'a mobile drawer fits under a desk top');
        assert.ok(furnitureKind('pc-tower').height < furnitureKind('desk-dual').surface, 'a tower fits under a desk top');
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
        assert.deepEqual(firstFreeCell({ width: 2, depth: 1, level: 'top' }, [piece('a', 0, 0, 3, 1)], 4, 4), { x: 0, y: 0 });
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
                assert.ok(part.x0 >= 3 - 1e-9 && part.x1 <= 3 + kind.width + 1e-9 && part.y0 >= 2 - 1e-9 && part.y1 <= 2 + kind.depth + 1e-9, `${kind.name} stays on its cells`);
                assert.ok(part.x1 > part.x0 && part.y1 > part.y0 && part.z1 > part.z0 && part.z0 >= 0, `${kind.name} parts have volume`);
                assert.match(part.color, /^#[0-9a-f]{6}$/i);
            }
            assert.equal(Math.max(...parts.map(part => part.z1)), kind.height, `${kind.name} height`);
        }
    });

    it('draws real furniture in detail, not as a plain block', () => {
        assert.ok(at('desk-dual').length >= 12);
        assert.ok(at('chair-office').length >= 6);
        assert.ok(at('bookshelf').length >= 15);
        assert.ok(at('table-round').some(part => part.type === 'cyl'));
        assert.equal(at('box').length, 1);
    });

    it('turns the parts with the piece', () => {
        const backOf = parts => parts.reduce((tallest, part) => (part.z1 > tallest.z1 ? part : tallest));
        const [a, b] = [backOf(at('chair', 0)), backOf(at('chair', 90))];
        assert.ok(a.x1 - a.x0 > a.y1 - a.y0, 'the back rest starts wide along x');
        assert.ok(b.y1 - b.y0 > b.x1 - b.x0, 'and runs along y after a quarter turn');
        assert.ok(at('desk', 90).every(part => part.x1 <= 3 + 1 + 1e-9 && part.y1 <= 2 + 2 + 1e-9), 'a turned desk fills its turned floor space');
    });

    it('shows a lit screen only from the side the piece faces', () => {
        const litFaces = rotation => at('monitor', rotation).filter(part => part.front).map(part => part.frontFace);
        assert.deepEqual(litFaces(0), ['y']);
        assert.deepEqual(litFaces(270), ['x']);
        assert.deepEqual(litFaces(90), []);
        assert.deepEqual(litFaces(180), []);
    });

    it('lists parts back to front, lower and farther parts first', () => {
        const parts = at('desk');
        const top = parts.findIndex(part => part.x1 - part.x0 > 1.9 && part.z1 - part.z0 < 6);
        const legs = parts.map((part, index) => ({ part, index })).filter(({ part }) => part.z0 === 0);
        assert.ok(legs.length >= 4 && legs.every(({ index }) => index < top), 'legs are painted before the table top');
        assert.ok(parts.findIndex(part => part.z1 === furnitureKind('desk').height) > top, 'the monitor is painted after the table top');
    });

    it('turns a part into three lit faces, or a side and a lid for a round part', () => {
        const { project } = sceneOf(10, 8);
        const screen = at('monitor').find(part => part.front);
        const faces = facesOf(screen, project);
        assert.equal(faces.length, 3);
        assert.equal(faces[0].fill, '#7dd3fc');
        assert.ok(faces.every(face => face.points.split(' ').length === 4));
        const round = facesOf(at('trash')[0], project);
        assert.equal(round.length, 2);
        assert.ok(round[1].points.split(' ').length >= 12);
    });
});

describe('stacking pieces', () => {
    const make = (id, kind, x, y, level) => { const k = furnitureKind(kind); return { id, kind, label: id, x, y, width: k.width, depth: k.depth, rotation: 0, level }; };
    const desk = make('desk', 'desk-empty', 2, 2, 'floor');
    const drawer = make('drawer', 'drawer-mobile', 3, 2, 'under');
    const monitors = make('monitors', 'monitor-dual', 2, 2, 'top');

    it('lets a piece share floor space with a piece on another level, but not on its own level', () => {
        assert.equal(canPlace(drawer, [desk, monitors], 10, 8), true);
        assert.equal(canPlace(monitors, [desk, drawer], 10, 8), true);
        assert.equal(canPlace({ ...drawer, level: 'floor' }, [desk], 10, 8), false);
        assert.equal(canPlace(make('laptop', 'laptop', 3, 2, 'top'), [desk, monitors], 10, 8), false);
    });

    it('rests a piece put on top at the surface of the furniture under it, and on the floor when nothing is there', () => {
        assert.equal(elevationOf(monitors, [desk, drawer, monitors]), furnitureKind('desk-empty').surface);
        assert.equal(elevationOf(make('m2', 'monitor', 8, 6, 'top'), [desk]), 0);
        assert.equal(elevationOf(drawer, [desk, drawer]), 0);
        assert.equal(elevationOf(make('lamp', 'desk-lamp', 5, 5, 'top'), [make('cab', 'cabinet', 5, 5, 'floor')]), furnitureKind('cabinet').height);
    });

    it('paints a drawer under a desk between the legs and the top, and the monitors above the top', () => {
        const painted = sceneParts([monitors, drawer, desk]);
        const indexOf = test => painted.findIndex(test);
        const lastIndexOf = test => painted.length - 1 - [...painted].reverse().findIndex(test);
        const deskTop = indexOf(({ objectId, part }) => objectId === 'desk' && part.z1 === furnitureKind('desk-empty').surface);
        assert.ok(lastIndexOf(({ objectId }) => objectId === 'drawer') < deskTop, 'every drawer part comes before the desk top');
        assert.ok(indexOf(({ objectId }) => objectId === 'monitors') > deskTop, 'every monitor part comes after the desk top');
        assert.ok(painted.filter(({ objectId }) => objectId === 'monitors').every(({ part }) => part.z0 >= furnitureKind('desk-empty').surface));
    });

    it('paints separate pieces back to front', () => {
        const far = make('far', 'cabinet', 0, 0, 'floor');
        const near = make('near', 'cabinet', 4, 4, 'floor');
        const order = sceneParts([near, far]).map(({ objectId }) => objectId);
        assert.ok(order.lastIndexOf('far') < order.indexOf('near'));
    });
});

describe('sample office', () => {
    const sample = sampleLayout(12, 10);

    it('furnishes a room with dual-monitor desks, things under them and things on top', () => {
        assert.ok(sample.length >= 30);
        assert.ok(sample.some(o => o.kind === 'desk-dual'));
        assert.ok(sample.some(o => o.level === 'under') && sample.some(o => o.level === 'top'));
        assert.equal(new Set(sample.map(o => o.id)).size, sample.length);
    });

    it('places every piece where it fits', () => {
        sample.forEach(piece => assert.equal(canPlace(piece, sample, 12, 10), true, `${piece.label} at ${piece.x},${piece.y}`));
        assert.equal(sample.length, 36, 'no piece of the sample is dropped in a 12 by 10 room');
    });

    it('leaves out what does not fit a smaller room', () => {
        const small = sampleLayout(6, 5);
        assert.ok(small.length > 0 && small.length < sample.length);
        small.forEach(piece => assert.equal(canPlace(piece, small, 6, 5), true));
    });
});
