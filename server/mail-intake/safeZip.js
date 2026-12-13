import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const MAX_EOCD_COMMENT_BYTES = 0xffff;
const MAX_ZIP_ENTRIES = 4096;

function isZlibOutputLimitError(err) {
    return Boolean(
        err &&
            (err.code === 'ERR_BUFFER_TOO_LARGE' ||
                err instanceof RangeError ||
                /maxOutputLength|Cannot create a Buffer larger/i.test(err.message || '')),
    );
}

function locateEndOfCentralDirectory(buf) {
    if (buf.length < 22) return -1;
    const minPos = Math.max(0, buf.length - 22 - MAX_EOCD_COMMENT_BYTES);
    for (let pos = buf.length - 22; pos >= minPos; pos -= 1) {
        if (buf.readUInt32LE(pos) !== EOCD_SIGNATURE) continue;
        const commentLen = buf.readUInt16LE(pos + 20);
        if (pos + 22 + commentLen <= buf.length) {
            return pos;
        }
    }
    return -1;
}

export function unzipWithByteLimits(
    input,
    {
        filter,
        getEntryLimit,
        maxTotalBytes,
        limitErrorMessage = 'OUTPUT_LIMIT_EXCEEDED',
    } = {},
) {
    const buf = Buffer.isBuffer(input)
        ? input
        : Buffer.from(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength ?? input.length);

    const eocdPos = locateEndOfCentralDirectory(buf);
    if (eocdPos === -1) {
        throw new Error('invalid ZIP archive');
    }

    const totalEntries = buf.readUInt16LE(eocdPos + 10);
    if (totalEntries > MAX_ZIP_ENTRIES) {
        throw new RangeError(limitErrorMessage);
    }
    const cdSize = buf.readUInt32LE(eocdPos + 12);
    const cdOffset = buf.readUInt32LE(eocdPos + 16);
    if (cdOffset > eocdPos || cdOffset + cdSize > eocdPos) {
        throw new Error('corrupt ZIP central directory');
    }

    const files = Object.create(null);
    let totalUnzippedBytes = 0;
    let cdPos = cdOffset;
    const cdEnd = cdOffset + cdSize;

    while (cdPos + 46 <= cdEnd) {
        if (buf.readUInt32LE(cdPos) !== CENTRAL_DIR_SIGNATURE) {
            throw new Error('corrupt ZIP central directory entry');
        }
        const compression = buf.readUInt16LE(cdPos + 10);
        const compressedSize = buf.readUInt32LE(cdPos + 20);
        const originalSize = buf.readUInt32LE(cdPos + 24);
        const nameLen = buf.readUInt16LE(cdPos + 28);
        const extraLen = buf.readUInt16LE(cdPos + 30);
        const commentLen = buf.readUInt16LE(cdPos + 32);
        const localOffset = buf.readUInt32LE(cdPos + 42);
        const nextCdPos = cdPos + 46 + nameLen + extraLen + commentLen;
        if (nextCdPos > cdEnd) {
            throw new Error('corrupt ZIP central directory bounds');
        }
        const name = buf.toString('utf8', cdPos + 46, cdPos + 46 + nameLen);
        cdPos = nextCdPos;

        if (typeof filter === 'function' && !filter({ name, compression, size: compressedSize, originalSize })) {
            continue;
        }

        const entryLimit = typeof getEntryLimit === 'function' ? getEntryLimit(name) : maxTotalBytes;
        const remainingTotal = maxTotalBytes - totalUnzippedBytes;
        const budget = Math.min(entryLimit, remainingTotal);
        if (budget < 0) {
            throw new RangeError(limitErrorMessage);
        }

        if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_FILE_SIGNATURE) {
            throw new Error('corrupt ZIP local file header');
        }
        const lfhNameLen = buf.readUInt16LE(localOffset + 26);
        const lfhExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataStart < 0 || dataEnd > buf.length || dataStart > dataEnd) {
            throw new Error('corrupt ZIP entry payload');
        }

        let entryBytes;
        if (compression === 0) {
            if (compressedSize > budget) {
                throw new RangeError(limitErrorMessage);
            }
            entryBytes = Uint8Array.from(buf.subarray(dataStart, dataEnd));
        } else if (compression === 8) {
            let inflated;
            try {
                inflated = zlib.inflateRawSync(buf.subarray(dataStart, dataEnd), { maxOutputLength: budget });
            } catch (err) {
                if (isZlibOutputLimitError(err)) {
                    throw new RangeError(limitErrorMessage);
                }
                throw err;
            }
            entryBytes = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
        } else {
            throw new Error(`unsupported ZIP compression method: ${compression}`);
        }

        totalUnzippedBytes += entryBytes.byteLength;
        if (totalUnzippedBytes > maxTotalBytes) {
            throw new RangeError(limitErrorMessage);
        }
        files[name] = entryBytes;
    }

    return files;
}
