import React, { useMemo } from 'react';
import { ChevronUp, Table2, Maximize2 } from 'lucide-react';
import type { SuicideAttempterReferral, User } from '../../types';
import type { SuicideAccessCandidate, SuicideAccessScope } from '../../shared/suicideAccess';
import {
    SUICIDE_EXCEL_AGE_BANDS,
    computeSuicideMonthlyStats,
    type SuicideMonthlyStatRow,
} from '../../shared/suicideExcelDomain';

export interface SuicideMonthlyStatsTabProps {
    records: SuicideAttempterReferral[];
    year: string;
    availableYears: string[];
    onChangeYear: (year: string) => void;
    regions?: string[];
    users: Array<User | SuicideAccessCandidate>;
    suicideAccessScope: SuicideAccessScope;
    anonymizeDestroyed: boolean;
    variant?: 'full' | 'docked';
    onCollapseDocked?: () => void;
    onOpenFullStats?: () => void;
    onBackToCombined?: () => void;
}

const SuicideMonthlyStatsTab: React.FC<SuicideMonthlyStatsTabProps> = ({
    records,
    year,
    availableYears,
    onChangeYear,
    regions = [],
    users,
    suicideAccessScope,
    anonymizeDestroyed,
    variant = 'full',
    onCollapseDocked,
    onOpenFullStats,
    onBackToCombined,
}) => {
    const stats = useMemo(
        () =>
            computeSuicideMonthlyStats({
                records,
                year,
                regions,
                users,
                suicideAccessScope,
                anonymizeDestroyed,
            }),
        [records, year, regions, users, suicideAccessScope, anonymizeDestroyed],
    );

    const allRows: SuicideMonthlyStatRow[] = useMemo(
        () => [...stats.months, stats.total],
        [stats.months, stats.total],
    );
    const hasLegacyOtherAgency = stats.total.agency.policeFire + stats.total.agency.other > 0;
    const hasLegacyUnknownTarget = stats.total.target.unknown > 0;
    const unassignedTotal = stats.total.assignees['미배정'] || 0;
    const showUnassignedCol = unassignedTotal > 0;

    const activeRegionEntries = useMemo(
        () =>
            stats.regionColumns
                .map((reg) => ({ name: reg, count: stats.total.regions[reg] || 0 }))
                .filter((entry) => entry.count > 0)
                .sort((a, b) => b.count - a.count),
        [stats.regionColumns, stats.total.regions],
    );

    const ageSummaryEntries = useMemo(
        () => [
            ...SUICIDE_EXCEL_AGE_BANDS.map((band) => ({
                key: band.key,
                label: band.label,
                count: (stats.total.age as Record<string, number>)[band.key] || 0,
            })),
            { key: 'unknown', label: '미상', count: stats.total.age.unknown || 0 },
        ],
        [stats.total.age],
    );

    if (variant === 'docked') {
        return (
            <section
                data-testid="suicide-docked-stats-panel"
                aria-label="제12조 2 통계 요약 보드"
                className="bg-white border border-[#C8D0DC] rounded-lg overflow-hidden shadow-2xs"
                style={{ fontVariantNumeric: 'tabular-nums' }}
            >
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#F4F7F5] border-b border-[#C8D0DC]">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-[#1D5C4B] text-white text-[11px] font-bold">
                            제12조 2 통계 요약
                        </span>
                        <label className="inline-flex items-center gap-1 text-xs font-bold text-[#182230]">
                            <select
                                aria-label="통계 기준 연도"
                                value={year}
                                onChange={(e) => onChangeYear(e.target.value)}
                                className="px-2 py-0.5 rounded border border-[#C8D0DC] bg-white text-xs font-bold text-[#182230]"
                            >
                                {availableYears.map((y) => (
                                    <option key={y} value={y}>
                                        {y}년
                                    </option>
                                ))}
                            </select>
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="px-2 py-0.5 rounded bg-white border border-[#C8D0DC] font-semibold text-[#182230]">
                                총계 <strong>{stats.total.total}</strong>건
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#E7F4EE] border border-[#B7DEC9] font-semibold text-[#14533E]">
                                동의 <strong>{stats.total.process.consented}</strong>건 ({stats.total.consentRate.toFixed(1)}%)
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#F1F3F6] border border-[#D0D7E2] font-semibold text-[#5A6577]">
                                파기 <strong>{stats.total.process.destroyed}</strong>건
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#EAF1FB] border border-[#BDD3F2] font-semibold text-[#1E4785]">
                                처리중 <strong>{stats.total.process.processing}</strong>건
                            </span>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                        {onOpenFullStats && (
                            <button
                                type="button"
                                data-testid="docked-stats-open-full-btn"
                                onClick={onOpenFullStats}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-[11px] font-bold text-[#182230]"
                            >
                                <Maximize2 size={11} />
                                <span>전체 통계표</span>
                            </button>
                        )}
                        {onCollapseDocked && (
                            <button
                                type="button"
                                data-testid="docked-stats-collapse-btn"
                                onClick={onCollapseDocked}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-[11px] font-semibold text-[#5A6577]"
                            >
                                <ChevronUp size={12} />
                                <span>통계 접기</span>
                            </button>
                        )}
                    </div>
                </div>

                <div className="px-2.5 py-2 space-y-2">
                    <div className="overflow-x-auto border border-[#D8E0EA] rounded-md">
                        <table className="w-full border-collapse text-[11px] text-[#182230]">
                            <thead>
                                <tr className="bg-[#E7EFEA] font-bold">
                                    <th className="px-2 py-1 border-r border-b border-[#C8D0DC] text-center whitespace-nowrap bg-[#DCE7E0]">
                                        월별
                                    </th>
                                    {stats.months.map((m) => (
                                        <th
                                            key={m.label}
                                            className="px-1.5 py-1 border-r border-b border-[#C8D0DC] text-center whitespace-nowrap"
                                        >
                                            {m.label}
                                        </th>
                                    ))}
                                    <th className="px-2 py-1 border-b border-[#C8D0DC] text-center whitespace-nowrap bg-[#DCE7E0]">
                                        합계
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr className="bg-white">
                                    <td className="px-2 py-1 border-r border-b border-[#E5E9F0] text-center font-bold bg-[#F7F8FA] whitespace-nowrap">
                                        의뢰(건)
                                    </td>
                                    {stats.months.map((m) => (
                                        <td
                                            key={`cnt-${m.label}`}
                                            className={`px-1.5 py-1 border-r border-b border-[#E5E9F0] text-center ${
                                                m.total > 0 ? 'font-bold text-[#182230]' : 'text-[#98A2B3]'
                                            }`}
                                        >
                                            {m.total}
                                        </td>
                                    ))}
                                    <td className="px-2 py-1 border-b border-[#E5E9F0] text-center font-bold bg-[#EEF3F0]">
                                        {stats.total.total}
                                    </td>
                                </tr>
                                <tr className="bg-[#FAFDFB]">
                                    <td className="px-2 py-1 border-r border-[#E5E9F0] text-center font-bold bg-[#F7F8FA] text-[#14533E] whitespace-nowrap">
                                        동의(율)
                                    </td>
                                    {stats.months.map((m) => (
                                        <td
                                            key={`rate-${m.label}`}
                                            className={`px-1 py-1 border-r border-[#E5E9F0] text-center whitespace-nowrap ${
                                                m.process.consented > 0
                                                    ? 'font-semibold text-[#14533E]'
                                                    : 'text-[#98A2B3]'
                                            }`}
                                        >
                                            {m.total > 0 ? `${m.process.consented}(${Math.round(m.consentRate)}%)` : '-'}
                                        </td>
                                    ))}
                                    <td className="px-2 py-1 text-center font-bold text-[#14533E] bg-[#E7F4EE] whitespace-nowrap">
                                        {stats.total.process.consented}({stats.total.consentRate.toFixed(1)}%)
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-2 text-[11px]">
                        <div className="xl:col-span-3 px-2.5 py-1.5 rounded-md border border-[#D8E0EA] bg-[#FAFBFD] space-y-1">
                            <div className="font-bold text-[#182230] flex items-center justify-between">
                                <span>기관 · 성별 · 대상</span>
                                <span className="text-[#5A6577]">{stats.total.total}건</span>
                            </div>
                            <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[#344054]">
                                <span>경찰 <strong>{stats.total.agency.police}</strong></span>
                                <span>소방 <strong>{stats.total.agency.fire}</strong></span>
                                {hasLegacyOtherAgency && (
                                    <span>기타 <strong>{stats.total.agency.policeFire + stats.total.agency.other}</strong></span>
                                )}
                                <span className="text-[#C8D0DC]">|</span>
                                <span>남 <strong>{stats.total.gender.male}</strong></span>
                                <span>여 <strong>{stats.total.gender.female}</strong></span>
                                <span>미상 <strong>{stats.total.gender.unknown}</strong></span>
                            </div>
                            <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[#344054]">
                                <span>시도자 <strong>{stats.total.target.self}</strong></span>
                                <span>가족 <strong>{stats.total.target.family}</strong></span>
                                <span>유족 <strong>{stats.total.target.bereaved}</strong></span>
                                {hasLegacyUnknownTarget && (
                                    <span>기타 <strong>{stats.total.target.unknown}</strong></span>
                                )}
                            </div>
                        </div>

                        <div
                            data-testid="docked-stats-age-bands"
                            className="xl:col-span-4 px-2.5 py-1.5 rounded-md border border-[#D8E0EA] bg-[#FAFBFD] space-y-1"
                        >
                            <div className="font-bold text-[#182230]">연령대 (통계·필터 동일 10구간)</div>
                            <div className="flex flex-wrap gap-1">
                                {ageSummaryEntries.map((band) => (
                                    <span
                                        key={band.key}
                                        className={`px-1.5 py-0.5 rounded border ${
                                            band.count > 0
                                                ? 'bg-white border-[#B7DEC9] text-[#182230] font-semibold'
                                                : 'bg-[#F4F6F9] border-[#E5E9F0] text-[#98A2B3]'
                                        }`}
                                    >
                                        {band.label} <strong>{band.count}</strong>
                                    </span>
                                ))}
                            </div>
                        </div>

                        <div
                            data-testid="docked-stats-assignees"
                            className="xl:col-span-3 px-2.5 py-1.5 rounded-md border border-[#D8E0EA] bg-[#FAFBFD] space-y-1"
                        >
                            <div className="font-bold text-[#182230] flex items-center justify-between">
                                <span>담당자별 의뢰수 (실제 접수)</span>
                                <span className="text-[#5A6577]">{stats.assigneeColumns.length}명</span>
                            </div>
                            <div className="flex flex-wrap gap-1">
                                {stats.assigneeColumns.length === 0 && !showUnassignedCol ? (
                                    <span className="text-[#98A2B3]">접수된 담당자 내역 없음</span>
                                ) : (
                                    <>
                                        {stats.assigneeColumns.map((staff) => (
                                            <span
                                                key={staff}
                                                className="px-1.5 py-0.5 rounded bg-white border border-[#C8D0DC] text-[#182230] font-semibold"
                                            >
                                                {staff} <strong>{stats.total.assignees[staff] || 0}</strong>
                                            </span>
                                        ))}
                                        {showUnassignedCol && (
                                            <span className="px-1.5 py-0.5 rounded bg-[#F1F3F6] border border-[#D0D7E2] text-[#5A6577] font-semibold">
                                                미배정 <strong>{unassignedTotal}</strong>
                                            </span>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>

                        <div className="xl:col-span-2 px-2.5 py-1.5 rounded-md border border-[#D8E0EA] bg-[#FAFBFD] space-y-1">
                            <div className="font-bold text-[#182230]">지역별 현황</div>
                            <div className="flex flex-wrap gap-1 max-h-[44px] overflow-y-auto">
                                {activeRegionEntries.length === 0 ? (
                                    <span className="text-[#98A2B3]">집계 내역 없음</span>
                                ) : (
                                    activeRegionEntries.map((entry) => (
                                        <span
                                            key={entry.name}
                                            className="px-1.5 py-0.5 rounded bg-white border border-[#D0D7E2] text-[#182230]"
                                        >
                                            {entry.name} <strong>{entry.count}</strong>
                                        </span>
                                    ))
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </section>
        );
    }

    return (
        <div data-testid="suicide-monthly-stats-tab" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-[#C8D0DC] rounded-lg px-3.5 py-2.5">
                <div>
                    <h2 className="text-sm font-bold text-[#182230]">
                        제12조 2의 자살시도자 등 정보제공 현황 및 처리 결과
                    </h2>
                    <p className="text-[11px] text-[#5A6577]">
                        대장 접수일자 기준 월별(1~12월) 자동 집계 · 연령대 10구간 및 실제 접수 담당자 기준
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="px-2.5 py-1 rounded bg-[#F7F8FA] border border-[#C8D0DC] font-semibold text-[#182230]">
                            연간 총계 <strong>{stats.total.total}</strong>건
                        </span>
                        <span className="px-2.5 py-1 rounded bg-[#E7F4EE] border border-[#B7DEC9] font-semibold text-[#14533E]">
                            서비스동의 <strong>{stats.total.process.consented}</strong>건 ({stats.total.consentRate.toFixed(1)}%)
                        </span>
                        <span className="px-2.5 py-1 rounded bg-[#F1F3F6] border border-[#D0D7E2] font-semibold text-[#5A6577]">
                            파기 <strong>{stats.total.process.destroyed}</strong>건
                        </span>
                        <span className="px-2.5 py-1 rounded bg-[#EAF1FB] border border-[#BDD3F2] font-semibold text-[#1E4785]">
                            처리중 <strong>{stats.total.process.processing}</strong>건
                        </span>
                    </div>

                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#182230]">
                        <span>기준 연도</span>
                        <select
                            aria-label="통계 기준 연도"
                            value={year}
                            onChange={(e) => onChangeYear(e.target.value)}
                            className="px-2.5 py-1 rounded-md border border-[#C8D0DC] bg-white text-xs font-bold text-[#182230]"
                        >
                            {availableYears.map((y) => (
                                <option key={y} value={y}>
                                    {y}년
                                </option>
                            ))}
                        </select>
                    </label>

                    {onBackToCombined && (
                        <button
                            type="button"
                            onClick={onBackToCombined}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-bold"
                        >
                            <Table2 size={13} />
                            <span>표와 함께 보기</span>
                        </button>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
                <div className="xl:col-span-7 bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                    <div className="px-3 py-1.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                        1~4. 기관현황 · 성별 현황 · 정보제공 대상 · 연령대 (10세 미만 ~ 80세 이상, 미상)
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-full min-w-max border-separate border-spacing-0 text-[11px] text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#1D5C4B] text-white">
                                    <th rowSpan={2} className="sticky left-0 z-20 bg-[#1D5C4B] px-1.5 py-1 border-b border-r border-[#16493B] text-center font-bold whitespace-nowrap">
                                        구분
                                    </th>
                                    <th colSpan={hasLegacyOtherAgency ? 4 : 3} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        1. 기관현황
                                    </th>
                                    <th colSpan={4} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        2. 성별 현황
                                    </th>
                                    <th colSpan={hasLegacyUnknownTarget ? 5 : 4} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        3. 정보제공 대상
                                    </th>
                                    <th colSpan={11} className="px-1 py-1 border-b border-[#16493B] text-center font-bold">
                                        4. 연령대(건)
                                    </th>
                                </tr>
                                <tr className="bg-[#E7EFEA] text-[#182230] font-semibold">
                                    {[
                                        '계', '경찰', '소방', ...(hasLegacyOtherAgency ? ['기타'] : []),
                                        '계', '남', '여', '미상',
                                        '계', '시도자', '가족', '유족', ...(hasLegacyUnknownTarget ? ['기타'] : []),
                                        '계', '10세미만', '10대', '20대', '30대', '40대', '50대', '60대', '70대', '80세이상', '미상',
                                    ].map((sub, idx) => (
                                        <th
                                            key={`s14-${sub}-${idx}`}
                                            className={`px-1 py-1 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap ${
                                                sub === '계' ? 'bg-[#DCE7E0] font-bold' : ''
                                            }`}
                                        >
                                            {sub}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {allRows.map((row) => {
                                    const isTotal = row.month === null;
                                    const rowBg = isTotal ? 'bg-[#EEF3F0] font-bold' : 'bg-white hover:bg-[#FAFBFD]';
                                    const sumCellBg = isTotal ? 'bg-[#E2ECE6]' : 'bg-[#F6F9F7] font-semibold';
                                    return (
                                        <tr key={`r14-${row.label}`} className={rowBg}>
                                            <td
                                                className={`sticky left-0 z-10 px-1.5 py-1 border-b border-r border-[#C8D0DC] text-center font-bold whitespace-nowrap ${
                                                    isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'
                                                }`}
                                            >
                                                {row.label}
                                            </td>
                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.agency.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.agency.police}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.agency.fire}</td>
                                            {hasLegacyOtherAgency && (
                                                <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">
                                                    {row.agency.policeFire + row.agency.other}
                                                </td>
                                            )}

                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.gender.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.gender.male}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.gender.female}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.gender.unknown}</td>

                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.target.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.target.self}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.target.family}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.target.bereaved}</td>
                                            {hasLegacyUnknownTarget && (
                                                <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">
                                                    {row.target.unknown}
                                                </td>
                                            )}

                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.age.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.underTen}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.tens}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.twenties}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.thirties}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.forties}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.fifties}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.sixties}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.seventies}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.age.eightiesOver}</td>
                                            <td className="px-1 py-1 border-b border-[#D0D7E2] text-center">{row.age.unknown}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div className="xl:col-span-5 bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                    <div className="px-3 py-1.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                        5~7. 처리 현황 · 개입 진행현황 · 개인정보 파기 사유 · 서비스동의율
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-full min-w-max border-separate border-spacing-0 text-[11px] text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#1D5C4B] text-white">
                                    <th rowSpan={2} className="sticky left-0 z-20 bg-[#1D5C4B] px-1.5 py-1 border-b border-r border-[#16493B] text-center font-bold whitespace-nowrap">
                                        구분
                                    </th>
                                    <th colSpan={4} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        5. 처리 현황
                                    </th>
                                    <th colSpan={4} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        6. 개입 현황
                                    </th>
                                    <th colSpan={6} className="px-1 py-1 border-b border-r border-[#337362] text-center font-bold">
                                        7. 파기 사유
                                    </th>
                                    <th rowSpan={2} className="px-1.5 py-1 border-b border-[#16493B] bg-[#16493B] text-center font-bold whitespace-nowrap">
                                        동의율
                                    </th>
                                </tr>
                                <tr className="bg-[#E7EFEA] text-[#182230] font-semibold">
                                    {[
                                        '계', '파기', '동의', '처리중',
                                        '계', '일반', '위기지원', '기타',
                                        '계', '거부', '파기요청', '연락오류', '부재', '기타',
                                    ].map((sub, idx) => (
                                        <th
                                            key={`s57-${sub}-${idx}`}
                                            className={`px-1 py-1 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap ${
                                                sub === '계' ? 'bg-[#DCE7E0] font-bold' : ''
                                            }`}
                                        >
                                            {sub}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {allRows.map((row) => {
                                    const isTotal = row.month === null;
                                    const rowBg = isTotal ? 'bg-[#EEF3F0] font-bold' : 'bg-white hover:bg-[#FAFBFD]';
                                    const sumCellBg = isTotal ? 'bg-[#E2ECE6]' : 'bg-[#F6F9F7] font-semibold';
                                    return (
                                        <tr key={`r57-${row.label}`} className={rowBg}>
                                            <td
                                                className={`sticky left-0 z-10 px-1.5 py-1 border-b border-r border-[#C8D0DC] text-center font-bold whitespace-nowrap ${
                                                    isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'
                                                }`}
                                            >
                                                {row.label}
                                            </td>
                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.process.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.process.destroyed}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center font-semibold text-[#14533E]">{row.process.consented}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.process.processing}</td>

                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.intervention.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.intervention.general}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.intervention.crisis}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.intervention.other}</td>

                                            <td className={`px-1 py-1 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.disposal.total}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.disposal.reject}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.disposal.request}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.disposal.contactError}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.disposal.absence}</td>
                                            <td className="px-1 py-1 border-b border-r border-[#D0D7E2] text-center">{row.disposal.other}</td>

                                            <td className="px-1.5 py-1 border-b border-[#D0D7E2] text-center font-bold text-[#14533E] bg-[#E7F4EE] whitespace-nowrap">
                                                {row.consentRate.toFixed(1)}%
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div className="xl:col-span-8 bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                    <div className="px-3 py-1.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                        8. 읍/면/동 지역별 현황 (1~12월)
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-max min-w-full border-separate border-spacing-0 text-[11px] text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#E7EFEA] font-bold">
                                    <th className="sticky left-0 z-10 bg-[#DCE7E0] px-2 py-1 border-b border-r border-[#C8D0DC] text-center">
                                        구분(월)
                                    </th>
                                    <th className="px-2 py-1 border-b border-r border-[#C8D0DC] bg-[#DCE7E0] text-center">
                                        계
                                    </th>
                                    {stats.regionColumns.map((reg) => (
                                        <th key={reg} className="px-2 py-1 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap">
                                            {reg}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {allRows.map((row) => {
                                    const isTotal = row.month === null;
                                    return (
                                        <tr key={`reg-${row.label}`} className={isTotal ? 'bg-[#EEF3F0] font-bold' : 'bg-white hover:bg-[#FAFBFD]'}>
                                            <td className={`sticky left-0 z-10 px-2 py-1 border-b border-r border-[#C8D0DC] text-center font-bold ${isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'}`}>
                                                {row.label}
                                            </td>
                                            <td className="px-2 py-1 border-b border-r border-[#D0D7E2] text-center font-semibold bg-[#F6F9F7]">
                                                {row.regionTotal}
                                            </td>
                                            {stats.regionColumns.map((reg) => (
                                                <td key={reg} className="px-2 py-1 border-b border-r border-[#D0D7E2] text-center">
                                                    {row.regions[reg] || 0}
                                                </td>
                                            ))}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div
                    data-testid="stats-assignee-table-card"
                    className="xl:col-span-4 bg-white border border-[#C8D0DC] rounded-lg overflow-hidden"
                >
                    <div className="px-3 py-1.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230] flex items-center justify-between">
                        <span>담당자별 의뢰수 (실제 접수 담당자만)</span>
                        <span className="text-[11px] font-semibold text-[#5A6577]">{stats.assigneeColumns.length}명</span>
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-max min-w-full border-separate border-spacing-0 text-[11px] text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#E7EFEA] font-bold">
                                    <th className="sticky left-0 z-10 bg-[#DCE7E0] px-2 py-1 border-b border-r border-[#C8D0DC] text-center">
                                        구분(월)
                                    </th>
                                    <th className="px-2 py-1 border-b border-r border-[#C8D0DC] bg-[#DCE7E0] text-center">
                                        계
                                    </th>
                                    {stats.assigneeColumns.map((staff) => (
                                        <th key={staff} className="px-2 py-1 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap">
                                            {staff}
                                        </th>
                                    ))}
                                    {showUnassignedCol && (
                                        <th className="px-2 py-1 border-b border-[#C8D0DC] text-center whitespace-nowrap text-[#5A6577]">
                                            미배정
                                        </th>
                                    )}
                                    {stats.assigneeColumns.length === 0 && !showUnassignedCol && (
                                        <th className="px-2 py-1 border-b border-[#C8D0DC] text-center whitespace-nowrap text-[#5A6577]">
                                            접수 담당자 없음
                                        </th>
                                    )}
                                </tr>
                            </thead>
                            <tbody>
                                {allRows.map((row) => {
                                    const isTotal = row.month === null;
                                    return (
                                        <tr key={`staff-${row.label}`} className={isTotal ? 'bg-[#EEF3F0] font-bold' : 'bg-white hover:bg-[#FAFBFD]'}>
                                            <td className={`sticky left-0 z-10 px-2 py-1 border-b border-r border-[#C8D0DC] text-center font-bold ${isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'}`}>
                                                {row.label}
                                            </td>
                                            <td className="px-2 py-1 border-b border-r border-[#D0D7E2] text-center font-semibold bg-[#F6F9F7]">
                                                {row.assigneeTotal}
                                            </td>
                                            {stats.assigneeColumns.map((staff) => (
                                                <td key={staff} className="px-2 py-1 border-b border-r border-[#D0D7E2] text-center">
                                                    {row.assignees[staff] || 0}
                                                </td>
                                            ))}
                                            {showUnassignedCol && (
                                                <td className="px-2 py-1 border-b border-[#D0D7E2] text-center text-[#5A6577]">
                                                    {row.assignees['미배정'] || 0}
                                                </td>
                                            )}
                                            {stats.assigneeColumns.length === 0 && !showUnassignedCol && (
                                                <td className="px-2 py-1 border-b border-[#D0D7E2] text-center text-[#98A2B3]">
                                                    0
                                                </td>
                                            )}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default SuicideMonthlyStatsTab;
