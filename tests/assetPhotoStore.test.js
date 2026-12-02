import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhotoStore } from '../server/assets/photoStore.js';

const IMAGE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

describe('keeping asset photos on disk', () => {
    const directory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'asset-photos-')), 'asset-photos');
    const store = createPhotoStore(directory);

    it('has nothing for an asset without a photo, even before the folder exists', async () => {
        assert.equal(await store.read('a-1'), null);
    });

    it('keeps one photo per asset and replaces it on a new save', async () => {
        await store.save('a-1', Buffer.from('old'));
        await store.save('a-1', IMAGE);
        assert.ok((await store.read('a-1')).equals(IMAGE));
        assert.deepEqual(fs.readdirSync(directory), ['a-1.jpg']);
    });

    it('removes a photo, and removing a missing one is not an error', async () => {
        await store.remove('a-1');
        await store.remove('a-1');
        assert.equal(await store.read('a-1'), null);
    });

    it('refuses an id that could point outside its folder', async () => {
        await assert.rejects(store.save('../outside', IMAGE));
        await assert.rejects(store.read('a/b'));
        assert.equal(fs.existsSync(path.join(directory, '..', 'outside.jpg')), false);
    });
});
