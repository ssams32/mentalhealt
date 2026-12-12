import React, { useState } from 'react';
import { UserCheck } from 'lucide-react';
import { IntakeAssignmentInfo, User } from '../../types';
import { apiClient } from '../../services/apiClient';
import * as orgConfig from '../../services/orgConfig';
import { canBeSuicideAssignee, normalizeSuicideAccessScope, SuicideAccessScope } from '../../shared/suicideAccess';

interface AssignablePending {
    id: string;
    assignedTeam?: string;
    assignedStaffId?: string;
    assignedStaffName?: string;
    [field: string]: any;
}

export const AssignmentChip: React.FC<{ item: AssignablePending }> = ({ item }) => {
    if (!item.assignedTeam) return <span className="text-[10px] font-black text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">팀 미배정</span>;
    return (
        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${item.assignedStaffName ? 'text-emerald-700 bg-emerald-100' : 'text-amber-700 bg-amber-100'}`}>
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
    const selectClass = 'px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-50';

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
        <div className="mt-3 p-3 bg-blue-50/60 rounded-xl flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1 text-xs font-black text-blue-700"><UserCheck size={14} />배정</span>
            {info.me.canAssignTeam && (
                <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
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
                <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition-all disabled:opacity-50 shrink-0 whitespace-nowrap"
        >
            <UserCheck size={14} />
            <span>{claiming ? '접수 중...' : '내가 접수하기'}</span>
        </button>
    );
};
