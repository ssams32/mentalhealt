import React, { useMemo, useState } from 'react';
import type { Referral, SuicideAttempterReferral, User } from '../../types';
import type { SuicideAccessCandidate } from '../../shared/suicideAccess';
import {
    DEFAULT_OVERLOAD_MULTIPLIER,
    computeSuicideDashboardStats,
    resolveAvailableSuicideStatsYears,
    sanitizeOverloadMultiplier,
} from '../../utils/suicideStats';
import { todayKST } from '../../utils/date';
import { RotateCcw } from 'lucide-react';

export interface SuicideStatsViewProps {
    referrals: Referral[];
    suicideAttempterReferrals: SuicideAttempterReferral[];
    users?: readonly (User | SuicideAccessCandidate)[];
    anonymizeDestroyed?: boolean;
    referenceDate?: string;
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MIN_OVERLOAD_STEP = 0.5;
const MAX_OVERLOAD_STEP = 5.0;

export function formatOverloadMonthsSummary(overloadMonths: readonly number[]): string {
    const sorted = Array.from(
        new Set(overloadMonths.filter((m) => Number.isInteger(m) && m >= 1 && m <= 12)),
    ).sort((a, b) => a - b);

    if (sorted.length === 0) {
        return '0개월';
    }

    const ranges: string[] = [];
    let rangeStart = sorted[0];
    let rangeEnd = sorted[0];

    for (let i = 1; i < sorted.length; i += 1) {
        const current = sorted[i];
        if (current === rangeEnd + 1) {
            rangeEnd = current;
        } else {
            ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}~${rangeEnd}`);
            rangeStart = current;
            rangeEnd = current;
        }
    }
    ranges.push(rangeStart === rangeEnd ? `${rangeStart}` : `${rangeStart}~${rangeEnd}`);

    return `${sorted.length}개월 (${ranges.join(', ')}월)`;
}

const SuicideStatsView: React.FC<SuicideStatsViewProps> = ({
    referrals,
    suicideAttempterReferrals,
    users,
    anonymizeDestroyed = false,
    referenceDate,
}) => {
    const resolvedReferenceDate = referenceDate || todayKST();
    const defaultYear = resolvedReferenceDate.slice(0, 4);

    const availableYears = useMemo(
        () =>
            resolveAvailableSuicideStatsYears({
                suicideAttempters: suicideAttempterReferrals,
                referrals,
                defaultYear,
            }),
        [suicideAttempterReferrals, referrals, defaultYear],
    );

    const [selectedYear, setSelectedYear] = useState<string>(defaultYear);
    const effectiveYear = availableYears.includes(selectedYear)
        ? selectedYear
        : availableYears[0] || defaultYear;

    const [overloadInput, setOverloadInput] = useState<string>(
        String(DEFAULT_OVERLOAD_MULTIPLIER),
    );
    const effectiveMultiplier = useMemo(
        () => sanitizeOverloadMultiplier(overloadInput),
        [overloadInput],
    );

    const adjustOverloadMultiplier = (delta: number) => {
        const next = Math.min(
            MAX_OVERLOAD_STEP,
            Math.max(MIN_OVERLOAD_STEP, Number((effectiveMultiplier + delta).toFixed(1))),
        );
        setOverloadInput(next.toFixed(1));
    };

    const stats = useMemo(
        () =>
            computeSuicideDashboardStats({
                suicideAttempters: suicideAttempterReferrals,
                referrals,
                users,
                year: effectiveYear,
                referenceDate: resolvedReferenceDate,
                overloadMultiplier: effectiveMultiplier,
                anonymizeDestroyed,
            }),
        [
            suicideAttempterReferrals,
            referrals,
            users,
            effectiveYear,
            resolvedReferenceDate,
            effectiveMultiplier,
            anonymizeDestroyed,
        ],
    );

    const {
        workload,
        sixMonthRetention,
        newRegistrations,
        dischargedLinkages,
        highRiskRegistration,
        elderlyReferrals,
    } = stats;

    const quarterlyNewRegistrations = useMemo(
        () => [
            {
                label: '1Q',
                value: newRegistrations.monthly.slice(0, 3).reduce((a, b) => a + b, 0),
            },
            {
                label: '2Q',
                value: newRegistrations.monthly.slice(3, 6).reduce((a, b) => a + b, 0),
            },
            {
                label: '3Q',
                value: newRegistrations.monthly.slice(6, 9).reduce((a, b) => a + b, 0),
            },
            {
                label: '4Q',
                value: newRegistrations.monthly.slice(9, 12).reduce((a, b) => a + b, 0),
            },
        ],
        [newRegistrations.monthly],
    );

    const maxWorkloadCellTotal = useMemo(() => {
        let peak = 1;
        for (const row of workload.rows) {
            for (const cell of row.months) {
                if (cell.total > peak) {
                    peak = cell.total;
                }
            }
        }
        return peak;
    }, [workload.rows]);

    const trendSeries = useMemo(
        () => [
            {
                key: 'newRegistrations',
                legendLabel: `신규 등록 · 의뢰관리 (합계 ${newRegistrations.total}명)`,
                tableLabel: '신규 등록 (의뢰관리)',
                unit: '명',
                total: newRegistrations.total,
                monthly: newRegistrations.monthly,
                barColorClass: 'bg-[#B45309]',
                totalTextClass: 'text-[#B45309]',
            },
            {
                key: 'dischargedLinkages',
                legendLabel: `퇴원 연계 · 의뢰관리 (합계 ${dischargedLinkages.total}건)`,
                tableLabel: '퇴원 연계 (의뢰관리)',
                unit: '건',
                total: dischargedLinkages.total,
                monthly: dischargedLinkages.monthly,
                barColorClass: 'bg-[#1D5E9E]',
                totalTextClass: 'text-[#18181B]',
            },
            {
                key: 'elderlyLedger',
                legendLabel: `65세 이상 · 대장 (합계 ${elderlyReferrals.suicideLedgerCount}건)`,
                tableLabel: '65세 이상 의뢰 (대장)',
                unit: '건',
                total: elderlyReferrals.suicideLedgerCount,
                monthly: elderlyReferrals.suicideLedgerMonthly,
                barColorClass: 'bg-[#786B65]',
                totalTextClass: 'text-[#18181B]',
            },
            {
                key: 'elderlyReferral',
                legendLabel: `65세 이상 · 의뢰관리 (합계 ${elderlyReferrals.referralCount}건)`,
                tableLabel: '65세 이상 의뢰 (의뢰관리)',
                unit: '건',
                total: elderlyReferrals.referralCount,
                monthly: elderlyReferrals.referralMonthly,
                barColorClass: 'bg-[#A8A29E]',
                totalTextClass: 'text-[#18181B]',
            },
        ],
        [newRegistrations, dischargedLinkages, elderlyReferrals],
    );

    const maxTrendMonthlyValue = useMemo(() => {
        let peak = 2;
        for (const series of trendSeries) {
            for (const value of series.monthly) {
                if (value > peak) {
                    peak = value;
                }
            }
        }
        return peak;
    }, [trendSeries]);

    const retentionBreakdownParts = [
        `시도자 ${sixMonthRetention.byTarget.attempter.numerator}/${sixMonthRetention.byTarget.attempter.denominator}`,
        `가족 ${sixMonthRetention.byTarget.family.numerator}/${sixMonthRetention.byTarget.family.denominator}`,
        `유족 ${sixMonthRetention.byTarget.bereaved.numerator}/${sixMonthRetention.byTarget.bereaved.denominator}`,
        ...(sixMonthRetention.byTarget.unknown.denominator > 0
            ? [
                  `미분류 ${sixMonthRetention.byTarget.unknown.numerator}/${sixMonthRetention.byTarget.unknown.denominator}`,
              ]
            : []),
    ];

    return (
        <div
            data-testid="suicide-stats-view"
            className="bg-[#FCFBFA] rounded-2xl border border-[#E5DDD5] p-5 md:p-7 space-y-6 mb-16 text-[#18181B]"
            style={{ fontVariantNumeric: 'tabular-nums' }}
        >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-[#E8E1D9]">
                <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-[20px] font-extrabold tracking-tight text-[#18181B]">
                        자살 통계
                    </h2>
                    <span className="px-2.5 py-0.5 rounded-md bg-[#F5F2EE] border border-[#E2DAD0] text-[11.5px] font-semibold text-[#57534E]">
                        자살예방팀 내부 집계
                    </span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2.5">
                    <label htmlFor="suicide-stats-year" className="sr-only">
                        집계 연도
                    </label>
                    <select
                        id="suicide-stats-year"
                        data-testid="suicide-stats-year-select"
                        value={effectiveYear}
                        onChange={(e) => setSelectedYear(e.target.value)}
                        className="h-9 bg-white border border-[#DCD4CB] rounded-lg px-3 text-[13px] font-semibold text-[#1C1917] outline-none focus:border-[#B45309] cursor-pointer"
                    >
                        {availableYears.map((yr) => (
                            <option key={yr} value={yr}>
                                {yr}년
                            </option>
                        ))}
                    </select>

                    <div className="inline-flex items-center h-9 bg-white border border-[#DCD4CB] rounded-lg divide-x divide-[#E8E1D9] overflow-hidden">
                        <button
                            type="button"
                            data-testid="suicide-stats-overload-decrease"
                            aria-label="과중 기준 배수 감소"
                            onClick={() => adjustOverloadMultiplier(-0.1)}
                            className="w-8 h-full inline-flex items-center justify-center text-sm font-bold text-[#57534E] hover:bg-[#F7F4F0] transition-colors"
                        >
                            -
                        </button>
                        <div className="px-3 h-full inline-flex items-center text-[13px] font-semibold text-[#292524]">
                            <label
                                htmlFor="suicide-stats-overload-multiplier"
                                className="whitespace-nowrap cursor-pointer mr-1"
                            >
                                과중 기준:
                            </label>
                            <input
                                id="suicide-stats-overload-multiplier"
                                data-testid="suicide-stats-overload-input"
                                type="number"
                                step="0.1"
                                min="0.5"
                                max="5"
                                value={overloadInput}
                                onChange={(e) => setOverloadInput(e.target.value)}
                                className="w-7 bg-transparent text-center font-bold text-[#18181B] outline-none focus:text-[#B45309] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <span>배</span>
                        </div>
                        <button
                            type="button"
                            data-testid="suicide-stats-overload-increase"
                            aria-label="과중 기준 배수 증가"
                            onClick={() => adjustOverloadMultiplier(0.1)}
                            className="w-8 h-full inline-flex items-center justify-center text-sm font-bold text-[#57534E] hover:bg-[#F7F4F0] transition-colors"
                        >
                            +
                        </button>
                    </div>

                    {effectiveMultiplier !== DEFAULT_OVERLOAD_MULTIPLIER && (
                        <button
                            type="button"
                            onClick={() => setOverloadInput(String(DEFAULT_OVERLOAD_MULTIPLIER))}
                            className="h-9 inline-flex items-center gap-1 px-2.5 rounded-lg bg-white border border-[#DCD4CB] text-xs font-semibold text-[#57534E] hover:bg-[#F7F4F0] transition-colors"
                        >
                            <RotateCcw size={12} />
                            <span>1.5배</span>
                        </button>
                    )}
                </div>
            </div>

            <div
                data-testid="suicide-stats-cards-grid"
                className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
            >
                <div
                    data-testid="metric-card-1-workload"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                사례관리자 1인당 월별 관리 인원
                            </h3>
                            {workload.overloadCellCount > 0 ? (
                                <span
                                    data-testid="metric-card-1-overload-badge"
                                    className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#FEE2E2] border border-[#F87171] text-[#B91C1C] text-xs font-bold shrink-0"
                                >
                                    과중 {workload.overloadCellCount}건
                                </span>
                            ) : (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#F7F4F0] border border-[#E2DAD0] text-[#57534E] text-xs font-semibold shrink-0">
                                    과중 0건
                                </span>
                            )}
                        </div>

                        <div className="mt-3 flex items-baseline gap-1.5">
                            <span className="text-[34px] leading-none font-extrabold tracking-tight text-[#18181B]">
                                {workload.avgMonthlyPerManager.toFixed(1)}명
                            </span>
                            <span className="text-[13px] font-medium text-[#57534E]">
                                /인 · 월평균 재적
                            </span>
                        </div>
                    </div>

                    <p className="mt-5 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 자살시도자 대장 | 산정: 월말 배정 재적 인원 ÷ 담당자 수 (
                        {workload.managerCount}명)
                    </p>
                </div>

                <div
                    data-testid="metric-card-2-retention"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                자살시도자/유족 6개월 이상 관리율
                            </h3>
                        </div>

                        <div className="mt-3 flex items-baseline gap-2">
                            <span className="text-[34px] leading-none font-extrabold tracking-tight text-[#18181B]">
                                {sixMonthRetention.total.rate}%
                            </span>
                            <span className="text-[13px] font-medium text-[#6B6560]">
                                {sixMonthRetention.total.numerator}/
                                {sixMonthRetention.total.denominator}건
                            </span>
                        </div>

                        <p className="mt-2.5 text-xs font-medium text-[#57534E]">
                            {retentionBreakdownParts.join(' · ')}
                        </p>
                    </div>

                    <p className="mt-4 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 자살시도자 대장 | 산정: 접수 후 6개월 경과 건 중 미종결 유지 비율
                    </p>
                </div>

                <div
                    data-testid="metric-card-3-new-reg"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                자살 대상자 신규 등록자수
                            </h3>
                        </div>

                        <div className="mt-3 flex items-baseline gap-1.5">
                            <span className="text-[34px] leading-none font-extrabold tracking-tight text-[#18181B]">
                                {newRegistrations.total}명
                            </span>
                        </div>

                        <p className="mt-2.5 text-xs font-medium text-[#57534E]">
                            {quarterlyNewRegistrations
                                .map((q) => `${q.label} ${q.value}`)
                                .join(' · ')}
                        </p>
                    </div>

                    <p className="mt-4 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 의뢰관리 | 산정: 자살예방 팀 또는 자살 구분 의뢰 중 서비스 등록자
                        (별도 등록일 필드 없어 의뢰일 기준, 동일인 중복 제외)
                    </p>
                </div>

                <div
                    data-testid="metric-card-4-discharged"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                퇴원 자살시도자 연계 건수
                            </h3>
                        </div>

                        <div className="mt-3 flex items-baseline gap-2">
                            <span className="text-[34px] leading-none font-extrabold tracking-tight text-[#18181B]">
                                {dischargedLinkages.total}건
                            </span>
                        </div>

                        {dischargedLinkages.total > 0 && (
                            <p className="mt-2.5 text-xs font-medium text-[#57534E]">
                                시도자 {dischargedLinkages.attempterCount}건 · 유족·고위험군{' '}
                                {dischargedLinkages.otherCategoryCount}건
                            </p>
                        )}
                    </div>

                    <p className="mt-5 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 의뢰관리 | 산정: 자살 구분 지정 · 응급실·병동 퇴원 후 센터 연계
                    </p>
                </div>

                <div
                    data-testid="metric-card-5-high-risk"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                연계 고위험군 서비스 등록율
                            </h3>
                        </div>

                        <div className="mt-3 flex items-baseline gap-2">
                            <span className="text-[34px] leading-none font-extrabold tracking-tight text-[#18181B]">
                                {highRiskRegistration.rate}%
                            </span>
                            <span className="text-[13px] font-medium text-[#6B6560]">
                                {highRiskRegistration.numerator}/{highRiskRegistration.denominator}
                                건
                            </span>
                        </div>
                    </div>

                    <p className="mt-5 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 의뢰관리 | 산정: 자살예방 팀 또는 자살 구분 의뢰 중 위험도 &apos;고&apos;
                        대상 서비스 등록 비율 (위험도 미입력·미평가 분모 제외, 동일인 중복 제외)
                    </p>
                </div>

                <div
                    data-testid="metric-card-6-elderly"
                    className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 flex flex-col justify-between min-h-[184px]"
                >
                    <div>
                        <div className="flex items-center justify-between gap-2 min-h-[26px]">
                            <h3 className="text-[13px] font-semibold text-[#3F3A36]">
                                65세 이상 의뢰 건수
                            </h3>
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#F7F4F0] border border-[#E2DAD0] text-[#57534E] text-[11px] font-semibold shrink-0">
                                출처 분리 집계
                            </span>
                        </div>

                        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <div className="inline-flex items-baseline gap-1.5">
                                <span className="text-xs font-semibold text-[#6B6560]">대장</span>
                                <span
                                    data-testid="metric-card-6-ledger-count"
                                    className="text-[32px] leading-none font-extrabold tracking-tight text-[#18181B]"
                                >
                                    {elderlyReferrals.suicideLedgerCount}
                                </span>
                                <span className="text-xl font-extrabold text-[#18181B]">건</span>
                            </div>
                            <span className="text-xl font-normal text-[#D6CEC5]">/</span>
                            <div className="inline-flex items-baseline gap-1.5">
                                <span className="text-xs font-semibold text-[#6B6560]">
                                    의뢰관리
                                </span>
                                <span
                                    data-testid="metric-card-6-referral-count"
                                    className="text-[32px] leading-none font-extrabold tracking-tight text-[#18181B]"
                                >
                                    {elderlyReferrals.referralCount}
                                </span>
                                <span className="text-xl font-extrabold text-[#18181B]">건</span>
                            </div>
                        </div>
                    </div>

                    <p className="mt-5 pt-3 border-t border-[#EFEAE4] text-[11.5px] text-[#6B6560] leading-snug">
                        출처: 자살시도자 대장 · 의뢰관리 분리 | 산정: 접수·의뢰일 기준 만 65세 이상
                        (의뢰관리는 자살예방 팀 또는 자살 구분 지정, 합산 제외)
                    </p>
                </div>
            </div>

            <div className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-2">
                    <div>
                        <h3 className="text-[16px] font-extrabold text-[#18181B]">
                            사례관리자별 월별 재적 관리 인원 현황
                        </h3>
                        <p className="text-xs text-[#6B6560] mt-1">
                            인·월평균 {workload.avgMonthlyPerManager.toFixed(1)}명 기준 · 당월
                            담당자 평균의 {effectiveMultiplier}배 초과 시 빨간색 경고 표시 · 셀 하단
                            숫자는 등록/미등록 건수
                            {workload.legacyClosedExcludedCount > 0
                                ? ` · 종결일 미기재 종결 ${workload.legacyClosedExcludedCount}건 제외`
                                : ''}
                        </p>
                    </div>

                    <div className="flex items-center gap-4 text-xs font-medium text-[#57534E] shrink-0">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 rounded-[3px] bg-white border border-[#D4CCC3]" />
                            정상 범위
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 rounded-[3px] bg-[#FEE2E2] border border-[#EF4444]" />
                            과중 경고
                        </span>
                    </div>
                </div>

                <div className="overflow-x-auto overflow-y-auto max-h-[560px] rounded-xl border border-[#E5DDD5]">
                    <table
                        data-testid="suicide-workload-monthly-table"
                        className="w-full min-w-[980px] text-xs border-collapse"
                    >
                        <thead className="sticky top-0 z-10 bg-[#F7F4F0] border-b border-[#E5DDD5]">
                            <tr className="text-[#57534E] font-semibold">
                                <th className="px-4 py-3 text-left whitespace-nowrap">담당자명</th>
                                {MONTHS.map((m) => (
                                    <th key={m} className="px-1.5 py-3 text-center whitespace-nowrap">
                                        {m}월
                                    </th>
                                ))}
                                <th className="px-4 py-3 text-right whitespace-nowrap">
                                    월평균 재적
                                </th>
                                <th className="px-4 py-3 text-center whitespace-nowrap">
                                    과중 월 요약
                                </th>
                                <th className="px-4 py-3 text-right whitespace-nowrap">
                                    연간 추이
                                </th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#ECE6DF] bg-white">
                            {workload.rows.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={16}
                                        className="py-12 text-center text-[#78716C] font-medium"
                                    >
                                        {workload.excludedNonTeamCaseCount > 0 ||
                                        workload.ambiguousHomonymCaseCount > 0
                                            ? `${effectiveYear}년 자살예방 담당 직원에게 배정된 재적 관리 데이터가 없습니다.`
                                            : `${effectiveYear}년 집계 대상 자살시도자 대장 관리 데이터가 없습니다.`}
                                    </td>
                                </tr>
                            ) : (
                                workload.rows.map((row) => {
                                    const hasOverload = row.overloadMonths.length > 0;
                                    const overloadSummaryText = formatOverloadMonthsSummary(
                                        row.overloadMonths,
                                    );
                                    return (
                                        <tr key={row.assignee} className="bg-white">
                                            <td
                                                className={`px-4 py-3 whitespace-nowrap ${
                                                    row.isUnassigned
                                                        ? 'font-semibold text-[13px] text-[#57534E]'
                                                        : 'font-bold text-[13.5px] text-[#1C1917]'
                                                }`}
                                            >
                                                {row.assignee}
                                            </td>
                                            {row.months.map((cell, mIdx) => {
                                                const monthSummary =
                                                    workload.monthlySummaries[mIdx];
                                                const tooltip = `${cell.month}월 재적 ${cell.total}명 (등록 ${cell.registered} / 미등록 ${cell.unregistered}) · 당월 담당자 평균 ${monthSummary.averagePerManager}명 · 과중 기준 >${monthSummary.overloadThreshold}명`;
                                                return (
                                                    <td
                                                        key={cell.month}
                                                        data-overloaded={
                                                            cell.isOverloaded ? 'true' : 'false'
                                                        }
                                                        title={tooltip}
                                                        className="p-1 text-center align-middle bg-white"
                                                    >
                                                        <div
                                                            className={`mx-auto w-[46px] py-1.5 rounded-lg flex flex-col items-center justify-center leading-tight ${
                                                                cell.isOverloaded
                                                                    ? 'bg-[#FEE2E2] border border-[#F87171]'
                                                                    : 'bg-white'
                                                            }`}
                                                        >
                                                            <span
                                                                className={
                                                                    cell.isOverloaded
                                                                        ? 'text-[14px] font-extrabold text-[#991B1B]'
                                                                        : cell.total === 0
                                                                          ? 'text-[14px] font-medium text-[#78716C]'
                                                                          : 'text-[14px] font-semibold text-[#1C1917]'
                                                                }
                                                            >
                                                                {cell.total}
                                                            </span>
                                                            <span
                                                                className={
                                                                    cell.isOverloaded
                                                                        ? 'mt-0.5 text-[10.5px] font-semibold text-[#991B1B]/85'
                                                                        : 'mt-0.5 text-[10.5px] text-[#8C857E]'
                                                                }
                                                            >
                                                                {cell.registered}/{cell.unregistered}
                                                            </span>
                                                        </div>
                                                    </td>
                                                );
                                            })}
                                            <td className="px-4 py-3 text-right font-extrabold text-[14.5px] text-[#18181B] whitespace-nowrap">
                                                {row.avgMonthlyTotal.toFixed(1)}명
                                            </td>
                                            <td className="px-4 py-3 text-center whitespace-nowrap">
                                                {hasOverload ? (
                                                    <span
                                                        data-testid="workload-row-overload-summary"
                                                        className="inline-block px-3 py-1 rounded-md bg-[#FEE2E2] border border-[#F87171] text-[#991B1B] text-xs font-bold"
                                                    >
                                                        {overloadSummaryText}
                                                    </span>
                                                ) : (
                                                    <span
                                                        data-testid="workload-row-overload-summary"
                                                        className="inline-block px-3 py-1 rounded-md bg-white border border-[#E2DAD0] text-[#57534E] text-xs font-medium"
                                                    >
                                                        0개월
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 align-middle">
                                                <div
                                                    data-testid="workload-row-sparkline"
                                                    aria-label={`${row.assignee} 연간 재적 추이`}
                                                    className="ml-auto flex items-end justify-end gap-[2px] h-7 w-[82px]"
                                                >
                                                    {row.months.map((cell) => {
                                                        const heightPx =
                                                            cell.total === 0
                                                                ? 2
                                                                : Math.max(
                                                                      4,
                                                                      Math.round(
                                                                          (cell.total /
                                                                              maxWorkloadCellTotal) *
                                                                              26,
                                                                      ),
                                                                  );
                                                        const barColorClass =
                                                            cell.total === 0
                                                                ? 'bg-[#E7E0D8]'
                                                                : hasOverload
                                                                  ? 'bg-[#B91C1C]'
                                                                  : row.isUnassigned
                                                                    ? 'bg-[#CFC9C2]'
                                                                    : 'bg-[#D6C7BC]';
                                                        return (
                                                            <span
                                                                key={cell.month}
                                                                title={`${cell.month}월 ${cell.total}명`}
                                                                style={{ height: `${heightPx}px` }}
                                                                className={`w-[5px] rounded-t-[1.5px] shrink-0 ${barColorClass}`}
                                                            />
                                                        );
                                                    })}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                {!workload.teamFilterApplied && (
                    <p
                        data-testid="suicide-workload-users-fallback-notice"
                        className="text-xs text-[#92400E] bg-[#FEF3C7]/60 border border-[#FDE68A] rounded-lg px-3.5 py-2 font-medium"
                    >
                        직원 목록이 아직 불러와지지 않아 팀 구분 없이 대장 담당자 전체를 임시로 표시합니다.
                    </p>
                )}

                {workload.teamFilterApplied && workload.excludedNonTeamCaseCount > 0 && (
                    <p
                        data-testid="suicide-workload-excluded-notice"
                        className="text-xs text-[#57534E] bg-[#F7F4F0] border border-[#E5DDD5] rounded-lg px-3.5 py-2 font-medium"
                    >
                        자살예방 담당 외 직원 {workload.excludedNonTeamAssigneeCount}명의 관리 사례{' '}
                        {workload.excludedNonTeamCaseCount}건은 표·담당자 수·평균·과중 판정에서 제외되었습니다.
                    </p>
                )}

                {workload.teamFilterApplied && workload.ambiguousHomonymCaseCount > 0 && (
                    <p
                        data-testid="suicide-workload-homonym-notice"
                        className="text-xs text-[#92400E] bg-[#FEF3C7]/60 border border-[#FDE68A] rounded-lg px-3.5 py-2 font-medium"
                    >
                        동명이인 구분이 필요한 담당자 {workload.ambiguousHomonymAssigneeCount}명의 사례{' '}
                        {workload.ambiguousHomonymCaseCount}건은 임의 합산하지 않고 집계에서 제외했습니다.
                    </p>
                )}
            </div>

            <div className="bg-white rounded-xl border border-[#E2DAD0] shadow-[0_1px_2px_rgba(28,25,23,0.03)] p-6 space-y-5">
                <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-3">
                    <div>
                        <h3 className="text-[16px] font-extrabold text-[#18181B]">
                            월별 신규 등록 · 퇴원 연계 · 65세 이상 의뢰 추이
                        </h3>
                        <p className="text-xs text-[#6B6560] mt-1">
                            {effectiveYear}년 1월~12월 월별 유입 및 연계 건수 요약
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-medium text-[#3F3A36]">
                        {trendSeries.map((series) => (
                            <span key={series.key} className="inline-flex items-center gap-1.5">
                                <span
                                    className={`w-2.5 h-2.5 rounded-[2px] shrink-0 ${series.barColorClass}`}
                                />
                                <span>{series.legendLabel}</span>
                            </span>
                        ))}
                    </div>
                </div>

                <div data-testid="suicide-monthly-trends-chart" className="pt-3">
                    <div className="grid grid-cols-12 gap-1.5 sm:gap-3 items-end h-[92px] border-b border-[#E5DDD5] pb-2 px-1">
                        {MONTHS.map((month, monthIdx) => (
                            <div
                                key={month}
                                className="h-full flex items-end justify-center gap-[2px] sm:gap-[3px]"
                            >
                                {trendSeries.map((series) => {
                                    const value = series.monthly[monthIdx] || 0;
                                    const heightPx =
                                        value === 0
                                            ? 0
                                            : Math.max(
                                                  12,
                                                  Math.round(
                                                      (value / maxTrendMonthlyValue) * 80,
                                                  ),
                                              );
                                    return (
                                        <span
                                            key={series.key}
                                            data-series={series.key}
                                            data-value={value}
                                            title={`${month}월 ${series.tableLabel}: ${value}${series.unit}`}
                                            style={{ height: `${heightPx}px` }}
                                            className={`w-[7px] sm:w-[9px] rounded-t-[2px] shrink-0 ${
                                                value > 0 ? series.barColorClass : 'bg-transparent'
                                            }`}
                                        />
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                    <div className="grid grid-cols-12 gap-1.5 sm:gap-3 pt-2 px-1 text-center text-xs font-medium text-[#6B6560]">
                        {MONTHS.map((month) => (
                            <span key={month}>{month}월</span>
                        ))}
                    </div>
                </div>

                <div className="overflow-x-auto overflow-y-auto max-h-[320px] pt-1">
                    <table
                        data-testid="suicide-monthly-trends-table"
                        className="w-full min-w-[820px] text-xs border-collapse"
                    >
                        <thead>
                            <tr className="border-b border-[#E5DDD5] text-[#6B6560]">
                                <th className="py-2.5 pr-4 text-left font-medium whitespace-nowrap">
                                    구분
                                </th>
                                {MONTHS.map((m) => (
                                    <th
                                        key={m}
                                        className="py-2.5 px-2 text-center font-bold text-[#3F3A36] whitespace-nowrap"
                                    >
                                        {m}월
                                    </th>
                                ))}
                                <th className="py-2.5 pl-4 text-right font-medium whitespace-nowrap">
                                    합계
                                </th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFEAE4]">
                            {trendSeries.map((series) => (
                                <tr key={series.key}>
                                    <td className="py-3 pr-4 font-medium text-[#292524] whitespace-nowrap">
                                        {series.tableLabel}
                                    </td>
                                    {series.monthly.map((val, idx) => (
                                        <td
                                            key={idx}
                                            className={`py-3 px-2 text-center whitespace-nowrap ${
                                                val > 0
                                                    ? 'font-bold text-[#18181B]'
                                                    : 'font-medium text-[#6B6560]'
                                            }`}
                                        >
                                            {val}
                                        </td>
                                    ))}
                                    <td
                                        className={`py-3 pl-4 text-right font-extrabold whitespace-nowrap ${series.totalTextClass}`}
                                    >
                                        {series.total}
                                        {series.unit}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default SuicideStatsView;
