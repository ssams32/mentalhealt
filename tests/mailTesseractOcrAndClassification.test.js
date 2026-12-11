import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import CFB from 'cfb';
import { parseDocument } from '../server/mail-intake/documentParser.js';
import { DEFAULT_TESSDATA_DIR, isLocalTessdataReady } from '../server/mail-intake/tesseractOcr.js';
import { extractReferral } from '../server/mail-intake/referralExtractor.js';
import { hasSuicideKeyword } from '../server/mail-intake/suicideKeywords.js';
import { runMailCycle } from '../server/mail-intake/intake.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';
import { isWebsiteReferralItem, isSuicideMailCandidateItem } from '../shared/referralDomain.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mail-intake');
const fixture = (name) => path.join(fixtures, name);

function buildRawMail({ messageId, from, subject = '문서 송부', body = '첨부 문서 확인 바랍니다.', attachments = [] }) {
    const boundary = 'BOUNDARY_SCAN_OCR';
    const fromHeader = from ?? ('=?UTF-8?B?' + Buffer.from('가짜기관').toString('base64') + '?= <sender@example.test>');
    const lines = [
        `Message-ID: <${messageId}>`,
        `From: ${fromHeader}`,
        'To: center@example.test',
        'Subject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=',
        'Date: Thu, 11 Dec 2026 09:00:00 +0900',
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(body).toString('base64'),
    ];
    for (const att of attachments) {
        lines.push(
            `--${boundary}`,
            `Content-Type: ${att.contentType || 'application/pdf'}`,
            'Content-Transfer-Encoding: base64',
            `Content-Disposition: attachment; filename="${att.fileName}"`,
            '',
            att.content.toString('base64'),
        );
    }
    lines.push(`--${boundary}--`, '');
    return Buffer.from(lines.join('\r\n'));
}

function memoryData() {
    const tables = {};
    return {
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        tables,
    };
}

function fakeSource(messages, id = 'gmail') {
    return {
        id,
        async fetchNew(cursor) {
            const fromUid = cursor?.lastUid ?? 0;
            const fresh = messages.filter(m => m.uid > fromUid);
            const lastUid = Math.max(fromUid, ...messages.map(m => m.uid));
            return { messages: fresh, cursor: { uidValidity: 1, lastUid } };
        },
    };
}

function deriveHwp5Key(pwBuf) {
    const input = Buffer.alloc(pwBuf.length * 2);
    for (let i = 0; i < pwBuf.length; i += 1) {
        const prev = i === 0 ? 0xec : pwBuf[i - 1];
        input[i * 2] = ((prev << 1) | (prev >> 7)) & 0xff;
        input[i * 2 + 1] = pwBuf[i];
    }
    return crypto.createHash('sha1').update(input).digest().subarray(0, 16);
}

function buildHwpRecord(tagId, level, payload) {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (payload.length << 20)) >>> 0, 0);
    return Buffer.concat([header, payload]);
}

function buildSyntheticHwp(text, { password } = {}) {
    const validStream = Buffer.concat([
        buildHwpRecord(66, 0, Buffer.alloc(24, 0)),
        buildHwpRecord(67, 1, Buffer.from(text, 'utf16le')),
    ]);
    const deflated = zlib.deflateRawSync(validStream);
    const encrypted = Boolean(password);
    const section0Bytes = encrypted
        ? (() => {
            const key = deriveHwp5Key(Buffer.from(password, 'utf8'));
            const cipher = crypto.createCipheriv('aes-128-cfb1', key, Buffer.alloc(16, 0));
            return Buffer.concat([cipher.update(deflated), cipher.final()]);
        })()
        : deflated;
    const cfb = CFB.utils.cfb_new();
    const header = Buffer.alloc(256, 0);
    header.write('HWP Document File', 0, 'latin1');
    header.writeUInt32LE(1 | (encrypted ? 2 : 0), 36);
    if (encrypted) header.writeUInt32LE(4, 40);
    CFB.utils.cfb_add(cfb, '/FileHeader', header);
    CFB.utils.cfb_add(cfb, '/BodyText/Section0', section0Bytes);
    return Buffer.from(CFB.write(cfb, { type: 'buffer' }));
}

describe('Tesseract OCR on 3 synthetic scanned PDFs and image attachments', () => {
    it('confirms all 3 scanned PDFs have no embedded text layer when OCR is off', async () => {
        for (const name of ['scan-gongmun-suicide.pdf', 'scan-referral-general.pdf', 'scan-table-suicide.pdf']) {
            const doc = await parseDocument(fixture(name), { ocrSetting: false });
            assert.equal(doc.usedOcr, false, name);
            assert.equal(doc.needsManualReview, true, name);
            assert.doesNotMatch(doc.markdown, /[가-힣]/, `${name} must contain zero digital Korean text`);
        }
    });

    it('reads core items from all 3 scanned PDFs via local Tesseract without network egress', async () => {
        const networkAttempts = [];
        const origFetch = globalThis.fetch;
        const origHttpReq = http.request;
        const origHttpsReq = https.request;
        const origConnect = net.Socket.prototype.connect;

        globalThis.fetch = (...args) => {
            networkAttempts.push(['fetch', String(args[0])]);
            throw new Error('outbound fetch forbidden');
        };
        http.request = (...args) => {
            networkAttempts.push(['http.request', String(args[0])]);
            throw new Error('outbound http forbidden');
        };
        https.request = (...args) => {
            networkAttempts.push(['https.request', String(args[0])]);
            throw new Error('outbound https forbidden');
        };
        net.Socket.prototype.connect = function blockedConnect(...args) {
            networkAttempts.push(['net.connect', JSON.stringify(args[0])]);
            throw new Error('outbound socket forbidden');
        };

        try {
            const gongmun = await parseDocument(fixture('scan-gongmun-suicide.pdf'));
            assert.equal(gongmun.error, undefined);
            assert.equal(gongmun.usedOcr, 'tesseract');
            assert.equal(gongmun.needsManualReview, false);
            assert.match(gongmun.markdown, /8300247/);
            assert.match(gongmun.markdown, /2026\.\s*12\.\s*10/);
            assert.equal(hasSuicideKeyword(gongmun.markdown), true);
            const gongmunFields = extractReferral({
                documents: [{ source: '공문.pdf', text: gongmun.markdown }],
                receivedAt: '2026-12-10T01:00:00Z',
            });
            assert.equal(gongmunFields.fields.name, '김가짜');
            assert.equal(gongmunFields.fields.birthDate, '1988-05-14');
            assert.equal(gongmunFields.fields.phone, '010-1234-5678');
            assert.match(gongmunFields.fields.reason, /사후관리/);

            const referral = await parseDocument(fixture('scan-referral-general.pdf'));
            assert.equal(referral.error, undefined);
            assert.equal(referral.usedOcr, 'tesseract');
            assert.equal(referral.needsManualReview, false);
            assert.match(referral.markdown, /2026-4105/);
            assert.match(referral.markdown, /2026-12-10/);
            assert.equal(hasSuicideKeyword(referral.markdown), false);
            const referralFields = extractReferral({
                documents: [{ source: '의뢰서.pdf', text: referral.markdown }],
                receivedAt: '2026-12-10T01:00:00Z',
            });
            assert.equal(referralFields.fields.name, '이가짜');
            assert.equal(referralFields.fields.birthDate, '1992-08-21');
            assert.equal(referralFields.fields.phone, '010-2345-6789');
            assert.equal(referralFields.fields.agency, '가짜동행정복지센터');
            assert.match(referralFields.fields.reason, /우울감/);

            const tableDoc = await parseDocument(fixture('scan-table-suicide.pdf'));
            assert.equal(tableDoc.error, undefined);
            assert.equal(tableDoc.usedOcr, 'tesseract');
            assert.equal(tableDoc.needsManualReview, false);
            assert.match(tableDoc.markdown, /8300991/);
            assert.match(tableDoc.markdown, /2026-12-10/);
            assert.equal(hasSuicideKeyword(tableDoc.markdown), true);
            const tableFields = extractReferral({
                documents: [{ source: '내역서.pdf', text: tableDoc.markdown }],
                receivedAt: '2026-12-10T01:00:00Z',
            });
            assert.equal(tableFields.fields.name, '박가짜');
            assert.equal(tableFields.fields.birthDate, '1979-11-03');
            assert.equal(tableFields.fields.phone, '010-3456-7890');
            assert.equal(tableFields.fields.agency, '가짜종합병원');
            assert.match(tableFields.fields.reason, /사례관리/);

            assert.deepEqual(networkAttempts, []);
        } finally {
            globalThis.fetch = origFetch;
            http.request = origHttpReq;
            https.request = origHttpsReq;
            net.Socket.prototype.connect = origConnect;
        }
    });

    it('reads PNG and JPG attachments through the same local Tesseract OCR path', async () => {
        for (const [fileName, expectedFormat] of [
            ['scan-referral-general.png', 'png'],
            ['scan-referral-general.jpg', 'jpg'],
        ]) {
            const doc = await parseDocument(fixture(fileName));
            assert.equal(doc.format, expectedFormat);
            assert.equal(doc.usedOcr, 'tesseract');
            assert.equal(doc.needsManualReview, false);
            assert.match(doc.markdown, /이가짜/);
            assert.match(doc.markdown, /010-2345-6789/);
        }

        const offDoc = await parseDocument(fixture('scan-referral-general.png'), { ocrSetting: false });
        assert.equal(offDoc.format, 'png');
        assert.equal(offDoc.usedOcr, false);
        assert.equal(offDoc.needsManualReview, true);
    });

    it('fails closed without CDN fallback when local kor.traineddata is absent or a URL is passed', async () => {
        assert.equal(isLocalTessdataReady(DEFAULT_TESSDATA_DIR), true);
        assert.equal(isLocalTessdataReady('https://cdn.jsdelivr.net/npm/@tesseract.js-data/kor/4.0.0'), false);
        assert.equal(isLocalTessdataReady('file:///tmp/tessdata'), false);

        const emptyTessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-tessdata-'));
        try {
            assert.equal(isLocalTessdataReady(emptyTessDir), false);
            const doc = await parseDocument(fixture('scan-referral-general.pdf'), { tessdataDir: emptyTessDir });
            assert.equal(doc.usedOcr, false);
            assert.equal(doc.needsManualReview, true);
        } finally {
            fs.rmSync(emptyTessDir, { recursive: true, force: true });
        }
    });
});

describe('End-to-end scanned mail classification and two-pass password flow', () => {
    it('routes scanned suicide mails to the suicide review inbox, scanned general referrals to the general inbox, and unlocks encrypted attachments from scanned gongmuns without auto-registering', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-scan-classify-'));
        const data = memoryData();
        const logs = [];
        const logger = {
            info: (...a) => logs.push(a.join(' ')),
            warn: (...a) => logs.push(a.join(' ')),
            error: (...a) => logs.push(a.join(' ')),
        };
        const store = createMailStore({
            dir: path.join(root, 'mail'),
            getData: data.getData,
            persistData: data.persistData,
        });
        const queue = createReferralQueue({
            getData: data.getData,
            persistData: data.persistData,
            attachmentsDir: path.join(root, 'attachments'),
            store,
        });

        const gongmunScanPdf = fs.readFileSync(fixture('scan-gongmun-suicide.pdf'));
        const generalScanPdf = fs.readFileSync(fixture('scan-referral-general.pdf'));
        const lockedDetailHwp = buildSyntheticHwp(
            '개인정보제공내역서\n대상자: 최가짜\n연락처: 010-7777-8888\n의뢰기관: 가짜시경찰서\n의뢰사유: 응급 사후관리 연계',
            { password: '8300247' },
        );

        const source = fakeSource([
            {
                uid: 1,
                raw: buildRawMail({
                    messageId: 'scan-suicide-gongmun@test',
                    from: '가짜시경찰서 <police@example.test>',
                    subject: '업무 협조 공문 송부',
                    body: '붙임 공문 및 내역서 확인하시기 바랍니다.',
                    attachments: [
                        { fileName: '공문.pdf', contentType: 'application/pdf', content: gongmunScanPdf },
                        { fileName: '내역서.hwp', contentType: 'application/x-hwp', content: lockedDetailHwp },
                    ],
                }),
            },
            {
                uid: 2,
                raw: buildRawMail({
                    messageId: 'scan-general-referral@test',
                    from: '가짜동행정복지센터 <welfare@example.test>',
                    subject: '상담 연계 의뢰서 송부',
                    body: '붙임 의뢰서 송부드립니다.',
                    attachments: [{ fileName: '상담의뢰서.pdf', contentType: 'application/pdf', content: generalScanPdf }],
                }),
            },
        ]);

        try {
            const summary = await runMailCycle({
                queue,
                sources: [source],
                store,
                parse: parseDocument,
                logger,
            });
            assert.deepEqual(summary, { fetched: 2, processed: 2, skipped: 0, failed: 0, sourceErrors: {} });

            const pending = data.getData('PendingReferrals', []);
            assert.equal(pending.length, 2);
            assert.equal(data.getData('Referrals', []).length, 0);
            assert.equal(data.getData('SuicideAttempters', []).length, 0);

            const bySubject = (subj) => pending.find(item => item.mail?.subject === subj);

            const suicideGongmun = bySubject('업무 협조 공문 송부');
            assert.equal(isSuicideMailCandidateItem(suicideGongmun), true);
            assert.equal(isWebsiteReferralItem(suicideGongmun), false);
            assert.equal(suicideGongmun.intakeTarget, 'suicide_attempter');
            assert.deepEqual(suicideGongmun.mail.matchedKeywords, ['자살시도']);
            assert.deepEqual(suicideGongmun.mail.matchedSources, ['공문.pdf']);
            assert.equal(suicideGongmun.mail.files[0].usedOcr, 'tesseract');
            assert.equal(suicideGongmun.mail.files[0].needsManualReview, false);
            assert.equal(suicideGongmun.mail.files[1].locked, false);
            assert.equal(suicideGongmun.mail.files[1].passwordSource, 'attachment');
            assert.equal(logs.join('\n').includes('8300247'), false);
            const twoPassRecord = store.list().find(r => r.messageId === 'scan-suicide-gongmun@test');
            assert.equal(JSON.stringify(twoPassRecord).includes('8300247'), false);

            const generalReferral = bySubject('상담 연계 의뢰서 송부');
            assert.equal(isWebsiteReferralItem(generalReferral), true);
            assert.equal(isSuicideMailCandidateItem(generalReferral), false);
            assert.equal(generalReferral.mail.files[0].usedOcr, 'tesseract');
            assert.equal(generalReferral.mail.files[0].needsManualReview, false);
            assert.equal(generalReferral.name, '이가짜');
            assert.equal(generalReferral.phone, '010-2345-6789');
            assert.equal(generalReferral.agency, '가짜동행정복지센터');
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
