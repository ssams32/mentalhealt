import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { AnalysisResult, User } from '../../types';
import { analyzeAllFiles } from '../../services/excelAnalysisService';
import { apiClient } from '../../services/apiClient';
import { formatLocalDateKey } from '../../utils/date';
import PageContainer from '../layout/PageContainer';
import FileUploadArea from './FileUploadArea';
import FilterControls from './FilterControls';
import AnalysisDashboard from './AnalysisDashboard';
import StaffSettingsPanel, { StaffEntry } from './StaffSettingsPanel';
import { Loader2, AlertTriangle, FileSpreadsheet, RotateCw } from 'lucide-react';

interface CaseAnalysisSystemProps {
    currentUser?: User;
}

type InitialLoadStatus = 'loading' | 'ready' | 'error';

const CaseAnalysisSystem: React.FC<CaseAnalysisSystemProps> = ({ currentUser }) => {
    const [orgSettings, setOrgSettings] = useState<{ subTeamParent?: string; subTeams?: (string | { name: string })[] } | null>(null);
    const isRestrictedUser = Boolean(currentUser && currentUser.role !== 'admin' && currentUser.role !== 'manager');
    const userAllowedDepts = useMemo(() => {
        if (!isRestrictedUser || !currentUser?.team) return null;
        const allowed: string[] = [currentUser.team];
        if (orgSettings?.subTeamParent === currentUser.team && Array.isArray(orgSettings.subTeams)) {
            orgSettings.subTeams.forEach(st => {
                const name = typeof st === 'string' ? st.trim() : st?.name?.trim();
                if (name && !allowed.includes(name)) allowed.push(name);
            });
        }
        return allowed;
    }, [isRestrictedUser, currentUser?.team, orgSettings]);

    const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [analyzeError, setAnalyzeError] = useState<string | null>(null);
    const [saveWarning, setSaveWarning] = useState<string | null>(null);
    const [pendingUnsavedResult, setPendingUnsavedResult] = useState<AnalysisResult | null>(null);
    const [isRetryingSave, setIsRetryingSave] = useState(false);

    const [selectedDepartments, setSelectedDepartments] = useState<string[]>([]);
    const [selectedCounselors, setSelectedCounselors] = useState<string[]>([]);
    const [dateRange, setDateRange] = useState({ start: '', end: '' });

    const [initialLoadStatus, setInitialLoadStatus] = useState<InitialLoadStatus>('loading');
    const [initialLoadError, setInitialLoadError] = useState<string | null>(null);

    const [systemStaff, setSystemStaff] = useState<StaffEntry[]>([]);
    const [extraStaff, setExtraStaff] = useState<StaffEntry[]>([]);

    useEffect(() => {
        (async () => {
            try {
                const data = await apiClient.getUsers();
                const users = Array.isArray(data) ? data : ((data as any)?.users || []);
                setSystemStaff(users
                    .filter((u: any) => u && u.name)
                    .map((u: any) => ({ name: String(u.name).trim(), team: u.team || '부서정보없음' })));
            } catch {}
            try {
                const data = await apiClient.getSettings();
                if (data && typeof data === 'object') {
                    setOrgSettings({ subTeamParent: data.subTeamParent, subTeams: data.subTeams });
                    const extra = Array.isArray(data.caseAnalysisExtraStaff) ? data.caseAnalysisExtraStaff : [];
                    setExtraStaff(extra.filter((s: any) => s && s.name).map((s: any) => ({ name: String(s.name).trim(), team: s.team || '부서정보없음' })));
                }
            } catch {}
        })();
    }, []);

    const initializeFilters = useCallback((results: AnalysisResult) => {
        const counselorPerf = Array.isArray(results.counselorPerformance) ? results.counselorPerformance : [];
        let allDepts = Array.from(new Set(counselorPerf.map(c => c.department))).sort();

        if (userAllowedDepts && userAllowedDepts.length > 0) {
            const matching = allDepts.filter(d => userAllowedDepts.includes(d));
            allDepts = matching.length > 0 ? matching : userAllowedDepts;
        }

        const validCounselors = counselorPerf
            .filter(c => allDepts.includes(c.department))
            .map(c => c.counselorName)
            .sort();

        setSelectedDepartments(allDepts);
        setSelectedCounselors(validCounselors);

        const allDates = counselorPerf.flatMap(c => (Array.isArray(c.faceToFaceSessions) ? c.faceToFaceSessions : []).map(s => s.date)).filter(Boolean);
        let year = new Date().getFullYear();
        if (allDates.length > 0) {
            const years = allDates.map(d => parseInt(d.split('-')[0]));
            year = Math.max(...years);
        }
        const start = `${year}-01-01`;
        const end = year === new Date().getFullYear()
            ? formatLocalDateKey(new Date())
            : `${year}-12-31`;
        setDateRange({ start, end });
    }, [userAllowedDepts]);

    const persistAnalysisToServer = useCallback(async (results: AnalysisResult) => {
        try {
            const saved = await apiClient.saveAnalysisCurrent(results);
            if (saved && saved.success === false) {
                const msg = saved.error ? ` (${saved.error})` : '';
                setPendingUnsavedResult(results);
                setSaveWarning(`서버 저장에 실패하여 현재 화면에만 표시됩니다.${msg}`);
                return;
            }
            setPendingUnsavedResult(null);
            setSaveWarning(null);
        } catch (saveErr: any) {
            console.warn("[CaseAnalysis] 자동저장 실패:", saveErr);
            if (saveErr?.status === 403) {
                setPendingUnsavedResult(null);
                setSaveWarning('서버 저장에 실패하여 현재 화면에만 표시됩니다. (관리자 또는 팀장 계정만 서버에 저장할 수 있습니다.)');
                return;
            }
            if (saveErr?.status === 400) {
                setPendingUnsavedResult(null);
                const reason = saveErr?.message ? ` (${saveErr.message})` : '';
                setSaveWarning(`서버 저장에 실패하여 현재 화면에만 표시됩니다.${reason}`);
                return;
            }
            setPendingUnsavedResult(results);
            const reason = saveErr instanceof Error && saveErr.message ? ` (${saveErr.message})` : '';
            setSaveWarning(`서버 저장에 실패하여 현재 화면에만 표시됩니다.${reason}`);
        }
    }, []);

    const handleRetrySave = useCallback(async () => {
        if (!pendingUnsavedResult || isRetryingSave) return;
        setIsRetryingSave(true);
        try {
            await persistAnalysisToServer(pendingUnsavedResult);
        } finally {
            setIsRetryingSave(false);
        }
    }, [pendingUnsavedResult, isRetryingSave, persistAnalysisToServer]);

    const handleFilesUpload = useCallback(async (uploadedFiles: File[]) => {
        if (uploadedFiles.length === 0) return;
        setIsAnalyzing(true);
        setAnalyzeError(null);
        setInitialLoadError(null);
        setSaveWarning(null);
        setPendingUnsavedResult(null);

        try {
            const results = await analyzeAllFiles(uploadedFiles, { systemStaff, extraStaff });
            const primaryCount =
                (Array.isArray(results?.counselorPerformance) ? results.counselorPerformance.length : 0) +
                (Array.isArray(results?.memberPerformance) ? results.memberPerformance.length : 0) +
                (Array.isArray(results?.ispPlans) ? results.ispPlans.length : 0) +
                (Array.isArray(results?.briefingMembers) ? results.briefingMembers.length : 0);
            if (primaryCount === 0) {
                throw new Error('업로드한 엑셀에서 유효한 상담·ISP 데이터를 찾지 못해 기존 분석 결과를 유지했습니다. 파일 형식(*.xlsx)과 시트 내용을 확인해 주세요.');
            }
            setAnalysisResult(results);
            setInitialLoadStatus('ready');
            initializeFilters(results);

            await persistAnalysisToServer(results);
        } catch (err: any) {
            console.error(err);
            setAnalyzeError(err instanceof Error ? err.message : '분석 중 알 수 없는 오류가 발생했습니다.');
        } finally {
            setIsAnalyzing(false);
        }
    }, [systemStaff, extraStaff, initializeFilters, persistAnalysisToServer]);

    const initializeFiltersRef = React.useRef(initializeFilters);
    initializeFiltersRef.current = initializeFilters;

    const loadGlobalData = useCallback(async () => {
        setInitialLoadStatus('loading');
        setInitialLoadError(null);
        try {
            const json = await apiClient.getAnalysisCurrent();
            if (!json || json.success === false) {
                throw new Error(json?.error || '저장된 분석 데이터를 불러오지 못했습니다.');
            }
            if (json.data) {
                setAnalysisResult(json.data);
                initializeFiltersRef.current(json.data);
            } else {
                setAnalysisResult(null);
            }
            setInitialLoadStatus('ready');
        } catch (err: any) {
            console.warn("[CaseAnalysis] 글로벌 상태 로드 실패:", err);
            setInitialLoadError(
                err instanceof Error && err.message
                    ? err.message
                    : '기존 분석 결과를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'
            );
            setInitialLoadStatus('error');
        }
    }, []);

    useEffect(() => {
        loadGlobalData();
    }, [loadGlobalData]);

    // --- Derived State for Filters ---
    // (Optimization: Only recalculate available options when raw result changes)
    const availableDepartments = useMemo(() => {
        if (!analysisResult) return [];
        const counselorPerf = Array.isArray(analysisResult.counselorPerformance) ? analysisResult.counselorPerformance : [];
        const depts = Array.from(new Set(counselorPerf.map(c => c.department))).sort();
        if (userAllowedDepts && userAllowedDepts.length > 0) {
            const matching = depts.filter(d => userAllowedDepts.includes(d));
            return matching.length > 0 ? matching : userAllowedDepts;
        }
        return depts;
    }, [analysisResult, userAllowedDepts]);

    const availableCounselors = useMemo(() => {
        if (!analysisResult) return [];
        const counselorPerf = Array.isArray(analysisResult.counselorPerformance) ? analysisResult.counselorPerformance : [];
        return counselorPerf
            .filter(c => selectedDepartments.includes(c.department))
            .map(c => c.counselorName)
            .sort();
    }, [analysisResult, selectedDepartments]);

    // Update selected counselors when departments change
    useEffect(() => {
        if (analysisResult) {
            const safeCounselorPerf = Array.isArray(analysisResult.counselorPerformance) ? analysisResult.counselorPerformance : [];
            const validCounselors = new Set<string>(
                safeCounselorPerf
                    .filter(c => selectedDepartments.includes(c.department))
                    .map(c => String(c.counselorName))
            );

            // Calculate what the new selection should be
            let newSelected: string[];
            const currentFiltered = selectedCounselors.filter(c => validCounselors.has(c));
            
            if (currentFiltered.length === 0 && validCounselors.size > 0) {
                // If nothing is selected or previous selections are all invalid, select all valid ones
                newSelected = Array.from(validCounselors);
            } else {
                // Keep currently selected ones that are still valid
                newSelected = currentFiltered;
            }

            // Only update if the selection actually changed (content-wise)
            const isSame = newSelected.length === selectedCounselors.length && 
                          newSelected.every(v => selectedCounselors.includes(v));

            if (!isSame) {
                setSelectedCounselors(newSelected);
            }
        }
    }, [selectedDepartments, analysisResult, selectedCounselors]); // Added selectedCounselors to deps for correctness, with guard

    // Apply Filters to Data
    const filteredResults = useMemo((): AnalysisResult | null => {
        if (!analysisResult) return null;

        const { start, end } = dateRange;
        const startDate = start ? new Date(start) : new Date('1900-01-01');
        const endDate = end ? new Date(end) : new Date('2100-12-31');
        endDate.setHours(23, 59, 59, 999);

        const isDateInRange = (dateStr: string) => {
            if (!dateStr) return false;
            const d = new Date(dateStr);
            return d >= startDate && d <= endDate;
        };

        const filterBySelection = (item: any): boolean => {
            let mainCounselor: string;
            if (item.counselorName) mainCounselor = item.counselorName;
            else if (item.mainCounselor) mainCounselor = item.mainCounselor;
            else if (item.registrant) mainCounselor = item.registrant;
            else return false;

            const counselorInfo = analysisResult.counselorPerformance.find(c => c.counselorName === mainCounselor);
            const department = counselorInfo ? counselorInfo.department : item.department;

            return selectedDepartments.includes(department) && selectedCounselors.includes(mainCounselor);
        };

        // Deep Filter Logic (Copied/Refined from previous)
        const safeCounselorPerf = Array.isArray(analysisResult.counselorPerformance) ? analysisResult.counselorPerformance : [];
        const filteredCounselorPerformance = safeCounselorPerf
            .filter(filterBySelection)
            .map(c => {
                const inRangeSessions = (c.allSessions || []).filter(s => isDateInRange(s.date));
                // 상담사별 집계(types·합계)는 개별상담+자원조정만 대상으로 한다.
                // 일반상담(category 'general')은 '일반상담 분석' 탭에서만 집계한다.
                // category가 없는 레거시 세션은 개별/자원조정으로 간주한다.
                const validSessions = inRangeSessions.filter(s => s.category !== 'general');
                const newTypes = { inOffice: 0, visit: 0, online: 0, emergency: 0, phone: 0, message: 0, other: 0 };
                validSessions.forEach(s => {
                    const type = s.type as keyof typeof newTypes;
                    if (newTypes[type] !== undefined) newTypes[type]++;
                });
                const total = Object.values(newTypes).reduce((a, b) => a + b, 0);

                return {
                    ...c,
                    types: newTypes,
                    totalSessions: total,
                    totalEmergency: newTypes.emergency,
                    totalGeneral: total,
                    allSessions: inRangeSessions,
                    faceToFaceSessions: (c.faceToFaceSessions || []).filter(s => isDateInRange(s.date))
                };
            });

        const safeMemberPerf = Array.isArray(analysisResult.memberPerformance) ? analysisResult.memberPerformance : [];
        const filteredMemberPerformance = safeMemberPerf.filter(filterBySelection);

        const safeISP = Array.isArray(analysisResult.ispExpiringMembers) ? analysisResult.ispExpiringMembers : [];
        const filteredISP = safeISP.filter(filterBySelection).filter(item => isDateInRange(item.date));

        const filterIspPlan = (plan: any): boolean => {
            if (!plan) return false;
            const manager = plan.caseManager || plan.counselorName || plan.mainCounselor || plan.registrant || '';
            const counselorInfo = manager ? safeCounselorPerf.find(c => c.counselorName === manager) : undefined;
            const department = counselorInfo ? counselorInfo.department : (plan.department || '');
            const deptAllowed = !userAllowedDepts || (department ? userAllowedDepts.includes(department) : false);
            if (!deptAllowed) return false;
            if (department && !selectedDepartments.includes(department)) return false;
            if (manager && !selectedCounselors.includes(manager)) return false;
            return Boolean(department || manager);
        };

        const filterBriefingMember = (member: any): boolean => {
            if (!member) return false;
            const mainCounselor = member.mainCounselor || member.counselorName || '';
            const counselorInfo = mainCounselor ? safeCounselorPerf.find(c => c.counselorName === mainCounselor) : undefined;
            const department = counselorInfo ? counselorInfo.department : (member.department || '');
            if (userAllowedDepts) {
                const inMainDept = Boolean(department && userAllowedDepts.includes(department));
                const coCounselors: string[] = Array.isArray(member.coCounselors) ? member.coCounselors : [];
                const inCoDept = coCounselors.some(co => {
                    const coInfo = safeCounselorPerf.find(c => c.counselorName === co);
                    return Boolean(coInfo && userAllowedDepts.includes(coInfo.department));
                });
                if (!inMainDept && !inCoDept) return false;
            }
            if (department && !selectedDepartments.includes(department)) return false;
            if (mainCounselor && !selectedCounselors.includes(mainCounselor)) return false;
            return Boolean(department || mainCounselor);
        };

        const filteredIspPlans = (analysisResult?.ispPlans || []).filter(filterIspPlan);
        const filteredBriefingMembers = (analysisResult?.briefingMembers || []).filter(filterBriefingMember);

        return {
            counselorPerformance: filteredCounselorPerformance,
            memberPerformance: filteredMemberPerformance,
            ispExpiringMembers: filteredISP,
            ispPlans: filteredIspPlans,
            briefingMembers: filteredBriefingMembers,
            briefingComments: analysisResult?.briefingComments || {},
            deregisteredRegNos: analysisResult?.deregisteredRegNos || [],
            diagnostics: analysisResult?.diagnostics
        };
    }, [analysisResult, selectedDepartments, selectedCounselors, dateRange, userAllowedDepts]);


    return (
        <PageContainer title="사례 분석 시스템" subtitle="엑셀 데이터 리포트 및 심층 분석">
            <div className="space-y-[var(--space-7,34px)] pb-20">

                <div className="animate-in fade-in slide-in-from-top-4 duration-500">
                    <FileUploadArea
                        onFilesUpload={handleFilesUpload}
                        isLoading={isAnalyzing}
                        isAdmin={currentUser?.role === 'admin'}
                    />
                </div>

                {/* 1-2. Staff Settings (team division roster) */}
                <div className="animate-in fade-in slide-in-from-top-4 duration-500">
                    <StaffSettingsPanel
                        systemStaff={systemStaff}
                        extraStaff={extraStaff}
                        onExtraStaffChange={setExtraStaff}
                    />
                </div>

                {/* Loading / Error States */}
                {isAnalyzing && (
                    <div className="flex flex-col items-center justify-center py-20 animate-pulse">
                        <Loader2 className="animate-spin text-indigo-600 mb-4" size={48} />
                        <p className="text-lg font-bold text-slate-700">데이터 구조 분석 중...</p>
                        <p className="text-sm text-slate-400">파일 크기에 따라 시간이 소요될 수 있습니다.</p>
                    </div>
                )}

                {analyzeError && (
                    <div className="bg-rose-50 border border-rose-100 rounded-2xl p-6 flex items-start gap-4">
                        <div className="p-2 bg-rose-100 text-rose-600 rounded-lg shrink-0">
                            <AlertTriangle size={24} />
                        </div>
                        <div>
                            <h3 className="text-lg font-bold text-rose-700 mb-1">분석 오류 발생</h3>
                            <p className="text-sm text-rose-600 mb-4">{analyzeError}</p>
                            <button
                                onClick={() => setAnalyzeError(null)}
                                className="px-4 py-2 bg-white border border-rose-200 text-rose-600 rounded-lg text-xs font-bold hover:bg-rose-50"
                            >
                                닫기
                            </button>
                        </div>
                    </div>
                )}

                {saveWarning && (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-amber-800 text-xs font-bold">
                            <AlertTriangle size={16} className="text-amber-600 shrink-0" />
                            <span>{saveWarning}</span>
                        </div>
                        <div className="flex items-center gap-2">
                            {pendingUnsavedResult && (
                                <button
                                    type="button"
                                    onClick={handleRetrySave}
                                    disabled={isRetryingSave}
                                    className="inline-flex items-center gap-1 px-3 py-1 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-colors"
                                >
                                    <RotateCw size={12} className={isRetryingSave ? 'animate-spin' : ''} />
                                    <span>{isRetryingSave ? '저장 중...' : '다시 저장'}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setSaveWarning(null)}
                                className="text-xs font-bold text-amber-700 hover:text-amber-900"
                            >
                                닫기
                            </button>
                        </div>
                    </div>
                )}

                {!isAnalyzing && filteredResults && (
                    <div className="animate-in fade-in slide-in-from-bottom-8 duration-700 space-y-[var(--space-7,34px)]">
                        <FilterControls
                            departments={availableDepartments}
                            counselors={availableCounselors}
                            selectedDepartments={selectedDepartments}
                            setSelectedDepartments={setSelectedDepartments}
                            selectedCounselors={selectedCounselors}
                            setSelectedCounselors={setSelectedCounselors}
                            dateRange={dateRange}
                            setDateRange={setDateRange}
                            isRestrictedUser={isRestrictedUser}
                            userTeam={currentUser?.team}
                        />

                        <AnalysisDashboard
                            analysisResult={filteredResults}
                            dateRange={dateRange}
                            currentUser={currentUser}
                            systemStaff={systemStaff}
                            extraStaff={extraStaff}
                        />
                    </div>
                )}

                {initialLoadStatus === 'loading' && !analysisResult && (
                    <div className="flex flex-col items-center justify-center py-20 animate-pulse">
                        <Loader2 className="animate-spin text-indigo-600 mb-4" size={48} />
                        <p className="text-lg font-bold text-slate-700">기존 분석 데이터 불러오는 중...</p>
                    </div>
                )}

                {initialLoadStatus === 'error' && !isAnalyzing && !analyzeError && !analysisResult && (
                    <div
                        role="alert"
                        data-testid="analysis-load-error"
                        className="bg-rose-50 border border-rose-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                        <div className="flex items-start gap-4">
                            <div className="p-2.5 bg-rose-100 text-rose-600 rounded-xl shrink-0">
                                <AlertTriangle size={24} />
                            </div>
                            <div>
                                <h3 className="text-lg font-black text-rose-800 mb-1">저장된 분석 결과를 불러오지 못했습니다</h3>
                                <p className="text-sm font-medium text-rose-700">
                                    {initialLoadError || '서버 응답이 지연되었거나 연결에 실패했습니다. 잠시 후 다시 시도해 주세요.'}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={loadGlobalData}
                            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-black shadow-sm transition-colors shrink-0"
                        >
                            <RotateCw size={16} />
                            <span>다시 시도</span>
                        </button>
                    </div>
                )}

                {initialLoadStatus === 'ready' && !isAnalyzing && !analyzeError && !analysisResult && (
                    <div className="flex justify-center animate-in fade-in duration-1000 delay-300">
                        <div className="text-center py-12 px-4 max-w-lg">
                            <div className="w-20 h-20 bg-indigo-50 rounded-full flex items-center justify-center mx-auto mb-6">
                                <FileSpreadsheet size={32} className="text-indigo-600" />
                            </div>
                            <h3 className="text-xl font-black text-slate-800 mb-2">저장된 분석 결과가 없습니다</h3>
                            <p className="text-sm text-slate-500 font-medium">
                                상단의 파일 업로드 영역에 엑셀 데이터를 드래그하여 드롭하면, <br />
                                데이터를 분석하여 리포트를 생성하고 <strong className="text-indigo-600">자동으로 시스템에 영구 저장</strong>합니다.
                            </p>
                        </div>
                    </div>
                )}

            </div>
        </PageContainer>
    );
};

export default CaseAnalysisSystem;
