import fs from 'node:fs';
import path from 'node:path';
import { extractReferral } from './referralExtractor.js';
import { matchSuicideKeywords } from './suicideKeywords.js';
import { maskSensitiveMailText, maskSensitiveEml, maskSensitiveEmlBuffer } from './emlMasker.js';
import {
    hasMailReferralSignal,
    isAdministrativeNonReferralMail,
    isNoReplyMailAddress,
    isSuicideMailCandidateItem,
    toKstDateString,
} from '../../shared/referralDomain.js';
import { mutatePendingReferrals } from '../referrals/pendingReferralsMutex.js';

export { maskSensitiveMailText, maskSensitiveEml, maskSensitiveEmlBuffer };

const PENDING = 'PendingReferrals';
const BODY_SOURCE = '메일 본문';
const PERSON_FIELDS = [
    'name',
    'birthDate',
    'phone',
];
const safeFileName = (name) => name.replace(/[^a-z0-9가-힣._\-]/gi, '_');

export function isNoReplySender(from) {
    return isNoReplyMailAddress(from);
}

function hasNonEmptyValue(value) {
    return typeof value === 'string' ? value.trim().length > 0 : value !== undefined && value !== null;
}

export function hasReferralContent(fields) {
    return PERSON_FIELDS.some((key) => hasNonEmptyValue(fields?.[key]));
}

const EXPLICIT_SIGNAL_FIELDS = ['name', 'birthDate', 'reason', 'agency'];

function hasExplicitReferralSignal({ subject = '', fileNames = [], fields = null } = {}) {
    if (EXPLICIT_SIGNAL_FIELDS.some((key) => hasNonEmptyValue(fields?.[key]))) return true;
    return hasMailReferralSignal({ subject, fileNames });
}

function hasUnreadableAttachment(attachments = []) {
    return attachments.some((att) =>
        att.analysed === false
        || Boolean(att.locked)
        || Boolean(att.error)
        || Boolean(att.needsManualReview)
    );
}

export function createReferralQueue({ getData, persistData, attachmentsDir, store }) {
    function copyFiles(record) {
        const folder = `mail-${record.mailKey}`;
        fs.mkdirSync(path.join(attachmentsDir, folder), { recursive: true });
        const sources = [
            ...(record.attachments || []).map((att, index) => ({
                name: att.fileName, from: att.storedName, to: `${index + 1}_${safeFileName(att.fileName)}`, type: att.contentType || 'application/octet-stream', maskMode: 'none',
            })),
            ...(record.bodyFile ? [{ name: '[메일 본문].txt', from: record.bodyFile, to: 'mail-body.txt', type: 'text/plain', maskMode: 'text' }] : []),
            { name: '[메일 원본].eml', from: 'message.eml', to: 'mail-original.eml', type: 'message/rfc822', maskMode: 'eml' },
        ];
        const uploadedAt = new Date().toISOString();
        return sources
            .filter(source => fs.existsSync(store.filePath(record.mailKey, source.from)))
            .map(source => {
                const srcPath = store.filePath(record.mailKey, source.from);
                const target = path.join(attachmentsDir, folder, source.to);
                if (source.maskMode === 'eml') {
                    const maskedBuf = maskSensitiveEmlBuffer(fs.readFileSync(srcPath));
                    fs.writeFileSync(target, maskedBuf, { mode: 0o600 });
                } else if (source.maskMode === 'text') {
                    const masked = maskSensitiveMailText(fs.readFileSync(srcPath, 'utf8'));
                    fs.writeFileSync(target, masked, { encoding: 'utf8', mode: 0o600 });
                } else {
                    fs.copyFileSync(srcPath, target);
                }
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

        const documents = documentsOf(record);
        const suicideMatch = matchSuicideKeywords({ subject: record.subject, documents });
        const isSuicideCandidate = suicideMatch.matched;
        const { fields, evidence, needsCheck } = extractReferral({ documents, receivedAt: record.receivedAt });
        if (!isSuicideCandidate) {
            const fileNames = (record.attachments || []).map((att) => att?.fileName);
            if (isNoReplySender(record.from) && !hasExplicitReferralSignal({ subject: record.subject, fileNames, fields })) {
                return { pendingId: null, created: false, notReferral: true };
            }
            if (
                isAdministrativeNonReferralMail({
                    subject: record.subject,
                    fileNames,
                    fields,
                    attachments: record.attachments,
                    isSuicideCandidate: false,
                    failed: record.status === 'failed',
                })
            ) {
                return { pendingId: null, created: false, notReferral: true };
            }
            if (record.status !== 'failed' && !hasUnreadableAttachment(record.attachments) && !hasReferralContent(fields)) {
                return { pendingId: null, created: false, notReferral: true };
            }
        }
        const now = new Date().toISOString();
        const pending = {
            id: pendingId,
            externalIdx: pendingId,
            source: 'mail',
            isWebsiteReferral: !isSuicideCandidate,
            ...(isSuicideCandidate ? {
                isSuicideCandidate: true,
                intakeTarget: 'suicide_attempter',
            } : {}),
            referralStatus: 'PENDING_STAFF_REVIEW',
            status: 'pending',
            ...fields,
            registrationDate: toKstDateString(record.receivedAt),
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
                ...(isSuicideCandidate ? {
                    suicideCandidate: true,
                    matchedKeywords: suicideMatch.matchedKeywords,
                    matchedSources: suicideMatch.matchedSources,
                } : {}),
                files: (record.attachments || []).map(att => ({
                    name: att.fileName,
                    format: att.format,
                    analysed: att.analysed,
                    locked: att.locked,
                    needsManualReview: att.needsManualReview,
                    passwordSource: att.passwordSource,
                    ...(att.usedOcr ? { usedOcr: att.usedOcr } : {}),
                })),
            },
        };
        return mutatePendingReferrals({ getData, persistData }, (list) => {
            if (list.some(item => item && item.id === pendingId)) {
                return { persist: false, nextList: list, result: { pendingId, created: false } };
            }
            return { persist: true, nextList: [...list, pending], result: { pendingId, created: true } };
        });
    }

    async function cleanupStaleMailPending() {
        const now = new Date().toISOString();
        return mutatePendingReferrals({ getData, persistData }, (list) => {
            let cleaned = 0;
            const nextList = list.map((item) => {
                if (!item || item.source !== 'mail' || item.dismissedAt) return item;
                if (item.status === 'completed' || item.registeredAt || item.registeredReferralId) return item;
                if (item.restoredAt || item.restoredBy) return item;
                if (isSuicideMailCandidateItem(item)) return item;
                const subject = item.mail?.subject ?? item.subject ?? '';
                const mailFiles = Array.isArray(item.mail?.files) ? item.mail.files : [];
                const itemAttachments = Array.isArray(item.attachments) ? item.attachments : [];
                const fileNames = [
                    ...mailFiles.map((f) => f?.name ?? f?.fileName),
                    ...itemAttachments.map((a) => a?.name ?? a?.fileName),
                ];
                const isAdminNonReferral = isAdministrativeNonReferralMail({
                    subject,
                    fileNames,
                    fields: item,
                    attachments: [...mailFiles, ...itemAttachments],
                    locked: item.locked === true,
                    isSuicideCandidate: false,
                    failed: item.mail?.failed === true,
                });
                if (!isAdminNonReferral) {
                    if (hasReferralContent(item)) return item;
                    const isNoReplyWithoutSignal =
                        isNoReplySender(item.mail?.from ?? item.from) &&
                        !hasExplicitReferralSignal({
                            subject,
                            fileNames,
                            fields: item,
                        });
                    if (!isNoReplyWithoutSignal) {
                        if (item.mail?.failed) return item;
                        if (hasUnreadableAttachment(mailFiles)) return item;
                    }
                }
                cleaned += 1;
                return { ...item, dismissedAt: now, dismissedBy: '자동 정리' };
            });
            return { persist: cleaned > 0, nextList, result: cleaned };
        });
    }

    return { enqueue, cleanupStaleMailPending };
}
