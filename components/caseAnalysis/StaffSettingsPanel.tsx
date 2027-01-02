import React, { useState } from 'react';
import { Users, Plus, X, ChevronDown, ChevronUp, Save } from 'lucide-react';
import { getTeams } from '../../services/orgConfig';

export interface StaffEntry {
    name: string;
    team: string;
}


interface StaffSettingsPanelProps {
    systemStaff: StaffEntry[];
    extraStaff: StaffEntry[];
    onExtraStaffChange: (next: StaffEntry[]) => void;
}

/**
 * 직원 설정 메뉴 — 팀 구분 명단 관리
 * - 팀 구분 기준: 직원 설정 추가(최우선) > 시스템 등록 직원 명단(계정 관리) > 팀구별 엑셀(선택사항, 최후순위)
 * - 여기서 추가한 직원은 서버 설정에 저장되어 다음 분석부터 계속 적용된다 (팀구별 엑셀을 매번 올릴 필요 없음)
 * - 상담사 구분 자체는 데이터 파일의 상담자 이름(X열/N열) 기준이며, 명단에 없어도 건수에서 제외되지 않는다
 */
const StaffSettingsPanel: React.FC<StaffSettingsPanelProps> = ({ systemStaff, extraStaff, onExtraStaffChange }) => {
    const [expanded, setExpanded] = useState(false);
    const [newName, setNewName] = useState('');
    const staffTeams = getTeams();
    const [newTeam, setNewTeam] = useState(staffTeams[0]);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const saveExtra = async (next: StaffEntry[]) => {
        setSaving(true);
        setMessage(null);
        try {
            const res = await fetch('/api/settings', {
                method: 'PUT',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ caseAnalysisExtraStaff: next }),
            });
            if (!res.ok) {
                throw new Error(res.status === 403 ? '관리자만 저장할 수 있습니다.' : '저장에 실패했습니다.');
            }
            onExtraStaffChange(next);
            setMessage('저장되었습니다. 다음 분석부터 적용됩니다.');
        } catch (e: any) {
            setMessage(e?.message || '저장에 실패했습니다.');
        } finally {
            setSaving(false);
        }
    };

    const handleAdd = () => {
        const name = newName.trim();
        if (!name) return;
        if (extraStaff.some(s => s.name === name) || systemStaff.some(s => s.name === name)) {
            setMessage('이미 명단에 있는 이름입니다.');
            return;
        }
        const next = [...extraStaff, { name, team: newTeam }];
        setNewName('');
        saveExtra(next);
    };

    const handleDelete = (name: string) => {
        saveExtra(extraStaff.filter(s => s.name !== name));
    };

    return (
        <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                className="w-full flex items-center justify-between px-5 py-3 text-left text-slate-800 hover:bg-slate-50 transition-colors"
            >
                <span className="flex items-center gap-2">
                    <Users size={16} className="shrink-0" />
                    <span className="text-sm font-bold text-slate-900">팀 구분 직원 명단</span>
                    <span className="text-xs text-slate-500 font-medium tabular-nums">시스템 {systemStaff.length}명 + 추가 {extraStaff.length}명</span>
                </span>
                {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            {expanded && (
                <div className="px-5 py-4 border-t border-slate-200 space-y-4">
                    <p className="text-xs text-slate-600 leading-relaxed">
                        팀 구분은 시스템 등록 직원 명단(계정 관리)과 아래 추가 직원 명단을 기준으로 적용합니다.
                        명단에 없는 상담사도 건수에서 제외되지 않으며 부서만 '부서정보없음'으로 표시됩니다.
                    </p>

                    <div>
                        <h4 className="text-xs font-bold text-slate-800 mb-2 tabular-nums">추가한 직원 ({extraStaff.length}명)</h4>
                        {extraStaff.length === 0 ? (
                            <p className="text-xs text-slate-400">추가한 직원이 없습니다.</p>
                        ) : (
                            <div className="flex flex-wrap gap-2">
                                {extraStaff.map(s => (
                                    <span key={s.name} className="inline-flex items-center gap-1 px-3 py-1 bg-teal-50 text-teal-800 text-xs font-semibold rounded border border-teal-200">
                                        <span>{s.name} · {s.team}</span>
                                        <button type="button" onClick={() => handleDelete(s.name)} disabled={saving} className="ml-1 text-teal-800 hover:text-rose-700">
                                            <X size={13} />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                        <input
                            value={newName}
                            onChange={e => setNewName(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') handleAdd(); }}
                            placeholder="이름 입력 (예: 김○○)"
                            className="flex-1 px-3 py-2 border border-slate-200 rounded text-xs font-medium outline-none focus:border-teal-700"
                        />
                        <select
                            value={newTeam}
                            onChange={e => setNewTeam(e.target.value)}
                            className="px-3 py-2 border border-slate-200 rounded text-xs font-medium outline-none focus:border-teal-700 bg-white"
                        >
                            {staffTeams.map(t => (
                                <option key={t} value={t}>{t}</option>
                            ))}
                        </select>
                        <button
                            type="button"
                            onClick={handleAdd}
                            disabled={saving || !newName.trim()}
                            className="inline-flex items-center justify-center gap-1 px-4 py-2 bg-teal-700 text-white rounded text-xs font-semibold hover:bg-teal-800 disabled:opacity-40 transition-colors"
                        >
                            <Plus size={14} />
                            <span>추가</span>
                        </button>
                    </div>

                    <div>
                        <h4 className="text-xs font-bold text-slate-800 mb-2 tabular-nums">시스템 등록 직원 명단 ({systemStaff.length}명, 읽기 전용)</h4>
                        {systemStaff.length === 0 ? (
                            <p className="text-xs text-slate-400">시스템 직원 명단을 불러오지 못했습니다. 계정 관리에서 직원을 확인하세요.</p>
                        ) : (
                            <div className="flex flex-wrap gap-2 max-h-[120px] overflow-y-auto custom-scrollbar">
                                {systemStaff.map(s => (
                                    <span key={s.name} className="px-3 py-1 bg-slate-100 text-slate-700 text-xs font-medium rounded border border-slate-200">
                                        {s.name} · {s.team}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>

                    {message && (
                        <p className="text-xs font-semibold text-teal-800 flex items-center gap-1">
                            <Save size={13} />
                            <span>{message}</span>
                        </p>
                    )}
                </div>
            )}
        </div>
    );
};

export default StaffSettingsPanel;
