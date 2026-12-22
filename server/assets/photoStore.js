import fs from 'fs';
import path from 'path';

const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Keeps one JPEG per asset in the given folder. */
export function createPhotoStore(directory) {
    const fileOf = (assetId) => {
        if (!SAFE_ID.test(assetId)) throw new Error('사진을 둘 수 없는 비품 번호입니다.');
        return path.join(directory, `${assetId}.jpg`);
    };
    return {
        async save(assetId, image) {
            const file = fileOf(assetId);
            await fs.promises.mkdir(directory, { recursive: true });
            await fs.promises.writeFile(file, image);
        },
        async read(assetId) {
            try {
                return await fs.promises.readFile(fileOf(assetId));
            } catch (err) {
                if (err.code === 'ENOENT') return null;
                throw err;
            }
        },
        async remove(assetId) {
            await fs.promises.rm(fileOf(assetId), { force: true });
        },
    };
}
