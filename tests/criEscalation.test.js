import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findCriEscalations, buildCriNotifications, BULK_ESCALATION_LIMIT } from '../server/referrals/criEscalation.js';

const referral = (id, criLevel, fields = {}) => ({ referralId: id, refNo: `JJ-26-${id}`, name: '홍길동', team: '증진팀', assignee: '김담당', criLevel, ...fields });

describe('findCriEscalations', () => {
    it('reports a referral raised into grade A or B', () => {
        const found = findCriEscalations([referral('1', 'c'), referral('2', 'b'), referral('3', 'd')], [referral('1', 'b'), referral('2', 'a'), referral('3', 'c')]);
        assert.deepEqual(found.map(e => [e.refNo, e.previous, e.criLevel]), [['JJ-26-1', 'c', 'b'], ['JJ-26-2', 'b', 'a']]);
    });

    it('reports a new referral registered at grade A or B', () => {
        const found = findCriEscalations([], [referral('1', 'a'), referral('2', 'c')]);
        assert.deepEqual(found.map(e => [e.refNo, e.previous]), [['JJ-26-1', null]]);
    });

    it('ignores unchanged, lowered and non-crisis changes', () => {
        const before = [referral('1', 'a'), referral('2', 'a'), referral('3', 'b', { assignee: '김담당' })];
        const after = [referral('1', 'a'), referral('2', 'b'), referral('3', 'b', { assignee: '이담당' })];
        assert.deepEqual(findCriEscalations(before, after), []);
    });
});

describe('buildCriNotifications', () => {
    const users = [
        { id: 'admin', role: 'admin', status: 'active', team: '회복팀' },
        { id: 'lead-a', role: 'manager', status: 'active', team: '증진팀' },
        { id: 'lead-b', role: 'manager', status: 'active', team: '회복팀' },
        { id: 'lead-gone', role: 'manager', status: 'suspended', team: '증진팀' },
        { id: 'staff', role: 'user', status: 'active', team: '증진팀' },
    ];
    const escalation = findCriEscalations([referral('1', 'c')], [referral('1', 'b')]);

    it('notifies admins and the managers of the referral team, not the person who made the change', () => {
        const sent = buildCriNotifications({ escalations: escalation, users, actorUserId: 'staff', today: '2026-12-01' });
        assert.deepEqual(sent.map(n => n.recipientUserId), ['admin', 'lead-a']);
        assert.deepEqual(buildCriNotifications({ escalations: escalation, users, actorUserId: 'lead-a', today: '2026-12-01' }).map(n => n.recipientUserId), ['admin']);
    });

    it('links to the referral and never names the client', () => {
        const [n] = buildCriNotifications({ escalations: escalation, users, actorUserId: 'staff', today: '2026-12-01' });
        assert.equal(n.type, 'REFERRAL_CRI_ESCALATED');
        assert.equal(n.relatedEntityType, 'referral');
        assert.equal(n.relatedEntityId, 'JJ-26-1');
        assert.equal(n.priority, 'IMMEDIATE_REVIEW');
        assert.equal(n.createdByUserId, 'staff');
        assert.match(n.safeMessage, /JJ-26-1/);
        assert.match(n.safeMessage, /B등급\(고위험\)/);
        assert.match(n.safeMessage, /김담당/);
        assert.equal(JSON.stringify(n).includes('홍길동'), false);
    });

    it('sends one notification per referral, grade and day to each recipient', () => {
        const first = buildCriNotifications({ escalations: escalation, users, actorUserId: 'staff', today: '2026-12-01' });
        const again = buildCriNotifications({ escalations: escalation, users, actorUserId: 'staff', today: '2026-12-01' });
        assert.deepEqual(first.map(n => n.deduplicationKey), again.map(n => n.deduplicationKey));
        assert.equal(new Set(first.map(n => n.deduplicationKey)).size, first.length);
    });

    it('collapses a bulk import into a single summary per recipient', () => {
        const many = Array.from({ length: BULK_ESCALATION_LIMIT + 1 }, (_, i) => referral(String(i), 'a'));
        const sent = buildCriNotifications({ escalations: findCriEscalations([], many), users, actorUserId: 'staff', today: '2026-12-01' });
        assert.deepEqual(sent.map(n => n.recipientUserId), ['admin', 'lead-a', 'lead-b']);
        assert.equal(sent[0].relatedEntityId, null);
        assert.match(sent[0].safeMessage, new RegExp(`${BULK_ESCALATION_LIMIT + 1}건`));
    });
});
