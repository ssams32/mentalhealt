import React, { useMemo, useState } from 'react';
import type { Referral, SuicideAttempterReferral } from '../../types';
import {
    DEFAULT_OVERLOAD_MULTIPLIER,
    computeSuicideDashboardStats,
    resolveAvailableSuicideStatsYears,
    sanitizeOverloadMultiplier,
} from '../../utils/suicideStats';
import { todayKST } from '../../utils/date';
import { AlertTriangle, Calendar, CheckCircle2, RotateCcw, ShieldAlert, TrendingUp, UserCheck, Users } from 'lucide-react';

export interface SuicideStatsViewProps {
    referrals: Referral[];
    suicideAttempterReferrals: SuicideAttempterReferral[];
    anonymizeDestroyed?: boolean;
    referenceDate?: string;
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const SuicideStatsView: React.FC<SuicideStatsViewProps> = ({
    referrals,
    suicideAttempterReferrals,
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
    const effectiveYear = availableYears.includes(selectedYear) ? selectedYear : (availableYears[0] || defaultYear);

    const [overloadInput, setOverloadInput] = useState<string>(String(DEFAULT_OVERLOAD_MULTIPLIER));
    const effectiveMultiplier = useMemo(() => sanitizeOverloadMultiplier(overloadInput), [overloadInput]);

    const stats = useMemo(
        () =>
            computeSuicideDashboardStats({
                suicideAttempters: suicideAttempterReferrals,
                referrals,
                year: effectiveYear,
                referenceDate: resolvedReferenceDate,
                overloadMultiplier: effectiveMultiplier,
                anonymizeDestroyed,
            }),
        [suicideAttempterReferrals, referrals, effectiveYear, resolvedReferenceDate, effectiveMultiplier, anonymizeDestroyed],
    );

    const { workload, sixMonthRetention, newRegistrations, dischargedLinkages, highRiskRegistration, elderlyReferrals } =
        stats;

    return (
        <div
            data-testid="suicide-stats-view"
            className="space-y-6 pb-16"
            style={{ fontVariantNumeric: 'tabular-nums' }}
        >
            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-black">
                            자살 관리 지표 6종
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                            임시 산정 기준 명시 (검수용)
                        </span>
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-bold">
                            대상자 실명 미표시
                        </span>
                    </div>
                    <p className="text-xs font-bold text-slate-500">
                        동일인이 자살시도자 대장과 의뢰관리 양쪽에 존재할 수 있어, 이중 집계 오해를 막기 위해 모든 지표에 집계 출처를 분리 명시합니다.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2">
                        <Calendar size={15} className="text-indigo-600 shrink-0" />
                        <label htmlFor="suicide-stats-year" className="text-xs font-black text-slate-600">
                            집계 연도
                        </label>
                        <select
                            id="suicide-stats-year"
                            data-testid="suicide-stats-year-select"
                            value={effectiveYear}
                            onChange={(e) => setSelectedYear(e.target.value)}
                            className="bg-white border border-slate-200 rounded-xl px-2.5 py-1 text-xs font-black text-slate-800 outline-none focus:border-indigo-500 cursor-pointer"
                        >
                            {availableYears.map((yr) => (
                                <option key={yr} value={yr}>
                                    {yr}년
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-2">
                        <ShieldAlert size={15} className="text-rose-600 shrink-0" />
                        <label htmlFor="suicide-stats-overload-multiplier" className="text-xs font-black text-slate-600">
                            과중 기준(평균 배수)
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
                            className="w-16 bg-white border border-slate-200 rounded-xl px-2 py-1 text-xs font-black text-slate-800 text-center outline-none focus:border-rose-500"
                        />
                        <span className="text-xs font-bold text-slate-500">배 초과</span>
                        {effectiveMultiplier !== DEFAULT_OVERLOAD_MULTIPLIER && (
                            <button
                                type="button"
                                onClick={() => setOverloadInput(String(DEFAULT_OVERLOAD_MULTIPLIER))}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                            >
                                <RotateCcw size={11} />
                                <span>1.5배</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>

            <div data-testid="suicide-stats-cards-grid" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                <div
                    data-testid="metric-card-1-workload"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black mb-1.5">
                                    출처: 자살시도자 대장 (월말 재적)
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    1. 사례관리자 1인당 월별 관리 인원 점검
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-emerald-50 text-emerald-700 shrink-0">
                                <Users size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline justify-between gap-2">
                            <div className="flex items-baseline gap-1.5">
                                <span className="text-3xl font-black text-slate-900">{workload.avgMonthlyPerManager}</span>
                                <span className="text-xs font-bold text-slate-500">명 / 인·월평균 재적</span>
                            </div>
                            {workload.overloadCellCount > 0 ? (
                                <span
                                    data-testid="metric-card-1-overload-badge"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 text-xs font-black"
                                >
                                    <AlertTriangle size={12} />
                                    과중 {workload.overloadCellCount}건
                                </span>
                            ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-black">
                                    <CheckCircle2 size={12} />
                                    과중 없음
                                </span>
                            )}
                        </div>

                        <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-2xl p-2.5 border border-slate-100">
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">배정 담당자</p>
                                <p className="text-xs font-black text-slate-800">{workload.managerCount}명</p>
                            </div>
                            <div className="border-x border-slate-200/70">
                                <p className="text-[10px] font-bold text-slate-400">{workload.snapshotMonth}월 등록 재적</p>
                                <p className="text-xs font-black text-indigo-700">{workload.snapshotRegistered}명</p>
                            </div>
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">{workload.snapshotMonth}월 미등록 재적</p>
                                <p className="text-xs font-black text-amber-700">{workload.snapshotUnregistered}명</p>
                            </div>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 각 월 말일 기준 누적(재적) — 접수일자(없으면 정보취득일)가 당월 말일 이전이고 종결일자가 없거나 당월 말일 이후인 미파기 인원을 등록(등록·기등록) / 미등록(미등록·확인중)으로 구분. 당월 담당자 평균의 {effectiveMultiplier}배 초과 시 과중 표시. 종결일자 기록 전 종결 건은 과거 월 재적에서 제외되어 근사치입니다.
                    </p>
                </div>

                <div
                    data-testid="metric-card-2-retention"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black mb-1.5">
                                    출처: 자살시도자 대장
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    2. 자살시도자/유족 6개월 이상 관리율
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-indigo-50 text-indigo-700 shrink-0">
                                <UserCheck size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-2">
                            <span className="text-3xl font-black text-slate-900">{sixMonthRetention.total.rate}%</span>
                            <span className="text-xs font-bold text-slate-500">
                                ({sixMonthRetention.total.numerator} / {sixMonthRetention.total.denominator}건)
                            </span>
                        </div>

                        <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-2xl p-2.5 border border-slate-100">
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">시도자</p>
                                <p className="text-xs font-black text-slate-800">
                                    {sixMonthRetention.byTarget.attempter.rate}%
                                </p>
                                <p className="text-[10px] font-semibold text-slate-400">
                                    {sixMonthRetention.byTarget.attempter.numerator}/{sixMonthRetention.byTarget.attempter.denominator}
                                </p>
                            </div>
                            <div className="border-x border-slate-200/70">
                                <p className="text-[10px] font-bold text-slate-400">가족</p>
                                <p className="text-xs font-black text-slate-800">
                                    {sixMonthRetention.byTarget.family.rate}%
                                </p>
                                <p className="text-[10px] font-semibold text-slate-400">
                                    {sixMonthRetention.byTarget.family.numerator}/{sixMonthRetention.byTarget.family.denominator}
                                </p>
                            </div>
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">유족</p>
                                <p className="text-xs font-black text-slate-800">
                                    {sixMonthRetention.byTarget.bereaved.rate}%
                                </p>
                                <p className="text-[10px] font-semibold text-slate-400">
                                    {sixMonthRetention.byTarget.bereaved.numerator}/{sixMonthRetention.byTarget.bereaved.denominator}
                                </p>
                            </div>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 접수일자(없으면 정보취득일)로부터 기준일({resolvedReferenceDate})까지 6개월 경과 건(분모) 중 등록여부≠종결 및 처리구분≠개인정보파기 건(분자).
                    </p>
                </div>

                <div
                    data-testid="metric-card-3-new-reg"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black mb-1.5">
                                    출처: 자살시도자 대장
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    3. 자살 대상자 신규 등록자수
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-blue-50 text-blue-700 shrink-0">
                                <TrendingUp size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-black text-slate-900">{newRegistrations.total}</span>
                            <span className="text-xs font-bold text-slate-500">명 ({effectiveYear}년 누적)</span>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5 text-center bg-slate-50 rounded-2xl p-2.5 border border-slate-100">
                            {[
                                { label: '1분기', val: newRegistrations.monthly.slice(0, 3).reduce((a, b) => a + b, 0) },
                                { label: '2분기', val: newRegistrations.monthly.slice(3, 6).reduce((a, b) => a + b, 0) },
                                { label: '3분기', val: newRegistrations.monthly.slice(6, 9).reduce((a, b) => a + b, 0) },
                                { label: '4분기', val: newRegistrations.monthly.slice(9, 12).reduce((a, b) => a + b, 0) },
                            ].map((q) => (
                                <div key={q.label} className="bg-white rounded-xl py-1.5 border border-slate-100">
                                    <p className="text-[10px] font-bold text-slate-400">{q.label}</p>
                                    <p className="text-xs font-black text-slate-800">{q.val}명</p>
                                </div>
                            ))}
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 접수일자(없으면 정보취득일) 월별 등록여부 &quot;등록&quot; 건만 집계 (기등록·기등록자·미등록·확인중·종결·파기 제외).
                    </p>
                </div>

                <div
                    data-testid="metric-card-4-discharged"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-black mb-1.5">
                                    출처: 의뢰관리 (자살 구분)
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    4. 퇴원 자살시도자 연계 건수
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-violet-50 text-violet-700 shrink-0">
                                <TrendingUp size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-black text-slate-900">{dischargedLinkages.total}</span>
                            <span className="text-xs font-bold text-slate-500">건 ({effectiveYear}년 누적)</span>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-center bg-slate-50 rounded-2xl p-2.5 border border-slate-100">
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">자살 구분: 시도자</p>
                                <p className="text-xs font-black text-slate-800">{dischargedLinkages.attempterCount}건</p>
                            </div>
                            <div className="border-l border-slate-200/70">
                                <p className="text-[10px] font-bold text-slate-400">고위험군·유족</p>
                                <p className="text-xs font-black text-slate-800">{dischargedLinkages.otherCategoryCount}건</p>
                            </div>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 의뢰관리에서 자살 구분(시도자·유족·고위험군)이 지정되고 연계 경로=&quot;병원 퇴원&quot;인 의뢰 접수월 기준 건수.
                    </p>
                </div>

                <div
                    data-testid="metric-card-5-high-risk"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-black mb-1.5">
                                    출처: 의뢰관리 (자살 구분)
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    5. 연계 고위험군 서비스 등록율
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-rose-50 text-rose-700 shrink-0">
                                <ShieldAlert size={18} />
                            </div>
                        </div>

                        <div className="flex items-baseline gap-2">
                            <span className="text-3xl font-black text-slate-900">{highRiskRegistration.rate}%</span>
                            <span className="text-xs font-bold text-slate-500">
                                ({highRiskRegistration.numerator} / {highRiskRegistration.denominator}건)
                            </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-center bg-slate-50 rounded-2xl p-2.5 border border-slate-100">
                            <div>
                                <p className="text-[10px] font-bold text-slate-400">서비스 등록</p>
                                <p className="text-xs font-black text-emerald-700">{highRiskRegistration.numerator}건</p>
                            </div>
                            <div className="border-l border-slate-200/70">
                                <p className="text-[10px] font-bold text-slate-400">미등록·기타 조치</p>
                                <p className="text-xs font-black text-slate-700">
                                    {Math.max(0, highRiskRegistration.denominator - highRiskRegistration.numerator)}건
                                </p>
                            </div>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 자살 구분 지정 의뢰 중 위험도=&quot;고&quot;(분모) 대비 조치결과 &quot;등록관리&quot; 또는 등록상태 &quot;등록&quot;(미등록 모니터링 제외) 비율.
                    </p>
                </div>

                <div
                    data-testid="metric-card-6-elderly"
                    className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 flex flex-col justify-between gap-4"
                >
                    <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <span className="inline-block px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-black mb-1.5">
                                    출처: 대장 / 의뢰관리 분리 집계
                                </span>
                                <h3 className="text-sm font-black text-slate-900">
                                    6. 65세 이상 의뢰 건수
                                </h3>
                            </div>
                            <div className="p-2.5 rounded-2xl bg-amber-50 text-amber-700 shrink-0">
                                <Users size={18} />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div className="bg-emerald-50/60 border border-emerald-200/70 rounded-2xl p-3">
                                <p className="text-[10px] font-black text-emerald-800 mb-0.5">자살시도자 대장</p>
                                <div className="flex items-baseline gap-1">
                                    <span
                                        data-testid="metric-card-6-ledger-count"
                                        className="text-2xl font-black text-slate-900"
                                    >
                                        {elderlyReferrals.suicideLedgerCount}
                                    </span>
                                    <span className="text-xs font-bold text-slate-500">건</span>
                                </div>
                            </div>
                            <div className="bg-indigo-50/60 border border-indigo-200/70 rounded-2xl p-3">
                                <p className="text-[10px] font-black text-indigo-800 mb-0.5">의뢰관리 (자살 구분)</p>
                                <div className="flex items-baseline gap-1">
                                    <span
                                        data-testid="metric-card-6-referral-count"
                                        className="text-2xl font-black text-slate-900"
                                    >
                                        {elderlyReferrals.referralCount}
                                    </span>
                                    <span className="text-xs font-bold text-slate-500">건</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold text-slate-500 bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100 leading-relaxed">
                        기준: 생년월일·접수일 기준 만 65세 이상(생년월일 미기재 시 입력 연령). 동일인 이중 집계를 막기 위해 양쪽 출처를 합산하지 않고 각각 표시.
                    </p>
                </div>
            </div>

            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-black text-slate-900">
                                사례관리자별 월별 재적 관리 인원 점검표 ({effectiveYear}년 · 누적)
                            </h3>
                            <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black">
                                출처: 자살시도자 대장 (월말 재적)
                            </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-500 mt-0.5">
                            칸 숫자: 당월 말일 기준 누적(재적) 인원 (전월·전년도 미종결 이월 포함,{' '}
                            <span className="text-indigo-700 font-bold">등</span>=등록·기등록 /{' '}
                            <span className="text-amber-700 font-bold">미</span>=미등록·확인중, 개인정보파기 제외). 당월 배정 담당자 평균의{' '}
                            <strong className="text-rose-600">{effectiveMultiplier}배</strong>를 넘으면{' '}
                            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-black">과중</span>으로 표시합니다.{' '}
                            <span className="text-amber-800 font-bold">
                                종결일자 기록 전 종결 건은 과거 월 재적에서 제외되어 근사치입니다
                                {workload.legacyClosedExcludedCount > 0 ? ` (제외 ${workload.legacyClosedExcludedCount}건)` : ''}.
                            </span>
                        </p>
                    </div>
                    {workload.overloadedManagers.length > 0 && (
                        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800 shrink-0">
                            <AlertTriangle size={14} className="text-rose-600 shrink-0" />
                            <span>과중 점검 대상: {workload.overloadedManagers.join(', ')}</span>
                        </div>
                    )}
                </div>

                <div className="overflow-x-auto overflow-y-auto max-h-[520px] rounded-2xl border border-slate-200">
                    <table
                        data-testid="suicide-workload-monthly-table"
                        className="w-full min-w-[980px] text-xs border-collapse"
                    >
                        <thead className="sticky top-0 z-10">
                            <tr className="bg-slate-900 text-white font-black">
                                <th className="px-3.5 py-3 text-left whitespace-nowrap">담당자 (직원)</th>
                                {MONTHS.map((m) => (
                                    <th key={m} className="px-2 py-3 text-center whitespace-nowrap">
                                        {m}월
                                    </th>
                                ))}
                                <th className="px-3.5 py-3 text-center whitespace-nowrap bg-slate-950">월평균 재적</th>
                                <th className="px-3 py-3 text-center whitespace-nowrap bg-slate-950">과중 월</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                            {workload.rows.length === 0 ? (
                                <tr>
                                    <td colSpan={15} className="py-10 text-center text-slate-400 font-bold">
                                        {effectiveYear}년 집계 대상 자살시도자 대장 관리 데이터가 없습니다.
                                    </td>
                                </tr>
                            ) : (
                                workload.rows.map((row) => (
                                    <tr
                                        key={row.assignee}
                                        className={row.isUnassigned ? 'bg-slate-50/80 text-slate-500' : 'bg-white hover:bg-slate-50/70'}
                                    >
                                        <td className="px-3.5 py-2.5 font-black text-slate-800 whitespace-nowrap border-r border-slate-100">
                                            <span>{row.assignee}</span>
                                            {row.isUnassigned && (
                                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[10px] font-bold">
                                                    평균 제외
                                                </span>
                                            )}
                                        </td>
                                        {row.months.map((cell) => (
                                            <td
                                                key={cell.month}
                                                data-overloaded={cell.isOverloaded ? 'true' : 'false'}
                                                className={`px-1.5 py-2 text-center border-r border-slate-100 align-middle ${
                                                    cell.isOverloaded ? 'bg-rose-50/90 ring-1 ring-inset ring-rose-200' : ''
                                                }`}
                                            >
                                                {cell.total === 0 ? (
                                                    <span className="text-slate-300">-</span>
                                                ) : (
                                                    <div className="flex flex-col items-center gap-0.5 leading-tight">
                                                        <div className="inline-flex items-center gap-1 whitespace-nowrap">
                                                            <span
                                                                className={`text-xs font-black ${
                                                                    cell.isOverloaded ? 'text-rose-700' : 'text-slate-900'
                                                                }`}
                                                            >
                                                                {cell.total}
                                                            </span>
                                                            {cell.isOverloaded && (
                                                                <span className="px-1 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black whitespace-nowrap shrink-0">
                                                                    과중
                                                                </span>
                                                            )}
                                                        </div>
                                                        <span className="text-[10px] font-semibold text-slate-500 whitespace-nowrap">
                                                            <span className="text-indigo-700">등{cell.registered}</span>·
                                                            <span className="text-amber-700">미{cell.unregistered}</span>
                                                        </span>
                                                    </div>
                                                )}
                                            </td>
                                        ))}
                                        <td className="px-3 py-2.5 text-center bg-slate-50/70 border-r border-slate-100 whitespace-nowrap">
                                            <div className="font-black text-slate-900">{row.avgMonthlyTotal}명</div>
                                            <div className="text-[10px] font-bold text-slate-500">
                                                등 {row.avgMonthlyRegistered} · 미 {row.avgMonthlyUnregistered}
                                            </div>
                                        </td>
                                        <td className="px-2.5 py-2.5 text-center max-w-[168px]">
                                            {row.isUnassigned ? (
                                                <span className="text-[10px] text-slate-400">-</span>
                                            ) : row.overloadMonths.length > 0 ? (
                                                <span className="inline-block px-2 py-0.5 rounded-xl bg-rose-100 text-rose-700 text-[10px] font-black leading-snug break-keep">
                                                    {row.overloadMonths.map((m) => `${m}월`).join(', ')}
                                                </span>
                                            ) : (
                                                <span className="text-[10px] font-bold text-emerald-600 whitespace-nowrap">정상</span>
                                            )}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                        {workload.rows.length > 0 && (
                            <tfoot className="border-t-2 border-slate-300 bg-slate-100/90 text-[11px]">
                                <tr>
                                    <td className="px-3.5 py-2.5 font-black text-slate-800 whitespace-nowrap border-r border-slate-200">
                                        월말 재적 합계 (등록 / 미등록)
                                    </td>
                                    {workload.monthlySummaries.map((m) => (
                                        <td key={m.month} className="px-1.5 py-2 text-center border-r border-slate-200">
                                            {m.total === 0 ? (
                                                <span className="text-slate-400">0</span>
                                            ) : (
                                                <div className="leading-tight">
                                                    <div className="font-black text-slate-900">{m.total}</div>
                                                    <div className="text-[10px] font-semibold text-slate-600 whitespace-nowrap">
                                                        {m.registered}/{m.unregistered}
                                                    </div>
                                                </div>
                                            )}
                                        </td>
                                    ))}
                                    <td className="px-3 py-2.5 text-center font-black text-slate-900 border-r border-slate-200 whitespace-nowrap">
                                        {workload.avgMonthlyTotal}명
                                        <div className="text-[10px] font-bold text-slate-600">
                                            등 {workload.avgMonthlyRegistered} · 미 {workload.avgMonthlyUnregistered}
                                        </div>
                                    </td>
                                    <td className="px-2.5 py-2.5 text-center font-black text-rose-700 whitespace-nowrap">
                                        과중 {workload.overloadCellCount}건
                                    </td>
                                </tr>
                                <tr className="bg-slate-50 text-slate-600">
                                    <td className="px-3.5 py-2 font-bold whitespace-nowrap border-r border-slate-200">
                                        1인당 평균 / 과중 기준(&gt;{effectiveMultiplier}배)
                                    </td>
                                    {workload.monthlySummaries.map((m) => (
                                        <td key={m.month} className="px-1.5 py-2 text-center border-r border-slate-200 whitespace-nowrap">
                                            {m.assignedTotal === 0 ? (
                                                <span className="text-slate-300">-</span>
                                            ) : (
                                                <div className="leading-tight text-[10px]">
                                                    <div className="font-bold text-slate-700">평균 {m.averagePerManager}</div>
                                                    <div className="font-black text-rose-600">&gt;{m.overloadThreshold}</div>
                                                </div>
                                            )}
                                        </td>
                                    ))}
                                    <td colSpan={2} className="px-3 py-2 text-center text-[10px] font-bold text-slate-500">
                                        배정 담당자 {workload.managerCount}명 기준
                                    </td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </div>

            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-black text-slate-900">
                        월별 신규 등록 · 퇴원 연계 · 65세 이상 의뢰 추이 ({effectiveYear}년)
                    </h3>
                    <span className="text-[11px] font-bold text-slate-400">
                        지표별 출처를 행마다 구분해 표시합니다 (대장 vs 의뢰관리)
                    </span>
                </div>

                <div className="overflow-x-auto overflow-y-auto max-h-[320px] rounded-2xl border border-slate-200">
                    <table
                        data-testid="suicide-monthly-trends-table"
                        className="w-full min-w-[860px] text-xs border-collapse"
                    >
                        <thead>
                            <tr className="bg-slate-100 text-slate-700 font-black border-b border-slate-200">
                                <th className="px-3.5 py-2.5 text-left whitespace-nowrap">지표 (출처)</th>
                                {MONTHS.map((m) => (
                                    <th key={m} className="px-2 py-2.5 text-center whitespace-nowrap">
                                        {m}월
                                    </th>
                                ))}
                                <th className="px-3.5 py-2.5 text-center whitespace-nowrap bg-slate-200/70">합계</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            <tr>
                                <td className="px-3.5 py-2.5 font-bold text-slate-800 whitespace-nowrap border-r border-slate-100">
                                    신규 등록자수 <span className="text-[10px] text-emerald-700 font-black">(대장 · 기등록 제외)</span>
                                </td>
                                {newRegistrations.monthly.map((val, idx) => (
                                    <td key={idx} className="px-2 py-2.5 text-center font-bold text-slate-700 border-r border-slate-100">
                                        {val || <span className="text-slate-300">0</span>}
                                    </td>
                                ))}
                                <td className="px-3.5 py-2.5 text-center font-black text-slate-900 bg-slate-50">
                                    {newRegistrations.total}명
                                </td>
                            </tr>
                            <tr>
                                <td className="px-3.5 py-2.5 font-bold text-slate-800 whitespace-nowrap border-r border-slate-100">
                                    퇴원 자살시도자 연계 <span className="text-[10px] text-indigo-700 font-black">(의뢰관리 · 병원 퇴원)</span>
                                </td>
                                {dischargedLinkages.monthly.map((val, idx) => (
                                    <td key={idx} className="px-2 py-2.5 text-center font-bold text-slate-700 border-r border-slate-100">
                                        {val || <span className="text-slate-300">0</span>}
                                    </td>
                                ))}
                                <td className="px-3.5 py-2.5 text-center font-black text-slate-900 bg-slate-50">
                                    {dischargedLinkages.total}건
                                </td>
                            </tr>
                            <tr>
                                <td className="px-3.5 py-2.5 font-bold text-slate-800 whitespace-nowrap border-r border-slate-100">
                                    65세 이상 의뢰 <span className="text-[10px] text-emerald-700 font-black">(자살시도자 대장)</span>
                                </td>
                                {elderlyReferrals.suicideLedgerMonthly.map((val, idx) => (
                                    <td key={idx} className="px-2 py-2.5 text-center font-bold text-slate-700 border-r border-slate-100">
                                        {val || <span className="text-slate-300">0</span>}
                                    </td>
                                ))}
                                <td className="px-3.5 py-2.5 text-center font-black text-slate-900 bg-slate-50">
                                    {elderlyReferrals.suicideLedgerCount}건
                                </td>
                            </tr>
                            <tr>
                                <td className="px-3.5 py-2.5 font-bold text-slate-800 whitespace-nowrap border-r border-slate-100">
                                    65세 이상 의뢰 <span className="text-[10px] text-indigo-700 font-black">(의뢰관리 · 자살 구분)</span>
                                </td>
                                {elderlyReferrals.referralMonthly.map((val, idx) => (
                                    <td key={idx} className="px-2 py-2.5 text-center font-bold text-slate-700 border-r border-slate-100">
                                        {val || <span className="text-slate-300">0</span>}
                                    </td>
                                ))}
                                <td className="px-3.5 py-2.5 text-center font-black text-slate-900 bg-slate-50">
                                    {elderlyReferrals.referralCount}건
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default SuicideStatsView;
