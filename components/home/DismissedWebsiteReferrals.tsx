import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { apiClient } from '../../services/apiClient';

interface DismissedWebsiteReferralsProps {
    onRestored: (item: any) => void;
    showToast?: (message: string) => void;
}

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }) : '-');

const isSuicideDismissedItem = (item: any) =>
    item?.isSuicideCandidate === true
    || item?.intakeTarget === 'suicide_attempter'
    || item?.mail?.suicideCandidate === true;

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
            const displayLabel = item.name || item.mail?.subject || '의뢰 메일';
            const targetInbox = isSuicideDismissedItem(res.item) ? '자살시도자 대장 검토함' : '신규 의뢰 목록';
            showToast?.(`'${displayLabel}' 건을 ${targetInbox}으로 되살렸습니다.`);
        } catch (err: any) {
            showToast?.(`되살리지 못했습니다: ${err?.message || '네트워크 오류'}`);
        }
    };

    return (
        <div>
            <button
                type="button"
                onClick={toggle}
                className="inline-flex items-center gap-1 py-1 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors"
            >
                {isOpen ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
                <span>제외한 신규 의뢰 보기</span>
            </button>
            {isOpen && (
                <div className="mt-2 bg-white border border-slate-200 rounded-lg px-5 py-3 max-h-64 overflow-y-auto custom-scrollbar divide-y divide-slate-100">
                    {(items || []).length === 0 && <p className="py-2 text-xs text-slate-500">제외한 의뢰가 없습니다.</p>}
                    {(items || []).map(item => (
                        <div key={item.id} className="flex items-center gap-3 py-2 text-xs">
                            {isSuicideDismissedItem(item) && (
                                <span className="px-2 py-1 rounded text-[11px] font-semibold bg-teal-50 text-teal-800 shrink-0">
                                    자살시도자 검토함
                                </span>
                            )}
                            <span className="font-semibold text-slate-800 truncate">{item.name || item.mail?.subject || '이름 없음'}</span>
                            <span className="text-slate-500 shrink-0 tabular-nums">접수 {formatDate(item.externalReceivedAt || item.createdAt)}</span>
                            <span className="text-slate-500 shrink-0 tabular-nums">제외 {formatDate(item.dismissedAt)} {item.dismissedBy || ''}</span>
                            <button
                                type="button"
                                onClick={() => restore(item)}
                                className="ml-auto px-3 py-1 rounded border border-slate-200 font-medium text-slate-700 hover:bg-slate-50 shrink-0"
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
