import React, { useState } from 'react';
import { apiClient } from '../../services/apiClient';

interface DismissedWebsiteReferralsProps {
    onRestored: (item: any) => void;
    showToast?: (message: string) => void;
}

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }) : '-');

const DismissedWebsiteReferrals: React.FC<DismissedWebsiteReferralsProps> = ({ onRestored, showToast }) => {
    const [items, setItems] = useState<any[] | null>(null);
    const [isOpen, setIsOpen] = useState(false);

    const toggle = async () => {
        if (isOpen) {
            setIsOpen(false);
            return;
        }
        try {
            setItems(await apiClient.getDismissedPendingReferrals());
            setIsOpen(true);
        } catch (err: any) {
            showToast?.(`제외한 의뢰 목록을 불러오지 못했습니다: ${err?.message || '네트워크 오류'}`);
        }
    };

    const restore = async (item: any) => {
        try {
            const res = await apiClient.restorePendingReferral(item.id);
            setItems(prev => (prev || []).filter(p => p.id !== item.id));
            onRestored(res.item);
            showToast?.(`'${item.name}' 의뢰를 홈페이지 의뢰 목록으로 되살렸습니다.`);
        } catch (err: any) {
            showToast?.(`되살리지 못했습니다: ${err?.message || '네트워크 오류'}`);
        }
    };

    return (
        <div className="bg-white border border-slate-200 rounded-2xl px-4 py-2.5">
            <button type="button" onClick={toggle} className="text-xs font-bold text-slate-500 hover:text-slate-800">
                {isOpen ? '▾' : '▸'} 제외한 홈페이지 의뢰 보기
            </button>
            {isOpen && (
                <div className="mt-2 max-h-64 overflow-y-auto custom-scrollbar divide-y divide-slate-100">
                    {(items || []).length === 0 && <p className="py-3 text-xs text-slate-400">제외한 의뢰가 없습니다.</p>}
                    {(items || []).map(item => (
                        <div key={item.id} className="flex items-center gap-3 py-2 text-xs">
                            <span className="font-bold text-slate-800">{item.name || '이름 없음'}</span>
                            <span className="text-slate-400">접수 {formatDate(item.externalReceivedAt || item.createdAt)}</span>
                            <span className="text-slate-400">제외 {formatDate(item.dismissedAt)} {item.dismissedBy || ''}</span>
                            <button
                                type="button"
                                onClick={() => restore(item)}
                                className="ml-auto px-2.5 py-1 rounded-lg border border-slate-300 font-bold text-slate-700 hover:bg-slate-50"
                            >
                                되살리기
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default DismissedWebsiteReferrals;
