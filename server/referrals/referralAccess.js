import { hasOnlineSurveyAccess, isPermissionFlagGranted } from '../permissions/voiceCapabilities.js';
import { inTeam } from './teamFilter.js';

export function isOnlineSurveyRecord(referral) {
    if (!referral) return false;
    const src = String(referral.source || referral.sourceType || '').toUpperCase();
    return src === 'ONLINE_SURVEY' || Boolean(referral.sourceSubmissionId) || Boolean(referral.sourceSurveyId);
}

export function isUnregisteredSurveyDraft(referral) {
    return isOnlineSurveyRecord(referral)
        && !referral.linkedSurveyId
        && referral.referralStatus !== 'REGISTERED'
        && referral.registrationStatus !== '등록';
}

export function resolveStaffIdForAssignee(assigneeName, users, preferredTeam = '') {
    const trimmed = typeof assigneeName === 'string' ? assigneeName.trim() : '';
    if (!trimmed || !Array.isArray(users)) return null;
    const candidates = users.filter((u) => u && typeof u.name === 'string' && u.name.trim() === trimmed);
    if (candidates.length === 0) return null;
    const activeCandidates = candidates.filter((u) => (u.status || 'active') === 'active');
    const pool = activeCandidates.length > 0 ? activeCandidates : candidates;
    const teamTrimmed = typeof preferredTeam === 'string' ? preferredTeam.trim() : '';
    if (teamTrimmed) {
        const teamMatched = pool.find((u) => typeof u.team === 'string' && u.team.trim() === teamTrimmed);
        if (teamMatched?.id) return String(teamMatched.id);
    }
    return pool[0]?.id ? String(pool[0].id) : null;
}

function isActorAssignedToReferral(referral, actor, users) {
    if (!referral || !actor) return false;
    const actorId = String(actor.id || actor.userId || '').trim();
    const explicitId = String(
        referral.assignedStaffId || referral.assignedUserId || referral.assigneeId || referral.managerId || '',
    ).trim();
    if (actorId && explicitId && actorId === explicitId) {
        return true;
    }
    const resolvedId = resolveStaffIdForAssignee(referral.assignee, users, referral.team);
    if (actorId && resolvedId && actorId === String(resolvedId).trim()) {
        return true;
    }
    const actorName = typeof actor.name === 'string' ? actor.name.trim() : '';
    const referralAssignee = typeof referral.assignee === 'string' ? referral.assignee.trim() : '';
    if (!explicitId && !resolvedId && actorName && referralAssignee && actorName === referralAssignee) {
        const refTeam = typeof referral.team === 'string' ? referral.team.trim() : '';
        const actTeam = typeof actor.team === 'string' ? actor.team.trim() : '';
        if (!refTeam || !actTeam || refTeam === actTeam) {
            return true;
        }
    }
    return false;
}

function canReadReferrals(actor) {
    const raw = actor?.permissions?.referrals?.read;
    if (raw === undefined || raw === null) return true;
    return isPermissionFlagGranted(raw);
}

export function authorizeReferralRead({
    actor,
    referral,
    users = [],
    submissions = [],
    branchTeam = '',
    enforceTeamScope = false,
}) {
    if (!actor || actor.status === 'suspended' || actor.status === 'inactive' || actor.isSuspended === true || actor.isDeleted === true) {
        return {
            allowed: false,
            status: 403,
            reasonCode: 'ACCOUNT_INACTIVE',
            message: '비활성화된 계정은 의뢰 정보를 조회할 수 없습니다.',
        };
    }

    const actorId = String(actor.id || actor.userId || '').trim();
    const role = String(actor.role || actor.userRole || 'user').toLowerCase();
    if (role === 'admin') {
        return { allowed: true, reasonCode: 'ADMIN_ACCESS' };
    }

    if (isUnregisteredSurveyDraft(referral)) {
        const hasSurveyPerm = hasOnlineSurveyAccess(actor);
        const linkedSub = Array.isArray(submissions)
            ? submissions.find((s) =>
                s && (
                    (referral.sourceSubmissionId && s.submissionId === referral.sourceSubmissionId) ||
                    (referral.sourceSurveyId && s.internalSurveyId === referral.sourceSurveyId)
                ))
            : null;
        const assigneeId = String(
            linkedSub?.assignedUserId
            || referral.assignedStaffId
            || referral.assignedUserId
            || resolveStaffIdForAssignee(referral.assignee, users, referral.team)
            || '',
        ).trim();
        const isAssigned = Boolean(actorId && assigneeId && assigneeId === actorId);
        if (!hasSurveyPerm || !isAssigned) {
            return {
                allowed: false,
                status: 403,
                reasonCode: !hasSurveyPerm ? 'SURVEY_PERMISSION_DENIED' : 'SURVEY_DRAFT_NOT_ASSIGNED',
                message: '미등록 온라인 설문 초안은 설문 권한을 가진 배정 담당자만 조회할 수 있습니다.',
            };
        }
        return { allowed: true, reasonCode: 'SURVEY_DRAFT_ASSIGNEE' };
    }

    if (!canReadReferrals(actor)) {
        return {
            allowed: false,
            status: 403,
            reasonCode: 'REFERRAL_READ_DENIED',
            message: '의뢰 조회 권한이 없습니다.',
        };
    }

    if (!enforceTeamScope) {
        return { allowed: true, reasonCode: 'REFERRAL_LEDGER_READ' };
    }

    const canSelectAllTeams = role === 'manager' && canReadReferrals(actor);
    if (canSelectAllTeams) {
        return { allowed: true, reasonCode: 'MANAGER_ALL_TEAMS' };
    }

    if (isActorAssignedToReferral(referral, actor, users)) {
        return { allowed: true, reasonCode: 'ASSIGNEE_ACCESS' };
    }

    const referralTeam = typeof referral?.team === 'string' ? referral.team.trim() : '';
    const actorTeam = typeof actor.team === 'string' ? actor.team.trim() : '';

    if (referralTeam) {
        if (actorTeam && inTeam(referral, actorTeam, branchTeam)) {
            return { allowed: true, reasonCode: 'TEAM_SCOPE_ACCESS' };
        }
        return {
            allowed: false,
            status: 403,
            reasonCode: 'TEAM_SCOPE_DENIED',
            message: '소속 팀 범위 밖의 의뢰에 접근할 권한이 없습니다.',
        };
    }

    const hasExplicitOwner = Boolean(
        String(referral?.assignedStaffId || referral?.assignedUserId || referral?.assigneeId || referral?.assignee || '').trim(),
    );
    if (hasExplicitOwner) {
        const ownerId = String(
            referral.assignedStaffId
            || referral.assignedUserId
            || referral.assigneeId
            || resolveStaffIdForAssignee(referral.assignee, users, '')
            || '',
        ).trim();
        const ownerUser = ownerId && Array.isArray(users) ? users.find((u) => u && String(u.id) === ownerId) : null;
        const ownerTeam = typeof ownerUser?.team === 'string' ? ownerUser.team.trim() : '';
        if (ownerTeam && (!actorTeam || ownerTeam !== actorTeam)) {
            return {
                allowed: false,
                status: 403,
                reasonCode: 'TEAM_SCOPE_DENIED',
                message: '소속 팀 범위 밖의 의뢰에 접근할 권한이 없습니다.',
            };
        }
    }

    return { allowed: true, reasonCode: 'UNSCOPED_REFERRAL_ACCESS' };
}
