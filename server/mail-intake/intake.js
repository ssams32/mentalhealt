import crypto from 'node:crypto';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { mailKeyFor } from './mailStore.js';
import { findPasswordCandidates } from './passwordCandidates.js';
import { describeMailError } from './mailSource.js';

export const MAX_ATTEMPTS = 3;
const DEFAULT_PARSE_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_ANALYSED_BYTES = 25 * 1024 * 1024;
const ORIGINAL = 'message.eml';

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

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

async function saveNewMail(raw, store, provider) {
    const mail = await simpleParser(raw);
    const messageId = mail.messageId?.replace(/^<|>$/g, '') || `sha256:${sha256(raw)}`;
    const mailKey = mailKeyFor(messageId);
    if (store.find(mailKey)) return false;
    store.writeFile(mailKey, ORIGINAL, raw);
    await store.upsert({
        mailKey,
        messageId,
        provider,
        receivedAt: (mail.date ?? new Date()).toISOString(),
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
    }
}

/**
 * One intake cycle: save mail each source (one per mail account) has not given before, then analyse every mail that is new
 * or failed fewer than MAX_ATTEMPTS times and hand it to the review queue. Failed mail is retried
 * from the saved original, so the mailbox is never read twice for it; after the last attempt it is
 * queued anyway so staff see it. An account that cannot be read is reported in `sourceErrors`
 * without stopping the others. Logs carry only counts, codes and hashed mail keys.
 */
export async function runMailCycle({ sources, store, parse, queue, logger = console, parseTimeoutMs = DEFAULT_PARSE_TIMEOUT_MS }) {
    const summary = { fetched: 0, processed: 0, skipped: 0, failed: 0, sourceErrors: {} };
    for (const source of sources) {
        try {
            const { messages, cursor } = await source.fetchNew(store.cursor(source.id));
            summary.fetched += messages.length;
            for (const { raw } of messages) {
                if (!(await saveNewMail(raw, store, source.id))) summary.skipped += 1;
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
