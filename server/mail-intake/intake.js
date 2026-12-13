import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { mailKeyFor } from './mailStore.js';
import { findPasswordCandidates } from './passwordCandidates.js';
import { describeMailError } from './mailSource.js';
import { maskSensitiveMailText, maskSensitiveEmlBuffer } from './emlMasker.js';

export const MAX_ATTEMPTS = 3;
const DEFAULT_PARSE_TIMEOUT_MS = 2 * 60 * 1000;
export const DEFAULT_SOURCE_FETCH_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_ANALYSED_BYTES = 25 * 1024 * 1024;
const ORIGINAL = 'message.eml';

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

export function resolveValidIsoDate(...candidates) {
    for (const candidate of candidates) {
        if (candidate === null || candidate === undefined || candidate === '') continue;
        const d = candidate instanceof Date ? candidate : new Date(candidate);
        if (!Number.isNaN(d.getTime())) {
            return d.toISOString();
        }
    }
    return new Date().toISOString();
}

function storedNameFor(index, fileName) {
    const ext = path.extname(fileName || '').toLowerCase();
    return `attachment-${index + 1}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ''}`;
}

const READABLE_CONTENT_TYPE = /^(application\/pdf|image\/(png|jpe?g))$/i;
const READABLE_EXTENSION = /\.(pdf|hwp|hwpx|png|jpe?g)$/i;
const isReadable = (attachment) =>
    READABLE_CONTENT_TYPE.test(attachment.contentType || '')
    || READABLE_EXTENSION.test(attachment.filename || '');

function withTimeout(startTask, ms) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`parse timeout after ${ms}ms`));
        }, ms);
    });
    return Promise.race([startTask(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

function withSourceTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(Object.assign(new Error(`source fetch timeout after ${ms}ms`), { code: 'ETIMEDOUT' }));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function saveNewMail(raw, store, provider, fallbackReceivedAt) {
    const mail = await simpleParser(raw);
    const messageId = mail.messageId?.replace(/^<|>$/g, '') || `sha256:${sha256(raw)}`;
    const mailKey = mailKeyFor(messageId);
    if (store.find(mailKey)) return false;
    store.writeFile(mailKey, ORIGINAL, raw);
    await store.upsert({
        mailKey,
        messageId,
        provider,
        receivedAt: resolveValidIsoDate(mail.date, fallbackReceivedAt, new Date()),
        from: mail.from?.text ?? '',
        subject: mail.subject ?? '',
        status: 'new',
        attempts: 0,
        attachments: [],
        createdAt: new Date().toISOString(),
    });
    return true;
}

function applyParsedDocument(store, mailKey, entry, doc) {
    const markdownFile = `${entry.storedName}.md`;
    store.writeFile(mailKey, markdownFile, doc.markdown);
    Object.assign(entry, {
        analysed: true,
        format: doc.format,
        markdownFile,
        pages: doc.pageCount,
        parseMs: (entry.parseMs ?? 0) + doc.elapsedMs,
        usedOcr: doc.usedOcr,
        needsManualReview: doc.needsManualReview,
        locked: doc.locked,
        passwordSource: doc.passwordSource,
    });
    if (doc.error) {
        entry.error = doc.error;
    } else {
        delete entry.error;
    }
}

async function analyse(record, { store, parse, parseTimeoutMs }) {
    const mail = await simpleParser(store.readFile(record.mailKey, ORIGINAL));
    const subject = mail.subject ?? '';
    const body = mail.text ?? '';
    const fileNames = mail.attachments.map(a => a.filename || '');
    store.writeFile(record.mailKey, 'body.txt', body);
    const firstPassPasswords = findPasswordCandidates({ subject, body, fileNames });
    const attachments = [];
    const openedTexts = [];
    for (const [index, attachment] of mail.attachments.entries()) {
        const storedName = storedNameFor(index, attachment.filename);
        store.writeFile(record.mailKey, storedName, attachment.content);
        const entry = {
            fileName: attachment.filename || storedName,
            storedName,
            contentType: attachment.contentType,
            size: attachment.size,
            sha256: sha256(attachment.content),
            analysed: false,
        };
        if (isReadable(attachment) && attachment.size <= MAX_ANALYSED_BYTES) {
            const doc = await withTimeout(
                (signal) => parse(store.filePath(record.mailKey, storedName), { passwords: firstPassPasswords, signal }),
                parseTimeoutMs,
            );
            applyParsedDocument(store, record.mailKey, entry, doc);
            if (!doc.locked && doc.markdown) {
                openedTexts.push(doc.markdown);
            }
        }
        attachments.push(entry);
    }

    const lockedEntries = attachments.filter(entry => entry.locked);
    if (lockedEntries.length > 0 && openedTexts.length > 0) {
        const triedValues = new Set(firstPassPasswords.map(candidate => candidate.value));
        const secondPassPasswords = findPasswordCandidates({
            subject,
            body,
            fileNames,
            attachments: openedTexts,
        }).filter(candidate => !triedValues.has(candidate.value));

        if (secondPassPasswords.length > 0) {
            for (const entry of lockedEntries) {
                const doc = await withTimeout(
                    (signal) => parse(store.filePath(record.mailKey, entry.storedName), { passwords: secondPassPasswords, signal }),
                    parseTimeoutMs,
                );
                applyParsedDocument(store, record.mailKey, entry, doc);
            }
        }
    }

    const needsReview = attachments.some(a => !a.analysed || a.needsManualReview);
    return { attachments, bodyFile: 'body.txt', status: needsReview ? 'needs_review' : 'parsed' };
}

function sanitizeStoredMailFiles(store, mailKey) {
    try {
        const emlPath = store.filePath(mailKey, ORIGINAL);
        if (fs.existsSync(emlPath)) {
            const rawEml = fs.readFileSync(emlPath);
            const maskedEml = maskSensitiveEmlBuffer(rawEml);
            if (!maskedEml.equals(rawEml)) {
                store.writeFile(mailKey, ORIGINAL, maskedEml);
            }
        }
        const bodyPath = store.filePath(mailKey, 'body.txt');
        if (fs.existsSync(bodyPath)) {
            const rawBody = fs.readFileSync(bodyPath, 'utf8');
            const maskedBody = maskSensitiveMailText(rawBody);
            if (maskedBody !== rawBody) {
                store.writeFile(mailKey, 'body.txt', maskedBody);
            }
        }
    } catch {}
}

async function queueAfterLastFailure(record, { queue, store, logger }) {
    try {
        const queued = await queue.enqueue(record);
        if (queued?.notReferral) {
            await store.upsert({ ...record, status: 'not_referral', pendingId: null });
            return;
        }
        await store.upsert({ ...record, pendingId: queued.pendingId });
    } catch {
        logger.error(`[mail-intake] mail ${record.mailKey} could not be queued for review`);
    } finally {
        sanitizeStoredMailFiles(store, record.mailKey);
    }
}

export async function runMailCycle({
    sources,
    store,
    parse,
    queue,
    logger = console,
    parseTimeoutMs = DEFAULT_PARSE_TIMEOUT_MS,
    sourceTimeoutMs = DEFAULT_SOURCE_FETCH_TIMEOUT_MS,
}) {
    const summary = { fetched: 0, processed: 0, skipped: 0, failed: 0, sourceErrors: {} };
    for (const source of sources) {
        try {
            const { messages, cursor } = await withSourceTimeout(source.fetchNew(store.cursor(source.id)), sourceTimeoutMs);
            summary.fetched += messages.length;
            for (const msg of messages) {
                try {
                    if (!(await saveNewMail(msg?.raw, store, source.id, msg?.receivedAt))) summary.skipped += 1;
                } catch {
                    const fallbackBuf = Buffer.isBuffer(msg?.raw) ? msg.raw : Buffer.from(String(msg?.raw ?? ''));
                    const fallbackId = `sha256:${sha256(fallbackBuf)}`;
                    const fallbackKey = mailKeyFor(fallbackId);
                    if (!store.find(fallbackKey)) {
                        store.writeFile(fallbackKey, ORIGINAL, fallbackBuf);
                        const poisonRecord = {
                            mailKey: fallbackKey,
                            messageId: fallbackId,
                            provider: source.id,
                            receivedAt: resolveValidIsoDate(msg?.receivedAt, new Date()),
                            from: '',
                            subject: '',
                            status: 'failed',
                            attempts: MAX_ATTEMPTS,
                            error: 'MAIL_PARSE_FAILED',
                            attachments: [],
                            createdAt: new Date().toISOString(),
                        };
                        await store.upsert(poisonRecord);
                        await queueAfterLastFailure(poisonRecord, { queue, store, logger });
                        summary.failed += 1;
                        logger.warn(`[mail-intake] ${source.id} isolated unreadable raw mail ${fallbackKey}`);
                    } else {
                        summary.skipped += 1;
                    }
                }
            }
            await store.saveCursor(source.id, cursor);
        } catch (err) {
            summary.sourceErrors[source.id] = describeMailError(err);
            logger.warn(`[mail-intake] ${source.id} could not be read: ${summary.sourceErrors[source.id]}`);
        }
    }

    const due = store.list().filter(r => r.status === 'new' || (r.status === 'failed' && r.attempts < MAX_ATTEMPTS));
    for (const record of due) {
        const attempts = record.attempts + 1;
        const updatedAt = new Date().toISOString();
        try {
            const analysed = { ...record, ...(await analyse(record, { store, parse, parseTimeoutMs })), attempts, error: null, updatedAt };
            const queued = await queue.enqueue(analysed);
            sanitizeStoredMailFiles(store, record.mailKey);
            if (queued?.notReferral) {
                await store.upsert({ ...analysed, status: 'not_referral', pendingId: null });
            } else {
                await store.upsert({ ...analysed, pendingId: queued.pendingId });
            }
            summary.processed += 1;
        } catch (err) {
            const failed = { ...record, status: 'failed', attempts, error: err.message, updatedAt };
            await store.upsert(failed);
            summary.failed += 1;
            logger.warn(`[mail-intake] mail ${record.mailKey} failed (attempt ${attempts}/${MAX_ATTEMPTS})`);
            if (attempts >= MAX_ATTEMPTS) await queueAfterLastFailure(failed, { queue, store, logger });
        }
    }
    logger.info(`[mail-intake] cycle fetched=${summary.fetched} processed=${summary.processed} skipped=${summary.skipped} failed=${summary.failed}`);
    return summary;
}
