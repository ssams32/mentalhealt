import React, { useState, useEffect } from 'react';
import { apiClient } from '../../services/apiClient';
import {
    getOrgConfig,
    refreshOrgConfig,
    OrgTeam,
    BudgetDocType,
    SuicideAccessScope,
    normalizeBudgetDocType,
    normalizeSuicideAccessScope,
    normalizeAnonymizeDestroyedSuicide,
    normalizeCaseMeetingAutoDetail,
    normalizeCaseMeetingDetailTeams,
} from '../../services/orgConfig';
import { REPORT_GROUPS, BY_AGE, ReportGroup } from '../../utils/caseMeetingReport';

interface OrgSettingsPanelProps {
    showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const inputCls = "w-full px-4 py-3 bg-slate-50 rounded-xl font-bold text-slate-800 focus:ring-2 focus:ring-blue-500/20 outline-none text-sm";
const labelCls = "block text-xs font-bold text-slate-400 mb-1 ml-1";

type NamedRow = { name: string; was?: string };
type TeamRow = OrgTeam & NamedRow;
type SubTeamRow = NamedRow & { report: ReportGroup };
const teamRowsOf = (teams: OrgTeam[]): TeamRow[] => teams.map(t => ({ ...t, was: t.name }));
const subTeamRowsOf = (subTeams: string[], reports: Record<string, ReportGroup> = {}): SubTeamRow[] =>
    subTeams.map(name => ({ name, was: name, report: reports[name] ?? '' }));

const REPORT_GROUP_LABELS: Record<ReportGroup, string> = {
    회복: '회복',
    청년: '청년',
    '아동/청소년': '아동/청소년',
    자살: '자살',
    [BY_AGE]: '나이로 나눔',
    '': '보고서에 안 넣음',
};

const ReportGroupSelect: React.FC<{ label: string; value: ReportGroup; disabled?: boolean; onChange: (group: ReportGroup) => void }> = ({ label, value, disabled, onChange }) => (
    <select className={inputCls + " max-w-[200px]"} aria-label={label} title="사례회의 보고서 구분" value={value} disabled={disabled}
        onChange={e => onChange(e.target.value as ReportGroup)}>
        {REPORT_GROUPS.map(group => <option key={group} value={group}>{REPORT_GROUP_LABELS[group]}</option>)}
    </select>
);
const renamedOf = (rows: NamedRow[]) => rows.filter(row => row.was && row.name.trim() && row.name.trim() !== row.was).map(row => `${row.was} → ${row.name.trim()}`);

/**
 * 기관 설정 패널 (관리자 전용)
 * - 저장 후 새로고침 시 전체 화면에 반영 (orgConfig 캐시)
 * - teams가 비게 되는 저장은 서버에서 거부됨
 */
const RECEIVE_SETTING_LABELS = {
    trackAUrlConfigured: '설문 서버 주소(TRACK_A_BASE_URL)',
    serviceAuthConfigured: '서버 간 비밀번호(TRACK_B_SERVICE_SECRET)',
    privateKeyReadableAndParseable: '개인키 파일(SURVEY_PRIVATE_KEY_PATH)',
    workerIdConfigured: '수신기 이름(TRACK_B_WORKER_ID)',
} as const;

const SYNC_RESULT_LABELS: Record<string, string> = {
    SUCCESS: '성공',
    PARTIAL_SUCCESS: '일부 실패',
    FAILED: '실패',
    ERROR: '오류',
};

type StatusTone = 'ok' | 'warn' | 'off';
const TONE_CLS: Record<StatusTone, string> = {
    ok: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    warn: 'bg-amber-50 text-amber-700 border-amber-200',
    off: 'bg-slate-50 text-slate-500 border-slate-200',
};

const StatusRow: React.FC<{ title: string; tone: StatusTone; badge: string; children?: React.ReactNode }> = ({ title, tone, badge, children }) => (
    <div className="flex flex-col md:flex-row md:items-start gap-2 py-3 border-b border-slate-100 last:border-0">
        <div className="md:w-40 shrink-0 text-sm font-bold text-slate-600">{title}</div>
        <span className={`self-start shrink-0 px-2.5 py-0.5 rounded-full border text-xs font-bold ${TONE_CLS[tone]}`}>{badge}</span>
        <div className="text-xs text-slate-500 leading-relaxed">{children}</div>
    </div>
);

const SurveyConnectionStatus: React.FC<{ savedUrl: string }> = ({ savedUrl }) => {
    const [readiness, setReadiness] = useState<Awaited<ReturnType<typeof apiClient.getSurveyReadiness>> | null>(null);
    const [sync, setSync] = useState<Awaited<ReturnType<typeof apiClient.getSurveySyncStatus>> | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);

    useEffect(() => {
        Promise.all([apiClient.getSurveyReadiness(), apiClient.getSurveySyncStatus()])
            .then(([r, s]) => { setReadiness(r); setSync(s); })
            .catch(() => setLoadFailed(true));
    }, []);

    const missing = readiness
        ? (Object.keys(RECEIVE_SETTING_LABELS) as (keyof typeof RECEIVE_SETTING_LABELS)[]).filter(k => !readiness.readiness[k])
        : [];
    const isTestMode = readiness?.mode === 'mock';

    return (
        <div className="rounded-2xl border border-slate-200 p-5 bg-slate-50/40" data-testid="survey-connection-status">
            <h4 className="text-sm font-black text-slate-800 mb-1">온라인 설문 연결 상태</h4>
            <p className="text-xs text-slate-400 mb-3">설문 응답이 이 의뢰대장으로 들어오려면 아래 세 가지가 모두 준비되어야 합니다.</p>

            <StatusRow title="① 설문 배포 주소" tone={savedUrl ? 'ok' : 'warn'} badge={savedUrl ? '입력됨' : '미입력'}>
                {savedUrl ? (
                    <a href={savedUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline break-all">{savedUrl} (새 창에서 열기)</a>
                ) : '위 칸에 우리 센터 설문 주소를 입력하고 저장해야 캠페인 링크·QR이 만들어집니다.'}
            </StatusRow>

            {loadFailed || !readiness || !sync ? (
                <StatusRow title="② 응답 수신 설정" tone="off" badge={loadFailed ? '확인 불가' : '확인 중'}>
                    {loadFailed ? '서버 상태를 불러오지 못했습니다.' : '불러오는 중입니다.'}
                </StatusRow>
            ) : (
                <>
                    <StatusRow
                        title="② 응답 수신 설정"
                        tone={isTestMode || missing.length ? 'warn' : 'ok'}
                        badge={isTestMode ? '테스트 모드' : missing.length ? '설정 필요' : '설정됨'}
                    >
                        {isTestMode
                            ? 'NAS 서버가 테스트 모드(SURVEY_TRACK_A_MODE=mock)로 실행 중이라 실제 설문 응답을 받지 않습니다.'
                            : missing.length
                                ? `NAS 서버 설정에 빠진 항목: ${missing.map(k => RECEIVE_SETTING_LABELS[k]).join(', ')}`
                                : 'NAS 서버에 설문 서버 주소·비밀번호·개인키가 설정되어 있습니다.'}
                        {' '}이 항목은 화면이 아니라 NAS의 docker-compose 설정에서 바꿉니다.
                    </StatusRow>
                    <StatusRow
                        title="③ 자동 가져오기"
                        tone={!sync.autoSyncEnabled ? 'off' : sync.lastResult === 'SUCCESS' ? 'ok' : sync.lastResult ? 'warn' : 'off'}
                        badge={!sync.autoSyncEnabled ? '꺼짐' : sync.lastResult ? SYNC_RESULT_LABELS[sync.lastResult] || sync.lastResult : '기록 없음'}
                    >
                        {!sync.autoSyncEnabled
                            ? '자동 가져오기가 꺼져 있습니다(SURVEY_AUTO_IMPORT_ENABLED). 온라인 설문관리에서 수동으로 가져올 수 있습니다.'
                            : sync.lastSyncAt
                                ? `마지막 확인 ${new Date(sync.lastSyncAt).toLocaleString('ko-KR')} · 가져온 응답 ${sync.lastImportedCount}건${sync.lastFailedCount ? ` · 실패 ${sync.lastFailedCount}건` : ''} · ${sync.intervalMinutes}분마다 확인`
                                : `${sync.intervalMinutes}분마다 확인합니다. 아직 확인한 기록이 없습니다.`}
                    </StatusRow>
                </>
            )}
        </div>
    );
};

const OrgSettingsPanel: React.FC<OrgSettingsPanelProps> = ({ showToast }) => {
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [orgName, setOrgName] = useState('');
    const [orgShortName, setOrgShortName] = useState('');
    const [region, setRegion] = useState('');
    const [teams, setTeams] = useState<TeamRow[]>([]);
    const [subTeamParent, setSubTeamParent] = useState('');
    const [subTeams, setSubTeams] = useState<SubTeamRow[]>([]);
    const [regionsText, setRegionsText] = useState('');
    const [pathsText, setPathsText] = useState('');
    const [surveyPublicUrl, setSurveyPublicUrl] = useState('');
    const [savedSurveyUrl, setSavedSurveyUrl] = useState('');
    const [ocroFeedbackUrl, setOcroFeedbackUrl] = useState('');
    const [budgetDocType, setBudgetDocType] = useState<BudgetDocType>('proposal');
    const [suicideAccessScope, setSuicideAccessScope] = useState<SuicideAccessScope>('suicide_team');
    const [anonymizeDestroyedSuicide, setAnonymizeDestroyedSuicide] = useState<boolean>(false);
    const [caseMeetingAutoDetail, setCaseMeetingAutoDetail] = useState<boolean>(true);
    const [caseMeetingDetailTeams, setCaseMeetingDetailTeams] = useState<string[]>([]);

    useEffect(() => {
        apiClient.getSettings().then((s: any) => {
            setOrgName(s.orgName || '');
            setOrgShortName(s.orgShortName || '');
            setRegion(s.region || '');
            setTeams(teamRowsOf(s.teams || []));
            setSubTeamParent(s.subTeamParent || '');
            setSubTeams(subTeamRowsOf(s.subTeams || [], s.subTeamReports));
            setRegionsText((s.regions || []).join('\n'));
            setPathsText((s.referralPaths || []).join('\n'));
            setSurveyPublicUrl(s.surveyPublicUrl || '');
            setSavedSurveyUrl(s.surveyPublicUrl || '');
            setOcroFeedbackUrl(s.ocroFeedbackUrl || '');
            setBudgetDocType(normalizeBudgetDocType(s.budgetDocType));
            setSuicideAccessScope(normalizeSuicideAccessScope(s.suicideAccessScope));
            setAnonymizeDestroyedSuicide(normalizeAnonymizeDestroyedSuicide(s.anonymizeDestroyedSuicide));
            setCaseMeetingAutoDetail(normalizeCaseMeetingAutoDetail(s.caseMeetingAutoDetail));
            setCaseMeetingDetailTeams(normalizeCaseMeetingDetailTeams(s.caseMeetingDetailTeams));
        }).catch(() => {
            const c = getOrgConfig();
            setOrgName(c.orgName); setOrgShortName(c.orgShortName); setRegion(c.region);
            setTeams(teamRowsOf(c.teams)); setSubTeamParent(c.subTeamParent);
            setSubTeams(subTeamRowsOf(c.subTeams, c.subTeamReports));
            setRegionsText(c.regions.join('\n')); setPathsText(c.referralPaths.join('\n'));
            setSurveyPublicUrl(c.surveyPublicUrl);
            setSavedSurveyUrl(c.surveyPublicUrl);
            setOcroFeedbackUrl(c.ocroFeedbackUrl);
            setBudgetDocType(normalizeBudgetDocType(c.budgetDocType));
            setSuicideAccessScope(normalizeSuicideAccessScope(c.suicideAccessScope));
            setAnonymizeDestroyedSuicide(normalizeAnonymizeDestroyedSuicide(c.anonymizeDestroyedSuicide));
            setCaseMeetingAutoDetail(normalizeCaseMeetingAutoDetail(c.caseMeetingAutoDetail));
            setCaseMeetingDetailTeams(normalizeCaseMeetingDetailTeams(c.caseMeetingDetailTeams));
        }).finally(() => setLoading(false));
    }, []);

    const updateTeam = (i: number, key: keyof OrgTeam, val: string) => {
        if (key === 'name') {
            const prevTrimmed = teams[i].name.trim();
            const nextTrimmed = val.trim();
            if (subTeamParent && subTeamParent === prevTrimmed) setSubTeamParent(nextTrimmed);
            if (prevTrimmed && prevTrimmed !== nextTrimmed) {
                setCaseMeetingDetailTeams(prev => prev.map(t => (t === prevTrimmed ? nextTrimmed : t)).filter(Boolean));
            }
        }
        setTeams(prev => prev.map((t, idx) => idx === i ? { ...t, [key]: val } : t));
    };
    const removeTeam = (i: number) => {
        const team = teams[i];
        if (team.was && !window.confirm(`"${team.was}" 팀을 목록에서 뺍니다. 이 팀의 기존 기록은 지워지지 않고 팀 이름도 그대로 남습니다. 계속할까요?`)) return;
        const removedName = team.name.trim();
        if (subTeamParent === removedName) setSubTeamParent('');
        if (removedName) setCaseMeetingDetailTeams(prev => prev.filter(t => t !== removedName));
        setTeams(prev => prev.filter((_, idx) => idx !== i));
    };

    const toggleDetailTeam = (teamName: string) => {
        setCaseMeetingDetailTeams(prev => (
            prev.includes(teamName) ? prev.filter(t => t !== teamName) : [...prev, teamName]
        ));
    };

    const handleSave = async () => {
        if (teams.length === 0 || teams.some(t => !t.name.trim() || !t.code.trim())) {
            showToast?.('팀 이름과 코드를 모두 입력해 주세요.', 'error');
            return;
        }
        const renamed = [...renamedOf(teams), ...(subTeamParent ? renamedOf(subTeams) : [])];
        if (renamed.length && !window.confirm(`이름을 바꾼 팀·세부팀의 기존 기록(의뢰·직원·자산 등)도 새 이름으로 함께 바꿉니다.\n\n${renamed.join('\n')}\n\n계속할까요?`)) return;
        const validTeamNames = new Set(teams.map(t => t.name.trim()).filter(Boolean));
        const cleanedDetailTeams = caseMeetingDetailTeams.filter(t => validTeamNames.has(t));
        setSaving(true);
        try {
            const saved: any = await apiClient.updateSettings({
                orgName: orgName.trim(),
                orgShortName: orgShortName.trim() || orgName.trim(),
                region: region.trim(),
                teams: teams.map(t => ({ name: t.name.trim(), code: t.code.trim().toUpperCase(), report: t.report ?? '', was: t.was })),
                subTeamParent,
                subTeams: subTeamParent ? subTeams.filter(row => row.name.trim()).map(row => ({ name: row.name.trim(), was: row.was })) : [],
                subTeamReports: Object.fromEntries(subTeams.filter(row => row.name.trim()).map(row => [row.name.trim(), row.report])),
                caseMeetingAutoDetail,
                caseMeetingDetailTeams: cleanedDetailTeams,
                regions: regionsText.split('\n').map(s => s.trim()).filter(Boolean),
                referralPaths: pathsText.split('\n').map(s => s.trim()).filter(Boolean),
                surveyPublicUrl: surveyPublicUrl.trim(),
                ocroFeedbackUrl: ocroFeedbackUrl.trim(),
                budgetDocType,
                suicideAccessScope,
                anonymizeDestroyedSuicide,
            });
            setSavedSurveyUrl(surveyPublicUrl.trim());
            setOcroFeedbackUrl(saved.settings?.ocroFeedbackUrl ?? ocroFeedbackUrl.trim());
            setBudgetDocType(normalizeBudgetDocType(saved.settings?.budgetDocType ?? budgetDocType));
            setSuicideAccessScope(normalizeSuicideAccessScope(saved.settings?.suicideAccessScope ?? suicideAccessScope));
            setAnonymizeDestroyedSuicide(normalizeAnonymizeDestroyedSuicide(saved.settings?.anonymizeDestroyedSuicide ?? anonymizeDestroyedSuicide));
            setCaseMeetingAutoDetail(normalizeCaseMeetingAutoDetail(saved.settings?.caseMeetingAutoDetail ?? caseMeetingAutoDetail));
            setCaseMeetingDetailTeams(normalizeCaseMeetingDetailTeams(saved.settings?.caseMeetingDetailTeams ?? cleanedDetailTeams));
            setTeams(teamRowsOf(saved.settings.teams));
            setSubTeams(subTeamRowsOf(saved.settings.subTeams, saved.settings.subTeamReports));
            await refreshOrgConfig();
            const moved = Object.values(saved.renamed || {}).reduce((sum: number, count) => sum + Number(count), 0);
            showToast?.(moved ? `저장했습니다. 기존 기록 ${moved}건의 팀 이름도 새 이름으로 바꿨습니다. 새로고침 후 전체 화면에 반영됩니다.` : '저장되었습니다. 새로고침 후 전체 화면에 반영됩니다.', 'success');
        } catch (e: any) {
            showToast?.(e.message || '저장 중 오류가 발생했습니다.', 'error');
        } finally {
            setSaving(false);
        }
    };

    if (loading) return <div className="p-10 text-center text-slate-400 font-bold">설정 불러오는 중...</div>;

    return (
        <div className="bg-white rounded-[2rem] border border-slate-100 shadow-sm p-6 md:p-8 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div><label className={labelCls}>기관명</label>
                    <input className={inputCls} value={orgName} onChange={e => setOrgName(e.target.value)} /></div>
                <div><label className={labelCls}>약칭</label>
                    <input className={inputCls} value={orgShortName} onChange={e => setOrgShortName(e.target.value)} /></div>
                <div><label className={labelCls}>지역</label>
                    <input className={inputCls} value={region} onChange={e => setRegion(e.target.value)} /></div>
            </div>

            <div>
                <label className={labelCls}>팀 / 부서 (의뢰번호 코드 포함)</label>
                <p className="text-xs font-bold text-slate-400 mb-2 ml-1">팀 이름을 고치고 저장하면, 그 팀의 기존 의뢰·직원·자산 기록도 새 이름으로 함께 바뀝니다. 오른쪽 칸은 사례회의 보고서에서 그 팀 의뢰를 어느 구분(회복·청년·아동/청소년·자살)으로 셀지 정합니다. "나이로 나눔"은 18세 이하를 아동/청소년, 그 외를 청년으로 셉니다.</p>
                <div className="space-y-2">
                    {teams.map((t, i) => (
                        <div key={i} className="flex gap-2">
                            <input className={inputCls} value={t.name} onChange={e => updateTeam(i, 'name', e.target.value)} placeholder="팀 이름" />
                            <input className={inputCls + " max-w-[110px] uppercase"} value={t.code} onChange={e => updateTeam(i, 'code', e.target.value)} placeholder="코드" maxLength={4} />
                            {subTeamParent && subTeamParent === t.name.trim()
                                ? <div className={inputCls + " max-w-[200px] text-slate-400"}>세부팀별로 셈</div>
                                : <ReportGroupSelect label={`${t.name || '새'} 팀 보고서 구분`} value={t.report ?? ''} onChange={group => updateTeam(i, 'report', group)} />}
                            <button onClick={() => removeTeam(i)} disabled={teams.length <= 1} aria-label={`${t.name || '이'} 팀 빼기`}
                                className="shrink-0 w-11 rounded-xl bg-red-50 text-red-400 hover:bg-red-100 font-bold disabled:opacity-30">×</button>
                        </div>
                    ))}
                </div>
                <button onClick={() => setTeams(prev => [...prev, { name: '', code: '' }])}
                    className="mt-2 w-full py-3 border-2 border-dashed border-slate-200 rounded-xl text-slate-400 text-sm font-bold hover:border-blue-300 hover:text-blue-500">+ 팀 추가</button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div><label className={labelCls}>세부팀 사용 팀 (선택)</label>
                    <select className={inputCls} value={subTeamParent} onChange={e => setSubTeamParent(e.target.value)}>
                        <option value="">사용 안 함</option>
                        {teams.filter(t => t.name.trim()).map(t => <option key={t.name} value={t.name.trim()}>{t.name.trim()}</option>)}
                    </select></div>
                <div><label className={labelCls}>세부팀 목록</label>
                    <div className="space-y-2">
                        {subTeams.map((row, i) => (
                            <div key={i} className="flex gap-2">
                                <input className={inputCls} aria-label={`세부팀 ${i + 1}`} value={row.name} disabled={!subTeamParent} placeholder="세부팀 이름"
                                    onChange={e => setSubTeams(prev => prev.map((r, idx) => (idx === i ? { ...r, name: e.target.value } : r)))} />
                                <ReportGroupSelect label={`${row.name || '새'} 세부팀 보고서 구분`} value={row.report} disabled={!subTeamParent}
                                    onChange={group => setSubTeams(prev => prev.map((r, idx) => (idx === i ? { ...r, report: group } : r)))} />
                                <button onClick={() => setSubTeams(prev => prev.filter((_, idx) => idx !== i))} disabled={!subTeamParent} aria-label={`${row.name || '이'} 세부팀 빼기`}
                                    className="shrink-0 w-11 rounded-xl bg-red-50 text-red-400 hover:bg-red-100 font-bold disabled:opacity-30">×</button>
                            </div>
                        ))}
                    </div>
                    <button onClick={() => setSubTeams(prev => [...prev, { name: '', report: '' }])} disabled={!subTeamParent}
                        className="mt-2 w-full py-2 border-2 border-dashed border-slate-200 rounded-xl text-slate-400 text-sm font-bold hover:border-blue-300 hover:text-blue-500 disabled:opacity-40">+ 세부팀 추가</button>
                </div>
            </div>

            <div className="rounded-2xl border border-slate-200 p-5 bg-slate-50/40 space-y-3" data-testid="case-meeting-detail-settings">
                <div>
                    <label className={labelCls}>사례회의 보고서 세부 사례 내역 표시 부서</label>
                    <p className="text-xs text-slate-500 ml-1">
                        기본 부서별 실적 표는 팀 구분 한 줄 합계로 표시됩니다. 아래에서 지정한 부서(또는 자동 감지된 다영역 부서)만 영역별·대상별 세부 실적 표를 추가로 표시합니다. 자살 담당 부서를 선택하면 성인·청년·아동/청소년 자살고위험 세부 표가, 통합·분소 부서를 선택하면 회복·청년·아동/청소년·자살 영역별 세부 표가 나옵니다.
                    </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3" role="radiogroup" aria-label="사례회의 다영역 부서 자동 감지">
                    <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition ${caseMeetingAutoDetail ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="caseMeetingAutoDetail"
                            value="auto"
                            checked={caseMeetingAutoDetail}
                            onChange={() => setCaseMeetingAutoDetail(true)}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">다영역 부서 자동 감지 켜기 (기본값)</div>
                            <p className="text-xs text-slate-500 mt-0.5">세부팀 사용 부서나 여러 영역을 함께 담당하는 부서를 자동 감지하고, 아래에서 체크한 부서도 함께 세부 표를 표시합니다.</p>
                        </div>
                    </label>
                    <label className={`flex items-start gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition ${!caseMeetingAutoDetail ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="caseMeetingAutoDetail"
                            value="manual"
                            checked={!caseMeetingAutoDetail}
                            onChange={() => setCaseMeetingAutoDetail(false)}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">자동 감지 끄기 (지정 부서만 표시)</div>
                            <p className="text-xs text-slate-500 mt-0.5">아래에서 체크한 부서만 세부 표를 표시하며, 아무 부서도 체크하지 않으면 팀 합계 표만 표시합니다.</p>
                        </div>
                    </label>
                </div>
                <div>
                    <div className="text-xs font-bold text-slate-500 mb-2 ml-1">세부 내역 표를 표시할 부서 선택</div>
                    <div className="flex flex-wrap gap-2">
                        {teams.filter(t => t.name.trim()).map(t => {
                            const name = t.name.trim();
                            const checked = caseMeetingDetailTeams.includes(name);
                            return (
                                <label
                                    key={name}
                                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-bold cursor-pointer transition ${checked ? 'border-blue-500 bg-blue-50 text-blue-800' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}
                                >
                                    <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleDetailTeam(name)}
                                        aria-label={`${name} 세부 내역 표시`}
                                        className="accent-blue-600"
                                    />
                                    <span>{name}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div><label className={labelCls}>지역 목록 (줄바꿈 구분)</label>
                    <textarea className={inputCls + " h-40 resize-none"} value={regionsText} onChange={e => setRegionsText(e.target.value)} /></div>
                <div><label className={labelCls}>의뢰경로 목록 (줄바꿈 구분)</label>
                    <textarea className={inputCls + " h-40 resize-none"} value={pathsText} onChange={e => setPathsText(e.target.value)} /></div>
            </div>

            <div>
                <label className={labelCls}>자살시도자 담당 범위</label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3" role="radiogroup" aria-label="자살시도자 담당 범위">
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${suicideAccessScope === 'suicide_team' ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="suicideAccessScope"
                            value="suicide_team"
                            checked={suicideAccessScope === 'suicide_team'}
                            onChange={() => setSuicideAccessScope('suicide_team')}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">자살예방팀만 (기본값)</div>
                            <p className="text-xs text-slate-500 mt-0.5">담당자 지정·검토함 접수·메인화면 표시를 자살예방팀원과 팀장·관리자에게만 허용합니다.</p>
                        </div>
                    </label>
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${suicideAccessScope === 'all_staff' ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="suicideAccessScope"
                            value="all_staff"
                            checked={suicideAccessScope === 'all_staff'}
                            onChange={() => setSuicideAccessScope('all_staff')}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">전 직원</div>
                            <p className="text-xs text-slate-500 mt-0.5">다른 부서 직원도 자살시도자 내용을 보고 직접 접수하거나 담당자로 지정할 수 있습니다.</p>
                        </div>
                    </label>
                </div>
            </div>

            <div>
                <label className={labelCls}>파기된 자살시도자 익명 처리</label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3" role="radiogroup" aria-label="파기된 자살시도자 익명 처리">
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${anonymizeDestroyedSuicide ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="anonymizeDestroyedSuicide"
                            value="on"
                            checked={anonymizeDestroyedSuicide}
                            onChange={() => setAnonymizeDestroyedSuicide(true)}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">켜기</div>
                            <p className="text-xs text-slate-500 mt-0.5">처리구분이 '개인정보파기'인 건은 대장·상세 화면·엑셀 내보내기에서 이름·성별·나이·연락처·상담 메모를 숨기고 일련번호(SN)만 표시합니다.</p>
                        </div>
                    </label>
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${!anonymizeDestroyedSuicide ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="anonymizeDestroyedSuicide"
                            value="off"
                            checked={!anonymizeDestroyedSuicide}
                            onChange={() => setAnonymizeDestroyedSuicide(false)}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">끄기 (기본값)</div>
                            <p className="text-xs text-slate-500 mt-0.5">처리구분이 '개인정보파기'여도 기존 입력 정보를 화면에 그대로 표시합니다.</p>
                        </div>
                    </label>
                </div>
            </div>

            <div>
                <label className={labelCls}>예산에 올릴 문서</label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3" role="radiogroup" aria-label="예산에 올릴 문서">
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${budgetDocType === 'proposal' ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="budgetDocType"
                            value="proposal"
                            checked={budgetDocType === 'proposal'}
                            onChange={() => setBudgetDocType('proposal')}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">품의서 기준 (기본값)</div>
                            <p className="text-xs text-slate-500 mt-0.5">품의서 엑셀을 올려 수기 지출 내역과 대조·검수합니다.</p>
                        </div>
                    </label>
                    <label className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition ${budgetDocType === 'resolution' ? 'border-blue-500 bg-blue-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                        <input
                            type="radio"
                            name="budgetDocType"
                            value="resolution"
                            checked={budgetDocType === 'resolution'}
                            onChange={() => setBudgetDocType('resolution')}
                            className="mt-1 accent-blue-600"
                        />
                        <div>
                            <div className="text-sm font-black text-slate-800">결의서 기준</div>
                            <p className="text-xs text-slate-500 mt-0.5">결의서 엑셀만 올려 과목별 지출액·잔액·집행률을 자동으로 계산합니다.</p>
                        </div>
                    </label>
                </div>
            </div>

            <div>
                <label className={labelCls} htmlFor="org-survey-public-url">온라인 설문 배포 주소 (Track A)</label>
                <input
                    id="org-survey-public-url"
                    className={inputCls}
                    value={surveyPublicUrl}
                    onChange={e => setSurveyPublicUrl(e.target.value)}
                    placeholder="예: https://우리센터-설문.vercel.app/survey"
                />
                <p className="text-xs text-slate-400 mt-1 ml-1">우리 센터가 Vercel에 올린 설문 주소입니다. 캠페인 링크·QR이 이 주소로 만들어지며, 비워 두면 링크가 만들어지지 않습니다.</p>
            </div>

            <SurveyConnectionStatus savedUrl={savedSurveyUrl} />

            <div>
                <label className={labelCls} htmlFor="org-ocro-feedback-url">접수상담 정리기 의견 수집 주소 (구글 드라이브 수집 프로그램)</label>
                <input
                    id="org-ocro-feedback-url"
                    className={inputCls}
                    value={ocroFeedbackUrl}
                    onChange={e => setOcroFeedbackUrl(e.target.value)}
                    placeholder="예: https://script.google.com/macros/s/.../exec"
                />
                <p className="text-xs text-slate-400 mt-1 ml-1">접수상담 정리기 화면에서 직원이 보낸 의견을 전달받을 구글 드라이브 수집 프로그램(Apps Script 웹 앱) 주소입니다. 비워 두면 의견 보내기 버튼이 비활성화됩니다.</p>
            </div>

            <div className="flex justify-end">
                <button onClick={handleSave} disabled={saving} className="px-8 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition shadow-lg shadow-blue-600/20 disabled:opacity-50">
                    {saving ? '저장 중...' : '기관 설정 저장'}
                </button>
            </div>
            <p className="text-[11px] text-slate-400 font-bold">※ 저장 후 브라우저를 새로고침하면 전체 화면에 반영됩니다. 팀·세부팀 이름을 바꾸면 기존 기록의 팀 이름도 함께 바뀝니다.</p>
        </div>
    );
};

export default OrgSettingsPanel;
