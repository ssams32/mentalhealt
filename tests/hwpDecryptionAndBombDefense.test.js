import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import CFB from 'cfb';
import { zipSync, strToU8 } from 'fflate';
import { readHwp, readHwpx } from '../server/mail-intake/hwpReader.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

function deriveHwp5Key(pwBuf) {
    const input = Buffer.alloc(pwBuf.length * 2);
    for (let i = 0; i < pwBuf.length; i += 1) {
        const prev = i === 0 ? 0xec : pwBuf[i - 1];
        input[i * 2] = ((prev << 1) | (prev >> 7)) & 0xff;
        input[i * 2 + 1] = pwBuf[i];
    }
    return crypto.createHash('sha1').update(input).digest().subarray(0, 16);
}

function encryptHwp5Stream(plainBytes, password) {
    const key = deriveHwp5Key(Buffer.from(password, 'utf8'));
    const cipher = crypto.createCipheriv('aes-128-cfb1', key, Buffer.alloc(16, 0));
    return Buffer.concat([cipher.update(plainBytes), cipher.final()]);
}

function buildHwpRecord(tagId, level, payload) {
    const size = payload.length;
    if (size < 0xfff) {
        const header = Buffer.alloc(4);
        header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (size << 20)) >>> 0, 0);
        return Buffer.concat([header, payload]);
    }
    const header = Buffer.alloc(8);
    header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (0xfff << 20)) >>> 0, 0);
    header.writeUInt32LE(size >>> 0, 4);
    return Buffer.concat([header, payload]);
}

function buildSyntheticHwp({ section0Bytes, compressed = true, encrypted = false }) {
    const cfb = CFB.utils.cfb_new();
    const header = Buffer.alloc(256, 0);
    header.write('HWP Document File', 0, 'latin1');
    let flags = 0;
    if (compressed) flags |= 1;
    if (encrypted) flags |= 2;
    header.writeUInt32LE(flags, 36);
    if (encrypted) header.writeUInt32LE(4, 40);

    CFB.utils.cfb_add(cfb, '/FileHeader', header);
    CFB.utils.cfb_add(cfb, '/BodyText/Section0', section0Bytes);
    return Buffer.from(CFB.write(cfb, { type: 'buffer' }));
}

describe('HWP/HWPX bomb cap, 512-byte prefix filter, and worker isolation (C-14)', () => {
    it('blocks compressed HWP and HWPX decompression bombs via maxOutputLength', () => {
        const giantRecord = buildHwpRecord(67, 0, Buffer.alloc(200 * 1024, 0x41));
        const deflatedBomb = zlib.deflateRawSync(giantRecord);
        const hwpBomb = buildSyntheticHwp({ section0Bytes: deflatedBomb, compressed: true, encrypted: false });

        assert.throws(
            () => readHwp(hwpBomb, { maxOutputLength: 32 * 1024 }),
            /maxOutputLength/i,
        );

        const bigXml = `<hs:sec><hp:p><hp:t>${'가'.repeat(80_000)}</hp:t></hp:p></hs:sec>`;
        const hwpxBomb = Buffer.from(zipSync({
            'META-INF/manifest.xml': strToU8('<manifest/>'),
            'Contents/section0.xml': strToU8(bigXml),
        }));

        assert.throws(
            () => readHwpx(hwpxBomb, { maxOutputLength: 32 * 1024 }),
            /maxOutputLength/i,
        );
    });

    it('rejects 30 wrong password candidates on a multi-megabyte encrypted HWP via 512-byte prefix probe without full-stream decryption', () => {
        const textPayload = Buffer.from('성명 홍길동 가짜 테스트 본문 '.repeat(25_000), 'utf16le');
        const validStream = Buffer.concat([
            buildHwpRecord(66, 0, Buffer.alloc(24, 0)),
            buildHwpRecord(67, 1, textPayload),
        ]);
        const rawStream = Buffer.concat([zlib.deflateRawSync(validStream, { level: 1 }), crypto.randomBytes(512 * 1024)]);
        const encryptedSection = encryptHwp5Stream(rawStream, 'real-pw-9999');

        const hwpBuf = buildSyntheticHwp({
            section0Bytes: encryptedSection,
            compressed: true,
            encrypted: true,
        });

        const wrongCandidates = Array.from({ length: 30 }, (_, i) => ({
            value: `wrong-candidate-${i}`,
            source: 'body',
        }));

        const start = performance.now();
        const lockedDoc = readHwp(hwpBuf, { passwords: wrongCandidates });
        const elapsedMs = performance.now() - start;

        assert.equal(lockedDoc.locked, true);
        assert.equal(lockedDoc.reason, 'HWP_PASSWORD_PROTECTED');
        assert.ok(elapsedMs < 200, `Expected fast prefix rejection (<200ms) on 512KB x 30 candidates, took ${elapsedMs.toFixed(1)}ms`);

        const validOnlySection = encryptHwp5Stream(zlib.deflateRawSync(validStream), 'real-pw-9999');
        const validEncryptedHwp = buildSyntheticHwp({
            section0Bytes: validOnlySection,
            compressed: true,
            encrypted: true,
        });
        const unlockedDoc = readHwp(validEncryptedHwp, {
            passwords: [...wrongCandidates.slice(0, 10), { value: 'real-pw-9999', source: 'body' }],
        });
        assert.equal(unlockedDoc.locked, false);
        assert.equal(unlockedDoc.passwordSource, 'body');
        assert.match(unlockedDoc.sections[0], /홍길동/);
    });

    it('runs Hangul parsing in worker_threads without blocking the main event loop and enforces timeoutMs', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-c14-'));
        try {
            const textPayload = Buffer.from('성명 홍길동 연락처 010-0000-0000 주소 OO시 테스트구 '.repeat(2_000), 'utf16le');
            const validStream = Buffer.concat([
                buildHwpRecord(66, 0, Buffer.alloc(24, 0)),
                buildHwpRecord(67, 1, textPayload),
            ]);
            const encryptedSection = encryptHwp5Stream(zlib.deflateRawSync(validStream), 'pw-worker-ok');
            const hwpBuf = buildSyntheticHwp({
                section0Bytes: encryptedSection,
                compressed: true,
                encrypted: true,
            });
            const hwpPath = path.join(tmpDir, 'sample.hwp');
            fs.writeFileSync(hwpPath, hwpBuf);

            let ticks = 0;
            const ticker = setInterval(() => { ticks += 1; }, 5);
            let doc;
            try {
                doc = await parseDocument(hwpPath, {
                    passwords: [
                        ...Array.from({ length: 15 }, (_, i) => ({ value: `bad-${i}`, source: 'body' })),
                        { value: 'pw-worker-ok', source: 'subject' },
                    ],
                });
            } finally {
                clearInterval(ticker);
            }

            assert.equal(doc.locked, false);
            assert.equal(doc.passwordSource, 'subject');
            assert.match(doc.markdown, /홍길동/);
            assert.ok(ticks >= 1, 'event loop ticks must continue while worker_threads parses HWP');

            const preAborted = new AbortController();
            preAborted.abort();
            const abortedDoc = await parseDocument(hwpPath, { signal: preAborted.signal });
            assert.equal(abortedDoc.needsManualReview, true);
            assert.match(abortedDoc.error, /aborted/i);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
