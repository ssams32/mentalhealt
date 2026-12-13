import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TESSDATA_DIR = fileURLToPath(new URL('./tessdata', import.meta.url));

const KOR_LANG = 'kor';
const KOR_DATA_FILE = 'kor.traineddata';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_PNG_DIMENSION = 10_000;
export const MAX_PNG_PIXELS = 25_000_000;
export const MAX_PNG_INFLATE_BYTES = 100 * 1024 * 1024;
const DARK_PIXEL_LIMIT = 185;
const MAX_RULE_THICKNESS_PX = 6;
const HORIZONTAL_RULE_WIDTH_RATIO = 0.12;
const VERTICAL_RULE_HEIGHT_RATIO = 0.04;
const CELL_GAP_HEIGHT_RATIO = 1.4;
const WORD_SPACE_HEIGHT_RATIO = 0.22;

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) {
        crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lengthBuf = Buffer.alloc(4);
    lengthBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
}

export function decodePngToGray(
    png,
    {
        maxDimension = MAX_PNG_DIMENSION,
        maxPixels = MAX_PNG_PIXELS,
        maxInflateBytes = MAX_PNG_INFLATE_BYTES,
    } = {},
) {
    if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return null;
    }
    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let sawIend = false;
    let totalIdatBytes = 0;
    const idats = [];

    while (offset + 12 <= png.length) {
        const length = png.readUInt32BE(offset);
        if (offset + 12 + length > png.length) return null;
        const type = png.toString('ascii', offset + 4, offset + 8);
        const data = png.subarray(offset + 8, offset + 8 + length);
        if (type === 'IHDR') {
            if (length < 13) return null;
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
            interlace = data[12];
            if (width <= 0 || height <= 0 || width > maxDimension || height > maxDimension || width * height > maxPixels) {
                throw new RangeError('PNG_DIMENSION_LIMIT_EXCEEDED');
            }
        } else if (type === 'IDAT') {
            totalIdatBytes += data.length;
            if (totalIdatBytes > maxInflateBytes) {
                throw new RangeError('PNG_DECOMPRESS_LIMIT_EXCEEDED');
            }
            idats.push(data);
        } else if (type === 'IEND') {
            sawIend = true;
            break;
        }
        offset += 12 + length;
    }

    const channelsByColorType = { 0: 1, 2: 3, 4: 2, 6: 4 };
    const channels = channelsByColorType[colorType];
    if (!sawIend || width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0 || !channels || idats.length === 0) {
        return null;
    }

    const stride = width * channels;
    const expectedRawBytes = height * (stride + 1);
    if (expectedRawBytes > maxInflateBytes) {
        throw new RangeError('PNG_DECOMPRESS_LIMIT_EXCEEDED');
    }
    const inflateLimit = Math.min(maxInflateBytes, expectedRawBytes + 1024);
    let raw;
    try {
        raw = zlib.inflateSync(Buffer.concat(idats), { maxOutputLength: inflateLimit });
    } catch (err) {
        if (
            err?.code === 'ERR_BUFFER_TOO_LARGE' ||
            err instanceof RangeError ||
            /maxOutputLength|Cannot create a Buffer larger/i.test(err?.message || '')
        ) {
            throw new RangeError('PNG_DECOMPRESS_LIMIT_EXCEEDED');
        }
        return null;
    }
    if (raw.length < expectedRawBytes) return null;

    const gray = new Uint8Array(width * height);
    let prev = new Uint8Array(stride);
    let cur = new Uint8Array(stride);

    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * (stride + 1);
        const filter = raw[rowOffset];
        for (let i = 0; i < stride; i += 1) {
            const byte = raw[rowOffset + 1 + i];
            const left = i >= channels ? cur[i - channels] : 0;
            const up = prev[i];
            const upLeft = i >= channels ? prev[i - channels] : 0;
            const delta = filter === 1
                ? left
                : filter === 2
                    ? up
                    : filter === 3
                        ? ((left + up) >> 1)
                        : filter === 4
                            ? paethPredictor(left, up, upLeft)
                            : 0;
            cur[i] = (byte + delta) & 0xff;
        }
        for (let x = 0; x < width; x += 1) {
            const idx = x * channels;
            gray[y * width + x] = channels >= 3
                ? ((77 * cur[idx] + 150 * cur[idx + 1] + 29 * cur[idx + 2]) >> 8)
                : cur[idx];
        }
        [prev, cur] = [cur, prev];
    }

    return { width, height, gray };
}

function stripThinTableRules({ width, height, gray }) {
    const isDark = (value) => value < DARK_PIXEL_LIMIT;
    const minHorizontalRun = Math.max(80, Math.floor(width * HORIZONTAL_RULE_WIDTH_RATIO));
    const minVerticalRun = Math.max(50, Math.floor(height * VERTICAL_RULE_HEIGHT_RATIO));
    const mask = new Uint8Array(width * height);

    for (let y = 0; y < height; y += 1) {
        let start = -1;
        for (let x = 0; x <= width; x += 1) {
            const dark = x < width && isDark(gray[y * width + x]);
            if (dark && start === -1) {
                start = x;
            } else if (!dark && start !== -1) {
                if (x - start >= minHorizontalRun) {
                    for (let k = start; k < x; k += 1) {
                        let thickness = 1;
                        for (let dy = 1; dy <= MAX_RULE_THICKNESS_PX && y - dy >= 0 && isDark(gray[(y - dy) * width + k]); dy += 1) {
                            thickness += 1;
                        }
                        for (let dy = 1; dy <= MAX_RULE_THICKNESS_PX && y + dy < height && isDark(gray[(y + dy) * width + k]); dy += 1) {
                            thickness += 1;
                        }
                        if (thickness <= MAX_RULE_THICKNESS_PX) mask[y * width + k] = 1;
                    }
                }
                start = -1;
            }
        }
    }

    for (let x = 0; x < width; x += 1) {
        let start = -1;
        for (let y = 0; y <= height; y += 1) {
            const dark = y < height && isDark(gray[y * width + x]);
            if (dark && start === -1) {
                start = y;
            } else if (!dark && start !== -1) {
                if (y - start >= minVerticalRun) {
                    for (let k = start; k < y; k += 1) {
                        let thickness = 1;
                        for (let dx = 1; dx <= MAX_RULE_THICKNESS_PX && x - dx >= 0 && isDark(gray[k * width + (x - dx)]); dx += 1) {
                            thickness += 1;
                        }
                        for (let dx = 1; dx <= MAX_RULE_THICKNESS_PX && x + dx < width && isDark(gray[k * width + (x + dx)]); dx += 1) {
                            thickness += 1;
                        }
                        if (thickness <= MAX_RULE_THICKNESS_PX) mask[k * width + x] = 1;
                    }
                }
                start = -1;
            }
        }
    }

    const cleaned = new Uint8Array(gray);
    for (let i = 0; i < cleaned.length; i += 1) {
        if (mask[i]) cleaned[i] = 255;
    }
    return { width, height, gray: cleaned };
}

function encodeGrayPng({ width, height, gray }) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 0;

    const raw = Buffer.alloc(height * (width + 1));
    for (let y = 0; y < height; y += 1) {
        const dstOffset = y * (width + 1);
        raw[dstOffset] = 0;
        Buffer.from(gray.buffer, gray.byteOffset + y * width, width).copy(raw, dstOffset + 1);
    }

    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

export function preparePngForOcr(pngBuffer) {
    const decoded = decodePngToGray(pngBuffer);
    if (!decoded) return null;
    return encodeGrayPng(stripThinTableRules(decoded));
}

export function blocksToMarkdown(data) {
    if (!Array.isArray(data?.blocks) || data.blocks.length === 0) {
        return String(data?.text ?? '').trim();
    }
    const linesOut = [];
    for (const block of data.blocks) {
        for (const paragraph of block.paragraphs || []) {
            for (const line of paragraph.lines || []) {
                const words = (line.words || [])
                    .map((word) => ({
                        text: String(word.text ?? '').replace(/^\|+|\|+$/g, '').trim(),
                        bbox: word.bbox,
                    }))
                    .filter((word) => word.text.length > 0 && word.bbox);
                if (words.length === 0) continue;

                const lineHeight = Math.max(12, (line.bbox?.y1 ?? 0) - (line.bbox?.y0 ?? 0));
                const cells = [words[0].text];
                for (let i = 1; i < words.length; i += 1) {
                    const gap = words[i].bbox.x0 - words[i - 1].bbox.x1;
                    if (gap >= lineHeight * CELL_GAP_HEIGHT_RATIO) {
                        cells.push(words[i].text);
                    } else {
                        const separator = gap >= lineHeight * WORD_SPACE_HEIGHT_RATIO ? ' ' : '';
                        cells[cells.length - 1] += `${separator}${words[i].text}`;
                    }
                }
                linesOut.push(cells.length >= 2 ? `| ${cells.join(' | ')} |` : String(line.text || cells[0]).trim());
            }
        }
    }
    return linesOut.join('\n').trim();
}

export function isLocalTessdataReady(tessdataDir = DEFAULT_TESSDATA_DIR) {
    if (typeof tessdataDir !== 'string' || tessdataDir.trim().length === 0) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(tessdataDir) || /^file:/i.test(tessdataDir)) return false;
    try {
        const stat = fs.statSync(path.join(tessdataDir, KOR_DATA_FILE));
        return stat.isFile() && stat.size > 0;
    } catch {
        return false;
    }
}

let tesseractLibPromise;
const loadTesseract = () => (tesseractLibPromise ??= import('tesseract.js'));

const workerEntries = new Map();

function entryForDir(resolvedDir) {
    let entry = workerEntries.get(resolvedDir);
    if (!entry) {
        entry = { workerPromise: null, activeCount: 0, queue: Promise.resolve() };
        workerEntries.set(resolvedDir, entry);
    }
    return entry;
}

async function acquireWorker(entry, resolvedDir) {
    if (!entry.workerPromise) {
        entry.workerPromise = (async () => {
            const mod = await loadTesseract();
            const createWorker = mod.createWorker ?? mod.default?.createWorker;
            const worker = await createWorker(KOR_LANG, 1, {
                langPath: resolvedDir,
                gzip: false,
                cacheMethod: 'none',
            });
            worker.worker?.unref?.();
            return worker;
        })().catch((err) => {
            entry.workerPromise = null;
            throw err;
        });
    }
    return entry.workerPromise;
}

async function resetWorker(entry) {
    const current = entry.workerPromise;
    entry.workerPromise = null;
    if (!current) return;
    try {
        const worker = await current;
        await worker.terminate();
    } catch {
        return;
    }
}

export async function recognizePngWithTesseract(pngBuffer, { tessdataDir = DEFAULT_TESSDATA_DIR, signal } = {}) {
    if (signal?.aborted) throw new Error('parse aborted');
    if (!isLocalTessdataReady(tessdataDir)) return null;

    const resolvedDir = path.resolve(tessdataDir);
    const preparedPng = preparePngForOcr(pngBuffer) ?? pngBuffer;
    const entry = entryForDir(resolvedDir);

    const run = async () => {
        if (signal?.aborted) throw new Error('parse aborted');
        const worker = await acquireWorker(entry, resolvedDir);
        entry.activeCount += 1;
        worker.worker?.ref?.();

        let onAbort = null;
        try {
            const recognition = worker.recognize(preparedPng, {}, { text: true, blocks: true });
            const outcome = signal
                ? await new Promise((resolve, reject) => {
                    onAbort = () => {
                        resetWorker(entry).catch(() => {});
                        reject(new Error('parse aborted'));
                    };
                    if (signal.aborted) {
                        onAbort();
                        return;
                    }
                    signal.addEventListener('abort', onAbort, { once: true });
                    recognition.then(resolve, reject);
                })
                : await recognition;
            return blocksToMarkdown(outcome.data);
        } finally {
            if (signal && onAbort) {
                signal.removeEventListener('abort', onAbort);
            }
            entry.activeCount = Math.max(0, entry.activeCount - 1);
            if (entry.activeCount === 0) {
                worker.worker?.unref?.();
            }
        }
    };

    const job = entry.queue.then(run, run);
    entry.queue = job.catch(() => {});
    return job;
}
