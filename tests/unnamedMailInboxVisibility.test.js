import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadFrontendSyncModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unnamed-mail-sync-'));
    const apiOut = path.join(tmpDir, 'apiClient.mjs');
    try {
        await esbuild.build({
            entryPoints: [path.join(repoRoot, 'services/apiClient.ts')],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: apiOut,
            define: { 'import.meta.env': '{}' },
            logLevel: 'silent',
        });
        const mod = await import(pathToFileURL(apiOut).href);
        return { apiClient: mod.apiClient };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

describe('#05 Unnamed mail pending referral visibility in review inbox', () => {
    it('shows unnamed gate-approved mail items (locked, needsManualReview, phone, birthDate) while hiding contentless legacy general mails and unnamed website items', async () => {
        const { apiClient } = await loadFrontendSyncModules();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unnamed-mail-queue-'));
        try {
            const tables = {};
            const getData = (name, fallback = []) => tables[name] ?? fallback;
            const persistData = async (name, value) => {
                tables[name] = value;
            };
            const store = createMailStore({ dir: path.join(tmpRoot, 'mail'), getData, persistData });
            const queue = createReferralQueue({
                getData,
                persistData,
                attachmentsDir: path.join(tmpRoot, 'attachments'),
                store,
            });

            const enqueueMail = async (mailKey, { body = '', attachmentText = null, locked = false, needsManualReview = false } = {}) => {
                store.writeFile(mailKey, 'message.eml', 'RAW MAIL');
                store.writeFile(mailKey, 'body.txt', body);
                const attachments = [];
                if (attachmentText !== null || locked || needsManualReview) {
                    store.writeFile(mailKey, 'attachment-1.pdf', '%PDF-1.4 fake');
                    if (attachmentText !== null) {
                        store.writeFile(mailKey, 'attachment-1.pdf.md', attachmentText);
                    }
                    attachments.push({
                        fileName: '의뢰공문.pdf',
                        storedName: 'attachment-1.pdf',
                        contentType: 'application/pdf',
                        size: 13,
                        analysed: !locked,
                        format: 'pdf',
                        ...(attachmentText !== null ? { markdownFile: 'attachment-1.pdf.md' } : {}),
                        locked,
                        needsManualReview: locked || needsManualReview,
                    });
                }
                return queue.enqueue({
                    mailKey,
                    subject: '타 기관 협조 의뢰',
                    from: '가짜병원 <ref@hospital.example>',
                    receivedAt: '2026-12-13T01:00:00.000Z',
                    status: 'parsed',
                    bodyFile: 'body.txt',
                    attachments,
                });
            };

            await enqueueMail('locked_case', { body: '첨부 확인 바랍니다.', locked: true });
            await enqueueMail('scan_manual_case', { body: '스캔 의뢰서 송부', attachmentText: '스캔', needsManualReview: true });
            await enqueueMail('phone_only_case', { body: '의뢰서 송부', attachmentText: '| 연락처 | 010-5555-6666 |', needsManualReview: false });
            await enqueueMail('birth_only_case', { body: '의뢰서 송부', attachmentText: '| 생년월일 | 1991-07-15 |', needsManualReview: false });

            const pendingById = Object.fromEntries((tables.PendingReferrals || []).map((p) => [p.id, p]));
            assert.equal(Object.keys(pendingById).length, 4);

            for (const expectedVisibleId of [
                'mail_locked_case',
                'mail_scan_manual_case',
                'mail_phone_only_case',
                'mail_birth_only_case',
            ]) {
                const item = pendingById[expectedVisibleId];
                assert.ok(item, `missing ${expectedVisibleId}`);
                assert.equal(String(item.name || '').trim(), '');
                const syncRes = await apiClient.syncRequest(item, []);
                assert.equal(syncRes.alert, true, `${expectedVisibleId} must be visible in ReferralInbox`);
            }

            const legacyEmptyGeneralMail = {
                id: 'mail_legacy_empty_1',
                source: 'mail',
                isWebsiteReferral: true,
                name: '',
                agency: '가짜시청',
                requesterName: '가짜담당',
                requesterPhone: '031-000-0000',
                reason: '2026년 정신건강 홍보 협조 안내',
                mail: {
                    subject: '홍보 협조 공문',
                    files: [{ name: '안내공문.hwp', format: 'hwp', analysed: true, locked: false, needsManualReview: false }],
                },
            };
            assert.equal((await apiClient.syncRequest(legacyEmptyGeneralMail, [])).alert, false);

            const legacySubjectOnlyMail = {
                id: 'mail_legacy_empty_2',
                source: 'mail',
                isWebsiteReferral: true,
                name: '',
                mail: { subject: '일반 안내 메일' },
            };
            assert.equal((await apiClient.syncRequest(legacySubjectOnlyMail, [])).alert, false);

            const dismissedPhoneMail = {
                ...pendingById.mail_phone_only_case,
                dismissedAt: '2026-12-13T02:00:00.000Z',
            };
            assert.equal((await apiClient.syncRequest(dismissedPhoneMail, [])).alert, false);

            const unnamedWebsiteItem = {
                id: 'web_unnamed_1',
                source: 'website',
                isWebsiteReferral: true,
                name: '',
                phone: '010-5555-6666',
            };
            assert.equal((await apiClient.syncRequest(unnamedWebsiteItem, [])).alert, false);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
