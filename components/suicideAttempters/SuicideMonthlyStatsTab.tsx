import React, { useMemo } from 'react';
import type { SuicideAttempterReferral, User } from '../../types';
import type { SuicideAccessCandidate, SuicideAccessScope } from '../../shared/suicideAccess';
import {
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

    return (
        <div data-testid="suicide-monthly-stats-tab" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#C8D0DC] rounded-lg px-4 py-3">
                <div>
                    <h2 className="text-base font-bold text-[#182230]">
                        제12조 2의 자살시도자 등 정보제공 현황 및 처리 결과
                    </h2>
                    <p className="text-xs text-[#5A6577] mt-0.5">
                        대장(A~R열) 접수일자 기준 월별(1~12월) 자동 집계 · 엑셀 내려받기 S열 이후 수식과 동일 기준
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    <div className="flex items-center gap-2 text-xs">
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
                            className="px-2.5 py-1.5 rounded-md border border-[#C8D0DC] bg-white text-xs font-bold text-[#182230]"
                        >
                            {availableYears.map((y) => (
                                <option key={y} value={y}>
                                    {y}년
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            </div>

            <div className="bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                <div className="px-4 py-2.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                    1~7. 기관현황 · 정보제공 및 성별 · 정보제공 대상 · 연령대 · 처리 현황 · 개입 진행현황 · 파기 사유 · 서비스동의율
                </div>
                <div className="overflow-x-auto">
                    <table
                        className="w-max min-w-full border-separate border-spacing-0 text-xs text-[#182230]"
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                        <thead>
                            <tr className="bg-[#1D5C4B] text-white">
                                <th rowSpan={2} className="sticky left-0 z-20 bg-[#1D5C4B] px-3 py-2 border-b border-r border-[#16493B] text-center font-bold">
                                    구분(월)
                                </th>
                                <th colSpan={hasLegacyOtherAgency ? 4 : 3} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    1. 기관현황
                                </th>
                                <th colSpan={4} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    2. 정보제공(건) 및 성별 현황
                                </th>
                                <th colSpan={hasLegacyUnknownTarget ? 5 : 4} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    3. 정보제공 대상(건)
                                </th>
                                <th colSpan={10} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    4. 연령대(건)
                                </th>
                                <th colSpan={4} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    5. 처리 현황(건)
                                </th>
                                <th colSpan={4} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    6. 개입·사후관리 진행현황
                                </th>
                                <th colSpan={6} className="px-2 py-1.5 border-b border-r border-[#337362] text-center font-bold">
                                    7. 개인정보 파기 사유
                                </th>
                                <th rowSpan={2} className="px-3 py-2 border-b border-[#16493B] bg-[#16493B] text-center font-bold">
                                    서비스동의율
                                </th>
                            </tr>
                            <tr className="bg-[#E7EFEA] text-[#182230] font-semibold">
                                {[
                                    '계', '경찰', '소방', ...(hasLegacyOtherAgency ? ['기타'] : []),
                                    '정보제공(계)', '남', '여', '미상',
                                    '계', '자살시도자', '자살시도자가족', '자살유족', ...(hasLegacyUnknownTarget ? ['기타/미기재'] : []),
                                    '계', '10대 이하', '20대', '30대', '40대', '50대', '60대', '70대', '80대 이상', '미상',
                                    '계', '개인정보파기', '서비스동의', '처리중',
                                    '계', '일반상담', '등록(자살위기지원)', '기타/미기재',
                                    '계', '서비스거부', '파기요청', '연락처오류', '부재', '기타',
                                ].map((sub, idx) => (
                                    <th
                                        key={`${sub}-${idx}`}
                                        className={`px-2 py-1.5 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap ${
                                            sub.includes('계') ? 'bg-[#DCE7E0] font-bold' : ''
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
                                    <tr key={row.label} className={rowBg}>
                                        <td
                                            className={`sticky left-0 z-10 px-3 py-2 border-b border-r border-[#C8D0DC] text-center font-bold whitespace-nowrap ${
                                                isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'
                                            }`}
                                        >
                                            {row.label}
                                        </td>
                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.agency.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.agency.police}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.agency.fire}</td>
                                        {hasLegacyOtherAgency && (
                                            <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">
                                                {row.agency.policeFire + row.agency.other}
                                            </td>
                                        )}

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.gender.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.gender.male}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.gender.female}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.gender.unknown}</td>

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.target.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.target.self}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.target.family}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.target.bereaved}</td>
                                        {hasLegacyUnknownTarget && (
                                            <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">
                                                {row.target.unknown}
                                            </td>
                                        )}

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.age.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.tens}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.twenties}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.thirties}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.forties}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.fifties}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.sixties}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.seventies}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.eightiesOver}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.age.unknown}</td>

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.process.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.process.destroyed}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center font-semibold text-[#14533E]">{row.process.consented}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.process.processing}</td>

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.intervention.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.intervention.general}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.intervention.crisis}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.intervention.other}</td>

                                        <td className={`px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center ${sumCellBg}`}>{row.disposal.total}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.disposal.reject}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.disposal.request}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.disposal.contactError}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.disposal.absence}</td>
                                        <td className="px-2 py-1.5 border-b border-r border-[#D0D7E2] text-center">{row.disposal.other}</td>

                                        <td className="px-3 py-1.5 border-b border-[#D0D7E2] text-center font-bold text-[#14533E] bg-[#E7F4EE]">
                                            {row.consentRate.toFixed(1)}%
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <div className="xl:col-span-2 bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                        8. 읍/면/동 지역별 현황 (1~12월)
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-max min-w-full border-separate border-spacing-0 text-xs text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#E7EFEA] font-bold">
                                    <th className="sticky left-0 z-10 bg-[#DCE7E0] px-3 py-2 border-b border-r border-[#C8D0DC] text-center">
                                        구분(월)
                                    </th>
                                    <th className="px-2.5 py-2 border-b border-r border-[#C8D0DC] bg-[#DCE7E0] text-center">
                                        계
                                    </th>
                                    {stats.regionColumns.map((reg) => (
                                        <th key={reg} className="px-2.5 py-2 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap">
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
                                            <td className={`sticky left-0 z-10 px-3 py-1.5 border-b border-r border-[#C8D0DC] text-center font-bold ${isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'}`}>
                                                {row.label}
                                            </td>
                                            <td className="px-2.5 py-1.5 border-b border-r border-[#D0D7E2] text-center font-semibold bg-[#F6F9F7]">
                                                {row.regionTotal}
                                            </td>
                                            {stats.regionColumns.map((reg) => (
                                                <td key={reg} className="px-2.5 py-1.5 border-b border-r border-[#D0D7E2] text-center">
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

                <div className="bg-white border border-[#C8D0DC] rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 bg-[#F7F8FA] border-b border-[#C8D0DC] text-xs font-bold text-[#182230]">
                        담당자별 의뢰수 (1~12월)
                    </div>
                    <div className="overflow-x-auto">
                        <table
                            className="w-max min-w-full border-separate border-spacing-0 text-xs text-[#182230]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            <thead>
                                <tr className="bg-[#E7EFEA] font-bold">
                                    <th className="sticky left-0 z-10 bg-[#DCE7E0] px-3 py-2 border-b border-r border-[#C8D0DC] text-center">
                                        구분(월)
                                    </th>
                                    <th className="px-2.5 py-2 border-b border-r border-[#C8D0DC] bg-[#DCE7E0] text-center">
                                        계
                                    </th>
                                    {stats.assigneeColumns.map((staff) => (
                                        <th key={staff} className="px-2.5 py-2 border-b border-r border-[#C8D0DC] text-center whitespace-nowrap">
                                            {staff}
                                        </th>
                                    ))}
                                    <th className="px-2.5 py-2 border-b border-[#C8D0DC] text-center whitespace-nowrap text-[#5A6577]">
                                        미배정
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {allRows.map((row) => {
                                    const isTotal = row.month === null;
                                    return (
                                        <tr key={`staff-${row.label}`} className={isTotal ? 'bg-[#EEF3F0] font-bold' : 'bg-white hover:bg-[#FAFBFD]'}>
                                            <td className={`sticky left-0 z-10 px-3 py-1.5 border-b border-r border-[#C8D0DC] text-center font-bold ${isTotal ? 'bg-[#DCE7E0]' : 'bg-[#F4F6F9]'}`}>
                                                {row.label}
                                            </td>
                                            <td className="px-2.5 py-1.5 border-b border-r border-[#D0D7E2] text-center font-semibold bg-[#F6F9F7]">
                                                {row.assigneeTotal}
                                            </td>
                                            {stats.assigneeColumns.map((staff) => (
                                                <td key={staff} className="px-2.5 py-1.5 border-b border-r border-[#D0D7E2] text-center">
                                                    {row.assignees[staff] || 0}
                                                </td>
                                            ))}
                                            <td className="px-2.5 py-1.5 border-b border-[#D0D7E2] text-center text-[#5A6577]">
                                                {row.assignees['미배정'] || 0}
                                            </td>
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
