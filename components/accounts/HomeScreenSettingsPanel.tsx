import React, { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { getOrgConfig, refreshOrgConfig } from '../../services/orgConfig';

const HomeScreenSettingsPanel: React.FC<{ showToast?: (message: string) => void }> = ({ showToast }) => {
    const [visible, setVisible] = useState(() => getOrgConfig().homeWorkQueueVisible);
    const [saving, setSaving] = useState(false);

    const change = async (next: boolean) => {
        setSaving(true);
        setVisible(next);
        try {
            await apiClient.updateSettings({ homeWorkQueueVisible: next });
            await refreshOrgConfig();
            showToast?.(next ? '홈 화면에 "오늘 할 일"을 보이게 했습니다.' : '홈 화면에서 "오늘 할 일"을 숨겼습니다.');
        } catch (err: any) {
            setVisible(!next);
            showToast?.(err?.message || '저장하지 못했습니다.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 mb-4" aria-label="홈 화면 설정">
            <h3 className="text-lg font-black text-slate-900">홈 화면 설정</h3>
            <p className="text-xs font-bold text-slate-400 mt-1">
                홈 화면의 "오늘 할 일"(연락 예정·기록 없는 건·미회신)을 보일지 정합니다. 숨겨도 "주요 통계"는 그대로 보이며, 다른 직원 화면에는 새로 접속할 때부터 반영됩니다.
            </p>
            <label className="flex items-center gap-2 mt-4 text-sm font-bold text-slate-700">
                <input type="checkbox" className="w-4 h-4" checked={visible} disabled={saving} onChange={(e) => change(e.target.checked)} />
                홈 화면에 "오늘 할 일" 보이기
            </label>
        </section>
    );
};

export default HomeScreenSettingsPanel;
