import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    Play,
    AlertCircle as AlertCircleIcon,
    CheckCircle as CheckCircleIcon,
    XCircle as XCircleIcon,
    TrendingUp,
    Search,
    Loader2
} from 'lucide-react';
import { apiClient } from '../../../services/apiClient';
import { todayKST } from '../../../utils/date';
import {
    IspComplianceSummary,
    buildMonthlyAchievementsFromYearly,
    computeIspComplianceSummary,
} from '../../../utils/ispComplianceMetrics';
import type { AnalysisResult, ISPAchievement } from '../../../types';

interface ISPAnalysisTabProps {
    analysisResult?: AnalysisResult | null;
    dateRange?: { start: string; end: string };
}

const ISPAnalysisTab: React.FC<ISPAnalysisTabProps> = ({ analysisResult, dateRange }) => {
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [summary, setSummary] = useState<IspComplianceSummary | null>(null);
    const [error, setError] = useState<string | null>(null);

    const [achievements, setAchievements] = useState<ISPAchievement[]>([]);
    const [selectedMonth, setSelectedMonth] = useState(() => todayKST().slice(0, 7));
    const [isAchievementLoading, setIsAchievementLoading] = useState(false);
    const yearlyCacheRef = useRef<Map<string, any>>(new Map());

    const loadAchievements = useCallback(async (forceRefresh = false) => {
        const [yearStr, monthStr] = (selectedMonth || '').split('-');
        const yearNum = Number(yearStr);
        const monthNum = Number(monthStr);
        if (!yearNum || !monthNum) {
            setAchievements([]);
            return;
        }
        const cacheKey = `${yearNum}`;
        if (!forceRefresh && yearlyCacheRef.current.has(cacheKey)) {
            const cachedMembers = yearlyCacheRef.current.get(cacheKey);
            setAchievements(buildMonthlyAchievementsFromYearly(cachedMembers, monthNum, analysisResult));
            return;
        }
        setIsAchievementLoading(true);
        try {
            const yearlyRes = await apiClient.getISPAchievementYearly(yearNum, {
                detailLevel: 'summary',
            });
            const members = Array.isArray((yearlyRes as any)?.members)
                ? (yearlyRes as any).members
                : Object.values(yearlyRes?.data || {});
            yearlyCacheRef.current.set(cacheKey, members);
            setAchievements(buildMonthlyAchievementsFromYearly(members, monthNum, analysisResult));
        } catch (err) {
            console.error('Failed to load ISP achievements:', err);
            setAchievements([]);
        } finally {
            setIsAchievementLoading(false);
        }
    }, [selectedMonth, analysisResult]);

    useEffect(() => {
        loadAchievements(false);
    }, [loadAchievements]);

    const handleRunAnalysis = async () => {
        setIsAnalyzing(true);
        setError(null);
        try {
            let targetData: AnalysisResult | null | undefined = analysisResult;
            if (!targetData) {
                const res = await apiClient.getAnalysisCurrent();
                targetData = res?.data || null;
            }
            const referenceDate = dateRange?.end || todayKST();
            const computed = computeIspComplianceSummary({
                ispPlans: targetData?.ispPlans,
                memberPerformance: targetData?.memberPerformance,
                deregisteredRegNos: targetData?.deregisteredRegNos,
                referenceDate,
            });
            setSummary(computed);
        } catch (err: any) {
            setError(err?.message || 'ISP 준수율 평가 중 오류가 발생했습니다.');
            setSummary({
                hasData: false,
                denominator: null,
                numerator: null,
                nonCompliant: null,
                rate: '데이터 없음',
            });
        } finally {
            setIsAnalyzing(false);
        }
    };

    return (
        <div className="space-y-5 pb-12">
            <div className="bg-white p-5 rounded-lg border border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                        <h2 className="text-base font-bold text-slate-900">ISP 수립 및 180일 주기 준수율 평가</h2>
                        <p className="text-slate-500 text-xs mt-1">
                            기준일 회원 및 퇴록 내역을 바탕으로 180일 주기 준수 여부를 계산합니다.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={handleRunAnalysis}
                        disabled={isAnalyzing}
                        className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-xs rounded transition-colors shrink-0"
                    >
                        {isAnalyzing ? (
                            <>
                                <Loader2 size={14} className="animate-spin" />
                                <span>계산 중...</span>
                            </>
                        ) : (
                            <>
                                <Play size={14} />
                                <span>ISP 준수율 평가 실행</span>
                            </>
                        )}
                    </button>
                </div>

                {error && (
                    <div className="rounded bg-rose-50 border border-rose-200 px-4 py-3 text-xs font-semibold text-rose-700">
                        {error}
                    </div>
                )}

                {summary && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                        <div className="px-4 py-3 bg-white">
                            <p className="text-xl font-bold text-slate-900 tabular-nums">
                                {summary.hasData && summary.denominator != null ? `${summary.denominator}명` : '데이터 없음'}
                            </p>
                            <p className="text-xs font-semibold text-slate-600 mt-1">분모 대상자</p>
                        </div>
                        <div className="px-4 py-3 bg-white">
                            <p className="text-xl font-bold text-teal-700 tabular-nums">
                                {summary.hasData && summary.numerator != null ? `${summary.numerator}명` : '데이터 없음'}
                            </p>
                            <p className="text-xs font-semibold text-slate-600 mt-1">분자 (준수자)</p>
                        </div>
                        <div className="px-4 py-3 bg-white">
                            <p className="text-xl font-bold text-teal-700 tabular-nums">
                                {summary.hasData ? summary.rate : '데이터 없음'}
                            </p>
                            <p className="text-xs font-semibold text-slate-600 mt-1">ISP 준수율</p>
                        </div>
                        <div className="px-4 py-3 bg-white">
                            <p className="text-xl font-bold text-rose-700 tabular-nums">
                                {summary.hasData && summary.nonCompliant != null ? `${summary.nonCompliant}명` : '데이터 없음'}
                            </p>
                            <p className="text-xs font-semibold text-slate-600 mt-1">미수립·주기초과</p>
                        </div>
                    </div>
                )}
            </div>

            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                            <TrendingUp size={16} />
                            <span>ISP 수립 관리구분 대비 개입 달성도</span>
                        </h3>
                        <p className="text-slate-500 text-xs mt-1">
                            관리구분별(집중/일시) 월간 목표 상담 횟수 충족 여부를 확인합니다.
                        </p>
                    </div>

                    <div className="inline-flex items-center gap-2 bg-slate-50 p-1 rounded border border-slate-200">
                        <input
                            type="month"
                            value={selectedMonth}
                            onChange={(e) => setSelectedMonth(e.target.value)}
                            className="bg-white border border-slate-200 rounded text-xs font-semibold text-slate-700 px-3 py-1 outline-none focus:border-teal-700 tabular-nums"
                        />
                        <button
                            type="button"
                            onClick={() => loadAchievements(true)}
                            className="p-2 bg-white border border-slate-200 rounded hover:bg-slate-50 text-slate-700 transition-colors"
                            aria-label="선택 월 다시 조회"
                        >
                            <Search size={14} />
                        </button>
                    </div>
                </div>

                {isAchievementLoading ? (
                    <div className="flex flex-col items-center justify-center py-16 text-slate-600">
                        <Loader2 size={24} className="animate-spin mb-3" />
                        <p className="text-xs font-semibold text-slate-600">데이터 집계 중...</p>
                    </div>
                ) : achievements.length > 0 ? (
                    <div className="overflow-x-auto max-h-[60vh] overflow-y-auto custom-scrollbar">
                        <table className="w-full text-xs text-left divide-y divide-slate-200">
                            <thead className="bg-slate-50 sticky top-0">
                                <tr>
                                    <th className="px-5 py-3 font-semibold text-slate-600">회원명</th>
                                    <th className="px-5 py-3 font-semibold text-slate-600">관리구분</th>
                                    <th className="px-5 py-3 text-center font-semibold text-slate-600">목표 횟수</th>
                                    <th className="px-5 py-3 text-center font-semibold text-slate-600">실제 상담</th>
                                    <th className="px-5 py-3 text-center font-semibold text-slate-600">달성률</th>
                                    <th className="px-5 py-3 text-right font-semibold text-slate-600">상태</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 bg-white tabular-nums">
                                {achievements.map((item) => (
                                    <tr key={item.memberId} className="hover:bg-slate-50 transition-colors">
                                        <td className="px-5 py-3 font-semibold text-slate-800">
                                            <span>{item.memberName}</span>
                                            <span className="block text-[11px] font-normal text-slate-400 mt-1">{item.memberId}</span>
                                        </td>
                                        <td className="px-5 py-3">
                                            <span className={`px-2 py-1 rounded font-semibold text-[11px] ${
                                                item.managementCategory.includes('집중') || item.managementCategory.includes('고위험')
                                                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                                            }`}>
                                                {item.managementCategory}
                                            </span>
                                        </td>
                                        <td className="px-5 py-3 text-center font-medium text-slate-600">
                                            {item.targetSessions}회
                                        </td>
                                        <td className="px-5 py-3 text-center font-bold text-slate-900">
                                            {item.actualSessions}회
                                        </td>
                                        <td className="px-5 py-3 text-center">
                                            <div className="flex items-center justify-center gap-2">
                                                <div className="w-16 h-2 bg-slate-200 rounded overflow-hidden">
                                                    <div
                                                        className={`h-full rounded ${
                                                            item.status === 'success' ? 'bg-teal-700' : 'bg-rose-500'
                                                        }`}
                                                        style={{ width: `${Math.min(100, item.achievementRate)}%` }}
                                                    />
                                                </div>
                                                <span className={`font-semibold text-xs ${
                                                    item.status === 'success' ? 'text-teal-700' : 'text-rose-700'
                                                }`}>
                                                    {item.achievementRate}%
                                                </span>
                                            </div>
                                        </td>
                                        <td className="px-5 py-3 text-right">
                                            {item.status === 'success' ? (
                                                <div className="inline-flex items-center justify-end gap-1 text-teal-700 font-semibold">
                                                    <CheckCircleIcon size={14} />
                                                    <span>{item.statusText || '적정 개입 (달성)'}</span>
                                                </div>
                                            ) : item.status === 'warning' ? (
                                                <div className="inline-flex items-center justify-end gap-1 text-amber-700 font-semibold">
                                                    <AlertCircleIcon size={14} />
                                                    <span>{item.statusText || '과잉 개입 (ISP 점검 요망)'}</span>
                                                </div>
                                            ) : (
                                                <div className="inline-flex items-center justify-end gap-1 text-rose-700 font-semibold">
                                                    <XCircleIcon size={14} />
                                                    <span>{item.statusText || '개입 부족 (미달)'}</span>
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className="py-16 px-4 text-center">
                        <div className="w-12 h-12 bg-slate-100 rounded-lg flex items-center justify-center mx-auto mb-3 text-slate-500">
                            <TrendingUp size={22} />
                        </div>
                        <h4 className="text-sm text-slate-800 font-bold mb-1">데이터 없음</h4>
                        <p className="text-slate-500 text-xs">선택한 월에 해당하는 ISP 및 상담 실적 데이터가 없습니다.</p>
                    </div>
                )}
            </div>

            <div className="bg-white p-5 rounded-lg border border-slate-200 space-y-5">
                <h3 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                    <AlertCircleIcon size={15} />
                    <span>상세 평가 기준</span>
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
                    <div className="space-y-2 border-l-4 border-l-rose-600 pl-3">
                        <div className="font-bold text-slate-900">1. 집중관리 기준</div>
                        <p className="leading-relaxed">
                            집중관리 대상자는 <span className="text-rose-700 font-semibold">월 4회 이상</span>의 개입(내소, 방문, 온라인, 전화 등)이 이루어져야 달성으로 평가합니다.
                        </p>
                    </div>
                    <div className="space-y-2 border-l-4 border-l-teal-700 pl-3">
                        <div className="font-bold text-slate-900">2. 일시관리 기준</div>
                        <p className="leading-relaxed">
                            일시관리 대상자는 <span className="text-teal-700 font-semibold">월 1회 이상</span>의 개입이 이루어져야 달성으로 평가합니다.
                        </p>
                    </div>
                    <div className="space-y-2 border-l-4 border-l-slate-300 pl-3">
                        <div className="font-bold text-slate-900">3. 데이터 집계 방식</div>
                        <p className="leading-relaxed">
                            매월 1일부터 말일까지 등록된 모든 개별상담 및 자원조정 내역을 합산하여 계산합니다.
                        </p>
                    </div>
                </div>
                <div className="pt-4 border-t border-slate-200 space-y-3">
                    <div className="font-bold text-slate-900 text-xs">
                        자살 사례 위험도 기준 (MHIS)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
                        <div className="space-y-2 border-l-4 border-l-rose-600 pl-3">
                            <div className="font-bold text-slate-900">고위험군 기준</div>
                            <p className="leading-relaxed">
                                급성위기·자살시도 직후 대상자는 <span className="text-rose-700 font-semibold">월 4회 이상</span>(주 1회)의 개입이 이루어져야 달성으로 평가합니다.
                            </p>
                        </div>
                        <div className="space-y-2 border-l-4 border-l-amber-500 pl-3">
                            <div className="font-bold text-slate-900">중위험군 기준</div>
                            <p className="leading-relaxed">
                                집중관리·지속적 자살사고 대상자는 <span className="text-amber-700 font-semibold">월 2회 이상</span>(격주 1회)의 개입이 이루어져야 달성으로 평가합니다.
                            </p>
                        </div>
                        <div className="space-y-2 border-l-4 border-l-teal-700 pl-3">
                            <div className="font-bold text-slate-900">저위험군 기준</div>
                            <p className="leading-relaxed">
                                유지관리·증상 완화 대상자는 <span className="text-teal-700 font-semibold">월 1회 이상</span>의 개입이 이루어져야 달성으로 평가합니다.
                            </p>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ISPAnalysisTab;
