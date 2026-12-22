import React, { useEffect, useState } from 'react';
import { User } from '../../types';
import { apiClient } from '../../services/apiClient';
import { getTeams, subscribeOrgConfig } from '../../services/orgConfig';
import {
    isMatchingAssignedBusiness,
    isMatchingStaffTeam,
    normalizeAssignedBusinesses,
} from '../../utils/teamStaffFilter';

interface StaffBusinessSettingsPanelProps {
    users: User[];
    setUsers: React.Dispatch<React.SetStateAction<User[]>>;
    showToast?: (message: string) => void;
}

const StaffBusinessSettingsPanel: React.FC<StaffBusinessSettingsPanelProps> = ({
    users,
    setUsers,
    showToast,
}) => {
    const [, setOrgVersion] = useState(0);
    const [savingByUser, setSavingByUser] = useState<Record<string, boolean>>({});
    const [savedUserId, setSavedUserId] = useState<string | null>(null);

    useEffect(() => subscribeOrgConfig(() => setOrgVersion(v => v + 1)), []);

    const configuredTeams = getTeams();
    const activeStaff = users.filter(u => (u.status || 'active') === 'active');

    const handleToggleBusiness = async (user: User, targetBusiness: string, checked: boolean) => {
        if (savingByUser[user.id]) return;

        const previousAssigned = user.assignedBusinesses;
        const current = normalizeAssignedBusinesses(previousAssigned).filter(
            biz =>
                !isMatchingStaffTeam(biz, user.team, configuredTeams) &&
                !isMatchingStaffTeam(biz, targetBusiness, configuredTeams)
        );
        const nextAssigned = checked ? [...current, targetBusiness] : current;

        setUsers(prev =>
            prev.map(item => (item.id === user.id ? { ...item, assignedBusinesses: nextAssigned } : item))
        );
        setSavingByUser(prev => ({ ...prev, [user.id]: true }));
        try {
            const res = await apiClient.patchUserAssignedBusinesses(user.id, nextAssigned);
            if (res && res.success && res.user) {
                setUsers(prev => prev.map(item => (item.id === user.id ? { ...item, ...res.user } : item)));
                setSavedUserId(user.id);
                showToast?.(`${user.name} (${user.team}) 담당 사업 설정을 저장했습니다.`);
            }
        } catch (err: any) {
            setUsers(prev =>
                prev.map(item => (item.id === user.id ? { ...item, assignedBusinesses: previousAssigned } : item))
            );
            showToast?.(err?.message || '담당 사업 설정을 저장하지 못했습니다.');
        } finally {
            setSavingByUser(prev => ({ ...prev, [user.id]: false }));
        }
    };

    return (
        <section
            data-testid="staff-business-settings-panel"
            className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 mb-4"
            aria-label="직원별 담당 사업 설정"
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 className="text-lg font-black text-slate-900">직원별 담당 사업 설정</h3>
                    <p className="text-xs font-bold text-slate-400 mt-1">
                        소속 팀 외에 추가로 사례를 맡는 사업을 체크하면 의뢰관리 담당자 선택 목록에 함께 표시됩니다. 체크를 바꾸면 바로 저장됩니다.
                    </p>
                </div>
            </div>

            <div className="mt-4 max-h-96 overflow-y-auto overflow-x-auto border border-slate-100 rounded-2xl">
                <table className="w-full text-xs text-left text-slate-700">
                    <thead className="bg-slate-50 sticky top-0 z-10 text-[11px] font-black text-slate-500 border-b border-slate-100">
                        <tr>
                            <th className="px-4 py-3 whitespace-nowrap">직원 (소속팀)</th>
                            {configuredTeams.map(teamName => (
                                <th key={teamName} className="px-3 py-3 text-center whitespace-nowrap">
                                    {teamName}
                                </th>
                            ))}
                            <th className="px-3 py-3 text-right whitespace-nowrap">상태</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {activeStaff.length === 0 ? (
                            <tr>
                                <td colSpan={configuredTeams.length + 2} className="px-4 py-6 text-center text-slate-400 font-bold">
                                    활성 직원이 없습니다.
                                </td>
                            </tr>
                        ) : (
                            activeStaff.map(user => {
                                const isSaving = Boolean(savingByUser[user.id]);
                                const isRecentlySaved = !isSaving && savedUserId === user.id;
                                return (
                                    <tr key={user.id} className="hover:bg-slate-50/70 transition-colors">
                                        <td className="px-4 py-2.5 whitespace-nowrap">
                                            <div className="flex items-center gap-2">
                                                <span className="font-black text-slate-900">{user.name}</span>
                                                <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-bold">
                                                    {user.team}
                                                </span>
                                            </div>
                                        </td>
                                        {configuredTeams.map(teamName => {
                                            const isOwnTeam = isMatchingStaffTeam(user.team, teamName, configuredTeams);
                                            const isChecked =
                                                isOwnTeam ||
                                                isMatchingAssignedBusiness(user.assignedBusinesses, teamName, configuredTeams);
                                            return (
                                                <td key={teamName} className="px-3 py-2.5 text-center whitespace-nowrap">
                                                    <label
                                                        className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-xl border transition ${
                                                            isOwnTeam
                                                                ? 'bg-slate-100 border-slate-200 text-slate-500 cursor-default'
                                                                : isChecked
                                                                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700 cursor-pointer'
                                                                    : 'bg-white border-slate-200 text-slate-400 hover:border-slate-300 cursor-pointer'
                                                        }`}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            data-testid={`staff-business-check-${user.id}-${teamName}`}
                                                            aria-label={`${user.name} ${teamName} 담당`}
                                                            className="w-3.5 h-3.5 accent-indigo-600"
                                                            checked={isChecked}
                                                            disabled={isOwnTeam || isSaving}
                                                            onChange={e => handleToggleBusiness(user, teamName, e.target.checked)}
                                                        />
                                                        {isOwnTeam && (
                                                            <span className="text-[10px] font-black text-slate-500">소속</span>
                                                        )}
                                                    </label>
                                                </td>
                                            );
                                        })}
                                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                            {isSaving ? (
                                                <span className="text-[11px] font-bold text-amber-600">저장 중...</span>
                                            ) : isRecentlySaved ? (
                                                <span className="text-[11px] font-bold text-emerald-600">저장됨</span>
                                            ) : null}
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
        </section>
    );
};

export default StaffBusinessSettingsPanel;
