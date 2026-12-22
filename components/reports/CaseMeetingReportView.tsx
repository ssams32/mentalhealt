import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, Save, X } from 'lucide-react';
import { CaseMeetingOverview, CaseMeetingReportInput, CaseMeetingSource, Referral, RegistrationEntry, SuicideAttempterReferral } from '../../types';
import { apiClient } from '../../services/apiClient';
import { getOrgConfig, getOrgName } from '../../services/orgConfig';
import { todayKST } from '../../utils/date';
import { collapseSuspectedDuplicates, deduplicateReferrals } from '../../utils/clientIdentity';
import {
    CounselorPerformanceWithHints, EmergencyCandidate, ReportGroup, ReportGrouping, StaffTeamMember,
    buildCaseManagementAuto, buildCaseMeetingReport, buildTeamCaseManagementSummary,
    emptyCaseManagementNumbers, emptyTreatmentSupport, mergeDepartmentAreaSummaries,
    resolveTreatmentSupport, selectedEmergencyKeys,
} from '../../utils/caseMeetingReport';
import { buildMonthlyReferralCharts, monthDateRange } from '../../utils/performanceReport';
import CaseMeetingDocument, { Photo } from './CaseMeetingDocument';

const PHOTO_SLOTS = 4;

interface AnalysisData {
    registrations: RegistrationEntry[];
    source: CaseMeetingSource | null;
    counselorPerformance: CounselorPerformanceWithHints[];
}

interface LiveOrgSettingsSlice {
    teams: { name: string; report?: ReportGroup }[];
    subTeamParent?: string;
    subTeams?: string[];
    subTeamReports?: Record<string, ReportGroup>;
    caseMeetingAutoDetail?: boolean;
    caseMeetingDetailTeams?: string[];
}

const emptyInput = (overview?: CaseMeetingOverview | null): CaseMeetingReportInput => ({
    overview: overview ?? { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
    caseManagement: { adult: emptyCaseManagementNumbers(), youth: emptyCaseManagementNumbers(), suicide: emptyCaseManagementNumbers() },
    treatmentSupport: emptyTreatmentSupport(),
    emergencyRefNos: [],
    emergencyExcluded: [],
    emergencyNotes: {},
});

const previousMonth = () => {
    const [year, month] = todayKST().split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 2, 1));
    return date.toISOString().slice(0, 7);
};

interface CaseMeetingReportViewProps {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    users?: StaffTeamMember[];
    onClose: () => void;
}

interface LoadedReportState {
    month: string;
    report: CaseMeetingReportInput | null;
    carryOver: CaseMeetingOverview | null;
}

const toStaffTeamMembers = (list: any[]): StaffTeamMember[] =>
    list
        .filter((u: any) => u && typeof u.name === 'string' && u.name.trim())
        .map((u: any) => ({ name: String(u.name).trim(), team: String(u.team ?? '').trim(), status: u.status }));

const CaseMeetingReportView: React.FC<CaseMeetingReportViewProps> = ({
    referrals,
    suicideAttempters,
    users: initialUsers,
    onClose,
}) => {
    const [month, setMonth] = useState(previousMonth);
    const [analysis, setAnalysis] = useState<AnalysisData | null>(null);
    const [analysisSettled, setAnalysisSettled] = useState(false);
    const [analysisLoadError, setAnalysisLoadError] = useState<string | null>(null);
    const [reloadTick, setReloadTick] = useState(0);
    const [staffUsers, setStaffUsers] = useState<StaffTeamMember[]>(() =>
        Array.isArray(initialUsers) && initialUsers.length > 0 ? toStaffTeamMembers(initialUsers) : []
    );
    const [extraStaff, setExtraStaff] = useState<StaffTeamMember[]>([]);
    const [staffLoadFailed, setStaffLoadFailed] = useState(false);
    const [liveOrgSettings, setLiveOrgSettings] = useState<LiveOrgSettingsSlice | null>(null);
    const [reportState, setReportState] = useState<LoadedReportState | null>(null);
    const [input, setInput] = useState<CaseMeetingReportInput | null>(null);
    const [savedJson, setSavedJson] = useState('');
    const initializedKeyRef = useRef('');
    const [photos, setPhotos] = useState<Photo[]>(() => Array.from({ length: PHOTO_SLOTS }, () => ({ url: '', caption: '' })));
    const [message, setMessage] = useState('');
    const [saving, setSaving] = useState(false);
    const orgConfig = getOrgConfig();
    const centerName = getOrgName();

    useEffect(() => {
        if (Array.isArray(initialUsers) && initialUsers.length > 0) {
            setStaffUsers(toStaffTeamMembers(initialUsers));
        }
    }, [initialUsers]);

    useEffect(() => {
        let active = true;
        const hasInitialUsers = Array.isArray(initialUsers) && initialUsers.length > 0;
        setAnalysisSettled(false);
        setAnalysisLoadError(null);
        setStaffLoadFailed(false);

        const analysisPromise: Promise<{ res: any; error: string | null }> = apiClient.getAnalysisCurrent({ view: 'case-meeting' })
            .then(res => ({ res, error: null }))
            .catch((err: any) => ({ res: null, error: err?.message || '사례분석 데이터를 불러오지 못했습니다.' }));
        const usersPromise = hasInitialUsers
            ? Promise.resolve(initialUsers)
            : apiClient.getUsers().catch(() => null);
        const settingsPromise = apiClient.getSettings().catch(() => null);

        Promise.all([analysisPromise, usersPromise, settingsPromise]).then(([analysisOutcome, usersRes, settingsRes]) => {
            if (!active) return;
            if (usersRes === null || settingsRes === null) setStaffLoadFailed(true);
            if (usersRes !== null) {
                const resolvedUsers = Array.isArray(usersRes) ? usersRes : ((usersRes as any)?.users || []);
                setStaffUsers(toStaffTeamMembers(resolvedUsers));
            }
            if (settingsRes && typeof settingsRes === 'object') {
                const extra = Array.isArray(settingsRes.caseAnalysisExtraStaff) ? settingsRes.caseAnalysisExtraStaff : [];
                setExtraStaff(extra
                    .filter((s: any) => s && typeof s.name === 'string' && s.name.trim())
                    .map((s: any) => ({ name: String(s.name).trim(), team: String(s.team ?? '').trim() })));
                if (Array.isArray(settingsRes.teams) && settingsRes.teams.length > 0) {
                    const parsedTeams = settingsRes.teams
                        .map((t: any) => ({
                            name: String(t?.name ?? '').trim(),
                            report: (typeof t?.report === 'string' ? t.report : '') as ReportGroup,
                        }))
                        .filter((t: { name: string }) => Boolean(t.name));
                    if (parsedTeams.length > 0) {
                        setLiveOrgSettings({
                            teams: parsedTeams,
                            ...(typeof settingsRes.subTeamParent === 'string'
                                ? { subTeamParent: settingsRes.subTeamParent.trim() }
                                : {}),
                            ...(Array.isArray(settingsRes.subTeams)
                                ? { subTeams: settingsRes.subTeams.map((st: any) => String(typeof st === 'string' ? st : st?.name ?? '').trim()).filter(Boolean) }
                                : {}),
                            ...(settingsRes.subTeamReports && typeof settingsRes.subTeamReports === 'object'
                                ? { subTeamReports: settingsRes.subTeamReports as Record<string, ReportGroup> }
                                : {}),
                            ...(typeof settingsRes.caseMeetingAutoDetail === 'boolean'
                                ? { caseMeetingAutoDetail: settingsRes.caseMeetingAutoDetail }
                                : {}),
                            ...(Array.isArray(settingsRes.caseMeetingDetailTeams)
                                ? {
                                    caseMeetingDetailTeams: settingsRes.caseMeetingDetailTeams
                                        .filter((item: any) => typeof item === 'string')
                                        .map((item: string) => item.trim())
                                        .filter(Boolean),
                                }
                                : {}),
                        });
                    }
                }
            }
            if (analysisOutcome.error === null) {
                setAnalysis({
                    registrations: analysisOutcome.res?.data?.registrations || [],
                    source: analysisOutcome.res?.data?.caseMeeting || null,
                    counselorPerformance: analysisOutcome.res?.data?.counselorPerformance || [],
                });
                setAnalysisLoadError(null);
            } else {
                setAnalysis(null);
                setAnalysisLoadError(analysisOutcome.error);
            }
            setAnalysisSettled(true);
        });
        return () => { active = false; };
    }, [reloadTick]);

    useEffect(() => {
        let current = true;
        initializedKeyRef.current = '';
        setReportState(null);
        setInput(null);
        setMessage('');
        apiClient.getCaseMeetingReport(month)
            .then(({ report, carryOver }) => {
                if (!current) return;
                setReportState({ month, report: report ?? null, carryOver: carryOver ?? null });
            })
            .catch((err: any) => current && setMessage(err?.message || '보고서를 불러오지 못했습니다.'));
        return () => { current = false; };
    }, [month]);

    useEffect(() => {
        if (!reportState || reportState.month !== month) return;
        if (!reportState.report && !analysisSettled) return;
        const nextKey = `${month}:${reloadTick}`;
        if (initializedKeyRef.current === nextKey) return;
        if (input !== null && JSON.stringify(input) !== savedJson) return;
        initializedKeyRef.current = nextKey;
        const fresh = emptyInput(reportState.carryOver);
        const fromExcel = analysis
            ? buildCaseManagementAuto({ source: analysis.source, registrations: analysis.registrations, month })
            : null;
        const nextInput: CaseMeetingReportInput = reportState.report
            ? {
                ...fresh,
                ...reportState.report,
                treatmentSupport: resolveTreatmentSupport(reportState.report),
            }
            : { ...fresh, caseManagement: fromExcel?.numbers ?? fresh.caseManagement };
        setInput(nextInput);
        setSavedJson(reportState.report ? JSON.stringify(nextInput) : '');
    }, [month, reportState, analysis, analysisSettled, reloadTick, input, savedJson]);

    const collapsedReferrals = useMemo(
        () => collapseSuspectedDuplicates(deduplicateReferrals(referrals)),
        [referrals],
    );

    const effectiveGrouping = useMemo<ReportGrouping>(
        () => ({
            teams: liveOrgSettings?.teams ?? orgConfig.teams,
            subTeamParent: liveOrgSettings?.subTeamParent ?? orgConfig.subTeamParent,
            subTeamReports: liveOrgSettings?.subTeamReports ?? orgConfig.subTeamReports,
        }),
        [liveOrgSettings, orgConfig],
    );

    const staffLookup = useMemo(
        () => ({
            teams: effectiveGrouping.teams.map(t => t.name),
            users: staffUsers,
            extraStaff,
            subTeamParent: effectiveGrouping.subTeamParent,
            subTeams: liveOrgSettings?.subTeams ?? orgConfig.subTeams,
        }),
        [effectiveGrouping, liveOrgSettings, orgConfig, staffUsers, extraStaff],
    );

    const computed = useMemo(
        () => buildCaseMeetingReport({
            referrals: collapsedReferrals,
            suicideAttempters,
            registrations: analysis?.registrations || [],
            excelEmergencies: analysis?.source?.emergencies || [],
            month,
            grouping: effectiveGrouping,
            staffLookup,
        }),
        [collapsedReferrals, suicideAttempters, analysis, month, effectiveGrouping, staffLookup],
    );
    const teamSummary = useMemo(
        () => buildTeamCaseManagementSummary({
            source: analysis?.source,
            registrations: analysis?.registrations || [],
            counselorPerformance: analysis?.counselorPerformance || [],
            month,
            ...staffLookup,
        }),
        [analysis, month, staffLookup],
    );
    const detailSettings = useMemo(
        () => ({
            autoDetectMultiArea: (liveOrgSettings?.caseMeetingAutoDetail ?? orgConfig.caseMeetingAutoDetail) !== false,
            detailTeams: liveOrgSettings?.caseMeetingDetailTeams ?? orgConfig.caseMeetingDetailTeams ?? [],
        }),
        [liveOrgSettings, orgConfig],
    );

    const {
        ledgerSummary: departmentLedgerSummary,
        counselingSummary: departmentCounselingSummary,
        diagnostics: classificationDiagnostics,
    } = useMemo(
        () => mergeDepartmentAreaSummaries(
            staffLookup.teams,
            {
                month,
                grouping: effectiveGrouping,
                registrations: analysis?.registrations || [],
                source: analysis?.source ?? null,
                referrals: collapsedReferrals,
                ...detailSettings,
                ...staffLookup,
            },
            {
                month,
                grouping: effectiveGrouping,
                counselorPerformance: analysis?.counselorPerformance || [],
                source: analysis?.source ?? null,
                registrations: analysis?.registrations || [],
                ...detailSettings,
                ...staffLookup,
            },
        ),
        [analysis, collapsedReferrals, detailSettings, effectiveGrouping, month, staffLookup],
    );
    const monthlyCharts = useMemo(
        () => buildMonthlyReferralCharts({ referrals: collapsedReferrals, month }),
        [collapsedReferrals, month],
    );
    const dirty = input !== null && JSON.stringify(input) !== savedJson;
    const selectedKeys = input ? selectedEmergencyKeys(computed.emergencyCandidates, input) : [];

    const save = async () => {
        if (!input) return;
        setSaving(true);
        try {
            const { report } = await apiClient.saveCaseMeetingReport(month, input);
            setInput(report);
            setSavedJson(JSON.stringify(report));
            setMessage('저장했습니다.');
        } catch (err: any) {
            setMessage(err?.message || '저장하지 못했습니다.');
        } finally {
            setSaving(false);
        }
    };

    const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter(x => x !== key) : [...list, key]);
    const toggleEmergency = (candidate: EmergencyCandidate) => input && setInput(candidate.suggested
        ? { ...input, emergencyExcluded: toggle(input.emergencyExcluded, candidate.key) }
        : { ...input, emergencyRefNos: toggle(input.emergencyRefNos, candidate.key) });
    const setPhoto = (index: number, photo: Photo) => setPhotos(prev => prev.map((p, i) => (i === index ? photo : p)));
    const close = () => { if (!dirty || window.confirm('저장하지 않은 입력이 있습니다. 닫을까요?')) onClose(); };

    const buttonClass = 'px-4 py-2 rounded-xl text-sm font-black flex items-center gap-1 disabled:opacity-40';
    const documentProps = input && {
        centerName,
        computed,
        monthlyCharts,
        teamSummary,
        departmentLedgerSummary,
        departmentCounselingSummary,
        input,
        photos,
        onInput: setInput,
        onPhoto: setPhoto,
    };
    const source = analysis?.source;
    const reportPeriod = monthDateRange(month);
    const missingSources = analysis && [
        analysis.registrations.length === 0 && '등록_리스트',
        source && source.roster.length === 0 && '기준일 회원수_리스트',
        source && source.discharges.length === 0 && '퇴록_리스트',
    ].filter(Boolean);

    return (
        <>
            <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 overflow-y-auto p-4 md:p-8 no-print" role="dialog" aria-label="사례회의 결과보고">
                <div className="bg-white rounded-3xl shadow-2xl max-w-5xl mx-auto p-6">
                    <div className="flex flex-wrap items-center gap-2 mb-3">
                        <h2 className="text-lg font-black text-slate-900 mr-2">사례회의 결과보고</h2>
                        <input type="month" aria-label="보고 월" value={month} onChange={(e) => e.target.value && (!dirty || window.confirm('저장하지 않은 입력이 있습니다. 다른 달로 바꿀까요?')) && setMonth(e.target.value)} className="px-3 py-2 bg-slate-50 rounded-xl text-sm font-bold text-slate-700" />
                        {message && <span className="text-xs font-bold text-slate-500">{message}</span>}
                        <div className="ml-auto flex gap-2">
                            <button onClick={save} disabled={!dirty || saving} className={`${buttonClass} bg-indigo-600 text-white`}><Save size={16} />{saving ? '저장 중...' : '저장'}</button>
                            <button onClick={() => window.print()} disabled={!input} className={`${buttonClass} bg-white border border-slate-200 text-slate-700`}><Printer size={16} />인쇄</button>
                            <button onClick={close} aria-label="닫기" className={`${buttonClass} bg-slate-100 text-slate-500`}><X size={16} /></button>
                        </div>
                    </div>
                    <ul className="text-[11px] font-bold text-slate-500 bg-slate-50 rounded-xl p-3 mb-3 space-y-0.5" aria-label="자료 안내">
                        <li>· 노란 칸은 고칠 수 있습니다. "저장"을 누르면 이 달 보고서로 저장되고, 저장한 뒤에는 저장한 값이 그대로 열립니다.</li>
                        <li>· 1번은 등퇴록대장, 2번은 의뢰대장(의뢰일), 3번은 자살시도자 대장(접수일)에서 자동 집계됩니다. {computed.unclassifiedReferrals > 0 && <span className="text-amber-600">구분을 정할 수 없는 의뢰 {computed.unclassifiedReferrals}건은 2번 표에서 빠졌습니다(보고서 구분이 정해지지 않은 팀이거나 세부팀이 비어 있는 의뢰). 팀별 구분은 관리자 페이지 → 기관 설정에서 정합니다.</span>}</li>
                        {analysisLoadError && (
                            <li className="text-rose-600 flex flex-wrap items-center gap-2">
                                <span>· 사례분석 데이터를 불러오지 못했습니다 ({analysisLoadError}).</span>
                                <button
                                    type="button"
                                    onClick={() => setReloadTick(t => t + 1)}
                                    className="px-2 py-0.5 rounded-lg bg-rose-100 text-rose-700 hover:bg-rose-200 font-black"
                                >
                                    다시 시도
                                </button>
                            </li>
                        )}
                        {source
                            ? <li>· 팀별 사례관리 요약은 당월({reportPeriod.from} ~ {reportPeriod.to}), 부서별 등퇴록(당월·당해연도 누적)·당반기말 현원 및 당해연도 누적 상담 실적(개별상담+자원조정)은 사례분석시스템에 올린 엑셀에서 자동 집계되며, 4번 치료비 지원 항목은 직접 입력합니다.</li>
                            : (!analysisLoadError && analysis && <li className="text-amber-600">· 팀별·부서별 실적을 채울 엑셀 자료가 없습니다. 사례분석시스템에서 엑셀을 다시 분석하면 자동으로 채워집니다.</li>)}
                        {missingSources && missingSources.length > 0 && <li className="text-amber-600">· 등퇴록대장에서 읽지 못한 시트: {missingSources.join(', ')}. 사례분석시스템에서 해당 시트가 포함된 엑셀을 다시 분석하면 반영됩니다.</li>}
                        {staffLoadFailed && <li className="text-amber-600">· 직원 목록이나 기관 설정을 불러오지 못해 팀별 요약이 팀 미지정으로 표시될 수 있습니다. 네트워크를 확인한 뒤 다시 열어 주세요.</li>}
                        <li>· 사진은 저장되지 않고 지금 인쇄할 때만 들어갑니다.</li>
                    </ul>

                    {analysis && (classificationDiagnostics.totals.unassignedRecords > 0 || classificationDiagnostics.totals.unclassifiedRecords > 0) && (
                        <details
                            className="border border-amber-200 bg-amber-50/60 rounded-2xl p-3 mb-3 text-xs no-print"
                            data-testid="case-meeting-classification-diagnostics"
                        >
                            <summary className="cursor-pointer font-black text-amber-900 select-none">
                                팀 미지정 · 세부 미분류 원인 진단 — 팀 미지정 {classificationDiagnostics.totals.unassignedRecords.toLocaleString('ko-KR')}건({classificationDiagnostics.unassignedAssignees.length}종) · 세부 미분류 {classificationDiagnostics.totals.unclassifiedRecords.toLocaleString('ko-KR')}건({classificationDiagnostics.unclassifiedPrograms.length}종) (클릭하여 펼치기 · 인쇄 제외 · 캡처 시 직원 이름 주의)
                            </summary>
                            <div className="mt-3 space-y-3 text-slate-700">
                                {classificationDiagnostics.unassignedAssignees.length > 0 && (
                                    <div>
                                        <div className="font-black text-slate-800 mb-1">
                                            팀 미지정 담당자 값별 건수 (대상자 개인정보 없음 · 사례분석시스템 → 직원 설정 또는 계정 관리에 등록 시 해결)
                                        </div>
                                        <div className="overflow-x-auto bg-white rounded-xl border border-amber-200">
                                            <table className="w-full text-[11px]" aria-label="팀 미지정 담당자 진단">
                                                <thead className="bg-amber-50/80 border-b border-amber-100">
                                                    <tr>
                                                        <th className="px-2.5 py-1.5 text-left font-black">담당자 값</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 등록</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 퇴록</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">당반기말 현원</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 상담</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">합계</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {classificationDiagnostics.unassignedAssignees.map(item => (
                                                        <tr key={item.assignee}>
                                                            <td className="px-2.5 py-1.5 font-bold text-slate-800">{item.assignee}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.registered.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.discharged.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.activeHeadcount.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.counseling.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right font-black text-amber-800">{item.total.toLocaleString('ko-KR')}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                )}
                                {classificationDiagnostics.unclassifiedPrograms.length > 0 && (
                                    <div>
                                        <div className="font-black text-slate-800 mb-1">
                                            세부 표 미분류 사업구분 원문별 건수 (담당자 세부팀 지정 또는 기관 설정 보고서 구분 확인)
                                        </div>
                                        <div className="overflow-x-auto bg-white rounded-xl border border-amber-200">
                                            <table className="w-full text-[11px]" aria-label="세부 미분류 사업구분 진단">
                                                <thead className="bg-amber-50/80 border-b border-amber-100">
                                                    <tr>
                                                        <th className="px-2.5 py-1.5 text-left font-black">부서</th>
                                                        <th className="px-2.5 py-1.5 text-left font-black">사업구분 원문</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 등록</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 퇴록</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">당반기말 현원</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">누적 상담</th>
                                                        <th className="px-2.5 py-1.5 text-right font-black">합계</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {classificationDiagnostics.unclassifiedPrograms.map(item => (
                                                        <tr key={`${item.team}::${item.program}`}>
                                                            <td className="px-2.5 py-1.5 font-bold text-slate-800">{item.team}</td>
                                                            <td className="px-2.5 py-1.5 font-bold text-slate-700">{item.program}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.registered.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.discharged.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.activeHeadcount.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right">{item.counseling.toLocaleString('ko-KR')}</td>
                                                            <td className="px-2.5 py-1.5 text-right font-black text-amber-800">{item.total.toLocaleString('ko-KR')}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </details>
                    )}

                    {input && (
                        <section className="border border-slate-200 rounded-2xl p-3 mb-3" aria-label="응급개입 선택">
                            <h3 className="text-sm font-black text-slate-800">
                                5번 응급개입 현황에 넣을 건 <span className="text-slate-400 font-bold">({selectedKeys.length}건 선택 · 엑셀에 응급으로 표시된 건은 기본으로 들어갑니다)</span>
                            </h3>
                            <ul className="mt-2 max-h-44 overflow-y-auto divide-y divide-slate-50">
                                {computed.emergencyCandidates.map(candidate => (
                                    <li key={candidate.key}>
                                        <label className="flex items-center gap-2 py-1 text-xs font-bold text-slate-700 cursor-pointer">
                                            <input type="checkbox" checked={selectedKeys.includes(candidate.key)} onChange={() => toggleEmergency(candidate)} />
                                            <span className={`w-16 shrink-0 text-center rounded-full px-1.5 py-0.5 text-[10px] font-black ${candidate.suggested ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500'}`}>{candidate.origin}</span>
                                            <span className="w-24 shrink-0">{candidate.date}</span>
                                            <span className="w-16 shrink-0">{candidate.name}</span>
                                            <span className="truncate text-slate-500">{[candidate.agency, candidate.intervention, candidate.assignee].filter(Boolean).join(' · ')}</span>
                                        </label>
                                    </li>
                                ))}
                                {computed.emergencyCandidates.length === 0 && <li className="text-xs font-bold text-slate-300 py-2">이 달에 해당하는 건이 없습니다.</li>}
                            </ul>
                        </section>
                    )}

                    {documentProps
                        ? <div className="border border-slate-200 rounded-2xl p-6"><CaseMeetingDocument {...documentProps} editable /></div>
                        : <p className="text-sm font-bold text-slate-400 p-4">{message || '불러오는 중...'}</p>}
                </div>
            </div>
            {documentProps && createPortal(<div className="print-only case-meeting-report-print"><CaseMeetingDocument {...documentProps} editable={false} /></div>, document.body)}
        </>
    );
};

export default CaseMeetingReportView;
