import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';
import { runMailCycle } from '../server/mail-intake/intake.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';
import { isSuicideMailCandidateItem, isWebsiteReferralItem } from '../shared/referralDomain.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadFrontendModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-admin-gate-fe-'));
    const entryFile = path.join(tmpDir, 'entry.ts');
    const outFile = path.join(tmpDir, 'bundle.mjs');
    fs.writeFileSync(
        entryFile,
        [
            `export { apiClient } from ${JSON.stringify(path.join(repoRoot, 'services/apiClient.ts'))};`,
            `export { shouldDisplayUnnamedMailReferral, isNoReplyMailSender } from ${JSON.stringify(path.join(repoRoot, 'utils/clientIdentity.ts'))};`,
        ].join('\n'),
    );
    try {
        await esbuild.build({
            entryPoints: [entryFile],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            logLevel: 'silent',
        });
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function buildRawMimeWithAttachment({ messageId, from, subject, date, body, fileName, contentType, content }) {
    const boundary = '----MailGateBoundary7MA4YWxkTrZu0gW';
    const b64 = Buffer.from(content).toString('base64');
    return Buffer.from(
        [
            `Message-ID: <${messageId}>`,
            `From: ${from}`,
            `To: center@example.test`,
            `Subject: ${subject}`,
            `Date: ${date}`,
            'MIME-Version: 1.0',
            `Content-Type: multipart/mixed; boundary="${boundary}"`,
            '',
            `--${boundary}`,
            'Content-Type: text/plain; charset="utf-8"',
            'Content-Transfer-Encoding: 8bit',
            '',
            body,
            `--${boundary}`,
            `Content-Type: ${contentType}; name="${fileName}"`,
            'Content-Transfer-Encoding: base64',
            `Content-Disposition: attachment; filename="${fileName}"`,
            '',
            b64,
            `--${boundary}--`,
            '',
        ].join('\r\n'),
        'utf8',
    );
}

describe('행정·자동 발송 메일 수신 게이트·자동 정리·화면 표시 좁히기', () => {
    it('blocks Google Cloud noreply + unanalysed CSV attachment (and failed noreply without signal) at enqueue while keeping hospital fax noreply and suicide candidates', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-admin-gate-'));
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

            const rawGoogleCsv = buildRawMimeWithAttachment({
                messageId: 'gcp-otel-20260428@google.com',
                from: '"Google Cloud" <CloudPlatform-noreply@google.com>',
                subject: '[Product Update] Automatic enablement of new OpenTelemetry ingestion APIs',
                date: 'Tue, 28 Apr 2026 09:00:00 +0900',
                body: 'Hello Google Cloud Customer, please review the attached project list.',
                fileName: '68630e84-2b7c-4f88-9f11-projects.csv',
                contentType: 'text/csv',
                content: 'project_id,project_number\nmental-health-prod,123456789\n',
            });
            const fakeSource = {
                id: 'gmail',
                async fetchNew() {
                    return { messages: [{ uid: 1, raw: rawGoogleCsv }], cursor: 1 };
                },
            };
            const silentLogger = { info() {}, warn() {}, error() {} };
            await runMailCycle({
                sources: [fakeSource],
                store,
                parse: (fp, opts) => parseDocument(fp, { ...opts, ocrSetting: false }),
                queue,
                logger: silentLogger,
            });

            const [storedGoogle] = store.list();
            assert.equal(storedGoogle.attachments[0].analysed, false);
            assert.equal(storedGoogle.status, 'not_referral');
            assert.equal(storedGoogle.pendingId, null);
            assert.deepEqual(getData('PendingReferrals', []), []);

            store.writeFile('gcp_failed', 'message.eml', 'RAW');
            store.writeFile('gcp_failed', 'body.txt', 'Automated billing notification');
            const failedNoReplyRes = await queue.enqueue({
                mailKey: 'gcp_failed',
                subject: '[Billing] Monthly statement ready',
                from: '"Google Cloud" <CloudPlatform-noreply@google.com>',
                receivedAt: '2026-04-28T00:00:00.000Z',
                status: 'failed',
                bodyFile: 'body.txt',
                attachments: [],
            });
            assert.equal(failedNoReplyRes.notReferral, true);
            assert.equal(failedNoReplyRes.created, false);

            store.writeFile('fax_locked', 'message.eml', 'RAW FAX');
            store.writeFile('fax_locked', 'body.txt', '자동 팩스 수신 문서입니다.');
            store.writeFile('fax_locked', 'attachment-1.pdf', '%PDF-1.4 locked');
            const faxRes = await queue.enqueue({
                mailKey: 'fax_locked',
                subject: '[팩스] 정신건강 협진 의뢰서 송부',
                from: '병원팩스 <no-reply@hospital-fax.example>',
                receivedAt: '2026-12-14T00:00:00.000Z',
                status: 'needs_review',
                bodyFile: 'body.txt',
                attachments: [
                    {
                        fileName: 'fax_001.pdf',
                        storedName: 'attachment-1.pdf',
                        contentType: 'application/pdf',
                        size: 15,
                        analysed: true,
                        format: 'pdf',
                        locked: true,
                        needsManualReview: true,
                    },
                ],
            });
            assert.equal(faxRes.created, true);

            store.writeFile('suicide_nr', 'message.eml', 'RAW SUICIDE');
            store.writeFile('suicide_nr', 'body.txt', '자살시도 응급실 내원 대상자 안내');
            store.writeFile('suicide_nr', 'attachment-1.csv', 'id\n1\n');
            const suicideRes = await queue.enqueue({
                mailKey: 'suicide_nr',
                subject: '응급실 자동 알림',
                from: '응급시스템 <noreply@er.example>',
                receivedAt: '2026-12-14T00:10:00.000Z',
                status: 'needs_review',
                bodyFile: 'body.txt',
                attachments: [
                    {
                        fileName: 'export.csv',
                        storedName: 'attachment-1.csv',
                        contentType: 'text/csv',
                        size: 5,
                        analysed: false,
                    },
                ],
            });
            assert.equal(suicideRes.created, true);
            const suicidePending = getData('PendingReferrals', []).find((p) => p.id === 'mail_suicide_nr');
            assert.equal(suicidePending.isSuicideCandidate, true);
            assert.equal(suicidePending.intakeTarget, 'suicide_attempter');
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('auto-cleans existing Google Cloud noreply CSV pending items while preserving restored items, hospital fax noreply items, and suicide candidates', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-admin-cleanup-'));
        try {
            const tables = {
                PendingReferrals: [
                    {
                        id: 'mail_gcp_stale',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        externalReceivedAt: '2026-04-28T00:00:00.000Z',
                        mail: {
                            from: '"Google Cloud" <CloudPlatform-noreply@google.com>',
                            subject: '[Product Update] Automatic enablement of new OpenTelemetry...',
                            files: [{ name: '68630e84-aaaa.csv', analysed: false, locked: false, needsManualReview: false }],
                        },
                    },
                    {
                        id: 'mail_gcp_restored',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        restoredAt: '2026-12-14T01:00:00.000Z',
                        restoredBy: 'admin',
                        mail: {
                            from: '"Google Cloud" <CloudPlatform-noreply@google.com>',
                            subject: '[Product Update] Automatic enablement of new OpenTelemetry...',
                            files: [{ name: '68630e84-bbbb.csv', analysed: false, locked: false, needsManualReview: false }],
                        },
                    },
                    {
                        id: 'mail_hospital_fax_locked',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        mail: {
                            from: '가짜대병원 <no-reply@hospital.example>',
                            subject: '[협진의뢰] 퇴원환자 연계',
                            files: [{ name: '문서.pdf', format: 'pdf', analysed: true, locked: true, needsManualReview: true }],
                        },
                    },
                    {
                        id: 'mail_suicide_noreply',
                        source: 'mail',
                        isWebsiteReferral: false,
                        isSuicideCandidate: true,
                        intakeTarget: 'suicide_attempter',
                        name: '',
                        mail: {
                            from: '시스템 <noreply@er.example>',
                            subject: '자동 발송',
                            suicideCandidate: true,
                            files: [{ name: 'list.csv', analysed: false }],
                        },
                    },
                    {
                        id: 'mail_old_legit_locked',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        externalReceivedAt: '2026-04-15T00:00:00.000Z',
                        mail: {
                            from: '이천시보건소 <staff@icheon.example>',
                            subject: '문서 송부',
                            files: [{ name: '공문.hwp', format: 'hwp', analysed: true, locked: true, needsManualReview: true }],
                        },
                    },
                ],
            };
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

            const cleaned = await queue.cleanupStaleMailPending();
            assert.equal(cleaned, 1);

            const byId = Object.fromEntries(tables.PendingReferrals.map((p) => [p.id, p]));
            assert.equal(byId.mail_gcp_stale.dismissedBy, '자동 정리');
            assert.ok(byId.mail_gcp_stale.dismissedAt);

            assert.equal(byId.mail_gcp_restored.dismissedAt, undefined);
            assert.equal(byId.mail_hospital_fax_locked.dismissedAt, undefined);
            assert.equal(byId.mail_suicide_noreply.dismissedAt, undefined);
            assert.equal(byId.mail_old_legit_locked.dismissedAt, undefined);
            assert.equal(tables.PendingReferrals.length, 5);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('narrows shouldDisplayUnnamedMailReferral to hide noreply/CSV admin mails while keeping fax locked, scan PDF, phone/birthDate, restored items, and leaving suicide inbox untouched', async () => {
        const { apiClient, shouldDisplayUnnamedMailReferral, isNoReplyMailSender } = await loadFrontendModules();

        assert.equal(isNoReplyMailSender('"Google Cloud" <CloudPlatform-noreply@google.com>'), true);
        assert.equal(isNoReplyMailSender('병원팩스 <no_reply@hospital.example>'), true);
        assert.equal(isNoReplyMailSender('알림 <donotreply@service.example>'), true);
        assert.equal(isNoReplyMailSender('담당자 <reply@icheon.example>'), false);

        const googleCloudCsvMail = {
            id: 'mail_gcp_csv',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            attachments: [
                { name: '68630e84-1234.csv', type: 'text/csv', url: '/attachments/mail-gcp/1_68630e84-1234.csv' },
                { name: '[메일 본문].txt', type: 'text/plain', url: '/attachments/mail-gcp/mail-body.txt' },
                { name: '[메일 원본].eml', type: 'message/rfc822', url: '/attachments/mail-gcp/mail-original.eml' },
            ],
            mail: {
                from: '"Google Cloud" <CloudPlatform-noreply@google.com>',
                subject: '[Product Update] Automatic enablement of new OpenTelemetry...',
                receivedAt: '2026-04-28T00:00:00.000Z',
                files: [{ name: '68630e84-1234.csv', analysed: false, locked: false, needsManualReview: false }],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(googleCloudCsvMail), false);
        assert.equal((await apiClient.syncRequest(googleCloudCsvMail, [])).alert, false);

        const regularSenderCsvOnlyAdminMail = {
            id: 'mail_admin_csv_only',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            attachments: [
                { name: 'monthly-usage.csv', type: 'text/csv', url: '/attachments/mail-csv/1_monthly-usage.csv' },
                { name: '[메일 본문].txt', type: 'text/plain', url: '/attachments/mail-csv/mail-body.txt' },
                { name: '[메일 원본].eml', type: 'message/rfc822', url: '/attachments/mail-csv/mail-original.eml' },
            ],
            mail: {
                from: '정산담당 <billing@vendor.example>',
                subject: '4월 정산 내역 송부',
                files: [{ name: 'monthly-usage.csv', analysed: false, locked: false, needsManualReview: false }],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(regularSenderCsvOnlyAdminMail), false);
        assert.equal((await apiClient.syncRequest(regularSenderCsvOnlyAdminMail, [])).alert, false);

        const hospitalFaxLockedMail = {
            id: 'mail_fax_noreply_locked',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            mail: {
                from: '병원팩스 <no-reply@hospital.example>',
                subject: '[팩스] 진료 의뢰서 송부',
                files: [{ name: 'fax_doc.pdf', format: 'pdf', analysed: true, locked: true, needsManualReview: true }],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(hospitalFaxLockedMail), true);
        assert.equal((await apiClient.syncRequest(hospitalFaxLockedMail, [])).alert, true);

        const handwrittenScanPdfMail = {
            id: 'mail_handwritten_scan_pdf',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            mail: {
                from: '보건지소 <staff@clinic.example>',
                subject: '스캔 문서 전달',
                files: [{ name: 'scan_001.pdf', format: 'pdf', analysed: true, locked: false, needsManualReview: true }],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(handwrittenScanPdfMail), true);
        assert.equal((await apiClient.syncRequest(handwrittenScanPdfMail, [])).alert, true);

        const phonePresentMail = {
            id: 'mail_with_phone',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            phone: '010-7777-8888',
            mail: {
                from: '자동알림 <noreply@system.example>',
                subject: '접수 알림',
                files: [],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(phonePresentMail), true);
        assert.equal((await apiClient.syncRequest(phonePresentMail, [])).alert, true);

        const adminRestoredMail = {
            ...googleCloudCsvMail,
            id: 'mail_gcp_restored_ui',
            restoredAt: '2026-12-14T01:00:00.000Z',
            restoredBy: 'admin',
        };
        assert.equal(shouldDisplayUnnamedMailReferral(adminRestoredMail), true);
        assert.equal((await apiClient.syncRequest(adminRestoredMail, [])).alert, true);

        const suicideCandidateMail = {
            id: 'mail_suicide_candidate',
            source: 'mail',
            isWebsiteReferral: false,
            isSuicideCandidate: true,
            intakeTarget: 'suicide_attempter',
            name: '',
            mail: {
                from: '응급실 <noreply@er.example>',
                subject: '시도자 유가족 지원 요청',
                suicideCandidate: true,
                files: [{ name: 'raw.csv', analysed: false }],
            },
        };
        assert.equal(isSuicideMailCandidateItem(suicideCandidateMail), true);
        assert.equal(isWebsiteReferralItem(suicideCandidateMail), false);
    });
});
