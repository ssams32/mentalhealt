import express from 'express';
import { canAssignTeam, isActive, normalizeSettings, staffAssignTeams } from './policy.js';

const PENDING = 'PendingReferrals';
const SETTINGS = 'IntakeAssignmentSettings';
const STAFF_FIELDS = ['assignedStaffId', 'assignedStaffName', 'assignedStaffBy', 'assignedStaffAt'];
const TEAM_FIELDS = ['assignedTeam', 'assignedTeamBy', 'assignedTeamAt'];

const without = (item, fields) => Object.fromEntries(Object.entries(item).filter(([key]) => !fields.includes(key)));

/**
 * Assignment of new (pending) referrals: someone allowed by the admin setting picks the team,
 * then that team's manager picks the staff member who will review and register it.
 * Routes: GET/PUT /settings, PUT /pending/:id/team ({ team | null }), PUT /pending/:id/staff ({ userId | null }).
 * Notifications carry no client details.
 */
export function createIntakeAssignment({ getData, persistData, requireAuth, requireAdmin, getTeams, notificationRepository }) {
    const settings = () => normalizeSettings(getData(SETTINGS, null));
    const users = () => getData('Users', []);

    async function updatePending(id, change) {
        const list = getData(PENDING, []);
        const index = list.findIndex(item => item && item.id === id);
        const updated = change(list[index]);
        await persistData(PENDING, list.map((item, i) => (i === index ? updated : item)));
        return updated;
    }

    const findPending = (id) => getData(PENDING, []).find(item => item && item.id === id);

    async function notify(recipients, actorId, notification) {
        for (const recipient of recipients.filter(u => isActive(u) && u.id !== actorId)) {
            await notificationRepository.createNotification({
                ...notification,
                recipientUserId: recipient.id,
                relatedEntityType: 'pendingReferral',
                priority: 'PRIORITY_REVIEW',
                createdByUserId: actorId,
                deduplicationKey: `${notification.deduplicationKey}:${recipient.id}`,
            });
        }
    }

    const router = express.Router();

    router.get('/settings', requireAuth, (req, res) => {
        const teams = getTeams();
        res.json({
            settings: settings(),
            teams,
            me: { canAssignTeam: canAssignTeam(req.auth, settings()), staffAssignTeams: staffAssignTeams(req.auth, teams) },
        });
    });

    router.put('/settings', requireAdmin, async (req, res) => {
        const next = normalizeSettings(req.body);
        const activeIds = new Set(users().filter(isActive).map(u => u.id));
        if (next.teamAssignerIds.some(id => !activeIds.has(id))) {
            return res.status(400).json({ error: '재직 중인 직원만 팀 배정 담당으로 지정할 수 있습니다.' });
        }
        await persistData(SETTINGS, next);
        res.json({ settings: next });
    });

    router.put('/pending/:id/team', requireAuth, async (req, res) => {
        if (!canAssignTeam(req.auth, settings())) return res.status(403).json({ error: '팀 배정 권한이 없습니다.' });
        const team = req.body?.team ?? null;
        if (team !== null && !getTeams().includes(team)) return res.status(400).json({ error: '등록되지 않은 팀입니다.' });
        const current = findPending(req.params.id);
        if (!current) return res.status(404).json({ error: '신규 의뢰를 찾을 수 없습니다.' });
        if (team === (current.assignedTeam ?? null)) return res.json({ item: current });

        const at = new Date().toISOString();
        const item = await updatePending(current.id, (pending) => ({
            ...without(pending, [...TEAM_FIELDS, ...STAFF_FIELDS]),
            ...(team ? { assignedTeam: team, assignedTeamBy: req.auth.id, assignedTeamAt: at } : {}),
        }));
        if (team) {
            await notify(users().filter(u => u.role === 'manager' && u.team === team), req.auth.id, {
                type: 'REFERRAL_TEAM_ASSIGNED',
                relatedEntityId: item.id,
                safeTitle: '신규 의뢰 팀 배정',
                safeMessage: `신규 의뢰 1건이 ${team}에 배정되었습니다. 담당자를 지정해 주세요.`,
                deduplicationKey: `intake-team:${item.id}:${at}`,
            });
        }
        res.json({ item });
    });

    router.put('/pending/:id/staff', requireAuth, async (req, res) => {
        const current = findPending(req.params.id);
        if (!current) return res.status(404).json({ error: '신규 의뢰를 찾을 수 없습니다.' });
        if (!current.assignedTeam) return res.status(409).json({ error: '팀을 먼저 배정해야 합니다.' });
        if (!staffAssignTeams(req.auth, getTeams()).includes(current.assignedTeam)) {
            return res.status(403).json({ error: '이 팀의 담당자를 지정할 권한이 없습니다.' });
        }
        const userId = req.body?.userId ?? null;
        const staff = userId === null ? null : users().find(u => u && u.id === userId);
        if (userId !== null && (!isActive(staff) || staff.team !== current.assignedTeam)) {
            return res.status(400).json({ error: '배정된 팀에 소속된 재직 직원만 담당자로 지정할 수 있습니다.' });
        }

        const at = new Date().toISOString();
        const item = await updatePending(current.id, (pending) => ({
            ...without(pending, STAFF_FIELDS),
            ...(staff ? { assignedStaffId: staff.id, assignedStaffName: staff.name, assignedStaffBy: req.auth.id, assignedStaffAt: at } : {}),
        }));
        if (staff) {
            await notify([staff], req.auth.id, {
                type: 'REFERRAL_STAFF_ASSIGNED',
                relatedEntityId: item.id,
                safeTitle: '신규 의뢰 담당 배정',
                safeMessage: '신규 의뢰 1건의 담당자로 지정되었습니다. 홈 화면 신규 의뢰에서 확인해 등록해 주세요.',
                deduplicationKey: `intake-staff:${item.id}:${at}`,
            });
        }
        res.json({ item });
    });

    return { router };
}
