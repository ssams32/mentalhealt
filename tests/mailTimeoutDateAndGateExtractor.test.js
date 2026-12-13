import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createOutlookTokenProvider } from '../server/mail-intake/outlookToken.js';
import { createImapMailSource, describeMailError } from '../server/mail-intake/mailSource.js';
import { runMailCycle } from '../server/mail-intake/intake.js';
import { createMailIntake } from '../server/mail-intake/index.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { extractReferral } from '../server/mail-intake/referralExtractor.js';
import { createReferralQueue, hasReferralContent } from '../server/mail-intake/referralQueue.js';
import { SUICIDE_MAIL_KEYWORDS, matchSuicideKeywords, hasSuicideKeyword } from '../server/mail-intake/suicideKeywords.js';

function memoryData() {
    const tables = {};
    return {
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        tables,
    };
}

function makeSimpleEml({ messageId, from = 'staff@example.test', subject = '의뢰서', dateHeader = 'Wed, 2 Dec 2026 09:00:00 +0900', body = '성명: 홍길동\n연락처: 010-0000-0000' }) {
    return Buffer.from([
        `Message-ID: <${messageId}>`,
        `From: ${from}`,
        'To: center@example.test',
        `Subject: ${subject}`,
        `Date: ${dateHeader}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        body,
        '',
    ].join('\r\n'));
}

describe('#16 mail intake timeouts and poison Date header resilience', () => {
    it('times out hanging OAuth token fetch with TOKEN_FAILED and never leaks clientSecret', async () => {
        let aborted = false;
        const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
                aborted = true;
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                reject(err);
            });
        });
        const provider = createOutlookTokenProvider({
            tenantId: 'tenant-test',
            clientId: 'client-test',
            clientSecret: 'super-secret-value-123',
            fetch: hangingFetch,
            timeoutMs: 40,
        });

        await assert.rejects(
            provider.getToken(),
            (err) => err.code === 'TOKEN_FAILED' && !String(err.message).includes('super-secret-value-123'),
        );
        assert.equal(aborted, true);
    });

    it('times out hanging IMAP client operation, closes client, and maps error to NETWORK', async () => {
        let closed = false;
        class HangingImapClient {
            constructor(opts) {
                this.opts = opts;
            }
            async connect() {
                return new Promise(() => {});
            }
            close() {
                closed = true;
            }
            async logout() {}
        }

        const source = createImapMailSource({
            id: 'gmail',
            host: 'imap.example.test',
            port: 993,
            mailbox: '의뢰서',
            getAuth: async () => ({ user: 'u', pass: 'p' }),
            connectTimeoutMs: 25,
            socketTimeoutMs: 25,
            operationTimeoutMs: 40,
            ClientClass: HangingImapClient,
        });

        await assert.rejects(
            source.fetchNew(null),
            (err) => err.code === 'ETIMEDOUT' && describeMailError(err) === 'NETWORK',
        );
        assert.equal(closed, true);
    });

    it('releases running lock in createMailIntake when a cycle hangs so subsequent runs proceed', async () => {
        const data = memoryData();
        let shouldHang = true;
        const createSource = (id) => ({
            id,
            async fetchNew() {
                if (shouldHang) return new Promise(() => {});
                return {
                    messages: [{ uid: 1, raw: makeSimpleEml({ messageId: 'after-hang@test' }) }],
                    cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 1 },
                };
            },
            async testConnection() { return { messages: 1 }; },
        });

        const intake = createMailIntake({
            dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-timeout-dir-')),
            attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-timeout-att-')),
            getData: data.getData,
            persistData: data.persistData,
            requireAuth: (_req, _res, next) => next(),
            requireAdmin: (_req, _res, next) => next(),
            env: { GMAIL_IMAP_USER: 'center@gmail.com', GMAIL_APP_PASSWORD: 'fake-app-password' },
            logger: { info() {}, warn() {}, error() {} },
            createSource,
            parse: async () => ({ format: 'pdf', markdown: '', pageCount: 1, elapsedMs: 1, usedOcr: false, needsManualReview: false, locked: false }),
            sourceTimeoutMs: 50,
            cycleTimeoutMs: 3000,
        });

        const app = express();
        app.use(express.json());
        app.use('/api/mail-intake', intake.router);
        const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        const base = `http://127.0.0.1:${server.address().port}/api/mail-intake`;
        try {
            await fetch(`${base}/providers/gmail`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: true, folder: '의뢰서' }),
            });

            const firstRun = await (await fetch(`${base}/run`, { method: 'POST' })).json();
            assert.equal(firstRun.summary.sourceErrors.gmail, 'NETWORK');

            const statusAfterHang = await (await fetch(`${base}/status`)).json();
            assert.equal(statusAfterHang.running, false);

            shouldHang = false;
            const secondRun = await (await fetch(`${base}/run`, { method: 'POST' })).json();
            assert.equal(secondRun.summary.fetched, 1);
            assert.equal(secondRun.summary.processed, 1);
            assert.equal(data.getData('PendingReferrals', []).length, 1);
        } finally {
            server.close();
        }
    });

    it('processes mails with malformed Date headers and isolates corrupt messages while advancing IMAP cursor', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-bad-date-'));
        const data = memoryData();
        const store = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        const queue = createReferralQueue({
            getData: data.getData,
            persistData: data.persistData,
            attachmentsDir: path.join(root, 'attachments'),
            store,
        });

        const badDateEml = makeSimpleEml({
            messageId: 'bad-date-1@test',
            dateHeader: '99/99/9999 99:99:99 INVALID',
            body: '성명: 가짜일\n연락처: 010-0000-0001',
        });
        const validFollowupEml = makeSimpleEml({
            messageId: 'valid-after-bad@test',
            dateHeader: 'Thu, 3 Dec 2026 10:00:00 +0900',
            body: '성명: 가짜이\n연락처: 010-0000-0002',
        });

        const source = {
            id: 'gmail',
            async fetchNew() {
                return {
                    messages: [
                        { uid: 10, raw: badDateEml, receivedAt: new Date('Invalid Date') },
                        { uid: 11, raw: validFollowupEml },
                    ],
                    cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 11 },
                };
            },
        };

        const summary = await runMailCycle({
            sources: [source],
            store,
            parse: async () => ({ format: 'pdf', markdown: '', pageCount: 1, elapsedMs: 1, usedOcr: false, needsManualReview: false, locked: false }),
            queue,
            logger: { info() {}, warn() {}, error() {} },
        });

        assert.equal(summary.fetched, 2);
        assert.equal(summary.processed, 2);
        assert.deepEqual(store.cursor('gmail'), { mailbox: '의뢰서', uidValidity: '1', lastUid: 11 });
        const pending = data.getData('PendingReferrals', []);
        assert.equal(pending.length, 2);
        assert.deepEqual(pending.map(p => p.name).sort(), ['가짜이', '가짜일']);
        for (const item of pending) {
            assert.equal(Number.isNaN(new Date(item.externalReceivedAt).getTime()), false);
        }
    });
});

describe('#14 referralExtractor parenthesized labels, horizontal header tables, and verification gate', () => {
    const RECEIVED_AT = '2026-12-10T01:00:00.000Z';

    it('extracts parenthesized and bracketed labels while keeping guardian/requester phones separate', () => {
        const docText = [
            '| 성명(한글) | 김가짜 | 생년월일(나이) | 1992.04.15 (34세) |',
            '| 연락처(보호자) | 010-9999-0000 | 연락처(본인) | 010-1111-2222 |',
            '| 연락처(담당자) | 031-644-0000 | 주소(실거주지) | 경기도 이천시 가짜로 10 |',
            '의뢰사유[주호소]: 우울감 및 대인기피 상담 연계 요청',
        ].join('\n');

        const { fields } = extractReferral({
            documents: [{ source: 'referral.pdf', text: docText }],
            receivedAt: RECEIVED_AT,
        });

        assert.equal(fields.name, '김가짜');
        assert.equal(fields.birthDate, '1992-04-15');
        assert.equal(fields.age, 34);
        assert.equal(fields.phone, '010-1111-2222');
        assert.equal(fields.requesterPhone, '031-644-0000');
        assert.equal(fields.address, '경기도 이천시 가짜로 10');
        assert.equal(fields.reason, '우울감 및 대인기피 상담 연계 요청');
    });

    it('extracts horizontal header tables including leading row numbers and blank middle cells', () => {
        const horizontalTable = [
            '| 의뢰기관 | 가짜대학교병원 | 담당자 | 박가짜 |',
            '|---|---|---|---|',
            '| 연번 | 성명(한글) | 생년월일 | 연락처(본인) | 거주지 | 의뢰사유 |',
            '|---|---|---|---|---|---|',
            '| 1 | 이가짜 |  | 010-2222-3333 | 경기도 이천시 테스트길 5 | 퇴원 후 지역사회 정신건강 연계 |',
        ].join('\n');

        const { fields } = extractReferral({
            documents: [{ source: 'emr-table.pdf', text: horizontalTable }],
            receivedAt: RECEIVED_AT,
        });

        assert.equal(fields.agency, '가짜대학교병원');
        assert.equal(fields.requesterName, '박가짜');
        assert.equal(fields.name, '이가짜');
        assert.equal(fields.birthDate, undefined);
        assert.equal(fields.phone, '010-2222-3333');
        assert.equal(fields.address, '경기도 이천시 테스트길 5');
        assert.equal(fields.reason, '퇴원 후 지역사회 정신건강 연계');
    });

    it('matches bereaved suicide keywords while preserving SUICIDE_MAIL_KEYWORDS export', () => {
        assert.deepEqual(SUICIDE_MAIL_KEYWORDS, ['자살시도', '시도자유가족']);
        assert.equal(hasSuicideKeyword('자살유족 원스톱 서비스 의뢰'), true);
        assert.equal(hasSuicideKeyword('유가족 심리지원 연계'), true);
        const match = matchSuicideKeywords({
            subject: '[긴급] 자살유족 원스톱 서비스 의뢰 건',
            documents: [{ source: '메일 본문', text: '첨부 문서 확인 부탁드립니다.' }],
        });
        assert.equal(match.matched, true);
        assert.ok(match.matchedKeywords.includes('자살유족'));
    });

    it('allows hospital/e-fax no-reply referrals, blocks requesterPhone-only notices, queues bereaved mails, and preserves restored items on cleanup', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-gate-14-'));
        const data = memoryData();
        const store = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        const queue = createReferralQueue({
            getData: data.getData,
            persistData: data.persistData,
            attachmentsDir: path.join(root, 'attachments'),
            store,
        });

        assert.equal(hasReferralContent({ requesterPhone: '031-000-0000', agency: '가짜시청' }), false);

        store.writeFile('gongmun_req_phone', 'message.eml', 'RAW');
        store.writeFile('gongmun_req_phone', 'body.txt', '의뢰기관: 가짜시청\n담당자 연락처: 031-000-0000\n정신건강 홍보 협조 공문입니다.');
        const gongmunRes = await queue.enqueue({
            mailKey: 'gongmun_req_phone',
            subject: '2026년 정신건강 홍보 협조 요청',
            from: '가짜시청 <official@example.test>',
            receivedAt: RECEIVED_AT,
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });
        assert.equal(gongmunRes.notReferral, true);

        store.writeFile('hospital_noreply', 'message.eml', 'RAW');
        store.writeFile('hospital_noreply', 'body.txt', '협진 의뢰서가 자동 발송되었습니다.');
        store.writeFile('hospital_noreply', 'attachment-1.pdf', 'PDF');
        store.writeFile('hospital_noreply', 'attachment-1.pdf.md', '| 성명(한글) | 생년월일 | 연락처(본인) |\n|---|---|---|\n| 최가짜 | 1988-07-20 | 010-3333-4444 |');
        const hospitalRes = await queue.enqueue({
            mailKey: 'hospital_noreply',
            subject: '[협진의뢰] 퇴원환자 지역사회 연계',
            from: '가짜대병원 EMR <no-reply@hospital.example.test>',
            receivedAt: RECEIVED_AT,
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [
                { fileName: '협진의뢰서.pdf', storedName: 'attachment-1.pdf', contentType: 'application/pdf', size: 10, analysed: true, format: 'pdf', markdownFile: 'attachment-1.pdf.md', locked: false, needsManualReview: false },
            ],
        });
        assert.equal(hospitalRes.created, true);

        store.writeFile('bereaved_mail', 'message.eml', 'RAW');
        store.writeFile('bereaved_mail', 'body.txt', '원스톱 지원 연계 요청드립니다.');
        const bereavedRes = await queue.enqueue({
            mailKey: 'bereaved_mail',
            subject: '자살유족 원스톱 서비스 의뢰',
            from: '유관기관 <agency@example.test>',
            receivedAt: RECEIVED_AT,
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });
        assert.equal(bereavedRes.created, true);
        const bereavedItem = data.getData('PendingReferrals', []).find(p => p.id === 'mail_bereaved_mail');
        assert.equal(bereavedItem.isSuicideCandidate, true);
        assert.equal(bereavedItem.intakeTarget, 'suicide_attempter');

        data.tables.PendingReferrals.push({
            id: 'mail_restored_legacy',
            source: 'mail',
            name: '',
            agency: '가짜기관',
            restoredAt: '2026-12-11T00:00:00.000Z',
            restoredBy: 'admin',
            mail: { files: [] },
        });
        const cleaned = await queue.cleanupStaleMailPending();
        assert.equal(cleaned, 0);
        const restoredItem = data.getData('PendingReferrals', []).find(p => p.id === 'mail_restored_legacy');
        assert.equal(restoredItem.dismissedAt, undefined);
    });
});
