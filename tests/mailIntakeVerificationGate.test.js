import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue, hasReferralContent } from '../server/mail-intake/referralQueue.js';

// 2026-12-12 jun 결정: 메일은 의뢰 내용을 검수해서, 대상자 정보가 없으면 가져오지 않는다.
// 자살시도자·시도자 유가족 건은 내용과 무관하게 자살 검토함에 남겨 직원이 확인한다.
// 옛 대기 건도 같은 기준으로 '의뢰 아님' 제외 정리하되 되돌릴 수 있게 한다.
function memoryData() {
    const tables = {};
    return { getData: (name, fallback = []) => tables[name] ?? fallback, persistData: async (name, value) => { tables[name] = value; }, tables };
}

describe('메일 의뢰 내용 검수', () => {
    let data, store, queue;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-gate-'));
        data = memoryData();
        store = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        queue = createReferralQueue({ getData: data.getData, persistData: data.persistData, attachmentsDir: path.join(root, 'attachments'), store });
    });

    function seedMail(mailKey, { body = '', attachmentText = null, locked = false } = {}) {
        store.writeFile(mailKey, 'message.eml', 'RAW MAIL');
        store.writeFile(mailKey, 'body.txt', body);
        const attachments = [];
        if (attachmentText !== null || locked) {
            store.writeFile(mailKey, 'attachment-1.hwp', 'HWP');
            if (attachmentText !== null) store.writeFile(mailKey, 'attachment-1.hwp.md', attachmentText);
            attachments.push({
                fileName: '문서.hwp', storedName: 'attachment-1.hwp', contentType: 'application/octet-stream',
                size: 3, analysed: !locked, format: 'hwp',
                ...(attachmentText !== null ? { markdownFile: 'attachment-1.hwp.md' } : {}),
                locked, needsManualReview: locked,
            });
        }
        return attachments;
    }

    function record(mailKey, subject, attachments) {
        return {
            mailKey, subject, from: '기관 <a@example.test>',
            receivedAt: '2026-12-12T01:00:00.000Z', status: 'parsed', bodyFile: 'body.txt', attachments,
        };
    }

    it('기관명·담당자만 읽힌 공문 메일은 가져오지 않는다', async () => {
        const attachments = seedMail('gongmun1', {
            body: '의뢰기관: 이천시청\n담당자 김철수\n사업 안내 공문을 송부합니다.',
            attachmentText: '2026년 정신건강사업 안내문입니다. 각 기관에서는 협조하여 주시기 바랍니다.',
        });
        const result = await queue.enqueue(record('gongmun1', '2026년 사업 안내 공문 송부', attachments));
        assert.equal(result.notReferral, true);
        assert.equal(result.created, false);
        assert.deepEqual(data.getData('PendingReferrals', []), []);
    });

    it('제목이 의뢰 건이어도 첨부·본문에 대상자 정보가 없으면 가져오지 않는다', async () => {
        const attachments = seedMail('uireoi1', {
            body: '의뢰기관: 보건소\n첨부 확인 부탁드립니다.',
            attachmentText: '공문 본문입니다. 대상자 정보는 없습니다.',
        });
        const result = await queue.enqueue(record('uireoi1', '의뢰 건 송부', attachments));
        assert.equal(result.notReferral, true);
        assert.deepEqual(data.getData('PendingReferrals', []), []);
    });

    it('성명이 읽힌 의뢰 메일은 가져온다', async () => {
        const attachments = seedMail('referral1', {
            body: '의뢰서 송부합니다.',
            attachmentText: '| 성명 | 홍길동 | 연락처 | 010-1234-5678 |',
        });
        const result = await queue.enqueue(record('referral1', '의뢰서 송부', attachments));
        assert.equal(result.created, true);
        assert.equal(data.tables.PendingReferrals[0].name, '홍길동');
    });

    it('성명은 못 읽어도 연락처가 읽히면 가져온다', async () => {
        const attachments = seedMail('phone1', {
            body: '의뢰서 송부합니다.',
            attachmentText: '| 연락처 | 010-9876-5432 |',
        });
        const result = await queue.enqueue(record('phone1', '의뢰서 송부', attachments));
        assert.equal(result.created, true);
        assert.equal(data.tables.PendingReferrals[0].phone, '010-9876-5432');
    });

    it('첨부가 잠겨 내용을 확인할 수 없으면 가져와 직원이 확인하게 한다', async () => {
        const attachments = seedMail('locked1', { body: '의뢰서 송부합니다.', locked: true });
        const result = await queue.enqueue(record('locked1', '의뢰서 송부', attachments));
        assert.equal(result.created, true);
        assert.equal(data.tables.PendingReferrals.length, 1);
    });

    it('시도자 유가족 제목은 내용이 없어도 자살 검토함에 남긴다', async () => {
        const attachments = seedMail('family1', { body: '첨부 확인 바랍니다.' });
        const result = await queue.enqueue(record('family1', '시도자 유가족 상담 안내', attachments));
        assert.equal(result.created, true);
        const [pending] = data.tables.PendingReferrals;
        assert.equal(pending.isSuicideCandidate, true);
        assert.equal(pending.intakeTarget, 'suicide_attempter');
    });

    it('hasReferralContent는 대상자 정보만 의뢰 내용으로 본다', () => {
        assert.equal(hasReferralContent({ name: '홍길동' }), true);
        assert.equal(hasReferralContent({ phone: '010-1234-5678' }), true);
        assert.equal(hasReferralContent({ birthDate: '1990-01-01' }), true);
        assert.equal(hasReferralContent({ agency: '보건소', reason: '상담 필요', requesterName: '김철수', address: '이천시' }), false);
        assert.equal(hasReferralContent({ name: '  ' }), false);
        assert.equal(hasReferralContent({}), false);
    });

    it('옛 대기 건 중 의뢰 내용 없는 일반 메일만 자동 정리로 제외한다', async () => {
        data.tables.PendingReferrals = [
            { id: 'mail_old1', source: 'mail', name: '', agency: '이천시청', mail: { files: [{ name: '공문.hwp', analysed: true, locked: false, needsManualReview: false }] } },
            { id: 'mail_old2', source: 'mail', name: '홍길동', mail: { files: [] } },
            { id: 'mail_old3', source: 'mail', name: '', phone: '010-1234-5678', mail: { files: [] } },
            { id: 'mail_old4', source: 'mail', name: '', isSuicideCandidate: true, intakeTarget: 'suicide_attempter', mail: { files: [] } },
            { id: 'mail_old5', source: 'mail', name: '', mail: { files: [{ name: '의뢰서.hwp', analysed: false, locked: true, needsManualReview: true }] } },
            { id: 'mail_old6', source: 'mail', name: '', mail: { failed: true, files: [] } },
            { id: 'mail_old7', source: 'mail', name: '', dismissedAt: '2026-12-01T00:00:00.000Z', dismissedBy: 'u1', mail: { files: [] } },
            { id: 'web_old8', source: 'website', name: '', mail: undefined },
        ];
        const cleaned = await queue.cleanupStaleMailPending();
        assert.equal(cleaned, 1);
        const byId = Object.fromEntries(data.tables.PendingReferrals.map(p => [p.id, p]));
        assert.equal(byId.mail_old1.dismissedBy, '자동 정리');
        assert.ok(byId.mail_old1.dismissedAt);
        for (const id of ['mail_old2', 'mail_old3', 'mail_old4', 'mail_old5', 'mail_old6', 'web_old8']) {
            assert.equal(byId[id].dismissedAt, undefined, id);
        }
        assert.equal(byId.mail_old7.dismissedBy, 'u1');
        // 다시 실행해도 더 정리되지 않는다 (멱등)
        assert.equal(await queue.cleanupStaleMailPending(), 0);
    });
});
