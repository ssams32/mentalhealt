import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-'));
for (const name of ['officeCatalog', 'officeScene', 'avatar', 'office3d']) {
    const src = fs.readFileSync(path.join(__dirname, `../utils/${name}.ts`), 'utf8');
    const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
    fs.writeFileSync(path.join(tmpDir, `${name}.mjs`), outputText.replace(/from '\.\/(officeCatalog|officeScene)'/g, "from './$1.mjs'"));
}
const { AVATAR_PARTS, AVATAR_PRESETS, DEFAULT_AVATAR, normalizeAvatar, avatarFromSeed } = await import(pathToFileURL(path.join(tmpDir, 'avatar.mjs')).href);
const { HEIGHT_SCALE, seatSpot } = await import(pathToFileURL(path.join(tmpDir, 'office3d.mjs')).href);
const { furnitureKind } = await import(pathToFileURL(path.join(tmpDir, 'officeScene.mjs')).href);

describe('avatar parts', () => {
    it('offers many choices for every part, each with its own id and Korean name', () => {
        const parts = Object.keys(AVATAR_PARTS);
        assert.ok(parts.length >= 12, parts.join(','));
        for (const part of parts) {
            const options = AVATAR_PARTS[part].options;
            assert.ok(AVATAR_PARTS[part].name, part);
            assert.ok(options.length >= 3, `${part} has ${options.length} choices`);
            assert.equal(new Set(options.map(o => o.id)).size, options.length, part);
            assert.ok(options.every(o => /^[a-z0-9-]{1,24}$/.test(o.id) && o.name), part);
        }
        assert.ok(AVATAR_PARTS.hairStyle.options.length >= 10);
        assert.ok(AVATAR_PARTS.skin.options.every(o => /^#[0-9a-f]{6}$/i.test(o.color)));
    });

    it('starts from presets that are complete avatars', () => {
        assert.ok(AVATAR_PRESETS.length >= 2);
        for (const preset of AVATAR_PRESETS) assert.deepEqual(normalizeAvatar(preset.avatar), preset.avatar, preset.name);
        assert.deepEqual(normalizeAvatar(DEFAULT_AVATAR), DEFAULT_AVATAR);
    });
});

describe('normalizeAvatar', () => {
    it('keeps known choices and replaces missing or unknown ones with the default', () => {
        const avatar = normalizeAvatar({ hairStyle: 'ponytail', hat: 'crown-of-gold', skin: 42, extra: 'x' });
        assert.equal(avatar.hairStyle, 'ponytail');
        assert.equal(avatar.hat, DEFAULT_AVATAR.hat);
        assert.equal(avatar.skin, DEFAULT_AVATAR.skin);
        assert.equal('extra' in avatar, false);
        assert.deepEqual(normalizeAvatar(null), DEFAULT_AVATAR);
    });
});

describe('avatarFromSeed', () => {
    it('gives each person the same avatar every time, and different people different ones', () => {
        assert.deepEqual(avatarFromSeed('staff1'), avatarFromSeed('staff1'));
        const looks = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => JSON.stringify(avatarFromSeed(id))));
        assert.ok(looks.size >= 6, `${looks.size} different looks for 8 people`);
        assert.deepEqual(normalizeAvatar(avatarFromSeed('anyone')), avatarFromSeed('anyone'));
    });
});

describe('where a person is shown at their seat', () => {
    const make = (id, kind, x, y, rotation = 0, level = 'floor') => { const k = furnitureKind(kind); return { id, kind, label: id, x, y, width: k.width, depth: k.depth, rotation, level }; };
    const desk = make('desk', 'desk-dual', 4, 3);

    it('stands in front of the desk, facing it', () => {
        const spot = seatSpot(desk, [desk], 12, 10);
        assert.deepEqual([spot.x, spot.sitting], [5, false]);
        assert.ok(spot.y > 4 && spot.y < 5, `y ${spot.y}`);
        assert.equal(spot.facing, 180);
        assert.equal(spot.height, 0);
    });

    it('follows the way the desk is turned', () => {
        const turned = make('desk', 'desk-dual', 4, 3, 270);
        const spot = seatSpot(turned, [turned], 12, 10);
        assert.ok(spot.x > 5 && spot.x < 6, `x ${spot.x}`);
        assert.equal(spot.y, 4);
        assert.equal(spot.facing, 90);
    });

    it('sits on a chair placed in front of the desk', () => {
        const chair = make('chair', 'chair-office', 4, 4, 180);
        const spot = seatSpot(desk, [desk, chair], 12, 10);
        assert.deepEqual([spot.x, spot.y, spot.sitting], [4.5, 4.5, true]);
        assert.ok(spot.height > 0);
    });

    it('stays inside the room when the desk is against the edge', () => {
        const edge = make('desk', 'desk-dual', 4, 9);
        const spot = seatSpot(edge, [edge], 12, 10);
        assert.ok(spot.y <= 10 - 0.3);
    });

    it('converts picture heights to room units', () => {
        assert.ok(Math.abs(furnitureKind('desk-dual').surface * HEIGHT_SCALE - 0.82) < 0.05);
    });
});
