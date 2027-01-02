
import React from 'react';
import { CounselorPerformance } from '../../types';
import _ from 'lodash';

interface SummaryCardsProps {
    counselorData: CounselorPerformance[];
}

const SummaryCards: React.FC<SummaryCardsProps> = ({ counselorData }) => {
    const safeCounselorData = Array.isArray(counselorData) ? counselorData : [];
    const grandTotal = _.sumBy(safeCounselorData, (c: any) => (Array.isArray(c.allSessions) ? c.allSessions : []).length);
    const registrantTotal = _.sumBy(safeCounselorData, (c: any) => (Array.isArray(c.allSessions) ? c.allSessions : []).filter((s: any) => s.category === 'individual' || s.category === 'resource').length);
    const generalTotal = _.sumBy(safeCounselorData, (c: any) => (Array.isArray(c.allSessions) ? c.allSessions : []).filter((s: any) => s.category === 'general').length);
    const totalCounselors = new Set(safeCounselorData.map(c => c.counselorName)).size;

    const registrantRatio = grandTotal > 0 ? Math.round((registrantTotal / grandTotal) * 100) : 0;
    const generalRatio = grandTotal > 0 ? Math.round((generalTotal / grandTotal) * 100) : 0;

    return (
        <section aria-label="분석결과 요약" className="space-y-2">
            <h2 className="text-sm font-bold text-slate-900 tracking-tight">분석결과 요약</h2>
            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                <div className="px-5 py-4">
                    <div className="flex items-baseline gap-2">
                        <span className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">{registrantTotal.toLocaleString()}</span>
                        <span className="text-xs font-semibold text-teal-700 tabular-nums">{registrantRatio}%</span>
                    </div>
                    <p className="text-xs font-semibold text-slate-700 mt-1">등록자 상담 건수</p>
                    <p className="text-[11px] text-slate-500 mt-1">개별상담 + 자원조정</p>
                    <div className="mt-2 h-1 bg-slate-100 rounded overflow-hidden">
                        <div className="h-full bg-teal-700 rounded" style={{ width: `${registrantRatio}%` }} />
                    </div>
                </div>

                <div className="px-5 py-4">
                    <div className="flex items-baseline gap-2">
                        <span className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">{generalTotal.toLocaleString()}</span>
                        <span className="text-xs font-semibold text-slate-600 tabular-nums">{generalRatio}%</span>
                    </div>
                    <p className="text-xs font-semibold text-slate-700 mt-1">일반상담 건수</p>
                    <p className="text-[11px] text-slate-500 mt-1">접수상담대장 집계</p>
                    <div className="mt-2 h-1 bg-slate-100 rounded overflow-hidden">
                        <div className="h-full bg-slate-300 rounded" style={{ width: `${generalRatio}%` }} />
                    </div>
                </div>

                <div className="px-5 py-4">
                    <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">{grandTotal.toLocaleString()}</div>
                    <p className="text-xs font-semibold text-slate-700 mt-1">총 상담 건수</p>
                    <p className="text-[11px] text-slate-500 mt-1">등록자 + 일반 합계</p>
                </div>

                <div className="px-5 py-4">
                    <div className="text-2xl font-bold text-slate-900 tabular-nums tracking-tight">{totalCounselors.toLocaleString()}</div>
                    <p className="text-xs font-semibold text-slate-700 mt-1">총 상담자 수</p>
                    <p className="text-[11px] text-slate-500 mt-1">선택 기간 내 활동 인원</p>
                </div>
            </div>
        </section>
    );
};

export default SummaryCards;
