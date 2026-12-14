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
import {
    ADMIN_MAIL_SUBJECT_PATTERN,
    MAIL_REFERRAL_SIGNAL_PATTERN,
    isAdministrativeMailSubject as domainIsAdministrativeMailSubject,
    isSuicideMailCandidateItem,
    isWebsiteReferralItem,
    normalizeMailSubject as domainNormalizeMailSubject,
} from '../shared/referralDomain.js';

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
            `export { shouldDisplayUnnamedMailReferral, isNoReplyMailSender, MAIL_REFERRAL_SIGNAL_RE, ADMIN_MAIL_SUBJECT_RE, normalizeMailSubject, isAdministrativeMailSubject } from ${JSON.stringify(path.join(repoRoot, 'utils/clientIdentity.ts'))};`,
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

    it('blocks official administrative gongmun mails (including internal Fw:/전달 forwards with PDF+xlsx and extracted agency phone) while protecting referral-signaled gongmuns, named/birthDate items, locked gongmuns, and suicide candidates', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-admin-gongmun-'));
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

            const gyeonggiSubject =
                '[붙임 공문 전달] 2026년 상반기 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)';
            const forwardedGyeonggiSubject =
                'Fw: [붙임 공문 전달] 2026년 상반기 정신건강복지센터 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)';

            const seedOfficialGongmunRecord = (mailKey, { from, subject, pdfText, pdfManualReview = true, locked = false }) => {
                store.writeFile(mailKey, 'message.eml', 'RAW OFFICIAL MAIL');
                store.writeFile(mailKey, 'body.txt', '붙임 공문 및 양식을 확인하여 기한 내 제출 바랍니다.\n전화번호: 031-8008-4320');
                store.writeFile(mailKey, 'attachment-1.pdf', '%PDF-1.4 official');
                store.writeFile(mailKey, 'attachment-1.pdf.md', pdfText);
                store.writeFile(mailKey, 'attachment-2.xlsx', 'PK-FAKE-XLSX');
                return {
                    mailKey,
                    from,
                    subject,
                    receivedAt: '2026-01-14T00:10:00.000Z',
                    status: 'needs_review',
                    bodyFile: 'body.txt',
                    attachments: [
                        {
                            fileName: '공문.pdf',
                            storedName: 'attachment-1.pdf',
                            contentType: 'application/pdf',
                            size: 17,
                            analysed: true,
                            format: 'pdf',
                            markdownFile: 'attachment-1.pdf.md',
                            locked,
                            needsManualReview: locked || pdfManualReview,
                        },
                        {
                            fileName: '현황(양식).xlsx',
                            storedName: 'attachment-2.xlsx',
                            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                            size: 12,
                            analysed: false,
                        },
                    ],
                };
            };

            const daumAdminRes = await queue.enqueue(
                seedOfficialGongmunRecord('gyeonggi_daum', {
                    from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                    subject: gyeonggiSubject,
                    pdfText: '수신: 각 기초정신건강복지센터장\n연락처: 031-8008-4320\n담당인력 명단 및 교육 이수 현황을 제출하여 주시기 바랍니다.',
                }),
            );
            assert.equal(daumAdminRes.notReferral, true);
            assert.equal(daumAdminRes.created, false);
            assert.equal(daumAdminRes.pendingId, null);

            const internalForwardRes = await queue.enqueue(
                seedOfficialGongmunRecord('gyeonggi_fw_staff', {
                    from: '"김○○" <staff@center.onmicrosoft.com>',
                    subject: forwardedGyeonggiSubject,
                    pdfText: '수신: 각 정신건강복지센터\n전화번호: 031-8008-4320\n기한 내 현황(양식) 제출 바랍니다.',
                }),
            );
            assert.equal(internalForwardRes.notReferral, true);
            assert.equal(internalForwardRes.created, false);

            const korPrefixForwardRes = await queue.enqueue(
                seedOfficialGongmunRecord('gyeonggi_kor_fw', {
                    from: '"이○○" <staff2@center.onmicrosoft.com>',
                    subject: '전달: [공지] 2026년 1분기 정신건강사업 실적 보고 및 회의 안내',
                    pdfText: '연락처: 031-8008-4320',
                    pdfManualReview: false,
                }),
            );
            assert.equal(korPrefixForwardRes.notReferral, true);
            assert.equal(korPrefixForwardRes.created, false);
            assert.deepEqual(getData('PendingReferrals', []), []);

            const referralSignalGongmunRes = await queue.enqueue(
                seedOfficialGongmunRecord('gongmun_with_referral_signal', {
                    from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                    subject: 'Fw: [붙임 공문 전달] 고위험군 사례관리 대상자 연계 협조 요청',
                    pdfText: '연락처: 031-8008-4320\n사례관리 연계 건입니다.',
                }),
            );
            assert.equal(referralSignalGongmunRes.created, true);

            const namedAdminMailRes = await queue.enqueue(
                seedOfficialGongmunRecord('admin_subject_with_name', {
                    from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                    subject: '2026년 상반기 심리지원 대상자 명단 제출 요청',
                    pdfText: '대상자성명: 김가짜\n연락처: 010-2222-3333',
                }),
            );
            assert.equal(namedAdminMailRes.created, true);
            const namedPending = getData('PendingReferrals', []).find((p) => p.id === 'mail_admin_subject_with_name');
            assert.equal(namedPending.name, '김가짜');

            const birthAdminMailRes = await queue.enqueue(
                seedOfficialGongmunRecord('admin_subject_with_birth', {
                    from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                    subject: '2026년 상반기 심리지원 대상자 현황 제출 요청',
                    pdfText: '생년월일: 1991-04-12\n연락처: 031-8008-4320',
                }),
            );
            assert.equal(birthAdminMailRes.created, true);
            const birthPending = getData('PendingReferrals', []).find((p) => p.id === 'mail_admin_subject_with_birth');
            assert.equal(birthPending.birthDate, '1991-04-12');

            const suicideAdminMailRes = await queue.enqueue(
                seedOfficialGongmunRecord('admin_subject_suicide', {
                    from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                    subject: '[공지] 자살시도 응급개입 현황 제출 요청',
                    pdfText: '연락처: 031-8008-4320',
                }),
            );
            assert.equal(suicideAdminMailRes.created, true);
            const suicideAdminPending = getData('PendingReferrals', []).find((p) => p.id === 'mail_admin_subject_suicide');
            assert.equal(suicideAdminPending.isSuicideCandidate, true);
            assert.equal(suicideAdminPending.intakeTarget, 'suicide_attempter');

            const lockedGongmunRes = await queue.enqueue(
                seedOfficialGongmunRecord('admin_subject_locked', {
                    from: '보건소 <official@health.example>',
                    subject: '[공문 안내] 업무 협조 요청',
                    pdfText: '',
                    locked: true,
                }),
            );
            assert.equal(lockedGongmunRes.created, true);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('auto-cleans existing administrative gongmun pending items (daum & internal Fw:) with phone+PDF+xlsx without deleting records, while keeping referral-signaled, named/birthDate, restored, locked, and suicide items', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-admin-gongmun-cleanup-'));
        try {
            const gongmunFiles = [
                { name: '공문.pdf', format: 'pdf', analysed: true, locked: false, needsManualReview: true },
                { name: '현황(양식).xlsx', analysed: false },
            ];
            const tables = {
                PendingReferrals: [
                    {
                        id: 'mail_gyeonggi_daum_stale',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        phone: '031-8008-4320',
                        externalReceivedAt: '2026-01-14T00:10:00.000Z',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '[붙임 공문 전달] 2026년 상반기 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_gyeonggi_fw_stale',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        phone: '031-8008-4320',
                        externalReceivedAt: '2026-01-14T00:12:00.000Z',
                        mail: {
                            from: '"김○○" <staff@center.onmicrosoft.com>',
                            subject: 'Fw: [붙임 공문 전달] 2026년 상반기 정신건강복지센터 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_gongmun_referral_signal',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        phone: '031-8008-4320',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '[붙임 공문 전달] 사례관리 대상자 의뢰 및 협조 요청',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_admin_with_name',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '김○○',
                        phone: '031-8008-4320',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '2026년 상반기 대상자 명단 제출 요청',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_admin_with_birth',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        birthDate: '1991-04-12',
                        phone: '031-8008-4320',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '2026년 상반기 대상자 현황 제출 요청',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_admin_restored',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        phone: '031-8008-4320',
                        restoredAt: '2026-12-14T01:00:00.000Z',
                        restoredBy: 'admin',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '[붙임 공문 전달] 교육 이수 현황 제출 요청',
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_admin_suicide',
                        source: 'mail',
                        isWebsiteReferral: false,
                        isSuicideCandidate: true,
                        intakeTarget: 'suicide_attempter',
                        name: '',
                        phone: '031-8008-4320',
                        mail: {
                            from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                            subject: '[공지] 자살시도 사후관리 현황 제출 요청',
                            suicideCandidate: true,
                            files: gongmunFiles,
                        },
                    },
                    {
                        id: 'mail_admin_locked_gongmun',
                        source: 'mail',
                        isWebsiteReferral: true,
                        name: '',
                        phone: '031-8008-4320',
                        mail: {
                            from: '보건소 <official@health.example>',
                            subject: '[공문 안내] 업무 협조 요청',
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
            assert.equal(cleaned, 2);
            assert.equal(tables.PendingReferrals.length, 8);

            const byId = Object.fromEntries(tables.PendingReferrals.map((p) => [p.id, p]));
            assert.equal(byId.mail_gyeonggi_daum_stale.dismissedBy, '자동 정리');
            assert.ok(byId.mail_gyeonggi_daum_stale.dismissedAt);
            assert.equal(byId.mail_gyeonggi_fw_stale.dismissedBy, '자동 정리');
            assert.ok(byId.mail_gyeonggi_fw_stale.dismissedAt);

            for (const keptId of [
                'mail_gongmun_referral_signal',
                'mail_admin_with_name',
                'mail_admin_with_birth',
                'mail_admin_restored',
                'mail_admin_suicide',
                'mail_admin_locked_gongmun',
            ]) {
                assert.equal(byId[keptId].dismissedAt, undefined, `${keptId} must not be auto-cleaned`);
            }
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('hides unnamed administrative gongmun mails (including Fw: forwards with agency phone and PDF+xlsx) on screen while keeping referral-signaled gongmuns, birthDate/named items, locked gongmuns, and enforcing server-frontend rule parity', async () => {
        const {
            apiClient,
            shouldDisplayUnnamedMailReferral,
            MAIL_REFERRAL_SIGNAL_RE,
            ADMIN_MAIL_SUBJECT_RE,
            normalizeMailSubject,
            isAdministrativeMailSubject,
        } = await loadFrontendModules();

        assert.equal(
            MAIL_REFERRAL_SIGNAL_RE.source,
            MAIL_REFERRAL_SIGNAL_PATTERN.source,
            'utils/clientIdentity.ts MAIL_REFERRAL_SIGNAL_RE must match shared/referralDomain.js MAIL_REFERRAL_SIGNAL_PATTERN',
        );
        assert.equal(
            ADMIN_MAIL_SUBJECT_RE.source,
            ADMIN_MAIL_SUBJECT_PATTERN.source,
            'utils/clientIdentity.ts ADMIN_MAIL_SUBJECT_RE must match shared/referralDomain.js ADMIN_MAIL_SUBJECT_PATTERN',
        );

        const sampleSubjects = [
            '[붙임 공문 전달] 2026년 상반기 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
            'Fw: [붙임 공문 전달] 2026년 상반기 정신건강복지센터 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
            'RE: 전달: [공지] 제2차 실무자 회의 개최 안내',
            '스캔 문서 전달',
            '접수 알림',
            '문서 송부',
        ];
        for (const subject of sampleSubjects) {
            assert.equal(normalizeMailSubject(subject), domainNormalizeMailSubject(subject), subject);
            assert.equal(isAdministrativeMailSubject(subject), domainIsAdministrativeMailSubject(subject), subject);
        }

        const baseGyeonggiPending = {
            id: 'mail_gyeonggi_ui_1',
            source: 'mail',
            isWebsiteReferral: true,
            name: '',
            phone: '031-8008-4320',
            attachments: [
                { name: '공문.pdf', type: 'application/pdf', url: '/attachments/mail-gg/1_공문.pdf' },
                { name: '현황(양식).xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', url: '/attachments/mail-gg/2_현황_양식_.xlsx' },
            ],
            mail: {
                from: '"경기도정신건강복지센터" <gpmhc@daum.net>',
                subject: '[붙임 공문 전달] 2026년 상반기 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
                files: [
                    { name: '공문.pdf', format: 'pdf', analysed: true, locked: false, needsManualReview: true },
                    { name: '현황(양식).xlsx', analysed: false },
                ],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(baseGyeonggiPending), false);
        assert.equal((await apiClient.syncRequest(baseGyeonggiPending, [])).alert, false);

        const forwardedGyeonggiPending = {
            ...baseGyeonggiPending,
            id: 'mail_gyeonggi_ui_fw',
            mail: {
                ...baseGyeonggiPending.mail,
                from: '"김○○" <staff@center.onmicrosoft.com>',
                subject: 'Fw: [붙임 공문 전달] 2026년 상반기 정신건강복지센터 재난 심리지원 담당인력 명단 및 교육 이수 현황 제출 요청(~1/22까지 광역 제출)',
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(forwardedGyeonggiPending), false);
        assert.equal((await apiClient.syncRequest(forwardedGyeonggiPending, [])).alert, false);

        const referralGongmunWithPhone = {
            ...baseGyeonggiPending,
            id: 'mail_referral_gongmun_ui',
            mail: {
                ...baseGyeonggiPending.mail,
                subject: 'Fw: [붙임 공문 전달] 사례관리 대상자 연계 협진 요청',
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(referralGongmunWithPhone), true);
        assert.equal((await apiClient.syncRequest(referralGongmunWithPhone, [])).alert, true);

        const adminSubjectWithBirthDate = {
            ...baseGyeonggiPending,
            id: 'mail_admin_birth_ui',
            birthDate: '1991-04-12',
        };
        assert.equal(shouldDisplayUnnamedMailReferral(adminSubjectWithBirthDate), true);
        assert.equal((await apiClient.syncRequest(adminSubjectWithBirthDate, [])).alert, true);

        const adminSubjectWithName = {
            ...baseGyeonggiPending,
            id: 'mail_admin_named_ui',
            name: '김○○',
        };
        assert.equal((await apiClient.syncRequest(adminSubjectWithName, [])).alert, true);

        const lockedAdminGongmun = {
            ...baseGyeonggiPending,
            id: 'mail_admin_locked_ui',
            mail: {
                ...baseGyeonggiPending.mail,
                files: [{ name: '공문.pdf', format: 'pdf', analysed: true, locked: true, needsManualReview: true }],
            },
        };
        assert.equal(shouldDisplayUnnamedMailReferral(lockedAdminGongmun), true);
        assert.equal((await apiClient.syncRequest(lockedAdminGongmun, [])).alert, true);
    });
});
