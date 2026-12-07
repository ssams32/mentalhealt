import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';

function memoryData() {
    const tables = {};
    return { getData: (name, fallback = []) => tables[name] ?? fallback, persistData: async (name, value) => { tables[name] = value; }, tables };
}

describe('createReferralQueue', () => {
    let data, store, attachmentsDir, queue, record;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-queue-'));
        data = memoryData();
        store = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        attachmentsDir = path.join(root, 'attachments');
        queue = createReferralQueue({ getData: data.getData, persistData: data.persistData, attachmentsDir, store });
        record = {
            mailKey: 'abc123',
            subject: '의뢰서 송부',
            from: '보건소 <a@example.test>',
            receivedAt: '2026-11-30T01:00:00.000Z',
            bodyFile: 'body.txt',
            attachments: [
                { fileName: '의뢰서 (홍길동).pdf', storedName: 'attachment-1.pdf', contentType: 'application/pdf', size: 3, analysed: true, format: 'pdf', markdownFile: 'attachment-1.pdf.md', locked: false, needsManualReview: false, passwordSource: 'body' },
                { fileName: '사진.jpg', storedName: 'attachment-2.jpg', contentType: 'image/jpeg', size: 4, analysed: false },
            ],
        };
        store.writeFile('abc123', 'message.eml', 'RAW MAIL');
        store.writeFile('abc123', 'body.txt', '의뢰기관: 이천시 보건소\n담당자 박지원 031-644-0000');
        store.writeFile('abc123', 'attachment-1.pdf', 'PDF');
        store.writeFile('abc123', 'attachment-1.pdf.md', '| 성명 | 홍길동 | 연락처 | 010-1234-5678 |\n| 의뢰일 | 2026-11-28 |');
        store.writeFile('abc123', 'attachment-2.jpg', 'JPEG');
    });

    it('adds one pending referral filled from the attachment and the body', async () => {
        const result = await queue.enqueue(record);
        assert.deepEqual(result, { pendingId: 'mail_abc123', created: true });

        const [pending] = data.tables.PendingReferrals;
        assert.equal(pending.id, 'mail_abc123');
        assert.equal(pending.source, 'mail');
        assert.equal(pending.isWebsiteReferral, true);
        assert.equal(pending.referralStatus, 'PENDING_STAFF_REVIEW');
        assert.equal(pending.name, '홍길동');
        assert.equal(pending.phone, '010-1234-5678');
        assert.equal(pending.agency, '이천시 보건소');
        assert.equal(pending.referralPath, '보건소');
        assert.equal(pending.requestDate, '2026-11-28');
        assert.equal(pending.registrationDate, '2026-11-30');
        assert.equal(pending.mail.subject, '의뢰서 송부');
        assert.deepEqual(pending.mail.evidence.name, { source: '의뢰서 (홍길동).pdf', text: '| 성명 | 홍길동 | 연락처 | 010-1234-5678 |' });
        assert.ok(pending.mail.needsCheck.includes('address'));
    });

    it('copies the attachments, the body and the original mail into the attachment folder', async () => {
        await queue.enqueue(record);
        const [pending] = data.tables.PendingReferrals;

        assert.deepEqual(pending.attachments.map(a => a.name), ['의뢰서 (홍길동).pdf', '사진.jpg', '[메일 본문].txt', '[메일 원본].eml']);
        for (const att of pending.attachments) {
            const [, , folder, encoded] = att.url.split('/');
            assert.equal(folder, 'mail-abc123');
            const onDisk = path.join(attachmentsDir, folder, decodeURIComponent(encoded));
            assert.ok(fs.existsSync(onDisk), att.url);
            assert.equal(decodeURIComponent(encoded), path.basename(decodeURIComponent(encoded)));
            assert.match(decodeURIComponent(encoded), /^[a-z0-9가-힣._\-]+$/i);
        }
        assert.equal(fs.readFileSync(path.join(attachmentsDir, 'mail-abc123', decodeURIComponent(pending.attachments[3].url.split('/')[3])), 'utf8'), 'RAW MAIL');
        assert.deepEqual(pending.mail.files[0], { name: '의뢰서 (홍길동).pdf', format: 'pdf', analysed: true, locked: false, needsManualReview: false, passwordSource: 'body' });
    });

    it('adds a mail only once and leaves an item staff excluded alone', async () => {
        await queue.enqueue(record);
        data.tables.PendingReferrals[0].dismissedAt = '2026-11-30T02:00:00.000Z';
        const again = await queue.enqueue(record);

        assert.deepEqual(again, { pendingId: 'mail_abc123', created: false });
        assert.equal(data.tables.PendingReferrals.length, 1);
        assert.equal(data.tables.PendingReferrals[0].dismissedAt, '2026-11-30T02:00:00.000Z');
    });

    it('still queues a mail whose analysis failed, with the original attached', async () => {
        await queue.enqueue({ mailKey: 'abc123', subject: '깨진 메일', from: '', receivedAt: record.receivedAt, status: 'failed', attachments: [] });
        const [pending] = data.tables.PendingReferrals;

        assert.equal(pending.mail.failed, true);
        assert.deepEqual(pending.attachments.map(a => a.name), ['[메일 원본].eml']);
        assert.equal(pending.name, undefined);
    });

    it('skips an empty non-referral mail even when requestDate is filled from receivedAt or a date label', async () => {
        store.writeFile('empty01', 'message.eml', 'RAW NOTICE');
        store.writeFile('empty01', 'body.txt', '[법적 변경사항] 서비스별 약관 업데이트 안내입니다.\n작성일: 2026-12-02');
        store.writeFile('empty01', 'attachment-1.pdf', 'PDF');
        store.writeFile('empty01', 'attachment-1.pdf.md', '약관 개정 안내문 본문 텍스트입니다. 의뢰 항목은 없습니다.');

        const result = await queue.enqueue({
            mailKey: 'empty01',
            subject: '[법적 변경사항] 서비스별 약관 업데이트',
            from: '안내팀 <notice@example.test>',
            receivedAt: '2026-12-02T03:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [
                { fileName: '약관안내.pdf', storedName: 'attachment-1.pdf', contentType: 'application/pdf', size: 10, analysed: true, format: 'pdf', markdownFile: 'attachment-1.pdf.md', locked: false, needsManualReview: false },
            ],
        });

        assert.equal(result.created, false);
        assert.equal(result.notReferral, true);
        assert.equal(result.pendingId, null);
        assert.deepEqual(data.getData('PendingReferrals', []), []);
        assert.equal(fs.existsSync(path.join(attachmentsDir, 'mail-empty01')), false);
    });

    it('skips mail from noreply, no-reply and donotreply senders without false positives on regular senders', async () => {
        const noreplySenders = [
            'Google Cloud <CloudPlatform-noreply@google.com>',
            'no-reply@example.test',
            '알림 <donotreply@example.test>',
            '안내 <do-not-reply@example.test>',
        ];
        for (const [idx, from] of noreplySenders.entries()) {
            const key = `nr_${idx}`;
            store.writeFile(key, 'message.eml', 'RAW NOREPLY');
            store.writeFile(key, 'body.txt', '연락처: 02-0000-0000\n주소: 서울특별시 테스트구 테스트로 1');
            const res = await queue.enqueue({
                mailKey: key,
                subject: '자동 발송 공지',
                from,
                receivedAt: '2026-12-02T03:00:00.000Z',
                status: 'parsed',
                bodyFile: 'body.txt',
                attachments: [],
            });
            assert.equal(res.notReferral, true, `expected noreply skip for ${from}`);
            assert.equal(res.created, false);
        }
        assert.deepEqual(data.getData('PendingReferrals', []), []);

        store.writeFile('ok_sender', 'message.eml', 'RAW OK');
        store.writeFile('ok_sender', 'body.txt', '성명: 홍길동');
        const okRes = await queue.enqueue({
            mailKey: 'ok_sender',
            subject: '의뢰',
            from: '담당자 <reply@agency.example.test>',
            receivedAt: '2026-12-02T03:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });
        assert.equal(okRes.created, true);
        assert.equal(data.tables.PendingReferrals.length, 1);
    });

    it('queues a real referral even when only partial fields (e.g. name and phone) are present', async () => {
        store.writeFile('partial01', 'message.eml', 'RAW PARTIAL');
        store.writeFile('partial01', 'body.txt', '대상자: 홍길동\n연락처: 010-0000-0000');

        const result = await queue.enqueue({
            mailKey: 'partial01',
            subject: '상담 의뢰 건',
            from: '이천시보건소 <staff@example.test>',
            receivedAt: '2026-12-05T01:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });

        assert.deepEqual(result, { pendingId: 'mail_partial01', created: true });
        assert.equal(data.tables.PendingReferrals.length, 1);
        assert.equal(data.tables.PendingReferrals[0].name, '홍길동');
        assert.equal(data.tables.PendingReferrals[0].phone, '010-0000-0000');
    });

    it('queues a mail with a locked or manual-review attachment even when all extracted fields are empty', async () => {
        store.writeFile('locked01', 'message.eml', 'RAW LOCKED');
        store.writeFile('locked01', 'body.txt', '첨부파일 확인 부탁드립니다.');
        store.writeFile('locked01', 'attachment-1.pdf', 'LOCKED PDF');
        store.writeFile('locked01', 'attachment-1.pdf.md', '');

        const result = await queue.enqueue({
            mailKey: 'locked01',
            subject: '의뢰서 송부',
            from: '유관기관 <staff@example.test>',
            receivedAt: '2026-12-05T02:00:00.000Z',
            status: 'needs_review',
            bodyFile: 'body.txt',
            attachments: [
                {
                    fileName: '암호의뢰서.pdf',
                    storedName: 'attachment-1.pdf',
                    contentType: 'application/pdf',
                    size: 100,
                    analysed: true,
                    format: 'pdf',
                    markdownFile: 'attachment-1.pdf.md',
                    locked: true,
                    needsManualReview: true,
                    error: 'PDF_PASSWORD_NOT_FOUND',
                },
            ],
        });

        assert.deepEqual(result, { pendingId: 'mail_locked01', created: true });
        assert.equal(data.tables.PendingReferrals.length, 1);
        assert.equal(data.tables.PendingReferrals[0].mail.files[0].locked, true);
    });

    it('queues a noreply mail with a locked attachment — unreadable attachment beats the noreply skip', async () => {
        store.writeFile('nr_locked01', 'message.eml', 'RAW NR LOCKED');
        store.writeFile('nr_locked01', 'body.txt', '첨부파일 확인 부탁드립니다.');
        store.writeFile('nr_locked01', 'attachment-1.pdf', 'LOCKED PDF');
        store.writeFile('nr_locked01', 'attachment-1.pdf.md', '');

        const result = await queue.enqueue({
            mailKey: 'nr_locked01',
            subject: '의뢰서 송부',
            from: '시스템 <noreply@example.test>',
            receivedAt: '2026-12-05T02:00:00.000Z',
            status: 'needs_review',
            bodyFile: 'body.txt',
            attachments: [
                {
                    fileName: '암호의뢰서.pdf',
                    storedName: 'attachment-1.pdf',
                    contentType: 'application/pdf',
                    size: 100,
                    analysed: true,
                    format: 'pdf',
                    markdownFile: 'attachment-1.pdf.md',
                    locked: true,
                    needsManualReview: true,
                    error: 'PDF_PASSWORD_NOT_FOUND',
                },
            ],
        });

        assert.deepEqual(result, { pendingId: 'mail_nr_locked01', created: true });
        assert.equal(data.tables.PendingReferrals.length, 1);
        assert.equal(data.tables.PendingReferrals[0].mail.files[0].locked, true);
    });
});
