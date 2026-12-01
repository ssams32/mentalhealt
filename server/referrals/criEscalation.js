const CRI_ORDER = ['a', 'b', 'c', 'd', 'e'];
const CRISIS_LEVELS = new Set(['a', 'b']);
const CRI_LABELS = { a: 'A등급(위기)', b: 'B등급(고위험)' };
const NOTIFICATION_TYPE = 'REFERRAL_CRI_ESCALATED';

export const BULK_ESCALATION_LIMIT = 10;

const rank = (level) => {
    const index = CRI_ORDER.indexOf(level);
    return index < 0 ? CRI_ORDER.length : index;
};

/** Referrals that became grade A or B in this change: newly registered there, or raised from a lower grade. */
export function findCriEscalations(before, after) {
    const previousById = new Map(before.filter(Boolean).map(r => [r.referralId, r]));
    return after
        .filter(r => r && CRISIS_LEVELS.has(r.criLevel))
        .filter(r => !previousById.has(r.referralId) || rank(r.criLevel) < rank(previousById.get(r.referralId).criLevel))
        .map(r => ({
            refNo: r.refNo,
            team: r.team,
            assignee: r.assignee || '',
            criLevel: r.criLevel,
            previous: previousById.get(r.referralId)?.criLevel ?? null,
        }));
}

/**
 * In-app notifications for escalations: to active admins and the active managers of the referral's
 * team, except whoever made the change. Messages carry the referral number and assignee only.
 * More than BULK_ESCALATION_LIMIT escalations in one change (an import) become one summary each.
 */
export function buildCriNotifications({ escalations, users, actorUserId, today }) {
    const active = users.filter(u => u && u.status === 'active' && u.id !== actorUserId);
    const admins = active.filter(u => u.role === 'admin');
    const managers = active.filter(u => u.role === 'manager');
    const common = { type: NOTIFICATION_TYPE, relatedEntityType: 'referral', priority: 'IMMEDIATE_REVIEW', createdByUserId: actorUserId || 'system' };

    if (escalations.length > BULK_ESCALATION_LIMIT) {
        return [...admins, ...managers].map(user => ({
            ...common,
            recipientUserId: user.id,
            relatedEntityId: null,
            safeTitle: '위기등급 A·B 의뢰 다수 등록',
            safeMessage: `위기등급 A·B 의뢰 ${escalations.length}건이 한꺼번에 등록·변경되었습니다. 의뢰 관리에서 확인해 주세요.`,
            deduplicationKey: `cri-bulk:${today}:${escalations.length}:${user.id}`,
        }));
    }

    return escalations.flatMap(escalation => {
        const recipients = [...admins, ...managers.filter(u => u.team === escalation.team)];
        const change = escalation.previous ? '위기등급이 올라갔습니다' : '새로 등록되었습니다';
        return recipients.map(user => ({
            ...common,
            recipientUserId: user.id,
            relatedEntityId: escalation.refNo,
            safeTitle: `위기등급 ${CRI_LABELS[escalation.criLevel]} 의뢰`,
            safeMessage: `${escalation.refNo} 의뢰가 ${CRI_LABELS[escalation.criLevel]}으로 ${change}. (담당: ${escalation.assignee || '미지정'})`,
            deduplicationKey: `cri:${escalation.refNo}:${escalation.criLevel}:${today}:${user.id}`,
        }));
    });
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Sends the notifications for one committed referral change. */
export async function notifyCriEscalations({ before, after, actorUserId, users, notificationRepository }) {
    const escalations = findCriEscalations(before, after);
    if (escalations.length === 0) return;
    const today = new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
    for (const notification of buildCriNotifications({ escalations, users, actorUserId, today })) {
        await notificationRepository.createNotification(notification);
    }
}
