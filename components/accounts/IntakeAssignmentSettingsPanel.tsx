import React, { useEffect, useState } from 'react';
import { IntakeAssignmentSettings, User } from '../../types';
import { apiClient } from '../../services/apiClient';

interface IntakeAssignmentSettingsPanelProps {
    users: User[];
    showToast?: (message: string) => void;
}

const IntakeAssignmentSettingsPanel: React.FC<IntakeAssignmentSettingsPanelProps> = ({ users, showToast }) => {
    const [saved, setSaved] = useState<IntakeAssignmentSettings | null>(null);
    const [draft, setDraft] = useState<IntakeAssignmentSettings | null>(null);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        apiClient.getIntakeAssignment()
            .then(info => { setSaved(info.settings); setDraft(info.settings); })
            .catch((err: any) => setError(err?.message || '설정을 불러오지 못했습니다.'));
    }, []);

    if (error) return <p className="text-sm font-bold text-red-600 bg-red-50 rounded-2xl p-4 mb-4">{error}</p>;
    if (!draft || !saved) return null;

    const activeStaff = users.filter(u => (u.status || 'active') === 'active' && u.role !== 'admin');
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
    const toggleUser = (id: string) => setDraft(prev => prev && ({
        ...prev,
        teamAssignerIds: prev.teamAssignerIds.includes(id) ? prev.teamAssignerIds.filter(x => x !== id) : [...prev.teamAssignerIds, id],
    }));

    const save = async () => {
        setSaving(true);
        try {
            const res = await apiClient.saveIntakeAssignmentSettings(draft);
            setSaved(res.settings);
            setDraft(res.settings);
            showToast?.('신규 의뢰 팀 배정 담당을 저장했습니다.');
        } catch (err: any) {
            showToast?.(err?.message || '저장하지 못했습니다.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 mb-4" aria-label="신규 의뢰 팀 배정 담당">
            <h3 className="text-lg font-black text-slate-900">신규 의뢰 팀 배정 담당</h3>
            <p className="text-xs font-bold text-slate-400 mt-1">
                홈 화면 신규 의뢰(홈페이지·메일)를 어느 팀이 맡을지 정할 수 있는 사람입니다. 관리자는 항상 가능합니다.
                팀이 정해지면 그 팀의 매니저(팀장)가 담당 직원을 지정합니다.
            </p>
            <label className="flex items-center gap-2 mt-4 text-sm font-bold text-slate-700">
                <input type="checkbox" className="w-4 h-4" checked={draft.managersCanAssignTeam} onChange={(e) => setDraft({ ...draft, managersCanAssignTeam: e.target.checked })} />
                매니저(팀장) 전체
            </label>
            <p className="text-xs font-black text-slate-500 mt-4 mb-2">특정 직원 지정</p>
            <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
                {activeStaff.map(u => (
                    <label key={u.id} className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer ${draft.teamAssignerIds.includes(u.id) ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-slate-50 border-slate-100 text-slate-600'}`}>
                        <input type="checkbox" className="w-3.5 h-3.5" checked={draft.teamAssignerIds.includes(u.id)} onChange={() => toggleUser(u.id)} />
                        {u.name} <span className="text-slate-400">{u.team}</span>
                    </label>
                ))}
                {activeStaff.length === 0 && <span className="text-xs font-bold text-slate-300">지정할 직원이 없습니다.</span>}
            </div>
            <button onClick={save} disabled={!dirty || saving} className="mt-4 px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-black disabled:opacity-40">
                {saving ? '저장 중...' : '저장'}
            </button>
        </section>
    );
};

export default IntakeAssignmentSettingsPanel;
