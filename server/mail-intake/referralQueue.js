import fs from 'node:fs';
import path from 'node:path';
import { extractReferral } from './referralExtractor.js';

const PENDING = 'PendingReferrals';
const BODY_SOURCE = '메일 본문';

const safeFileName = (name) => name.replace(/[^a-z0-9가-힣._\-]/gi, '_');
const kstDate = (iso) => new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * Puts an analysed mail into the home-screen review list (PendingReferrals) as a website-style
 * pending referral with source "mail". Its attachments, body and original .eml are copied to
 * <attachmentsDir>/mail-<mailKey>/ so staff can open them before and after registration.
 * Each mail is queued once; an item staff already excluded is left as it is.
 */
export function createReferralQueue({ getData, persistData, attachmentsDir, store }) {
    function copyFiles(record) {
        const folder = `mail-${record.mailKey}`;
        fs.mkdirSync(path.join(attachmentsDir, folder), { recursive: true });
        const sources = [
            ...(record.attachments || []).map((att, index) => ({
                name: att.fileName, from: att.storedName, to: `${index + 1}_${safeFileName(att.fileName)}`, type: att.contentType || 'application/octet-stream',
            })),
            ...(record.bodyFile ? [{ name: '[메일 본문].txt', from: record.bodyFile, to: 'mail-body.txt', type: 'text/plain' }] : []),
            { name: '[메일 원본].eml', from: 'message.eml', to: 'mail-original.eml', type: 'message/rfc822' },
        ];
        const uploadedAt = new Date().toISOString();
        return sources
            .filter(source => fs.existsSync(store.filePath(record.mailKey, source.from)))
            .map(source => {
                const target = path.join(attachmentsDir, folder, source.to);
                fs.copyFileSync(store.filePath(record.mailKey, source.from), target);
                return {
                    id: `${folder}/${source.to}`,
                    name: source.name,
                    type: source.type,
                    size: fs.statSync(target).size,
                    url: `/attachments/${folder}/${encodeURIComponent(source.to)}`,
                    uploadedAt,
                };
            });
    }

    function documentsOf(record) {
        const readable = (record.attachments || [])
            .filter(att => att.analysed && att.markdownFile)
            .map(att => ({ source: att.fileName, text: store.readFile(record.mailKey, att.markdownFile).toString('utf8') }));
        const body = record.bodyFile ? [{ source: BODY_SOURCE, text: store.readFile(record.mailKey, record.bodyFile).toString('utf8') }] : [];
        return [...readable, ...body];
    }

    async function enqueue(record) {
        const pendingId = `mail_${record.mailKey}`;
        if (getData(PENDING, []).some(item => item && item.id === pendingId)) return { pendingId, created: false };

        const { fields, evidence, needsCheck } = extractReferral({ documents: documentsOf(record), receivedAt: record.receivedAt });
        const now = new Date().toISOString();
        const pending = {
            id: pendingId,
            externalIdx: pendingId,
            source: 'mail',
            isWebsiteReferral: true,
            referralStatus: 'PENDING_STAFF_REVIEW',
            status: 'pending',
            ...fields,
            registrationDate: kstDate(record.receivedAt),
            externalReceivedAt: record.receivedAt,
            createdAt: now,
            attachments: copyFiles(record),
            mail: {
                mailKey: record.mailKey,
                from: record.from,
                subject: record.subject,
                receivedAt: record.receivedAt,
                evidence,
                needsCheck,
                failed: record.status === 'failed',
                files: (record.attachments || []).map(att => ({
                    name: att.fileName,
                    format: att.format,
                    analysed: att.analysed,
                    locked: att.locked,
                    needsManualReview: att.needsManualReview,
                    passwordSource: att.passwordSource,
                })),
            },
        };
        await persistData(PENDING, [...getData(PENDING, []), pending]);
        return { pendingId, created: true };
    }

    return { enqueue };
}
