import { createAsyncRouter } from '../http/asyncRouter.js';
import { canAssignTeam, isActive, normalizeSettings, staffAssignTeams } from './policy.js';
import { mutatePendingReferrals } from '../referrals/pendingReferralsMutex.js';
import { canBeSuicideAssignee, normalizeSuicideAccessScope } from '../../shared/suicideAccess.js';

const PENDING = 'PendingReferrals';
const SETTINGS = 'IntakeAssignmentSettings';
const STAFF_FIELDS = ['assignedStaffId', 'assignedStaffName', 'assignedStaffBy', 'assignedStaffAt'];
const TEAM_FIELDS = ['assignedTeam', 'assignedTeamBy', 'assignedTeamAt'];

const without = (item, fields) => Object.fromEntries(Object.entries(item).filter(([key]) => !fields.includes(key)));

function isSuicidePendingItem(current) {
    return current?.isSuicideCandidate === true
        || current?.intakeTarget === 'suicide_attempter'
        || current?.mail?.suicideCandidate === true;
}

function isCompletedPendingItem(current) {
    return current?.status === 'completed'
        || Boolean(current?.registeredAt)
        || Boolean(current?.registeredSuicideUid);
}

/**
 * Assignment of new (pending) referrals: someone allowed by the admin setting picks the team,
 * then that team's manager picks the staff member who will review and register it.
 * Routes: GET/PUT /settings, PUT /pending/:id/team ({ team | null }), PUT /pending/:id/staff ({ userId | null }).
 * Notifications carry no client details.
 */
export function createIntakeAssignment({
    getData,
    persistData,
    requireAuth,
    requireAdmin,
    getTeams,
    getSuicideAccessScope = () => 'suicide_team',
    notificationRepository,
}) {
    const settings = () => normalizeSettings(getData(SETTINGS, null));
    const users = () => getData('Users', []);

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

    const router = createAsyncRouter();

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

        const at = new Date().toISOString();
        const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
            const index = list.findIndex(item => item && item.id === req.params.id);
            if (index === -1) {
                return { persist: false, nextList: list, result: { status: 404, body: { error: '신규 의뢰를 찾을 수 없습니다.' } } };
            }
            const current = list[index];
            if (team === (current.assignedTeam ?? null)) {
                return { persist: false, nextList: list, result: { status: 200, item: current, changed: false } };
            }
            const updated = {
                ...without(current, [...TEAM_FIELDS, ...STAFF_FIELDS]),
                ...(team ? { assignedTeam: team, assignedTeamBy: req.auth.id, assignedTeamAt: at } : {}),
            };
            const nextList = list.map((entry, i) => (i === index ? updated : entry));
            return { persist: true, nextList, result: { status: 200, item: updated, changed: true } };
        });

        if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
        if (outcome.changed && team) {
            await notify(users().filter(u => u.role === 'manager' && u.team === team), req.auth.id, {
                type: 'REFERRAL_TEAM_ASSIGNED',
                relatedEntityId: outcome.item.id,
                safeTitle: '신규 의뢰 팀 배정',
                safeMessage: `신규 의뢰 1건이 ${team}에 배정되었습니다. 담당자를 지정해 주세요.`,
                deduplicationKey: `intake-team:${outcome.item.id}:${at}`,
            });
        }
        res.json({ item: outcome.item });
    });

    router.put('/pending/:id/staff', requireAuth, async (req, res) => {
        const userId = req.body?.userId ?? null;
        const staff = userId === null ? null : users().find(u => u && u.id === userId);
        const allowedTeams = staffAssignTeams(req.auth, getTeams());
        const at = new Date().toISOString();

        const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
            const index = list.findIndex(item => item && item.id === req.params.id);
            if (index === -1) {
                return { persist: false, nextList: list, result: { status: 404, body: { error: '신규 의뢰를 찾을 수 없습니다.' } } };
            }
            const current = list[index];
            if (!current.assignedTeam) {
                return { persist: false, nextList: list, result: { status: 409, body: { error: '팀을 먼저 배정해야 합니다.' } } };
            }
            if (!allowedTeams.includes(current.assignedTeam)) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '이 팀의 담당자를 지정할 권한이 없습니다.' } } };
            }
            if (userId !== null && (!isActive(staff) || staff.team !== current.assignedTeam)) {
                return { persist: false, nextList: list, result: { status: 400, body: { error: '배정된 팀에 소속된 재직 직원만 담당자로 지정할 수 있습니다.' } } };
            }
            const updated = {
                ...without(current, STAFF_FIELDS),
                ...(staff ? { assignedStaffId: staff.id, assignedStaffName: staff.name, assignedStaffBy: req.auth.id, assignedStaffAt: at } : {}),
            };
            const nextList = list.map((entry, i) => (i === index ? updated : entry));
            return { persist: true, nextList, result: { status: 200, item: updated } };
        });

        if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
        if (staff) {
            await notify([staff], req.auth.id, {
                type: 'REFERRAL_STAFF_ASSIGNED',
                relatedEntityId: outcome.item.id,
                safeTitle: '신규 의뢰 담당 배정',
                safeMessage: '신규 의뢰 1건의 담당자로 지정되었습니다. 홈 화면 신규 의뢰에서 확인해 등록해 주세요.',
                deduplicationKey: `intake-staff:${outcome.item.id}:${at}`,
            });
        }
        res.json({ item: outcome.item });
    });

    router.post('/pending/:id/claim', requireAuth, async (req, res) => {
        const actor = users().find(u => u && u.id === req.auth?.id) || req.auth;
        const scope = normalizeSuicideAccessScope(getSuicideAccessScope());
        if (!canBeSuicideAssignee(actor, scope)) {
            return res.status(403).json({ error: '자살시도자 건을 접수할 권한이 없습니다.' });
        }

        const at = new Date().toISOString();
        const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
            const index = list.findIndex(item => item && item.id === req.params.id);
            if (index === -1) {
                return { persist: false, nextList: list, result: { status: 404, body: { error: '신규 의뢰를 찾을 수 없습니다.' } } };
            }
            const current = list[index];
            if (!isSuicidePendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '자살시도자 건만 직접 접수할 수 있습니다.' } } };
            }
            if (current.dismissedAt) {
                return { persist: false, nextList: list, result: { status: 409, body: { error: '제외된 건은 먼저 복원한 뒤 접수해 주세요.' } } };
            }
            if (isCompletedPendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 409, body: { error: '이미 대장에 등록 완료된 건입니다.' } } };
            }
            const existingStaffId = typeof current.assignedStaffId === 'string' ? current.assignedStaffId.trim() : '';
            const existingStaffName = typeof current.assignedStaffName === 'string' ? current.assignedStaffName.trim() : '';
            if (existingStaffId || existingStaffName) {
                const message = existingStaffName
                    ? `이미 ${existingStaffName}님이 접수한 건입니다.`
                    : '이미 다른 직원이 접수한 건입니다.';
                return { persist: false, nextList: list, result: { status: 409, body: { error: message } } };
            }
            const actorTeam = typeof actor.team === 'string' ? actor.team.trim() : '';
            const updated = {
                ...without(current, [...TEAM_FIELDS, ...STAFF_FIELDS]),
                ...(actorTeam ? { assignedTeam: actorTeam, assignedTeamBy: actor.id, assignedTeamAt: at } : {}),
                assignedStaffId: actor.id,
                assignedStaffName: actor.name,
                assignedStaffBy: actor.id,
                assignedStaffAt: at,
            };
            const nextList = list.map((entry, i) => (i === index ? updated : entry));
            return { persist: true, nextList, result: { status: 200, item: updated } };
        });

        if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
        res.json({ item: outcome.item });
    });

    router.post('/pending/:id/unclaim', requireAuth, async (req, res) => {
        const actor = users().find(u => u && u.id === req.auth?.id) || req.auth;
        const allowedTeams = staffAssignTeams(actor, getTeams());
        const canManageAll = actor?.role === 'admin' || canAssignTeam(actor, settings());

        const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
            const index = list.findIndex(item => item && item.id === req.params.id);
            if (index === -1) {
                return { persist: false, nextList: list, result: { status: 404, body: { error: '신규 의뢰를 찾을 수 없습니다.' } } };
            }
            const current = list[index];
            if (!isSuicidePendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '자살시도자 건만 접수를 해제할 수 있습니다.' } } };
            }
            if (current.dismissedAt || isCompletedPendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 409, body: { error: '이미 처리되었거나 제외된 건입니다.' } } };
            }
            const currentOwnerId = typeof current.assignedStaffId === 'string' ? current.assignedStaffId.trim() : '';
            const isOwner = Boolean(currentOwnerId && String(actor?.id || '') === currentOwnerId);
            const isTeamManager = Boolean(current.assignedTeam && allowedTeams.includes(current.assignedTeam));
            if (!isOwner && !canManageAll && !isTeamManager) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '본인이 접수한 건이거나 관리자만 접수를 해제할 수 있습니다.' } } };
            }
            const updated = without(current, [...TEAM_FIELDS, ...STAFF_FIELDS]);
            const nextList = list.map((entry, i) => (i === index ? updated : entry));
            return { persist: true, nextList, result: { status: 200, item: updated } };
        });

        if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
        res.json({ item: outcome.item });
    });

    router.post('/pending/:id/reassign', requireAuth, async (req, res) => {
        const actor = users().find(u => u && u.id === req.auth?.id) || req.auth;
        const scope = normalizeSuicideAccessScope(getSuicideAccessScope());
        const allowedTeams = staffAssignTeams(actor, getTeams());
        const canManageAll = actor?.role === 'admin' || canAssignTeam(actor, settings());
        const rawUserId = req.body?.userId;
        const nextUserId = rawUserId === null || rawUserId === undefined || String(rawUserId).trim() === ''
            ? null
            : String(rawUserId).trim();
        const targetStaff = nextUserId === null ? null : users().find(u => u && String(u.id) === nextUserId);
        if (nextUserId !== null && (!targetStaff || !isActive(targetStaff) || !canBeSuicideAssignee(targetStaff, scope))) {
            return res.status(400).json({ error: '자살시도자 담당 자격이 있는 재직 직원만 지정할 수 있습니다.' });
        }

        const at = new Date().toISOString();
        const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
            const index = list.findIndex(item => item && item.id === req.params.id);
            if (index === -1) {
                return { persist: false, nextList: list, result: { status: 404, body: { error: '신규 의뢰를 찾을 수 없습니다.' } } };
            }
            const current = list[index];
            if (!isSuicidePendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '자살시도자 건만 재배정할 수 있습니다.' } } };
            }
            if (current.dismissedAt || isCompletedPendingItem(current)) {
                return { persist: false, nextList: list, result: { status: 409, body: { error: '이미 처리되었거나 제외된 건입니다.' } } };
            }
            const isTeamManager = Boolean(
                (current.assignedTeam && allowedTeams.includes(current.assignedTeam))
                || (targetStaff?.team && allowedTeams.includes(targetStaff.team)),
            );
            if (!canManageAll && !isTeamManager) {
                return { persist: false, nextList: list, result: { status: 403, body: { error: '접수 담당자를 재배정할 권한이 없습니다.' } } };
            }
            const base = without(current, [...TEAM_FIELDS, ...STAFF_FIELDS]);
            const targetTeam = typeof targetStaff?.team === 'string' ? targetStaff.team.trim() : '';
            const updated = targetStaff
                ? {
                    ...base,
                    ...(targetTeam ? { assignedTeam: targetTeam, assignedTeamBy: actor.id, assignedTeamAt: at } : {}),
                    assignedStaffId: targetStaff.id,
                    assignedStaffName: targetStaff.name,
                    assignedStaffBy: actor.id,
                    assignedStaffAt: at,
                }
                : base;
            const nextList = list.map((entry, i) => (i === index ? updated : entry));
            return { persist: true, nextList, result: { status: 200, item: updated } };
        });

        if (outcome.status !== 200) return res.status(outcome.status).json(outcome.body);
        if (targetStaff) {
            await notify([targetStaff], actor.id, {
                type: 'REFERRAL_STAFF_ASSIGNED',
                relatedEntityId: outcome.item.id,
                safeTitle: '자살시도자 검토함 담당 배정',
                safeMessage: '자살시도자 검토함 메일 1건의 담당자로 지정되었습니다.',
                deduplicationKey: `intake-sa-reassign:${outcome.item.id}:${at}`,
            });
        }
        res.json({ item: outcome.item });
    });

    return { router };
}
