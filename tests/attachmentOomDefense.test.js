import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { decodePngToGray } from '../server/mail-intake/tesseractOcr.js';
import { readHwpx } from '../server/mail-intake/hwpReader.js';
import { previewHwpx } from '../server/mail-intake/hwpPreview.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(__dirname, 'fixtures', 'mail-intake');
const fixture = (name) => path.join(fixturesDir, name);

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc ^= buf[i];
        for (let k = 0; k < 8; k += 1) {
            crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildCraftedPng({ width, height, colorType = 6, rawPayloadBytes }) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    const idat = zlib.deflateSync(rawPayloadBytes, { level: 1 });
    return Buffer.concat([
        PNG_SIG,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function forgeZipUncompressedSizesToZero(zipBuffer) {
    const forged = Buffer.from(zipBuffer);
    let pos = 0;
    while (pos + 30 <= forged.length) {
        const sig = forged.readUInt32LE(pos);
        if (sig === 0x04034b50) {
            const compSize = forged.readUInt32LE(pos + 18);
            forged.writeUInt32LE(0, pos + 22);
            const nameLen = forged.readUInt16LE(pos + 26);
            const extraLen = forged.readUInt16LE(pos + 28);
            pos += 30 + nameLen + extraLen + compSize;
        } else if (sig === 0x02014b50 && pos + 46 <= forged.length) {
            forged.writeUInt32LE(0, pos + 24);
            const nameLen = forged.readUInt16LE(pos + 28);
            const extraLen = forged.readUInt16LE(pos + 30);
            const commentLen = forged.readUInt16LE(pos + 32);
            pos += 46 + nameLen + extraLen + commentLen;
        } else {
            break;
        }
    }
    return forged;
}

describe('#06 Malicious attachment OOM/CPU defenses and normal document regression', () => {
    it('1. blocks oversized PNG dimensions and IDAT decompression bombs before allocating raw buffers', async () => {
        const hugeDimPng = buildCraftedPng({
            width: 25_000,
            height: 25_000,
            rawPayloadBytes: Buffer.alloc(64, 0),
        });
        assert.throws(() => decodePngToGray(hugeDimPng), RangeError);

        const smallDimZlibBombPng = buildCraftedPng({
            width: 32,
            height: 32,
            rawPayloadBytes: Buffer.alloc(4 * 1024 * 1024, 0),
        });
        assert.throws(() => decodePngToGray(smallDimZlibBombPng), RangeError);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'png-bomb-'));
        try {
            const bombPath = path.join(tmpDir, 'bomb.png');
            fs.writeFileSync(bombPath, smallDimZlibBombPng);
            const parsed = await parseDocument(bombPath);
            assert.equal(parsed.needsManualReview, true);
            assert.ok(parsed.error);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('2. processes scanned PDF pages sequentially one page at a time instead of batching all page PNGs in memory', async () => {
        const liteParseMod = await import('@llamaindex/liteparse');
        const origScreenshot = liteParseMod.LiteParse.prototype.screenshot;
        const screenshotCalls = [];
        liteParseMod.LiteParse.prototype.screenshot = async function patchedScreenshot(filePath, pageNumbers) {
            screenshotCalls.push(Array.isArray(pageNumbers) ? [...pageNumbers] : pageNumbers);
            return origScreenshot.call(this, filePath, pageNumbers);
        };
        try {
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seq-scan-pdf-'));
            try {
                const { jsPDF } = await import('jspdf');
                const doc = new jsPDF();
                doc.addPage();
                const multiBlankPdf = path.join(tmpDir, 'two-sparse-pages.pdf');
                fs.writeFileSync(multiBlankPdf, Buffer.from(doc.output('arraybuffer')));

                await parseDocument(multiBlankPdf, { maxPages: 2, ocrSetting: true });
                assert.equal(screenshotCalls.length, 2);
                assert.deepEqual(screenshotCalls, [[1], [2]]);
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        } finally {
            liteParseMod.LiteParse.prototype.screenshot = origScreenshot;
        }
    });

    it('3. blocks HWPX ZIP bombs in readHwpx and previewHwpx even when ZIP header originalSize is forged to 0', () => {
        const bigXml = `<hs:sec><hp:p><hp:t>${'가'.repeat(120_000)}</hp:t></hp:p></hs:sec>`;
        const rawZip = Buffer.from(
            zipSync({
                'META-INF/manifest.xml': strToU8('<manifest/>'),
                'Contents/section0.xml': strToU8(bigXml),
            }),
        );
        const forgedHwpxBomb = forgeZipUncompressedSizesToZero(rawZip);

        assert.throws(
            () => readHwpx(forgedHwpxBomb, { maxOutputLength: 32 * 1024 }),
            /maxOutputLength/i,
        );
        assert.throws(
            () => previewHwpx(forgedHwpxBomb, { maxOutputLength: 32 * 1024 }),
            /OUTPUT_LIMIT_EXCEEDED/,
        );

        const multiSectionForged = forgeZipUncompressedSizesToZero(
            Buffer.from(
                zipSync({
                    'META-INF/manifest.xml': strToU8('<manifest/>'),
                    'Contents/section0.xml': strToU8(`<hs:sec><hp:p><hp:t>${'나'.repeat(8_000)}</hp:t></hp:p></hs:sec>`),
                    'Contents/section1.xml': strToU8(`<hs:sec><hp:p><hp:t>${'다'.repeat(8_000)}</hp:t></hp:p></hs:sec>`),
                }),
            ),
        );
        assert.throws(
            () => readHwpx(multiSectionForged, { maxOutputLength: 32 * 1024, maxTotalOutputLength: 40 * 1024 }),
            /maxOutputLength/i,
        );
    });

    it('4. enforces PBKDF2 iteration-count upper bound on encrypted HWPX manifests', () => {
        const iv = crypto.randomBytes(16).toString('base64');
        const salt = crypto.randomBytes(16).toString('base64');
        const maliciousManifest = `<?xml version="1.0" encoding="UTF-8"?>
<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">
  <odf:file-entry full-path="Contents/section0.xml" size="64">
    <odf:encryption-data checksum-type="SHA-256/1K" checksum="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=">
      <odf:algorithm algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" initialisation-vector="${iv}"/>
      <odf:key-derivation key-derivation-name="PBKDF2" key-size="32" iteration-count="50000000" salt="${salt}"/>
    </odf:encryption-data>
  </odf:file-entry>
</odf:manifest>`;
        const pbkdf2Bomb = Buffer.from(
            zipSync({
                'META-INF/manifest.xml': strToU8(maliciousManifest),
                'Contents/section0.xml': new Uint8Array(32),
            }),
        );

        const start = performance.now();
        assert.throws(
            () => readHwpx(pbkdf2Bomb, { passwords: [{ value: '1234', source: 'body' }] }),
            /PBKDF2/i,
        );
        const elapsedMs = performance.now() - start;
        assert.ok(elapsedMs < 100, `PBKDF2 cap should abort immediately (<100ms), took ${elapsedMs.toFixed(1)}ms`);
    });

    it('5 & 6. enforces Hangul worker concurrency/resourceLimits and preview cache total byte cap', async () => {
        const parserMod = await import('../server/mail-intake/documentParser.js');
        const cacheMod = await import('../server/mail-intake/previewCache.js');

        assert.ok(parserMod.MAX_CONCURRENT_HANGUL_WORKERS >= 1 && parserMod.MAX_CONCURRENT_HANGUL_WORKERS <= 4);
        assert.ok(parserMod.HANGUL_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb > 0);
        assert.ok(parserMod.HANGUL_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb <= 256);

        const results = await Promise.all(
            Array.from({ length: 6 }, () => parseDocument(fixture('referral-form.hwpx'))),
        );
        for (const doc of results) {
            assert.equal(doc.locked, false);
            assert.match(doc.markdown, /홍길동/);
        }
        assert.ok(
            parserMod.getHangulWorkerStats().peakActive <= parserMod.MAX_CONCURRENT_HANGUL_WORKERS,
            `peakActive (${parserMod.getHangulWorkerStats().peakActive}) exceeded cap (${parserMod.MAX_CONCURRENT_HANGUL_WORKERS})`,
        );

        const cache = cacheMod.createBoundedPreviewCache({ maxEntries: 64, maxTotalBytes: 2_000, maxEntryBytes: 1_200 });
        cache.set('doc1:100:1:1', { ok: true, text: 'A'.repeat(700) });
        cache.set('doc2:100:1:1', { ok: true, text: 'B'.repeat(700) });
        assert.equal(cache.size, 2);
        assert.ok(cache.totalBytes <= 2_000);

        cache.set('doc3:100:1:1', { ok: true, text: 'C'.repeat(700) });
        assert.ok(cache.totalBytes <= 2_000);
        assert.equal(cache.get('doc1:100:1:1'), undefined);
        assert.ok(cache.get('doc2:100:1:1'));
        assert.ok(cache.get('doc3:100:1:1'));

        cache.set('giant:999:1:1', { ok: true, text: 'X'.repeat(1_500) });
        assert.equal(cache.get('giant:999:1:1'), undefined);
        assert.ok(cache.totalBytes <= 2_000);
    });

    it('7. keeps reading normal HWP, HWPX, encrypted HWPX, digital PDF, and scanned PDF/PNG attachments accurately', async () => {
        const hwpDoc = await parseDocument(fixture('referral-form.hwp'));
        assert.equal(hwpDoc.locked, false);
        assert.match(hwpDoc.markdown, /홍길동/);

        const hwpxDoc = await parseDocument(fixture('referral-form.hwpx'));
        assert.equal(hwpxDoc.locked, false);
        assert.match(hwpxDoc.markdown, /홍길동/);

        const encHwpxDoc = await parseDocument(fixture('referral-form-encrypted.hwpx'), {
            passwords: [{ value: '1234', source: 'body' }],
        });
        assert.equal(encHwpxDoc.locked, false);
        assert.equal(encHwpxDoc.passwordSource, 'body');
        assert.match(encHwpxDoc.markdown, /홍길동/);

        const pdfDoc = await parseDocument(fixture('form-table.pdf'), { ocrSetting: false });
        assert.equal(pdfDoc.locked, false);
        assert.equal(pdfDoc.needsManualReview, false);

        const scanPdfDoc = await parseDocument(fixture('scan-referral-general.pdf'), { ocrSetting: true });
        assert.equal(scanPdfDoc.locked, false);
        assert.equal(scanPdfDoc.usedOcr, 'tesseract');
        assert.equal(scanPdfDoc.needsManualReview, false);

        const scanPngDoc = await parseDocument(fixture('scan-referral-general.png'), { ocrSetting: true });
        assert.equal(scanPngDoc.locked, false);
        assert.equal(scanPngDoc.usedOcr, 'tesseract');
        assert.equal(scanPngDoc.needsManualReview, false);
    });
});
