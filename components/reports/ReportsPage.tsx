import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Referral, SuicideAttempterReferral, Team, User } from '../../types';
import { DIAGNOSIS_OPTIONS } from '../../constants';
import { getOrgConfig, getOrgName, getSubTeamParent } from '../../services/orgConfig';
import { branchWordOf, mentionsBranch } from '../../utils/branchName';
import {
    collapseSuspectedDuplicates,
    deduplicateReferrals,
    isSummaryReferral,
    isSummarySuicideReferral,
    normalizeAge,
    normalizeFullReferral,
    normalizeFullSuicideReferral,
} from '../../utils/clientIdentity';
import { todayKST } from '../../utils/date';
import { buildReportsPrintSummary, resolveReportsBulkExport } from '../../utils/reportsExport';
import {
    buildRegionAgeExcelFileName,
    buildRegionAgeTable,
    buildRegionMonthExcelFileName,
    buildRegionMonthTable,
    emptyRegionAgeTable,
    emptyRegionMonthTable,
    extractRegionMonthYears,
} from '../../utils/regionReportTables';
import html2canvas from 'html2canvas';
import * as XLSX from 'xlsx';
import { saveAs } from 'file-saver';
import { Printer, FileDown, LayoutDashboard, Calendar, Users, TrendingUp, AlertCircle, X, ClipboardList } from 'lucide-react';
import { sanitizeExcelRows, sanitizeWorksheetStrings } from '../../utils/excelSanitize';
import { apiClient, ReferralNoteMetaEntry } from '../../services/apiClient';
import PerformanceReportView from './PerformanceReportView';
import CaseMeetingReportView from './CaseMeetingReportView';
import ReportsPrintSummary from './ReportsPrintSummary';
import SuicideStatsView from './SuicideStatsView';
import {
    AGE_BAR_CHART_COLOR,
    ReportBarChart,
    ReportPieChart,
} from './ReportCharts';

const POLICE_REGEX = /경찰|지구대|파출소|112|117|치안|순찰|수사|형사|순경|경장|경사|경위|경감|경정/;
const FIRE_REGEX = /소방|119/;

const COLORS_PROCESS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444'];
const COLORS_REG = ['#f472b6', '#3b82f6', '#fbbf24', '#9ca3af'];

// --- Segment Classification Utility Functions ---
function normalizeReportText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

function getNumericAge(record: any): number | null {
  return normalizeAge(record?.age ?? record?.나이);
}

function isYouthAge(age: number | null): boolean {
  return age !== null && age >= 19 && age <= 34;
}

function isChildYouthAge(age: number | null): boolean {
  return age !== null && age < 19;
}

// --- Users based assignee team lookup ---
function buildUserTeamMap(users: any[] = []) {
  const map = new Map<string, string>();

  for (const user of users) {
    const name = normalizeReportText(user?.name ?? user?.username ?? user?.displayName);
    const team = String(user?.team ?? user?.department ?? '').trim();

    if (name && team) {
      map.set(name, team);
    }
  }

  return map;
}

function getAssigneeTeam(record: any, userTeamMap: Map<string, string>): string {
  const assignee = normalizeReportText(
    record?.assignee ??
    record?.담당자 ??
    record?.managerName
  );

  return assignee ? (userTeamMap.get(assignee) || '') : '';
}

// --- Referral Segment Classifier ---
function isSouthReferral(record: any, branchTeam: string): boolean {
  const text = [
    record?.team,
    record?.subTeam,
    record?.region,
    record?.department,
    record?.branch,
    record?.center,
    record?.담당부서,
    record?.권역,
    record?.지역
  ].map(normalizeReportText).join(' ');

  return mentionsBranch(text, branchTeam);
}

function isRecoveryReferral(record: any): boolean {
  const text = [
    record?.team,
    record?.subTeam,
    record?.department,
    record?.caseType,
    record?.category,
    record?.분류
  ].map(normalizeReportText).join(' ');

  return text.includes('회복') || text.includes('회복팀');
}

function isSuicideReferral(record: any): boolean {
  const text = [
    record?.team,
    record?.subTeam,
    record?.type,
    record?.caseType,
    record?.referralType,
    record?.category,
    record?.riskType,
    record?.의뢰유형,
    record?.분류
  ].map(normalizeReportText).join(' ');

  return text.includes('자살') || text.includes('자살예방') || text.includes('suicide');
}

function isYouthReferral(record: any): boolean {
  const text = [
    record?.subTeam,
    record?.targetGroup,
    record?.ageGroup,
    record?.category,
    record?.대상군,
    record?.연령대,
    record?.분류
  ].map(normalizeReportText).join(' ');

  return text.includes('청년') || isYouthAge(getNumericAge(record));
}

function isChildYouthReferral(record: any): boolean {
  const text = [
    record?.team,
    record?.subTeam,
    record?.targetGroup,
    record?.ageGroup,
    record?.category,
    record?.대상군,
    record?.연령대,
    record?.분류
  ].map(normalizeReportText).join(' ');

  return (
    text.includes('아청') ||
    text.includes('아동청소년') ||
    text.includes('청소년') ||
    text.includes('아동') ||
    isChildYouthAge(getNumericAge(record))
  );
}

// --- Suicide Attempter Segment Classifier ---
function isSouthSuicideAttempter(record: any, userTeamMap: Map<string, string>, branchTeam: string): boolean {
  const team = normalizeReportText(getAssigneeTeam(record, userTeamMap));

  const text = [
    team,
    record?.region,
    record?.담당부서,
    record?.권역,
    record?.지역
  ].map(normalizeReportText).join(' ');

  return mentionsBranch(text, branchTeam);
}

function isRecoverySuicideAttempter(record: any, userTeamMap: Map<string, string>): boolean {
  const team = normalizeReportText(getAssigneeTeam(record, userTeamMap));
  return team.includes('회복') || team.includes('회복팀');
}

function isSuicideSuicideAttempter(record: any): boolean {
  return true;
}

function isYouthSuicideAttempter(record: any): boolean {
  return isYouthAge(getNumericAge(record));
}

function isChildYouthSuicideAttempter(record: any, userTeamMap: Map<string, string>): boolean {
  const team = normalizeReportText(getAssigneeTeam(record, userTeamMap));

  const text = [
    team,
    record?.targetGroup,
    record?.ageGroup,
    record?.대상군,
    record?.연령대
  ].map(normalizeReportText).join(' ');

  return (
    text.includes('아청') ||
    text.includes('아동청소년') ||
    text.includes('청소년') ||
    text.includes('아동') ||
    isChildYouthAge(getNumericAge(record))
  );
}

// --- Summary Builders ---
function buildReferralSegmentSummary(records: any[], branchTeam: string) {
  const safeRecords = Array.isArray(records) ? records : [];
  const southRecords = safeRecords.filter((record) => isSouthReferral(record, branchTeam));

  return {
    total: southRecords.length,
    south: southRecords.length,
    recovery: southRecords.filter(isRecoveryReferral).length,
    suicide: southRecords.filter(isSuicideReferral).length,
    youth: southRecords.filter(isYouthReferral).length,
    childYouth: southRecords.filter(isChildYouthReferral).length
  };
}

function buildSuicideSegmentSummary(
  records: any[],
  userTeamMap: Map<string, string>,
  branchTeam: string
) {
  const safeRecords = Array.isArray(records) ? records : [];
  const southRecords = safeRecords.filter((record) =>
    isSouthSuicideAttempter(record, userTeamMap, branchTeam)
  );

  return {
    total: southRecords.length,
    south: southRecords.length,
    recovery: southRecords.filter((record) =>
      isRecoverySuicideAttempter(record, userTeamMap)
    ).length,
    suicide: southRecords.filter(isSuicideSuicideAttempter).length,
    youth: southRecords.filter(isYouthSuicideAttempter).length,
    childYouth: southRecords.filter((record) =>
      isChildYouthSuicideAttempter(record, userTeamMap)
    ).length
  };
}

const SuicideStatRow = React.memo(({ label, data, isQuarter = false }: any) => {
    const totalCount = data.total;
    const agreeRate = totalCount > 0 ? Math.round(((data.process.consent || 0) / totalCount) * 100) : 0;
    const isTotal = label === '총 합계';

    return (
        <tr className={`text-center text-xs border-b ${isTotal ? 'bg-slate-200 font-extrabold text-slate-900' : isQuarter ? 'bg-slate-100 font-bold' : 'bg-white hover:bg-slate-50'}`} key={label}>
            <td className="py-2 border-r font-medium text-center">{label}</td>
            <td className="border-r bg-slate-50/50 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.agency.police}</td>
            <td className="border-r text-center">{data.agency.fire}</td>
            <td className="border-r text-center">{data.agency.other}</td>
            <td className="border-r bg-pink-50/20 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.gender.male}</td>
            <td className="border-r text-center">{data.gender.female}</td>
            <td className="border-r text-center">{data.gender.unknown}</td>
            <td className="border-r bg-slate-50/50 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.target.self}</td>
            <td className="border-r text-center">{data.target.family}</td>
            <td className="border-r text-center">{data.target.bereaved}</td>
            <td className="border-r text-center">{data.target.unknown}</td>
            <td className="border-r bg-slate-50/50 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.age.tens}</td>
            <td className="border-r text-center">{data.age.twenties}</td>
            <td className="border-r text-center">{data.age.thirties}</td>
            <td className="border-r text-center">{data.age.forties}</td>
            <td className="border-r text-center">{data.age.fifties}</td>
            <td className="border-r text-center">{data.age.sixties}</td>
            <td className="border-r text-center">{data.age.seventies}</td>
            <td className="border-r text-center">{data.age.eightiesOver}</td>
            <td className="border-r text-center">{data.age.unknown}</td>
            <td className="border-r bg-slate-50/50 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.process.disposal}</td>
            <td className="border-r text-center">{data.process.consent}</td>
            <td className="border-r text-center">{data.process.processing}</td>
            <td className="border-r bg-slate-50/50 text-center">{totalCount}</td>
            <td className="border-r text-center">{data.intervention.general}</td>
            <td className="border-r text-center">{data.intervention.crisis}</td>
            <td className="border-r text-center">{data.intervention.deregistered}</td>
            <td className="border-r text-center">{data.intervention.linked}</td>
            <td className="border-r text-center">{data.intervention.none}</td>
            <td className="border-r bg-slate-50/50 text-center">{data.process.disposal}</td>
            <td className="border-r text-center">{data.destroyReason.reject}</td>
            <td className="border-r text-center">{data.destroyReason.request}</td>
            <td className="border-r text-center">{data.destroyReason.error}</td>
            <td className="border-r text-center">{data.destroyReason.absence}</td>
            <td className="border-r text-center">{data.destroyReason.other}</td>
            <td className="font-bold text-blue-600 text-center">{agreeRate}%</td>
        </tr>
    );
});

const SuicideReportDashboard = React.memo(({ stats, downloadImage, downloadExcel, downloadTableAsExcel }: any) => {
    if (!stats) return null;

    const { monthly, q1, q2, q3, q4, total, processingDistribution, registrationDistribution } = stats;
    const quarters = [
        { label: '1분기 요약', data: q1, color: 'bg-blue-50 text-blue-700' },
        { label: '2분기 요약', data: q2, color: 'bg-indigo-50 text-indigo-700' },
        { label: '3분기 요약', data: q3, color: 'bg-purple-50 text-purple-700' },
        { label: '4분기 요약', data: q4, color: 'bg-green-50 text-green-700' },
    ];

    return (
        <div className="space-y-[34px]">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-[13px] items-stretch">
                <ReportPieChart
                    id="suicide-chart-processing"
                    title="처리구분별 분포"
                    subtitle="서비스 동의·파기·처리중 비중"
                    data={processingDistribution}
                    colors={COLORS_PROCESS}
                    downloadImage={downloadImage}
                    downloadExcel={downloadExcel}
                />
                <ReportPieChart
                    id="suicide-chart-registration"
                    title="등록 여부별 분포"
                    subtitle="센터 등록·기등록·미등록 비중"
                    data={registrationDistribution}
                    colors={COLORS_REG}
                    downloadImage={downloadImage}
                    downloadExcel={downloadExcel}
                />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-[13px]">
                {quarters.map((q, idx) => (
                    <div key={idx} className="bg-white rounded-[24px] p-[21px] shadow-sm border border-slate-100 flex flex-col justify-between transition-all hover:shadow-md">
                        <div>
                            <h4 className={`text-[16px] font-bold mb-4 ${q.color.split(' ')[1]}`}>{q.label}</h4>
                            <div className="flex items-baseline gap-1 mb-6">
                                <span className="text-[44px] font-extrabold text-slate-800 leading-none">{q.data.total}</span>
                                <span className="text-sm text-slate-500">건</span>
                            </div>
                        </div>
                        <div className="space-y-3">
                            <div>
                                <div className="flex justify-between text-xs text-slate-500 mb-1">
                                    <span>서비스 동의율</span>
                                    <span className="font-bold text-slate-700">{q.data.agreeRate}%</span>
                                </div>
                                <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                                    <div
                                        className={`h-full rounded-full ${q.data.agreeRate > 50 ? 'bg-green-500' : 'bg-blue-500'}`}
                                        style={{ width: `${q.data.agreeRate}%` }}
                                    ></div>
                                </div>
                            </div>
                            <div className="flex justify-between items-center pt-2 border-t border-slate-50">
                                <span className="text-xs text-slate-500">최다 연령층</span>
                                <span className={`text-sm font-bold ${q.color.split(' ')[1]}`}>{q.data.maxAge}</span>
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            <div className="bg-white rounded-[24px] shadow-sm border border-slate-200 overflow-hidden p-[21px]">
                <div className="flex justify-between items-center mb-4">
                    <h3 className="text-lg font-bold text-slate-700">상세 통계</h3>
                    <div className="flex gap-2">
                        <button onClick={() => downloadImage('suicide-stats-table', '자살시도자_통계')} className="text-xs text-slate-400 hover:text-slate-600">📷</button>
                        <button onClick={() => downloadTableAsExcel('suicide-stats-table', '자살시도자_통계')} className="text-xs text-slate-400 hover:text-slate-600">📥</button>
                    </div>
                </div>
                <div className="overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0">
                    <table id="suicide-stats-table" className="w-full min-w-[1000px] md:min-w-[1200px] border-collapse">
                        <thead>
                            <tr className="bg-slate-50 text-xs text-slate-500 border-b">
                                <th rowSpan={2} className="py-2 px-3 border-r font-medium text-center">구분</th>
                                <th colSpan={4} className="py-2 border-r font-medium text-blue-600 bg-blue-50/30 text-center">정보제공</th>
                                <th colSpan={4} className="py-2 border-r font-medium text-pink-600 bg-pink-50/30 text-center">성별</th>
                                <th colSpan={5} className="py-2 border-r font-medium text-indigo-600 bg-indigo-50/30 text-center">대상</th>
                                <th colSpan={10} className="py-2 border-r font-medium text-purple-600 bg-purple-50/30 text-center">연령대</th>
                                <th colSpan={4} className="py-2 border-r font-medium text-orange-600 bg-orange-50/30 text-center">처리</th>
                                <th colSpan={6} className="py-2 border-r font-medium text-green-600 bg-green-50/30 text-center">개입</th>
                                <th colSpan={6} className="py-2 border-r font-medium text-red-600 bg-red-50/30 text-center">파기사유</th>
                                <th rowSpan={2} className="py-2 px-3 font-medium text-slate-700 bg-slate-100 text-center">동의율</th>
                            </tr>
                            <tr className="bg-slate-50 text-[10px] text-slate-400 border-b">
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">경찰</th><th className="py-1 border-r text-center">소방</th><th className="py-1 border-r text-center">기타</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">남</th><th className="py-1 border-r text-center">여</th><th className="py-1 border-r text-center">미상</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">시도자</th><th className="py-1 border-r text-center">가족</th><th className="py-1 border-r text-center">유족</th><th className="py-1 border-r text-center">미상</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">10대</th><th className="py-1 border-r text-center">20대</th><th className="py-1 border-r text-center">30대</th><th className="py-1 border-r text-center">40대</th><th className="py-1 border-r text-center">50대</th><th className="py-1 border-r text-center">60대</th><th className="py-1 border-r text-center">70대</th><th className="py-1 border-r text-center">80대↑</th><th className="py-1 border-r text-center">미상</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">파기</th><th className="py-1 border-r text-center">동의</th><th className="py-1 border-r text-center">처리중</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">일반</th><th className="py-1 border-r text-center">위기</th><th className="py-1 border-r text-center">퇴록</th><th className="py-1 border-r text-center">연계</th><th className="py-1 border-r text-center">미기재</th>
                                <th className="py-1 border-r text-center font-bold">총</th><th className="py-1 border-r text-center">거부</th><th className="py-1 border-r text-center">요청</th><th className="py-1 border-r text-center">오류</th><th className="py-1 border-r text-center">부재</th><th className="py-1 border-r text-center">기타</th>
                            </tr>
                        </thead>
                        <tbody>
                            {monthly.slice(0, 3).map((m: any) => <SuicideStatRow key={m.month} label={`${m.month}월`} data={m} />)}
                            <SuicideStatRow label="1분기" data={q1} isQuarter />
                            {monthly.slice(3, 6).map((m: any) => <SuicideStatRow key={m.month} label={`${m.month}월`} data={m} />)}
                            <SuicideStatRow label="2분기" data={q2} isQuarter />
                            {monthly.slice(6, 9).map((m: any) => <SuicideStatRow key={m.month} label={`${m.month}월`} data={m} />)}
                            <SuicideStatRow label="3분기" data={q3} isQuarter />
                            {monthly.slice(9, 12).map((m: any) => <SuicideStatRow key={m.month} label={`${m.month}월`} data={m} />)}
                            <SuicideStatRow label="4분기" data={q4} isQuarter />
                            <SuicideStatRow label="총 합계" data={total} isQuarter />
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
});

interface SegmentSummary {
  total: number;
  south: number;
  recovery: number;
  suicide: number;
  youth: number;
  childYouth: number;
}

const SegmentSummaryPanel = React.memo(({
  referralSummary,
  suicideSummary,
  hasUsersMap,
  branch
}: {
  referralSummary: SegmentSummary;
  suicideSummary: SegmentSummary;
  hasUsersMap: boolean;
  branch: string;
}) => {
  return (
    <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm mb-[34px] animate-load no-print" style={{ animationDelay: '0.35s' }}>
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6">
        <div>
          <h3 className="text-xl font-black text-slate-800 tracking-tight">{branch} 의뢰 대상자 세부분류 통계</h3>
          <p className="text-xs font-bold text-slate-400 mt-1">{branch} 의뢰 대상자 중 회복·자살·청년·아청 해당 건수입니다.</p>
        </div>
        <div className="text-[10px] text-slate-400 bg-slate-50 px-3 py-1.5 rounded-xl font-bold leading-relaxed max-w-md">
          * 각 항목은 중복 포함 기준입니다. 예: {branch} 청년 대상자는 {branch} 전체와 청년 항목에 함께 포함될 수 있습니다.
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-100">
        <table className="w-full text-xs text-center border-collapse">
          <thead>
            <tr className="bg-slate-50 text-slate-500 font-black border-b border-slate-100">
              <th className="py-3 px-4 text-left font-bold border-r border-slate-100">구분</th>
              <th className="py-3 px-4 font-bold border-r border-slate-100 bg-slate-100/50">{branch} 전체</th>
              <th className="py-3 px-4 font-bold border-r border-slate-100 text-emerald-600 bg-emerald-50/20">회복</th>
              <th className="py-3 px-4 font-bold border-r border-slate-100 text-rose-600 bg-rose-50/20">자살</th>
              <th className="py-3 px-4 font-bold border-r border-slate-100 text-amber-600 bg-amber-50/20">청년 (만19~34세)</th>
              <th className="py-3 px-4 font-bold text-sky-600 bg-sky-50/20">아청 (만19세미만)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            <tr className="hover:bg-slate-50/50 transition-colors">
              <td className="py-3.5 px-4 text-left font-black border-r border-slate-100 bg-slate-50/30">일반 의뢰</td>
              <td className="py-3.5 px-4 font-extrabold border-r border-slate-100 bg-slate-50/10 text-slate-800">{referralSummary.total}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-emerald-700">{referralSummary.recovery}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-rose-700">{referralSummary.suicide}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-amber-700">{referralSummary.youth}건</td>
              <td className="py-3.5 px-4 font-bold text-sky-700">{referralSummary.childYouth}건</td>
            </tr>
            <tr className="hover:bg-slate-50/50 transition-colors">
              <td className="py-3.5 px-4 text-left font-black border-r border-slate-100 bg-slate-50/30">자살시도자</td>
              <td className="py-3.5 px-4 font-extrabold border-r border-slate-100 bg-slate-50/10 text-slate-800">{suicideSummary.total}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-emerald-700">{suicideSummary.recovery}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-rose-700">{suicideSummary.suicide}건</td>
              <td className="py-3.5 px-4 font-bold border-r border-slate-100 text-amber-700">{suicideSummary.youth}건</td>
              <td className="py-3.5 px-4 font-bold text-sky-700">{suicideSummary.childYouth}건</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-slate-400 font-bold mt-3 text-right">
        {hasUsersMap
          ? `* 자살시도자의 ${branch}/회복 분류는 담당자 소속팀 기준으로 집계됩니다.`
          : `* 자살시도자의 ${branch}/회복 분류는 담당자 팀 정보 연동 시 더 정확해질 수 있습니다.`}
      </p>
    </div>
  );
});;

interface ReportsPageProps {
    referrals: Referral[];
    suicideAttempterReferrals: SuicideAttempterReferral[];
    sortedTeamTabs: Team[];
    users?: User[];
    currentUser?: User | null;
    onEnsureFullReferrals?: () => Promise<Referral[]>;
    onEnsureFullSuicideAttempters?: () => Promise<SuicideAttempterReferral[]>;
}

type TabType = 'all' | 'team' | 'suicide' | 'suicideStats' | 'nambu';

const AGE_LABEL_MAP: Record<string, string> = {
    'tens': '10대',
    'twenties': '20대',
    'thirties': '30대',
    'forties': '40대',
    'fifties': '50대',
    'sixties': '60대',
    'seventies': '70대',
    'eightiesOver': '80대↑',
    'unknown': '미상'
};

export default function ReportsPage({
    referrals,
    suicideAttempterReferrals,
    sortedTeamTabs,
    users,
    currentUser,
    onEnsureFullReferrals,
    onEnsureFullSuicideAttempters,
}: ReportsPageProps) {
    const isAdmin = currentUser?.role === 'admin';
    const downloadImage = async (elementId: string, fileName: string) => {
        const element = document.getElementById(elementId);
        if (!element) return;
        try {
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 2 });
            const dataUrl = canvas.toDataURL('image/png');
            const link = document.createElement('a');
            link.href = dataUrl;
            link.download = `${fileName}.png`;
            link.click();
        } catch (error) {
            console.error('Image download failed:', error);
        }
    };

    const [exportNotice, setExportNotice] = useState<string>('');

    const downloadExcel = (data: any[], fileName: string) => {
        if (!Array.isArray(data) || data.length === 0) {
            setExportNotice('내보낼 데이터가 없습니다.');
            return;
        }
        const ws = XLSX.utils.json_to_sheet(sanitizeExcelRows(data));
        sanitizeWorksheetStrings(ws as any);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        saveAs(new Blob([wbout], { type: 'application/octet-stream' }), `${fileName}.xlsx`);
    };

    const downloadTableAsExcel = (tableId: string, fileName: string, hasData = true) => {
        if (!hasData) {
            setExportNotice('내보낼 데이터가 없습니다.');
            return;
        }
        const table = document.getElementById(tableId);
        if (!table) return;
        setExportNotice('');
        const wb = XLSX.utils.table_to_book(table);
        wb.SheetNames.forEach(name => sanitizeWorksheetStrings(wb.Sheets[name]));
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        saveAs(new Blob([wbout], { type: 'application/octet-stream' }), `${fileName}.xlsx`);
    };
    const [activeTab, setActiveTab] = useState<TabType>('all');
    const [showPerformanceReport, setShowPerformanceReport] = useState(false);
    const [performanceNotesMeta, setPerformanceNotesMeta] = useState<ReferralNoteMetaEntry[] | null>(null);
    const [isLoadingPerformanceDetails, setIsLoadingPerformanceDetails] = useState(false);
    const [showCaseMeetingReport, setShowCaseMeetingReport] = useState(false);
    const [selectedTeam, setSelectedTeam] = useState<string>('전체');

    const [startDate, setStartDate] = useState<string>('');
    const [endDate, setEndDate] = useState<string>('');
    const [selectedSaStatsYear, setSelectedSaStatsYear] = useState<string>('');

    useEffect(() => {
        setExportNotice('');
    }, [activeTab, selectedTeam, startDate, endDate]);

    useEffect(() => {
        if (!exportNotice) return undefined;
        const timer = window.setTimeout(() => setExportNotice(''), 5000);
        return () => window.clearTimeout(timer);
    }, [exportNotice]);

    const collapsedReferrals = useMemo(
        () => (!referrals || referrals.length === 0 ? [] : collapseSuspectedDuplicates(deduplicateReferrals(referrals))),
        [referrals],
    );

    const hasSummaryReferrals = useMemo(
        () => collapsedReferrals.some(isSummaryReferral),
        [collapsedReferrals],
    );

    useEffect(() => {
        if (!showPerformanceReport) {
            setPerformanceNotesMeta(null);
            setIsLoadingPerformanceDetails(false);
            return;
        }
        if (!hasSummaryReferrals) {
            setPerformanceNotesMeta(null);
            setIsLoadingPerformanceDetails(false);
            return;
        }
        let active = true;
        setIsLoadingPerformanceDetails(true);
        const metaLoader = typeof apiClient.getReferralNotesMeta === 'function'
            ? apiClient.getReferralNotesMeta()
            : (onEnsureFullReferrals
                ? onEnsureFullReferrals()
                : apiClient.getReferrals().then(list => list.map(normalizeFullReferral))
            ).then(full => full.map(r => ({
                referralId: r.referralId || '',
                refNo: r.refNo || '',
                clientId: r.clientId || '',
                notes: (r.notes || []).map(n => ({ createdAt: n.createdAt || '', author: n.author || '' })),
            })));
        metaLoader
            .then(meta => {
                if (!active) return;
                setPerformanceNotesMeta(Array.isArray(meta) ? meta : []);
            })
            .catch(() => {})
            .finally(() => {
                if (active) setIsLoadingPerformanceDetails(false);
            });
        return () => { active = false; };
    }, [showPerformanceReport, hasSummaryReferrals]);

    const hydratedPerformanceReferrals = useMemo(() => {
        if (!performanceNotesMeta) return collapsedReferrals;
        const byReferralId = new Map<string, ReferralNoteMetaEntry>();
        const byRefNo = new Map<string, ReferralNoteMetaEntry>();
        const byClientId = new Map<string, ReferralNoteMetaEntry>();
        for (const entry of performanceNotesMeta) {
            if (!entry) continue;
            if (entry.referralId) byReferralId.set(entry.referralId, entry);
            if (entry.refNo) byRefNo.set(entry.refNo, entry);
            if (entry.clientId) byClientId.set(entry.clientId, entry);
        }
        return collapsedReferrals.map(r => {
            if (!isSummaryReferral(r)) return r;
            const matched = (r.referralId && byReferralId.get(r.referralId))
                || (r.refNo && byRefNo.get(r.refNo))
                || (r.clientId && byClientId.get(r.clientId));
            if (!matched) return r;
            return {
                ...r,
                notes: matched.notes.map((n, idx) => ({
                    id: `meta_${idx}`,
                    content: '',
                    createdAt: n.createdAt,
                    author: n.author,
                })),
            };
        });
    }, [collapsedReferrals, performanceNotesMeta]);

    const periodReferrals = useMemo(() => {
        if (collapsedReferrals.length === 0) return [];

        let data = [...collapsedReferrals];

        if (startDate) {
            data = data.filter(r => r.requestDate >= startDate);
        }
        if (endDate) {
            data = data.filter(r => r.requestDate <= endDate);
        }
        return data;
    }, [collapsedReferrals, startDate, endDate]);

    const filteredReferrals = useMemo(() => {
        if (activeTab === 'suicide' || activeTab === 'suicideStats') return [];
        let data = periodReferrals;
        if (activeTab === 'team' && selectedTeam !== '전체') {
            data = data.filter(r =>
                r.team === selectedTeam ||
                (r.team === getSubTeamParent() && r.subTeam === selectedTeam)
            );
        }
        if (activeTab === 'nambu') {
            data = data.filter(r => r.team === getSubTeamParent());
        }

        return data;
    }, [periodReferrals, activeTab, selectedTeam]);

    // 자살시도자 데이터 (탭에 따라 필터링) - Optimized short-circuit
    const periodSaReferrals = useMemo(() => {
        if (!suicideAttempterReferrals || suicideAttempterReferrals.length === 0) return [];
        let data = [...suicideAttempterReferrals];

        // 기간 필터 적용 - receiptDate 기준
        if (startDate) {
            data = data.filter(r => (r.receiptDate || '') >= startDate);
        }
        if (endDate) {
            data = data.filter(r => (r.receiptDate || '') <= endDate);
        }

        return data;
    }, [suicideAttempterReferrals, startDate, endDate]);

    const userTeamMap = useMemo(() => {
        return buildUserTeamMap(users || []);
    }, [users]);

    const branchTeam = getSubTeamParent();

    const filteredSaReferrals = useMemo(() => {
        if (activeTab !== 'suicide' && activeTab !== 'all' && activeTab !== 'nambu') return [];
        if (activeTab === 'nambu') return periodSaReferrals.filter(r => isSouthSuicideAttempter(r, userTeamMap, branchTeam));
        return periodSaReferrals;
    }, [periodSaReferrals, activeTab, userTeamMap, branchTeam]);
    const referralSegmentSummary = useMemo(() => buildReferralSegmentSummary(periodReferrals, branchTeam), [periodReferrals, branchTeam]);

    const suicideSegmentSummary = useMemo(() => buildSuicideSegmentSummary(periodSaReferrals, userTeamMap, branchTeam), [periodSaReferrals, userTeamMap, branchTeam]);

    const diagnosisData = useMemo(() => {
        if (activeTab === 'suicide' || activeTab === 'suicideStats') return [];
        const counts: Record<string, number> = {};
        DIAGNOSIS_OPTIONS.forEach(option => {
            counts[option] = 0;
        });

        if (!filteredReferrals) return [];

        filteredReferrals.forEach(r => {
            const raw = (r.diagnosisName || '').trim().toLowerCase();
            if (!raw) return; // 빈 값은 패스 (또는 '미입력'으로 처리할 수도 있음)

            let matched = false;

            // 정규화 로직
            if (raw.includes('우울')) {
                counts['우울증']++;
                matched = true;
            } else if (raw.includes('조현') || raw.includes('schizo')) {
                counts['조현병']++;
                matched = true;
            } else if (raw.includes('조울') || raw.includes('양극성') || raw.includes('bipolar')) {
                counts['조울증']++;
                matched = true;
            } else if (raw.includes('불안') || raw.includes('공황')) {
                counts['불안장애']++;
                matched = true;
            } else if (raw.includes('치매') || raw.includes('인지') || raw.includes('알츠하이머')) {
                counts['치매']++;
                matched = true;
            } else if (raw.includes('알코올') || raw.includes('알콜') || raw.includes('마약') || raw.includes('약물') || (raw.includes('중독') && !raw.includes('도박') && !raw.includes('게임') && !raw.includes('인터넷'))) {
                // 중독인데 행위중독 키워드가 없으면 물질중독으로 간주
                counts['물질중독']++;
                matched = true;
            } else if (raw.includes('도박') || raw.includes('게임') || raw.includes('인터넷') || raw.includes('스마트폰') || raw.includes('쇼핑')) {
                counts['행위중독']++;
                matched = true;
            } else if (raw.includes('아동') || raw.includes('adhd') || raw.includes('주의력') || raw.includes('틱') || raw.includes('품행')) {
                counts['아동기정신질환 및 정신건강문제']++;
                matched = true;
            } else if (raw.includes('미정') || raw.includes('불명') || raw.includes('구분하기 어려움')) {
                counts['구분하기 어려움']++;
                matched = true;
            }

            // 매칭되지 않은 경우 기타질환
            if (!matched) {
                // 이미 DIAGNOSIS_OPTIONS에 '기타질환'이 있는지 확인. 
                // constants.ts에 의하면 '기타질환'이 있음.
                counts['기타질환']++;
            }
        });

        return Object.keys(counts)
            .map(d => ({ name: d, value: counts[d] }))
            // 0인 항목도 보여줄지 여부는 기획에 따라 다르지만 "항목이 전부 들어가있고"라고 했으므로 0이라도 포함.
            // 정렬은 값이 큰 순서대로, 값이 같으면 가나다순? 
            // 일단 값이 큰 순서대로 정렬하되, 사용자가 정의한 순서를 유지하고 싶다면 정렬을 빼야 함.
            // 하지만 보통 파이차트는 큰게 먼저 보이는게 좋음. 
            // "이항목이 전부 들어가있고" -> This implies they want to SEE the list. 
            // I will sort by value descending.
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);


    const teamData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const teamName = r.team || '미지정';
            counts[teamName] = (counts[teamName] || 0) + 1;
        });
        return Object.keys(counts)
            .map(team => ({ name: team, value: counts[team] }))
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);

    const subTeamData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const name = r.subTeam || '세부팀 미지정';
            counts[name] = (counts[name] || 0) + 1;
        });
        return Object.keys(counts)
            .map(name => ({ name, value: counts[name] }))
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);

    // 2. 월별 의뢰 추이
    const monthlyData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            if (r.requestDate) {
                const month = r.requestDate.substring(0, 7); // YYYY-MM
                counts[month] = (counts[month] || 0) + 1;
            }
        });
        return Object.keys(counts).sort().map(month => ({ name: month, value: counts[month] }));
    }, [filteredReferrals]);

    // 3. 의뢰 경로
    const pathData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const path = r.referralPath || '기타';
            counts[path] = (counts[path] || 0) + 1;
        });
        return Object.keys(counts)
            .map(path => ({ name: path, value: counts[path] }))
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);

    const genderData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const gender = r.gender || '미상';
            counts[gender] = (counts[gender] || 0) + 1;
        });
        return Object.keys(counts)
            .map(g => ({ name: g, value: counts[g] }))
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);

    // 5. 연령대 분포 (Binned: 10대, 20대, 30대, 40대, 50대, 60대, 65세 이상)
    const ageData = useMemo(() => {
        const AGE_BINS = ['10대 미만', '10대', '20대', '30대', '40대', '50대', '60대', '65세 이상', '미상'];
        const counts: Record<string, number> = {};
        AGE_BINS.forEach(bin => { counts[bin] = 0; });

        filteredReferrals.forEach(r => {
            const n = normalizeAge(r.age);
            const label = n === null ? '미상' : n < 10 ? '10대 미만' : n >= 65 ? '65세 이상' : `${Math.floor(n / 10) * 10}대`;
            counts[label] = (counts[label] || 0) + 1;
        });

        return AGE_BINS.map(age => ({ name: age, value: counts[age] }));
    }, [filteredReferrals]);

    // 6. 지역별 분포
    const regionData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const region = r.region || '미상';
            counts[region] = (counts[region] || 0) + 1;
        });
        return Object.keys(counts).map(r => ({ name: r, value: counts[r] })).sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);

    // 7. 위기 등급
    const criData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const level = r.criLevel ? r.criLevel.toUpperCase() : '미정';
            counts[level] = (counts[level] || 0) + 1;
        });
        return Object.keys(counts).sort().map(l => ({ name: l, value: counts[l] }));
    }, [filteredReferrals]);

    // 8. 종결 상태
    const closureData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            const status = r.closureStatus || '미종결';
            counts[status] = (counts[status] || 0) + 1;
        });
        return Object.keys(counts).map(s => ({ name: s, value: counts[s] }));
    }, [filteredReferrals]);

    // 9. 경찰 개입 여부
    const policeData = useMemo(() => {
        const counts: Record<string, number> = { '개입': 0, '미개입': 0 };
        filteredReferrals.forEach(r => {
            if (r.policeIntervention) counts['개입']++;
            else counts['미개입']++;
        });
        return Object.keys(counts).map(k => ({ name: k, value: counts[k] }));
    }, [filteredReferrals]);

    // 담당자별 현황 데이터
    const counselorData = useMemo(() => {
        const stats: { [key: string]: { total: number; ongoing: number } } = {};

        filteredReferrals.forEach(r => {
            const counselor = r.assignee || '미지정';
            if (!stats[counselor]) {
                stats[counselor] = { total: 0, ongoing: 0 };
            }
            stats[counselor].total += 1;
            if (r.closureStatus === '미종결') {
                stats[counselor].ongoing += 1;
            }
        });

        return Object.entries(stats)
            .map(([name, data]) => ({ name, ...data }))
            .sort((a, b) => b.total - a.total);
    }, [filteredReferrals]);

    // 10. 자살시도자 개입 상태 (filteredSaReferrals 기반)
    const saStatusData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredSaReferrals.forEach(s => {
            const status = s.interventionStatus || '미정';
            counts[status] = (counts[status] || 0) + 1;
        });
        return Object.keys(counts).map(status => ({ name: status, value: counts[status] }));
    }, [filteredSaReferrals]);

    const actionResultData = useMemo(() => {
        const counts: Record<string, number> = {};
        filteredReferrals.forEach(r => {
            let result = r.actionResult || '미입력';
            if (result.includes('등록관리')) {
                result = '등록관리';
            }
            counts[result] = (counts[result] || 0) + 1;
        });
        return Object.keys(counts)
            .map(r => ({ name: r, value: counts[r] }))
            .sort((a, b) => b.value - a.value);
    }, [filteredReferrals]);


    // --- 자살시도자 통계 전용 로직 ---
    const saYearOf = (r: { receiptDate?: string }): string | null => {
        const m = String(r.receiptDate || '').trim().match(/^(\d{4})\D/);
        return m ? m[1] : null;
    };
    const saYearOptions = useMemo(() => {
        const years = new Set<string>();
        filteredSaReferrals.forEach(r => { const y = saYearOf(r); if (y) years.add(y); });
        return Array.from(years).sort((a, b) => b.localeCompare(a));
    }, [filteredSaReferrals]);
    const effectiveSaYear = saYearOptions.includes(selectedSaStatsYear) ? selectedSaStatsYear : (saYearOptions[0] || '');

    const suicideStats = useMemo(() => {
        if (activeTab !== 'suicide') return null;

        // 월별 데이터 초기화 (1~12월)
        const createZeroStat = () => ({
            total: 0,
            agency: { police: 0, fire: 0, other: 0 },
            gender: { male: 0, female: 0, unknown: 0 },
            target: { self: 0, family: 0, bereaved: 0, unknown: 0 },
            age: { tens: 0, twenties: 0, thirties: 0, forties: 0, fifties: 0, sixties: 0, seventies: 0, eightiesOver: 0, unknown: 0 },
            process: { disposal: 0, consent: 0, processing: 0 },
            intervention: { general: 0, crisis: 0, deregistered: 0, linked: 0, none: 0 },
            destroyReason: { reject: 0, request: 0, error: 0, absence: 0, other: 0 }
        });

        const monthlyStats = Array.from({ length: 12 }, (_, i) => ({
            month: i + 1,
            ...createZeroStat()
        }));

        // 도넛 차트용 데이터 초기화
        const processingCounts: Record<string, number> = {};
        const registrationCounts: Record<string, number> = {};

        // 데이터 집계
        filteredSaReferrals.forEach(r => {
            const recordYear = saYearOf(r);
            if (!recordYear || (effectiveSaYear && recordYear !== effectiveSaYear)) return;
            const month = Number(String(r.receiptDate || '').match(/^\d{4}[-./](\d{1,2})/)?.[1]);
            if (!month || month < 1 || month > 12) return;

            const pStatus = r.processingStatus || '미상';
            processingCounts[pStatus] = (processingCounts[pStatus] || 0) + 1;

            const rStatus = r.registrationStatus || '미상';
            registrationCounts[rStatus] = (registrationCounts[rStatus] || 0) + 1;

            const monthIndex = month - 1;
            const stat = monthlyStats[monthIndex];
            stat.total++;

            // 정보제공 (requestAgency + pic)
            const combinedAgency = ((r.requestAgency || '') + (r.pic || '')).replace(/\s/g, '').normalize('NFC');

            if (POLICE_REGEX.test(combinedAgency)) stat.agency.police++;
            else if (FIRE_REGEX.test(combinedAgency)) stat.agency.fire++;
            else stat.agency.other++;

            // 성별 (gender)
            const gender = (r.gender || '').trim();
            if (gender === '남성' || gender === '남') stat.gender.male++;
            else if (gender === '여성' || gender === '여') stat.gender.female++;
            else stat.gender.unknown++;

            if (r.infoTarget === '자살시도자' || r.infoTarget === '본인') stat.target.self++;
            else if (r.infoTarget === '자살시도자 가족' || r.infoTarget === '가족') stat.target.family++;
            else if (r.infoTarget === '자살유족' || r.infoTarget === '유족') stat.target.bereaved++;
            else stat.target.unknown++;

            // 연령대
            let bucket = 'unknown';
            const rawAge = String(r.age || '').trim();
            if (rawAge) {
                if (rawAge.includes('대')) {
                    if (rawAge.includes('10')) bucket = 'tens';
                    else if (rawAge.includes('20')) bucket = 'twenties';
                    else if (rawAge.includes('30')) bucket = 'thirties';
                    else if (rawAge.includes('40')) bucket = 'forties';
                    else if (rawAge.includes('50')) bucket = 'fifties';
                    else if (rawAge.includes('60')) bucket = 'sixties';
                    else if (rawAge.includes('70')) bucket = 'seventies';
                    else if (/8\d|80/.test(rawAge)) bucket = 'eightiesOver';
                } else {
                    const n = Number(rawAge.replace(/[^0-9.-]/g, ''));
                    if (!isNaN(n) && n >= 10) {
                        if (n >= 80) bucket = 'eightiesOver';
                        else bucket = ['tens', 'twenties', 'thirties', 'forties', 'fifties', 'sixties', 'seventies'][Math.floor(n / 10) - 1] || 'unknown';
                    }
                }
            }
            if (bucket !== 'unknown') (stat.age as any)[bucket]++;
            else stat.age.unknown++;

            // 처리
            if (r.processingStatus === '개인정보파기' || r.processingStatus === '거부') stat.process.disposal++;
            else if (r.processingStatus === '서비스동의') stat.process.consent++;
            else if (r.processingStatus === '처리중') stat.process.processing++;

            // 개입
            const intv = (r.interventionStatus || '').trim();
            if (intv.includes('일반상담')) stat.intervention.general++;
            else if (intv.includes('자살위기')) stat.intervention.crisis++;
            else if (intv.includes('퇴록')) stat.intervention.deregistered++;
            else if (intv.includes('연계')) stat.intervention.linked++;
            else stat.intervention.none++;

            // 파기사유
            if (r.disposalReason === '서비스거부') stat.destroyReason.reject++;
            else if (r.disposalReason === '개인정보파기요청') stat.destroyReason.request++;
            else if (r.disposalReason === '연락처오류') stat.destroyReason.error++;
            else if (r.disposalReason === '부재') stat.destroyReason.absence++;
            else if (r.disposalReason === '기타') stat.destroyReason.other++;
        });

        const processingDistribution = Object.entries(processingCounts)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);
        const registrationDistribution = Object.entries(registrationCounts)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);

        const getQuarterStats = (startMonth: number, endMonth: number) => {
            const quarterData = monthlyStats.slice(startMonth - 1, endMonth).reduce((acc, curr) => {
                const addObj = (target: any, source: any) => {
                    Object.keys(source).forEach(k => target[k] = (target[k] || 0) + source[k]);
                };
                acc.total += curr.total;
                addObj(acc.agency, curr.agency);
                addObj(acc.gender, curr.gender);
                addObj(acc.target, curr.target);
                addObj(acc.age, curr.age);
                addObj(acc.process, curr.process);
                addObj(acc.intervention, curr.intervention);
                addObj(acc.destroyReason, curr.destroyReason);
                return acc;
            }, createZeroStat());

            let maxAge = '미상', maxCount = -1;
            Object.entries(quarterData.age).forEach(([age, count]) => {
                if ((count as number) > maxCount) { maxCount = count as number; maxAge = AGE_LABEL_MAP[age] || age; }
            });
            return { ...quarterData, maxAge, agreeRate: quarterData.total > 0 ? Math.round((quarterData.process.consent / quarterData.total) * 100) : 0 };
        };

        return {
            monthly: monthlyStats,
            q1: getQuarterStats(1, 3), q2: getQuarterStats(4, 6), q3: getQuarterStats(7, 9), q4: getQuarterStats(10, 12),
            total: getQuarterStats(1, 12),
            processingDistribution, registrationDistribution,
            year: effectiveSaYear
        };
    }, [filteredSaReferrals, activeTab, effectiveSaYear]);


    const regionMonthYears = useMemo(() => extractRegionMonthYears(filteredReferrals), [filteredReferrals]);
    const [selectedRegionMonthYear, setSelectedRegionMonthYear] = useState<string>('');
    const effectiveRegionMonthYear = regionMonthYears.includes(selectedRegionMonthYear) ? selectedRegionMonthYear : (regionMonthYears[0] || '');

    const regionMonthData = useMemo(
        () => (activeTab === 'suicide' || activeTab === 'suicideStats' ? emptyRegionMonthTable() : buildRegionMonthTable(filteredReferrals, effectiveRegionMonthYear)),
        [activeTab, filteredReferrals, effectiveRegionMonthYear],
    );

    const regionAgeData = useMemo(
        () => (activeTab === 'suicide' || activeTab === 'suicideStats' ? emptyRegionAgeTable() : buildRegionAgeTable(filteredReferrals, effectiveRegionMonthYear)),
        [activeTab, filteredReferrals, effectiveRegionMonthYear],
    );

    const handleBulkExport = async () => {
        if (!isAdmin) return;
        let exportTargetReferrals = filteredReferrals;
        if (activeTab !== 'suicide' && filteredReferrals.some(isSummaryReferral)) {
            const fullBase = onEnsureFullReferrals
                ? await onEnsureFullReferrals()
                : (await apiClient.getReferrals()).map(normalizeFullReferral);
            const fullCollapsed = collapseSuspectedDuplicates(deduplicateReferrals(fullBase));
            exportTargetReferrals = fullCollapsed.filter(r => {
                if (startDate && r.requestDate < startDate) return false;
                if (endDate && r.requestDate > endDate) return false;
                if (activeTab === 'team' && selectedTeam !== '전체') {
                    return r.team === selectedTeam || (r.team === getSubTeamParent() && r.subTeam === selectedTeam);
                }
                if (activeTab === 'nambu') {
                    return r.team === getSubTeamParent();
                }
                return true;
            });
        }
        let exportTargetSaReferrals = filteredSaReferrals;
        if (activeTab === 'suicide' && filteredSaReferrals.some(isSummarySuicideReferral)) {
            const fullSa = onEnsureFullSuicideAttempters
                ? await onEnsureFullSuicideAttempters()
                : (await apiClient.getSuicideAttempters()).map(normalizeFullSuicideReferral);
            exportTargetSaReferrals = fullSa.filter(r => {
                if (startDate && (r.receiptDate || '') < startDate) return false;
                if (endDate && (r.receiptDate || '') > endDate) return false;
                return true;
            });
        }
        const plan = resolveReportsBulkExport({
            activeTab,
            selectedTeam,
            branchTeam,
            filteredReferrals: exportTargetReferrals,
            filteredSaReferrals: exportTargetSaReferrals,
            anonymizeDestroyedSuicide: getOrgConfig()?.anonymizeDestroyedSuicide === true,
        });
        if (plan.kind === 'empty') {
            setExportNotice(plan.message);
            return;
        }
        setExportNotice('');
        downloadExcel(plan.rows, plan.fileName);
        try {
            await apiClient.logActivity(
                '통계 및 보고서',
                plan.logAction,
                plan.logDetail
            );
        } catch (err) {
            console.warn('감사 로그 전송 실패:', err);
        }
    };

    const printSummary = useMemo(
        () =>
            buildReportsPrintSummary({
                centerName: getOrgName(),
                activeTab,
                selectedTeam,
                branchTeam,
                startDate,
                endDate,
                printedDate: todayKST(),
                totalReferrals: filteredReferrals.length,
                closedReferrals: filteredReferrals.filter(r => r.closureStatus === '종결').length,
                suicideReferralsCount: filteredSaReferrals.length,
                pathData,
                teamData,
                subTeamData,
                criData,
                diagnosisData,
                regionData,
                ageData,
                genderData,
                actionResultData,
                suicideStats,
            }),
        [
            activeTab,
            selectedTeam,
            branchTeam,
            startDate,
            endDate,
            filteredReferrals,
            filteredSaReferrals,
            pathData,
            teamData,
            subTeamData,
            criData,
            diagnosisData,
            regionData,
            ageData,
            genderData,
            actionResultData,
            suicideStats,
        ]
    );

    return (
        <div className="h-full w-full overflow-y-auto bg-[#f1f5f9]/50 p-6 md:p-10 custom-scrollbar lg:max-w-7xl lg:mx-auto">
            {/* Header Section */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-8 mb-16 no-print">
                <div className="animate-load">
                    <div className="flex items-center gap-4 mb-4">
                        <div className="p-3 bg-indigo-600 rounded-2xl shadow-lg shadow-indigo-200">
                            <LayoutDashboard className="text-white" size={28} />
                        </div>
                        <div>
                            <span className="text-[10px] font-black uppercase tracking-[0.2em] text-indigo-500 bg-indigo-50 px-3 py-1 rounded-full">Executive Intelligence</span>
                            <h1 className="text-4xl font-black text-slate-900 tracking-tighter mt-1">통계 및 보고서</h1>
                        </div>
                    </div>
                    <p className="text-slate-400 font-bold ml-1">의사결정을 위한 데이터 시각화 및 전문 분석 리포트</p>
                </div>

                <div className="flex flex-col md:flex-row items-center gap-4 animate-load" style={{ animationDelay: '0.1s' }}>
                    {activeTab !== 'suicideStats' && (
                        <div className="flex items-center gap-4 bg-white/80 backdrop-blur-xl p-3 px-5 rounded-[2rem] border-2 border-slate-50 shadow-xl shadow-slate-200/50 group transition-all hover:border-indigo-100">
                            <Calendar size={18} className="text-slate-300 group-hover:text-indigo-500 transition-colors" />
                            <div className="flex items-center gap-3">
                                <input
                                    type="date"
                                    value={startDate}
                                    onChange={(e) => setStartDate(e.target.value)}
                                    className="bg-transparent border-none text-sm font-black text-slate-700 outline-none focus:ring-0 cursor-pointer"
                                />
                                <span className="text-slate-200 font-black">/</span>
                                <input
                                    type="date"
                                    value={endDate}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="bg-transparent border-none text-sm font-black text-slate-700 outline-none focus:ring-0 cursor-pointer"
                                />
                            </div>
                        </div>
                    )}

                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setShowCaseMeetingReport(true)}
                            className="flex items-center gap-3 px-6 py-4 bg-blue-900 text-white rounded-[1.5rem] font-black text-sm shadow-xl shadow-blue-100 hover:bg-blue-800 transition-all hover:-translate-y-1 active:scale-95"
                        >
                            <ClipboardList size={20} />
                            <span>사례회의 결과보고</span>
                        </button>
                        <button
                            onClick={() => setShowPerformanceReport(true)}
                            className="flex items-center gap-3 px-6 py-4 bg-emerald-600 text-white rounded-[1.5rem] font-black text-sm shadow-xl shadow-emerald-100 hover:bg-emerald-700 transition-all hover:-translate-y-1 active:scale-95"
                        >
                            <ClipboardList size={20} />
                            <span>실적 보고서</span>
                        </button>
                        <button
                            onClick={() => window.print()}
                            className="flex items-center gap-3 px-6 py-4 bg-white text-slate-600 rounded-[1.5rem] font-black text-sm border-2 border-slate-50 shadow-lg shadow-slate-100 hover:bg-slate-50 transition-all hover:-translate-y-1 active:scale-95"
                        >
                            <Printer size={20} />
                            <span>인쇄</span>
                        </button>
                        {isAdmin && activeTab !== 'suicideStats' && (
                            <button
                                onClick={handleBulkExport}
                                className="flex items-center gap-3 px-6 py-4 bg-indigo-600 text-white rounded-[1.5rem] font-black text-sm shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all hover:-translate-y-1 active:scale-95"
                            >
                                <FileDown size={20} />
                                <span>엑셀 다운로드</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {exportNotice && (
                <div
                    role="alert"
                    className="mb-8 px-5 py-3.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl flex items-center justify-between gap-3 text-sm font-bold no-print"
                >
                    <div className="flex items-center gap-2">
                        <AlertCircle size={18} className="text-amber-600 shrink-0" />
                        <span>{exportNotice}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setExportNotice('')}
                        aria-label="안내 닫기"
                        className="p-1 rounded-lg text-amber-600 hover:bg-amber-100 transition-colors"
                    >
                        <X size={16} />
                    </button>
                </div>
            )}

            {showCaseMeetingReport && (
                <CaseMeetingReportView
                    referrals={collapsedReferrals}
                    suicideAttempters={suicideAttempterReferrals}
                    users={users}
                    onClose={() => setShowCaseMeetingReport(false)}
                />
            )}
            {showPerformanceReport && (
                <PerformanceReportView
                    referrals={hydratedPerformanceReferrals}
                    suicideAttempters={suicideAttempterReferrals}
                    isLoadingDetails={isLoadingPerformanceDetails}
                    onClose={() => setShowPerformanceReport(false)}
                />
            )}
            {!showCaseMeetingReport && !showPerformanceReport && typeof document !== 'undefined' && createPortal(
                <div className="print-only">
                    <ReportsPrintSummary summary={printSummary} />
                </div>,
                document.body
            )}

            {activeTab !== 'suicideStats' && (
                <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-[13px] mb-[34px] animate-load no-print" style={{ animationDelay: '0.2s' }}>
                        <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm flex items-center justify-between group hover:border-indigo-100 transition-all duration-500">
                            <div>
                                <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">전체 의뢰</p>
                                <h4 className="text-3xl font-black text-slate-900 tracking-tighter">{filteredReferrals.length}</h4>
                            </div>
                            <div className="p-4 bg-indigo-50 rounded-2xl text-indigo-600 group-hover:bg-indigo-600 group-hover:text-white transition-all duration-500">
                                <Users size={24} />
                            </div>
                        </div>
                        <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm flex items-center justify-between group hover:border-rose-100 transition-all duration-500">
                            <div>
                                <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">자살 시도자</p>
                                <h4 className="text-3xl font-black text-slate-900 tracking-tighter">{filteredSaReferrals.length}</h4>
                            </div>
                            <div className="p-4 bg-rose-50 rounded-2xl text-rose-600 group-hover:bg-rose-600 group-hover:text-white transition-all duration-500">
                                <TrendingUp size={24} />
                            </div>
                        </div>
                        <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm flex items-center justify-between group hover:border-emerald-100 transition-all duration-500">
                            <div>
                                <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">종결율</p>
                                <h4 className="text-3xl font-black text-slate-900 tracking-tighter">
                                    {filteredReferrals.length > 0 ? Math.round((filteredReferrals.filter(r => r.closureStatus === '종결').length / filteredReferrals.length) * 100) : 0}%
                                </h4>
                            </div>
                            <div className="p-4 bg-emerald-50 rounded-2xl text-emerald-600 group-hover:bg-emerald-600 group-hover:text-white transition-all duration-500">
                                <div className="font-black">OK</div>
                            </div>
                        </div>
                    </div>

                    {branchTeam && (
                        <SegmentSummaryPanel
                            referralSummary={referralSegmentSummary}
                            suicideSummary={suicideSegmentSummary}
                            hasUsersMap={!!users && users.length > 0}
                            branch={branchWordOf(branchTeam)}
                        />
                    )}
                </>
            )}

            <div className="flex flex-wrap items-center gap-2 bg-slate-200/50 backdrop-blur-md p-1.5 rounded-[2rem] border-2 border-white/50 w-fit mb-[34px] animate-load no-print" style={{ animationDelay: '0.3s' }}>
                {[
                    { id: 'all', label: '일반 의뢰', icon: '📊' },
                    { id: 'suicide', label: '자살시도자', icon: '🚨' },
                    { id: 'suicideStats', label: '자살 통계', icon: '📈' },
                    ...(getSubTeamParent() ? [{ id: 'nambu', label: getSubTeamParent(), icon: '📍' }] : []),
                    { id: 'team', label: '팀별 분석', icon: '👥' }
                ].map((tab) => (
                    <button
                        key={tab.id}
                        data-testid={`reports-tab-${tab.id}`}
                        onClick={() => setActiveTab(tab.id as TabType)}
                        className={`flex items-center gap-3 px-8 py-3 rounded-2xl text-sm font-black transition-all duration-300 ${activeTab === tab.id
                            ? 'bg-white text-indigo-700 shadow-xl shadow-indigo-100/50'
                            : 'text-slate-500 hover:text-slate-800'
                            }`}
                    >
                        <span>{tab.icon}</span>
                        {tab.label}
                    </button>
                ))}

                {activeTab === 'team' && (
                    <div className="border-l-2 border-slate-300 ml-2 pl-4 pr-2">
                        <select
                            value={selectedTeam}
                            onChange={(e) => setSelectedTeam(e.target.value)}
                            className="bg-transparent border-none text-sm font-black text-indigo-700 outline-none focus:ring-0 cursor-pointer"
                        >
                            <option value="전체">전체 팀</option>
                            {sortedTeamTabs.map(team => (
                                <option key={team} value={team}>{team}</option>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {/* Content Area */}
            <div className="animate-load" style={{ animationDelay: '0.4s' }}>
                {activeTab === 'suicide' && saYearOptions.length > 0 && (
                    <div className="flex items-center gap-3 mb-4 print:hidden">
                        <label htmlFor="sa-stats-year" className="text-xs font-black text-slate-500">통계 기준 연도</label>
                        <select
                            id="sa-stats-year"
                            value={effectiveSaYear}
                            onChange={(e) => setSelectedSaStatsYear(e.target.value)}
                            className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 outline-none focus:border-indigo-500"
                        >
                            {saYearOptions.map(y => <option key={y} value={y}>{y}년</option>)}
                        </select>
                        {saYearOptions.length > 1 && (
                            <span className="text-[11px] font-bold text-slate-400">월별·분기 통계는 선택한 한 해만 집계합니다.</span>
                        )}
                    </div>
                )}
                {activeTab === 'suicideStats' ? (
                    <SuicideStatsView
                        referrals={collapsedReferrals}
                        suicideAttempterReferrals={suicideAttempterReferrals}
                        users={users}
                        anonymizeDestroyed={getOrgConfig()?.anonymizeDestroyedSuicide === true}
                    />
                ) : activeTab === 'suicide' ? (
                    <SuicideReportDashboard 
                        stats={suicideStats} 
                        filteredSaReferrals={filteredSaReferrals}
                        downloadImage={downloadImage}
                        downloadExcel={downloadExcel}
                        downloadTableAsExcel={downloadTableAsExcel}
                    />
                ) : (
                    <div className="space-y-[34px] pb-20">
                        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-6 gap-[13px] items-stretch">
                            {activeTab === 'nambu' && (
                                <ReportPieChart
                                    title={`${getSubTeamParent()} 세부 분류 현황`}
                                    subtitle="분소 세부팀별 배정 건수 및 비중"
                                    data={subTeamData}
                                    downloadImage={downloadImage}
                                    downloadExcel={downloadExcel}
                                    className="xl:col-span-2"
                                />
                            )}
                            <ReportPieChart
                                title="의뢰 사유/경로 분석"
                                subtitle="유입 경로별 의뢰 건수 및 비중"
                                data={pathData}
                                colorIndexOffset={0}
                                downloadImage={downloadImage}
                                downloadExcel={downloadExcel}
                                className="xl:col-span-2"
                            />
                            <ReportPieChart
                                title="진단명 분포 (전문가용)"
                                subtitle="표준 진단 분류별 분포 현황"
                                data={diagnosisData}
                                downloadImage={downloadImage}
                                downloadExcel={downloadExcel}
                                className="xl:col-span-2"
                            />
                            <ReportPieChart
                                title="팀별 의뢰 점유율"
                                subtitle="담당 팀별 의뢰 배정 현황"
                                data={teamData}
                                colorIndexOffset={4}
                                downloadImage={downloadImage}
                                downloadExcel={downloadExcel}
                                className="xl:col-span-2"
                            />
                            {activeTab === 'nambu' ? (
                                <>
                                    <ReportPieChart
                                        title="위기 등급 현황"
                                        subtitle="위험도(CRI) 등급별 의뢰 분포"
                                        data={criData}
                                        colorIndexOffset={2}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-2"
                                    />
                                    <ReportPieChart
                                        title="성별 분포"
                                        subtitle="성별 의뢰 건수 및 비율"
                                        data={genderData}
                                        colorIndexOffset={8}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-2"
                                    />
                                    <ReportBarChart
                                        title="연령대별 분포"
                                        subtitle="연령 구간별 의뢰 건수 및 비중"
                                        data={ageData}
                                        color={AGE_BAR_CHART_COLOR}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-3"
                                    />
                                    <ReportBarChart
                                        title="조치결과 분석"
                                        subtitle="초기·지속 개입 조치결과 분포"
                                        data={actionResultData}
                                        color="#f59e0b"
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-3"
                                    />
                                </>
                            ) : (
                                <>
                                    <ReportBarChart
                                        title="연령대별 분포"
                                        subtitle="연령 구간별 의뢰 건수 및 비중"
                                        data={ageData}
                                        color={AGE_BAR_CHART_COLOR}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-3"
                                    />
                                    <ReportPieChart
                                        title="성별 분포"
                                        subtitle="성별 의뢰 건수 및 비율"
                                        data={genderData}
                                        colorIndexOffset={8}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-3"
                                    />
                                    <ReportPieChart
                                        title="위기 등급 현황"
                                        subtitle="위험도(CRI) 등급별 의뢰 분포"
                                        data={criData}
                                        colorIndexOffset={2}
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="xl:col-span-3"
                                    />
                                    <ReportBarChart
                                        title="조치결과 분석"
                                        subtitle="초기·지속 개입 조치결과 분포"
                                        data={actionResultData}
                                        color="#f59e0b"
                                        downloadImage={downloadImage}
                                        downloadExcel={downloadExcel}
                                        className="lg:col-span-2 xl:col-span-3"
                                    />
                                </>
                            )}
                        </div>


                        {/* Data Tables (Summary) */}
                        <div className="space-y-[34px]">
                            <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm overflow-hidden">
                                <div className="flex justify-between items-center mb-10">
                                    <h3 className="text-2xl font-black text-slate-900 tracking-tight">담당자별 의뢰 개입현황</h3>
                                    <span className="text-xs font-black text-slate-400 uppercase bg-slate-50 px-3 py-1 rounded-full">Report Ready</span>
                                </div>
                                <div className="overflow-x-auto">
                                    <table className="w-full text-sm text-left">
                                        <thead>
                                            <tr className="border-b-2 border-slate-50 text-[11px] font-black text-slate-400 uppercase tracking-widest bg-slate-50/50">
                                                <th className="px-6 py-5 rounded-tl-2xl">담당 매니저</th>
                                                <th className="px-6 py-5 text-center">총 의뢰</th>
                                                <th className="px-6 py-5 text-center">미종결 건수</th>
                                                <th className="px-6 py-5 text-center rounded-tr-2xl">종결율 (%)</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-50">
                                            {counselorData.map((c, i) => (
                                                <tr key={i} className="hover:bg-slate-50 transition-colors group">
                                                    <td className="px-6 py-6 font-bold text-slate-800">{c.name}</td>
                                                    <td className="px-6 py-6 text-center text-slate-500 font-bold">{c.total}건</td>
                                                    <td className="px-6 py-6 text-center">
                                                        <span className="px-3 py-1 bg-rose-50 text-rose-600 rounded-full font-black text-[10px]">
                                                            {c.ongoing} 건
                                                        </span>
                                                    </td>
                                                    <td className="px-6 py-6 text-center">
                                                        <div className="flex items-center justify-center gap-3">
                                                            <div className="w-20 h-2 bg-slate-100 rounded-full overflow-hidden">
                                                                <div
                                                                    className="h-full bg-indigo-500 rounded-full transition-all duration-1000"
                                                                    style={{ width: `${Math.round(((c.total - c.ongoing) / c.total) * 100 || 0)}%` }}
                                                                />
                                                            </div>
                                                            <span className="font-black text-indigo-700">{Math.round(((c.total - c.ongoing) / c.total) * 100 || 0)}%</span>
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            <div className="bg-white p-[21px] rounded-[24px] border-2 border-slate-50 shadow-sm overflow-hidden">
                                <div className="flex items-center justify-between gap-4 mb-10">
                                    <h3 className="text-2xl font-black text-slate-900 tracking-tight">지역 / 월별 추이 분석</h3>
                                    <div className="flex items-center gap-2">
                                        {regionMonthYears.length > 0 && (
                                            <select
                                                value={effectiveRegionMonthYear}
                                                onChange={(e) => setSelectedRegionMonthYear(e.target.value)}
                                                className="px-3 py-2 text-sm font-bold border border-slate-200 rounded-xl bg-white"
                                                aria-label="지역/월별 표 기준 연도"
                                            >
                                                {regionMonthYears.map(y => <option key={y} value={y}>{y}년</option>)}
                                            </select>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() =>
                                                downloadTableAsExcel(
                                                    'region-month-table',
                                                    buildRegionMonthExcelFileName(effectiveRegionMonthYear, todayKST().slice(0, 4)),
                                                    regionMonthData.data.length > 0 && regionMonthData.totalRow.total > 0,
                                                )
                                            }
                                            aria-label="지역 / 월별 추이 분석 엑셀 다운로드"
                                            title="엑셀 다운로드"
                                            className="text-xs text-slate-400 hover:text-slate-600"
                                        >
                                            📥
                                        </button>
                                    </div>
                                </div>
                                <div className="overflow-x-auto">
                                    <table id="region-month-table" className="w-full text-[11px] border-collapse">
                                        <thead>
                                            <tr className="bg-indigo-900 text-white font-black tracking-tighter">
                                                <th className="px-4 py-5 text-left first:rounded-tl-2xl">지역 구분</th>
                                                {regionMonthData.months.map(m => <th key={m} className="px-2 py-5 text-center font-bold">{m}월</th>)}
                                                <th className="px-4 py-5 text-center last:rounded-tr-2xl bg-indigo-950">총계</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {regionMonthData.data.map((row) => (
                                                <tr key={row.region} className="hover:bg-indigo-50/30 transition-colors">
                                                    <td className="px-4 py-5 font-black text-slate-700">{row.region}</td>
                                                    {regionMonthData.months.map(m => (
                                                        <td key={m} className={`px-2 py-5 text-center ${row[m] > 5 ? 'font-black text-indigo-600' : 'text-slate-400'}`}>
                                                            {row[m] || 0}
                                                        </td>
                                                    ))}
                                                    <td className="px-4 py-5 text-center bg-slate-50 font-black text-slate-900">{row.total}</td>
                                                </tr>
                                            ))}
                                            <tr className="bg-slate-900 text-white font-black">
                                                <td className="px-4 py-5 rounded-bl-2xl">Total</td>
                                                {regionMonthData.months.map(m => (
                                                    <td key={m} className="px-2 py-5 text-center font-bold">
                                                        {regionMonthData.totalRow[m]}
                                                    </td>
                                                ))}
                                                <td className="px-4 py-5 text-center bg-indigo-600 rounded-br-2xl">{regionMonthData.totalRow.total}</td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>

                        <div className="bg-white p-[21px] rounded-[24px] shadow-sm border border-slate-200">
                            <div className="flex justify-between items-center mb-4">
                                <h3 className="text-lg font-bold text-slate-700">지역 / 연령별 현황</h3>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            downloadTableAsExcel(
                                                'region-age-table',
                                                buildRegionAgeExcelFileName({
                                                    startDate,
                                                    endDate,
                                                    referrals: filteredReferrals,
                                                    fallbackYear: todayKST().slice(0, 4),
                                                }),
                                                regionAgeData.data.length > 0 && regionAgeData.totalRow.total > 0,
                                            )
                                        }
                                        aria-label="지역 / 연령별 현황 엑셀 다운로드"
                                        title="엑셀 다운로드"
                                        className="text-xs text-slate-400 hover:text-slate-600"
                                    >
                                        📥
                                    </button>
                                </div>
                            </div>
                            <div className="overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0">
                                <div className="md:hidden text-right text-xs text-slate-400 mb-1 flex items-center justify-end gap-1">
                                    <span>👉 옆으로 스크롤하여 확인</span>
                                </div>
                                <table id="region-age-table" className="w-full text-xs text-center text-slate-500 border-collapse">
                                    <thead className="text-xs text-slate-700 uppercase bg-slate-100">
                                        <tr>
                                            <th className="px-3 py-2 border border-slate-200 text-center">지역 / 구분</th>
                                            {regionAgeData.ageGroups.map(age => (
                                                <th key={age} className="px-3 py-2 border border-slate-200 text-center">{age}</th>
                                            ))}
                                            <th className="px-3 py-2 border border-slate-200 bg-slate-200 text-center">지역별 총합</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {regionAgeData.data.map((row) => (
                                            <tr key={row.region} className="bg-white hover:bg-slate-50">
                                                <td className="px-3 py-2 border border-slate-200 font-medium text-slate-900 text-center">{row.region}</td>
                                                {regionAgeData.ageGroups.map(age => (
                                                    <td key={age} className={`px-3 py-2 border border-slate-200 text-center ${row[age] > 0 ? 'bg-indigo-50 text-indigo-600 font-bold' : ''}`}>
                                                        {row[age]}
                                                    </td>
                                                ))}
                                                <td className="px-3 py-2 border border-slate-200 font-bold bg-slate-50 text-center">{row.total}</td>
                                            </tr>
                                        ))}
                                        <tr className="bg-slate-100 font-bold">
                                            <td className="px-3 py-2 border border-slate-200 text-center">연령별 총합</td>
                                            {regionAgeData.ageGroups.map(age => (
                                                <th key={age} className="px-3 py-2 border border-slate-200 text-center font-bold">{regionAgeData.totalRow[age]}</th>
                                            ))}
                                            <td className="px-3 py-2 border border-slate-200 bg-slate-200 text-center">{regionAgeData.totalRow.total}</td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
