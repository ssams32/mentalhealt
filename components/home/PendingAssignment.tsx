import React, { useState } from 'react';
import { UserCheck } from 'lucide-react';
import { IntakeAssignmentInfo, User } from '../../types';
import { apiClient } from '../../services/apiClient';
import * as orgConfig from '../../services/orgConfig';
import { canBeSuicideAssignee, filterSuicideAssigneeUsers, normalizeSuicideAccessScope, SuicideAccessScope } from '../../shared/suicideAccess';

interface AssignablePending {
    id: string;
    assignedTeam?: string;
    assignedStaffId?: string;
    assignedStaffName?: string;
    [field: string]: any;
}

export const AssignmentChip: React.FC<{ item: AssignablePending }> = ({ item }) => {
    if (!item.assignedTeam) {
        return <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-1 rounded">팀 미배정</span>;
    }
    return (
        <span className={`text-[11px] font-medium px-2 py-1 rounded ${item.assignedStaffName ? 'text-slate-700 bg-slate-100' : 'text-amber-800 bg-amber-50'}`}>
            {item.assignedTeam} · {item.assignedStaffName || '담당자 미지정'}
        </span>
    );
};

interface AssignmentControlsProps {
    item: AssignablePending;
    info: IntakeAssignmentInfo;
    users: User[];
    onUpdated: (item: AssignablePending) => void;
    showToast?: (message: string) => void;
}

export const AssignmentControls: React.FC<AssignmentControlsProps> = ({ item, info, users, onUpdated, showToast }) => {
    const [saving, setSaving] = useState(false);
    const canPickStaff = Boolean(item.assignedTeam) && info.me.staffAssignTeams.includes(item.assignedTeam as string);
    if (!info.me.canAssignTeam && !canPickStaff) return null;

    const teamMembers = users.filter(u => u.team === item.assignedTeam && (u.status || 'active') === 'active');
    const selectClass = 'px-3 py-2 bg-white border border-slate-200 rounded text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-50';

    const save = async (request: Promise<{ item: AssignablePending }>, done: string) => {
        setSaving(true);
        try {
            onUpdated((await request).item);
            showToast?.(done);
        } catch (err: any) {
            showToast?.(err?.message || '배정을 저장하지 못했습니다.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1 text-xs font-semibold text-slate-700"><UserCheck size={14} className="shrink-0" />배정</span>
            {info.me.canAssignTeam && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                    팀
                    <select
                        aria-label="팀 배정"
                        className={selectClass}
                        disabled={saving}
                        value={item.assignedTeam || ''}
                        onChange={(e) => save(apiClient.assignPendingTeam(item.id, e.target.value || null), e.target.value ? `${e.target.value}에 배정했습니다.` : '팀 배정을 취소했습니다.')}
                    >
                        <option value="">미배정</option>
                        {info.teams.map(team => <option key={team} value={team}>{team}</option>)}
                    </select>
                </label>
            )}
            {canPickStaff && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                    담당자
                    <select
                        aria-label="담당자 지정"
                        className={selectClass}
                        disabled={saving}
                        value={item.assignedStaffId || ''}
                        onChange={(e) => save(apiClient.assignPendingStaff(item.id, e.target.value || null), e.target.value ? '담당자를 지정했습니다.' : '담당자 지정을 취소했습니다.')}
                    >
                        <option value="">미지정</option>
                        {teamMembers.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
                    </select>
                </label>
            )}
        </div>
    );
};

interface SuicideClaimButtonProps {
    item: AssignablePending;
    currentUser: User;
    suicideAccessScope?: SuicideAccessScope;
    onUpdated?: (item: AssignablePending) => void;
    onConflict?: () => void | Promise<void>;
    showToast?: (message: string) => void;
}

export const SuicideClaimButton: React.FC<SuicideClaimButtonProps> = ({
    item,
    currentUser,
    suicideAccessScope,
    onUpdated,
    onConflict,
    showToast,
}) => {
    const [claiming, setClaiming] = useState(false);
    const hasAssignedStaff = Boolean(
        (typeof item.assignedStaffId === 'string' && item.assignedStaffId.trim()) ||
        (typeof item.assignedStaffName === 'string' && item.assignedStaffName.trim()),
    );
    const effectiveScope = normalizeSuicideAccessScope(
        suicideAccessScope ?? (typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined),
    );
    if (hasAssignedStaff || !canBeSuicideAssignee(currentUser, effectiveScope)) {
        return null;
    }

    const handleClaim = async (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (claiming) return;
        setClaiming(true);
        try {
            const res = await apiClient.claimPendingSuicide(item.id);
            onUpdated?.(res.item);
            showToast?.('내가 접수했습니다.');
        } catch (err: any) {
            showToast?.(err?.message || '접수하지 못했습니다.');
            await onConflict?.();
        } finally {
            setClaiming(false);
        }
    };

    return (
        <button
            type="button"
            data-testid="suicide-claim-button"
            disabled={claiming}
            onClick={handleClaim}
            className="inline-flex items-center gap-1 px-3 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold transition-colors disabled:opacity-50 shrink-0 whitespace-nowrap"
        >
            <UserCheck size={14} className="shrink-0" />
            <span>{claiming ? '접수 중...' : '내가 접수하기'}</span>
        </button>
    );
};

interface SuicideClaimManageControlsProps {
    item: AssignablePending;
    currentUser: User;
    users: User[];
    assignment?: IntakeAssignmentInfo | null;
    suicideAccessScope?: SuicideAccessScope;
    onUpdated?: (item: AssignablePending) => void;
    onConflict?: () => void | Promise<void>;
    showToast?: (message: string) => void;
}

export function canUserManageSuicideClaim(
    item: AssignablePending,
    currentUser: User,
    assignment?: IntakeAssignmentInfo | null,
): boolean {
    if (!currentUser) return false;
    if (currentUser.role === 'admin') return true;
    if (assignment?.me?.canAssignTeam) return true;
    if (item.assignedTeam && assignment?.me?.staffAssignTeams?.includes(item.assignedTeam)) return true;
    return false;
}

export const SuicideClaimManageControls: React.FC<SuicideClaimManageControlsProps> = ({
    item,
    currentUser,
    users,
    assignment,
    suicideAccessScope,
    onUpdated,
    onConflict,
    showToast,
}) => {
    const [saving, setSaving] = useState(false);
    const ownerId = typeof item.assignedStaffId === 'string' ? item.assignedStaffId.trim() : '';
    const hasOwner = Boolean(ownerId || (typeof item.assignedStaffName === 'string' && item.assignedStaffName.trim()));
    const isMine = Boolean(ownerId && ownerId === currentUser.id);
    const canManage = canUserManageSuicideClaim(item, currentUser, assignment);
    if (!hasOwner && !canManage) return null;
    if (hasOwner && !isMine && !canManage) return null;

    const effectiveScope = normalizeSuicideAccessScope(
        suicideAccessScope ?? (typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined),
    );
    const eligibleStaff = filterSuicideAssigneeUsers(users || [], effectiveScope);

    const handleUnclaim = async () => {
        if (saving) return;
        setSaving(true);
        try {
            const res = await apiClient.unclaimPendingSuicide(item.id);
            onUpdated?.(res.item);
            showToast?.('접수 선점을 해제했습니다.');
        } catch (err: any) {
            showToast?.(err?.message || '접수 해제에 실패했습니다.');
            await onConflict?.();
        } finally {
            setSaving(false);
        }
    };

    const handleReassign = async (nextUserId: string) => {
        if (saving) return;
        setSaving(true);
        try {
            const res = await apiClient.reassignPendingSuicide(item.id, nextUserId || null);
            onUpdated?.(res.item);
            showToast?.(nextUserId ? '접수 담당자를 변경했습니다.' : '접수 선점을 해제했습니다.');
        } catch (err: any) {
            showToast?.(err?.message || '담당자 변경에 실패했습니다.');
            await onConflict?.();
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            data-testid="suicide-claim-manage-controls"
            className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs"
        >
            <div className="flex items-center gap-2 font-semibold text-slate-700">
                <UserCheck size={14} className="shrink-0" />
                <span>
                    {hasOwner
                        ? `현재 접수: ${item.assignedStaffName || '지정됨'}${item.assignedTeam ? ` (${item.assignedTeam})` : ''}`
                        : '현재 접수자 없음'}
                </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                {canManage && eligibleStaff.length > 0 && (
                    <select
                        aria-label="접수 담당자 재배정"
                        disabled={saving}
                        value={ownerId}
                        onChange={(e) => handleReassign(e.target.value)}
                        className="px-3 py-1 bg-white border border-slate-200 rounded text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-50"
                    >
                        <option value="">미지정</option>
                        {eligibleStaff.map((staff) => (
                            <option key={staff.id} value={staff.id}>
                                {staff.name}{staff.team ? ` (${staff.team})` : ''}
                            </option>
                        ))}
                    </select>
                )}
                {hasOwner && (isMine || canManage) && (
                    <button
                        type="button"
                        data-testid="suicide-unclaim-button"
                        disabled={saving}
                        onClick={handleUnclaim}
                        className="px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 font-medium text-slate-700 disabled:opacity-50"
                    >
                        접수 해제
                    </button>
                )}
            </div>
        </div>
    );
};
