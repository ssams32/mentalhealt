import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMailCycle, MAX_ATTEMPTS } from '../server/mail-intake/intake.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mail-intake');

function buildRawMail({ messageId, from, subject = '의뢰서 송부', body = '의뢰서 보내드립니다.', attachments = [] }) {
    const boundary = 'BOUNDARY_TEST';
    const fromHeader = from ?? ('=?UTF-8?B?' + Buffer.from('테스트기관').toString('base64') + '?= <sender@example.test>');
    const lines = [
        `Message-ID: <${messageId}>`,
        `From: ${fromHeader}`,
        'To: center@example.test',
        'Subject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=',
        'Date: Mon, 1 Dec 2026 09:00:00 +0900',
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
    const calls = [];
    return {
        id,
        calls,
        async fetchNew(cursor) {
            calls.push(cursor);
            const fromUid = cursor?.lastUid ?? 0;
            const fresh = messages.filter(m => m.uid > fromUid);
            const lastUid = Math.max(fromUid, ...messages.map(m => m.uid));
            return { messages: fresh, cursor: { uidValidity: 1, lastUid } };
        },
    };
}

const formPdf = fs.readFileSync(path.join(fixtures, 'form-table.pdf'));
const scanPdf = fs.readFileSync(path.join(fixtures, 'scan-image-only.pdf'));

describe('runMailCycle', () => {
    let dir, data, store, logs, queue;
    const logger = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-intake-'));
        data = memoryData();
        store = createMailStore({ dir, getData: data.getData, persistData: data.persistData });
        logs = [];
        queue = { calls: [], async enqueue(record) { this.calls.push(record); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
    });

    const parse = (filePath, options) => parseDocument(filePath, { ...options, ocrSetting: false });

    it('saves the original mail, the attachment and its markdown, and records the result', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'a1@test', attachments: [{ fileName: '의뢰서.pdf', content: formPdf }] }) }]);
        const summary = await runMailCycle({ queue, sources: [source], store, parse, logger });

        assert.deepEqual(summary, { fetched: 1, processed: 1, skipped: 0, failed: 0, sourceErrors: {} });
        const [record] = store.list();
        assert.equal(record.status, 'parsed');
        assert.equal(record.subject, '의뢰서 송부');
        assert.equal(record.attachments.length, 1);
        const att = record.attachments[0];
        assert.equal(att.fileName, '의뢰서.pdf');
        assert.equal(att.pages, 1);
        assert.match(att.sha256, /^[0-9a-f]{64}$/);
        assert.ok(fs.existsSync(store.filePath(record.mailKey, 'message.eml')));
        assert.deepEqual(fs.readFileSync(store.filePath(record.mailKey, att.storedName)), formPdf);
        assert.match(fs.readFileSync(store.filePath(record.mailKey, att.markdownFile), 'utf8'), /홍길동/);
        assert.match(fs.readFileSync(store.filePath(record.mailKey, record.bodyFile), 'utf8'), /의뢰서 보내드립니다/);
    });

    it('does not create a second record for the same mail', async () => {
        const raw = buildRawMail({ messageId: 'same@test' });
        await runMailCycle({ queue, sources: [fakeSource([{ uid: 1, raw }])], store, parse, logger });
        const summary = await runMailCycle({ queue, sources: [fakeSource([{ uid: 7, raw }])], store, parse, logger });

        assert.equal(summary.skipped, 1);
        assert.equal(store.list().length, 1);
    });

    it('asks the source only for mail after the last one it saw', async () => {
        const source = fakeSource([{ uid: 3, raw: buildRawMail({ messageId: 'c@test' }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        assert.deepEqual(source.calls[1], { uidValidity: 1, lastUid: 3 });
        assert.equal(store.list().length, 1);
    });

    it('keeps reading other accounts when one cannot be reached, and tracks each account separately', async () => {
        const broken = { id: 'outlook', async fetchNew() { throw Object.assign(new Error('auth'), { authenticationFailed: true }); } };
        const gmail = fakeSource([{ uid: 5, raw: buildRawMail({ messageId: 'multi@test' }) }]);
        const summary = await runMailCycle({ queue, sources: [broken, gmail], store, parse, logger });

        assert.equal(summary.processed, 1);
        assert.deepEqual(summary.sourceErrors, { outlook: 'AUTH_FAILED' });
        assert.equal(store.list()[0].provider, 'gmail');
        assert.deepEqual(store.cursor('gmail'), { uidValidity: 1, lastUid: 5 });
        assert.equal(store.cursor('outlook'), null);
    });

    it('marks a scanned attachment that yields no text for review', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'scan@test', attachments: [{ fileName: 'scan.pdf', content: scanPdf }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        assert.equal(record.status, 'needs_review');
        assert.equal(record.attachments[0].needsManualReview, true);
    });

    it('keeps attachments with path-like names inside the mail folder', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'evil@test', attachments: [{ fileName: '../../escape.pdf', content: formPdf }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        const stored = store.filePath(record.mailKey, record.attachments[0].storedName);
        assert.ok(stored.startsWith(path.join(dir, record.mailKey) + path.sep));
        assert.equal(fs.existsSync(path.join(dir, '..', 'escape.pdf')), false);
    });

    it('keeps attachments it cannot read as originals without analysing them', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'jpg@test', attachments: [{ fileName: '사진.jpg', contentType: 'image/jpeg', content: Buffer.from('JPEG') }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        assert.equal(record.attachments[0].analysed, false);
        assert.equal(record.status, 'needs_review');
        assert.ok(fs.existsSync(store.filePath(record.mailKey, record.attachments[0].storedName)));
    });

    it('reads HWP and HWPX attachments', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'hangul@test', attachments: [
            { fileName: '의뢰서.hwp', contentType: 'application/x-hwp', content: fs.readFileSync(path.join(fixtures, 'referral-form.hwp')) },
            { fileName: '의뢰서.hwpx', contentType: 'application/octet-stream', content: fs.readFileSync(path.join(fixtures, 'referral-form.hwpx')) },
        ] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        assert.deepEqual(record.attachments.map(a => a.format), ['hwp', 'hwpx']);
        for (const att of record.attachments) {
            assert.equal(att.analysed, true);
            assert.match(fs.readFileSync(store.filePath(record.mailKey, att.markdownFile), 'utf8'), /홍길동/);
        }
    });

    it('opens an encrypted PDF with the password written in the mail, without storing or logging it', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'locked@test', body: '의뢰서 보냅니다.\n비밀번호 : 900101', attachments: [{ fileName: '의뢰서.pdf', content: fs.readFileSync(path.join(fixtures, 'form-table-locked.pdf')) }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        const att = record.attachments[0];
        assert.equal(record.status, 'parsed');
        assert.equal(att.locked, false);
        assert.equal(att.passwordSource, 'body');
        assert.match(fs.readFileSync(store.filePath(record.mailKey, att.markdownFile), 'utf8'), /홍길동/);
        assert.equal(JSON.stringify(record).includes('900101'), false);
        assert.equal(logs.join('\n').includes('900101'), false);
    });

    it('sends an encrypted PDF it cannot open to review', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'nopw@test', body: '암호는 대상자 생년월일입니다.', attachments: [{ fileName: '의뢰서.pdf', content: fs.readFileSync(path.join(fixtures, 'form-table-locked.pdf')) }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        const [record] = store.list();
        assert.equal(record.status, 'needs_review');
        assert.equal(record.attachments[0].locked, true);
        assert.equal(record.attachments[0].error, 'PDF_PASSWORD_NOT_FOUND');
    });

    it('retries a failed mail from the saved original and stops after the limit', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'flaky@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const broken = async () => { throw new Error('parser crashed'); };

        const first = await runMailCycle({ queue, sources: [source], store, parse: broken, logger });
        assert.equal(first.failed, 1);
        assert.equal(store.list()[0].status, 'failed');
        assert.equal(store.list()[0].attempts, 1);

        await runMailCycle({ queue, sources: [source], store, parse, logger });
        assert.equal(store.list()[0].status, 'parsed');

        const other = fakeSource([{ uid: 2, raw: buildRawMail({ messageId: 'dead@test', attachments: [{ fileName: 'b.pdf', content: formPdf }] }) }]);
        for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) await runMailCycle({ queue, sources: [other], store, parse: broken, logger });
        const dead = store.list().find(r => r.messageId === 'dead@test');
        assert.equal(dead.attempts, MAX_ATTEMPTS);
        assert.equal(dead.status, 'failed');
    });

    it('gives up on an attachment that takes longer than the time limit', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'slow@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const hang = () => new Promise(() => {});
        const summary = await runMailCycle({ queue, sources: [source], store, parse: hang, logger, parseTimeoutMs: 50 });

        assert.equal(summary.failed, 1);
        assert.match(store.list()[0].error, /timeout/i);
    });

    it('never writes the subject, sender or body to the log', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'pii@test', subject: '홍길동 의뢰', body: '연락처 010-9999-8888', attachments: [{ fileName: '홍길동.pdf', content: formPdf }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });
        await runMailCycle({ queue, sources: [fakeSource([{ uid: 2, raw: buildRawMail({ messageId: 'pii2@test', attachments: [{ fileName: '홍길동.pdf', content: formPdf }] }) }])], store, parse: async () => { throw new Error('홍길동 파싱 실패'); }, logger });

        const joined = logs.join('\n');
        assert.ok(logs.length > 0);
        for (const secret of ['홍길동', '010-9999-8888', 'sender@example.test', '테스트기관', 'pii@test']) {
            assert.equal(joined.includes(secret), false, `log contains ${secret}`);
        }
    });
});

describe('runMailCycle: review queue', () => {
    let store, logs;
    const logger = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
    const parse = (filePath, options) => parseDocument(filePath, { ...options, ocrSetting: false });

    beforeEach(() => {
        const data = memoryData();
        store = createMailStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-q-')), getData: data.getData, persistData: data.persistData });
        logs = [];
    });

    it('queues each analysed mail once and remembers the pending id', async () => {
        const calls = [];
        const queue = { async enqueue(record) { calls.push(record); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'q1@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });
        await runMailCycle({ queue, sources: [source], store, parse, logger });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].status, 'parsed');
        assert.equal(calls[0].attachments[0].markdownFile, 'attachment-1.pdf.md');
        assert.equal(store.list()[0].pendingId, `mail_${calls[0].mailKey}`);
    });

    it('retries a mail whose queueing failed', async () => {
        let fail = true;
        const queue = { async enqueue(record) { if (fail) throw new Error('disk full'); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'q2@test' }) }]);
        await runMailCycle({ queue, sources: [source], store, parse, logger });
        assert.equal(store.list()[0].status, 'failed');

        fail = false;
        await runMailCycle({ queue, sources: [source], store, parse, logger });
        assert.equal(store.list()[0].status, 'parsed');
    });

    it('queues a mail for staff once it has failed for the last time', async () => {
        const calls = [];
        const queue = { async enqueue(record) { calls.push(record); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'q3@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const broken = async () => { throw new Error('parser crashed'); };
        for (let i = 0; i < MAX_ATTEMPTS + 1; i += 1) await runMailCycle({ queue, sources: [source], store, parse: broken, logger });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].status, 'failed');
        assert.equal(calls[0].attempts, MAX_ATTEMPTS);
    });

    it('records empty and noreply mails as not_referral with original .eml and body.txt preserved, never re-processes them, and still queues real or locked mails', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-filter-cycle-'));
        const data = memoryData();
        const cycleStore = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        const realQueue = createReferralQueue({
            getData: data.getData,
            persistData: data.persistData,
            attachmentsDir: path.join(root, 'attachments'),
            store: cycleStore,
        });
        const lockedPdf = fs.readFileSync(path.join(fixtures, 'form-table-locked.pdf'));
        const source = fakeSource([
            {
                uid: 1,
                raw: buildRawMail({
                    messageId: 'gcloud-notice@test',
                    from: 'Google Cloud <CloudPlatform-noreply@google.com>',
                    subject: '[법적 변경사항] Google Cloud 서비스별 약관 업데이트',
                    body: 'Google Cloud 서비스별 약관이 업데이트되었습니다. 시행일: 2026-12-02',
                }),
            },
            {
                uid: 2,
                raw: buildRawMail({
                    messageId: 'empty-notice@test',
                    from: 'notice@example.test',
                    subject: '센터 뉴스레터 안내',
                    body: '이번 달 소식지를 보내드립니다. 감사합니다.',
                }),
            },
            {
                uid: 3,
                raw: buildRawMail({
                    messageId: 'real-partial@test',
                    from: 'staff@example.test',
                    subject: '대상자 상담 의뢰',
                    body: '성명: 홍길동\n연락처: 010-0000-0000',
                }),
            },
            {
                uid: 4,
                raw: buildRawMail({
                    messageId: 'locked-empty-body@test',
                    from: 'staff@example.test',
                    subject: '암호 의뢰서 송부',
                    body: '비밀번호는 유선 안내드리겠습니다.',
                    attachments: [{ fileName: '의뢰서.pdf', content: lockedPdf }],
                }),
            },
        ]);

        const first = await runMailCycle({ queue: realQueue, sources: [source], store: cycleStore, parse, logger });
        assert.equal(first.fetched, 4);
        assert.equal(first.processed, 4);

        const records = cycleStore.list();
        const gcloud = records.find(r => r.messageId === 'gcloud-notice@test');
        const emptyNotice = records.find(r => r.messageId === 'empty-notice@test');
        const realPartial = records.find(r => r.messageId === 'real-partial@test');
        const lockedMail = records.find(r => r.messageId === 'locked-empty-body@test');

        assert.equal(gcloud.status, 'not_referral');
        assert.equal(gcloud.pendingId, null);
        assert.ok(fs.existsSync(cycleStore.filePath(gcloud.mailKey, 'message.eml')));
        assert.match(fs.readFileSync(cycleStore.filePath(gcloud.mailKey, 'body.txt'), 'utf8'), /약관이 업데이트/);

        assert.equal(emptyNotice.status, 'not_referral');
        assert.equal(emptyNotice.pendingId, null);
        assert.ok(fs.existsSync(cycleStore.filePath(emptyNotice.mailKey, 'message.eml')));
        assert.match(fs.readFileSync(cycleStore.filePath(emptyNotice.mailKey, 'body.txt'), 'utf8'), /소식지/);

        assert.equal(realPartial.status, 'parsed');
        assert.equal(realPartial.pendingId, `mail_${realPartial.mailKey}`);

        assert.equal(lockedMail.status, 'needs_review');
        assert.equal(lockedMail.pendingId, `mail_${lockedMail.mailKey}`);

        const pending = data.getData('PendingReferrals', []);
        assert.deepEqual(pending.map(p => p.id), [`mail_${realPartial.mailKey}`, `mail_${lockedMail.mailKey}`]);

        const second = await runMailCycle({ queue: realQueue, sources: [source], store: cycleStore, parse, logger });
        assert.equal(second.processed, 0);
        assert.equal(cycleStore.list().find(r => r.messageId === 'gcloud-notice@test').attempts, 1);
        assert.equal(cycleStore.list().find(r => r.messageId === 'empty-notice@test').attempts, 1);
    });
});
