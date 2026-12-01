import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMailCycle, MAX_ATTEMPTS } from '../server/mail-intake/intake.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { loadMailIntakeConfig } from '../server/mail-intake/config.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mail-intake');

function buildRawMail({ messageId, subject = '의뢰서 송부', body = '의뢰서 보내드립니다.', attachments = [] }) {
    const boundary = 'BOUNDARY_TEST';
    const lines = [
        `Message-ID: <${messageId}>`,
        'From: =?UTF-8?B?' + Buffer.from('테스트기관').toString('base64') + '?= <sender@example.test>',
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

function fakeSource(messages) {
    const calls = [];
    return {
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
        const summary = await runMailCycle({ queue, source, store, parse, logger });

        assert.deepEqual(summary, { fetched: 1, processed: 1, skipped: 0, failed: 0 });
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
        await runMailCycle({ queue, source: fakeSource([{ uid: 1, raw }]), store, parse, logger });
        const summary = await runMailCycle({ queue, source: fakeSource([{ uid: 7, raw }]), store, parse, logger });

        assert.equal(summary.skipped, 1);
        assert.equal(store.list().length, 1);
    });

    it('asks the source only for mail after the last one it saw', async () => {
        const source = fakeSource([{ uid: 3, raw: buildRawMail({ messageId: 'c@test' }) }]);
        await runMailCycle({ queue, source, store, parse, logger });
        await runMailCycle({ queue, source, store, parse, logger });

        assert.deepEqual(source.calls[1], { uidValidity: 1, lastUid: 3 });
        assert.equal(store.list().length, 1);
    });

    it('marks a scanned attachment that yields no text for review', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'scan@test', attachments: [{ fileName: 'scan.pdf', content: scanPdf }] }) }]);
        await runMailCycle({ queue, source, store, parse, logger });

        const [record] = store.list();
        assert.equal(record.status, 'needs_review');
        assert.equal(record.attachments[0].needsManualReview, true);
    });

    it('keeps attachments with path-like names inside the mail folder', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'evil@test', attachments: [{ fileName: '../../escape.pdf', content: formPdf }] }) }]);
        await runMailCycle({ queue, source, store, parse, logger });

        const [record] = store.list();
        const stored = store.filePath(record.mailKey, record.attachments[0].storedName);
        assert.ok(stored.startsWith(path.join(dir, record.mailKey) + path.sep));
        assert.equal(fs.existsSync(path.join(dir, '..', 'escape.pdf')), false);
    });

    it('keeps attachments it cannot read as originals without analysing them', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'jpg@test', attachments: [{ fileName: '사진.jpg', contentType: 'image/jpeg', content: Buffer.from('JPEG') }] }) }]);
        await runMailCycle({ queue, source, store, parse, logger });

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
        await runMailCycle({ queue, source, store, parse, logger });

        const [record] = store.list();
        assert.deepEqual(record.attachments.map(a => a.format), ['hwp', 'hwpx']);
        for (const att of record.attachments) {
            assert.equal(att.analysed, true);
            assert.match(fs.readFileSync(store.filePath(record.mailKey, att.markdownFile), 'utf8'), /홍길동/);
        }
    });

    it('opens an encrypted PDF with the password written in the mail, without storing or logging it', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'locked@test', body: '의뢰서 보냅니다.\n비밀번호 : 900101', attachments: [{ fileName: '의뢰서.pdf', content: fs.readFileSync(path.join(fixtures, 'form-table-locked.pdf')) }] }) }]);
        await runMailCycle({ queue, source, store, parse, logger });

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
        await runMailCycle({ queue, source, store, parse, logger });

        const [record] = store.list();
        assert.equal(record.status, 'needs_review');
        assert.equal(record.attachments[0].locked, true);
        assert.equal(record.attachments[0].error, 'PDF_PASSWORD_NOT_FOUND');
    });

    it('retries a failed mail from the saved original and stops after the limit', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'flaky@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const broken = async () => { throw new Error('parser crashed'); };

        const first = await runMailCycle({ queue, source, store, parse: broken, logger });
        assert.equal(first.failed, 1);
        assert.equal(store.list()[0].status, 'failed');
        assert.equal(store.list()[0].attempts, 1);

        await runMailCycle({ queue, source, store, parse, logger });
        assert.equal(store.list()[0].status, 'parsed');

        const other = fakeSource([{ uid: 2, raw: buildRawMail({ messageId: 'dead@test', attachments: [{ fileName: 'b.pdf', content: formPdf }] }) }]);
        for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) await runMailCycle({ queue, source: other, store, parse: broken, logger });
        const dead = store.list().find(r => r.messageId === 'dead@test');
        assert.equal(dead.attempts, MAX_ATTEMPTS);
        assert.equal(dead.status, 'failed');
    });

    it('gives up on an attachment that takes longer than the time limit', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'slow@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const hang = () => new Promise(() => {});
        const summary = await runMailCycle({ queue, source, store, parse: hang, logger, parseTimeoutMs: 50 });

        assert.equal(summary.failed, 1);
        assert.match(store.list()[0].error, /timeout/i);
    });

    it('never writes the subject, sender or body to the log', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'pii@test', subject: '홍길동 의뢰', body: '연락처 010-9999-8888', attachments: [{ fileName: '홍길동.pdf', content: formPdf }] }) }]);
        await runMailCycle({ queue, source, store, parse, logger });
        await runMailCycle({ queue, source: fakeSource([{ uid: 2, raw: buildRawMail({ messageId: 'pii2@test', attachments: [{ fileName: '홍길동.pdf', content: formPdf }] }) }]), store, parse: async () => { throw new Error('홍길동 파싱 실패'); }, logger });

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
        await runMailCycle({ queue, source, store, parse, logger });
        await runMailCycle({ queue, source, store, parse, logger });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].status, 'parsed');
        assert.equal(calls[0].attachments[0].markdownFile, 'attachment-1.pdf.md');
        assert.equal(store.list()[0].pendingId, `mail_${calls[0].mailKey}`);
    });

    it('retries a mail whose queueing failed', async () => {
        let fail = true;
        const queue = { async enqueue(record) { if (fail) throw new Error('disk full'); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'q2@test' }) }]);
        await runMailCycle({ queue, source, store, parse, logger });
        assert.equal(store.list()[0].status, 'failed');

        fail = false;
        await runMailCycle({ queue, source, store, parse, logger });
        assert.equal(store.list()[0].status, 'parsed');
    });

    it('queues a mail for staff once it has failed for the last time', async () => {
        const calls = [];
        const queue = { async enqueue(record) { calls.push(record); return { pendingId: `mail_${record.mailKey}`, created: true }; } };
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'q3@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const broken = async () => { throw new Error('parser crashed'); };
        for (let i = 0; i < MAX_ATTEMPTS + 1; i += 1) await runMailCycle({ queue, source, store, parse: broken, logger });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].status, 'failed');
        assert.equal(calls[0].attempts, MAX_ATTEMPTS);
    });
});

describe('loadMailIntakeConfig', () => {
    it('is off unless explicitly enabled', () => {
        assert.equal(loadMailIntakeConfig({}).enabled, false);
    });

    it('stays off when enabled without credentials, and says what is missing', () => {
        const config = loadMailIntakeConfig({ MAIL_INTAKE_ENABLED: 'true', MAIL_IMAP_USER: 'center@gmail.com' });
        assert.equal(config.enabled, false);
        assert.deepEqual(config.missing, ['MAIL_IMAP_PASSWORD']);
    });

    it('uses Gmail, the 의뢰서 label and a five-minute cycle by default', () => {
        const config = loadMailIntakeConfig({ MAIL_INTAKE_ENABLED: 'true', MAIL_IMAP_USER: 'u', MAIL_IMAP_PASSWORD: 'p' });
        assert.equal(config.enabled, true);
        assert.equal(config.host, 'imap.gmail.com');
        assert.equal(config.port, 993);
        assert.equal(config.mailbox, '의뢰서');
        assert.equal(config.intervalMs, 5 * 60 * 1000);
    });

    it('does not expose the password in its public view', () => {
        const config = loadMailIntakeConfig({ MAIL_INTAKE_ENABLED: 'true', MAIL_IMAP_USER: 'u', MAIL_IMAP_PASSWORD: 'secret-pw' });
        assert.equal(JSON.stringify(config.publicView()).includes('secret-pw'), false);
    });
});

describe('mail intake admin API', () => {
    async function serve(options) {
        const { default: express } = await import('express');
        const { createMailIntake } = await import('../server/mail-intake/index.js');
        const data = memoryData();
        const intake = createMailIntake({
            dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-api-')),
            attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-api-att-')),
            getData: data.getData,
            persistData: data.persistData,
            requireAdmin: options.requireAdmin ?? ((req, res, next) => next()),
            logger: { info() {}, warn() {}, error() {} },
            ...options,
        });
        const app = express();
        app.use('/api/mail-intake', intake.router);
        const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        return { base: `http://127.0.0.1:${server.address().port}/api/mail-intake`, close: () => server.close() };
    }

    it('reports settings without the password and refuses to run while switched off', async () => {
        const api = await serve({ env: { MAIL_INTAKE_ENABLED: 'true', MAIL_IMAP_USER: 'u' } });
        try {
            const status = await (await fetch(`${api.base}/status`)).json();
            assert.equal(status.config.enabled, false);
            assert.deepEqual(status.config.missing, ['MAIL_IMAP_PASSWORD']);
            const run = await fetch(`${api.base}/run`, { method: 'POST' });
            assert.equal(run.status, 409);
        } finally { api.close(); }
    });

    it('runs one cycle on request and shows it in the status', async () => {
        const source = fakeSource([{ uid: 1, raw: buildRawMail({ messageId: 'api@test', attachments: [{ fileName: 'a.pdf', content: formPdf }] }) }]);
        const api = await serve({
            env: { MAIL_INTAKE_ENABLED: 'true', MAIL_IMAP_USER: 'u', MAIL_IMAP_PASSWORD: 'secret-pw' },
            createSource: () => source,
            parse: (p) => parseDocument(p, { ocrSetting: false }),
        });
        try {
            const run = await fetch(`${api.base}/run`, { method: 'POST' });
            assert.equal(run.status, 200);
            assert.equal((await run.json()).summary.processed, 1);
            const text = await (await fetch(`${api.base}/status`)).text();
            assert.equal(text.includes('secret-pw'), false);
            const status = JSON.parse(text);
            assert.equal(status.lastRun.summary.processed, 1);
            assert.deepEqual(status.counts, { parsed: 1 });
        } finally { api.close(); }
    });

    it('is closed to non-admins', async () => {
        const api = await serve({ env: {}, requireAdmin: (req, res) => res.status(403).json({ error: 'forbidden' }) });
        try {
            assert.equal((await fetch(`${api.base}/status`)).status, 403);
            assert.equal((await fetch(`${api.base}/run`, { method: 'POST' })).status, 403);
        } finally { api.close(); }
    });
});
