import React, { useState, useMemo, useEffect, useRef } from 'react';
import { AnalysisResult, BriefingComment } from '../../../types';
import {
    joinBriefingData,
    countDeregisteredExclusions,
    JoinedBriefingItem,
    exportBriefingToExcel,
    normalizePersonName
} from '../../../utils/briefingUtils';
import { apiClient } from '../../../services/apiClient';
import {
    Search,
    FileSpreadsheet,
    Calendar,
    User,
    Building2,
    Clock,
    AlertCircle,
    ChevronDown,
    ChevronUp,
    Send,
    Edit3,
    Trash2,
    Check,
    X,
    Filter,
    Maximize,
    Minimize,
    PanelLeftClose,
    PanelLeftOpen
} from 'lucide-react';

import { StaffEntry } from '../StaffSettingsPanel';

interface BriefingTabProps {
    analysisResult: AnalysisResult;
    dateRange: { start: string; end: string };
    currentUser?: any;
    systemStaff?: StaffEntry[];
    extraStaff?: StaffEntry[];
}

export const BriefingTab: React.FC<BriefingTabProps> = ({
    analysisResult,
    dateRange,
    currentUser,
    systemStaff,
    extraStaff
}) => {
    // 1. 상담사 매핑 (systemStaff + extraStaff + counselorPerformance 통합 구성)
    const counselorMap = useMemo(() => {
        const map: Record<string, string> = {};
        (systemStaff || []).forEach(s => {
            if (s?.name) map[String(s.name).trim()] = s.team || '부서정보없음';
        });
        (extraStaff || []).forEach(s => {
            if (s?.name) map[String(s.name).trim()] = s.team || '부서정보없음';
        });
        (analysisResult?.counselorPerformance || []).forEach(c => {
            if (c.counselorName && (!map[c.counselorName] || map[c.counselorName] === '부서정보없음')) {
                map[c.counselorName] = c.department || '부서정보없음';
            }
        });
        return map;
    }, [analysisResult, systemStaff, extraStaff]);

    // 2. 조인된 브리핑 전체 데이터 (순수 함수)
    const allJoinedMembers = useMemo(() => {
        return joinBriefingData({
            ispPlans: analysisResult?.ispPlans || [],
            briefingMembers: analysisResult?.briefingMembers || [],
            counselorMap,
            dateRange,
            today: new Date(),
            deregisteredRegNos: analysisResult?.deregisteredRegNos || []
        });
    }, [analysisResult, counselorMap, dateRange]);

    // 3. 필터 및 검색 상태
    const [searchQuery, setSearchQuery] = useState('');
    const [suitabilityFilter, setSuitabilityFilter] = useState<'전체' | '적정' | '부족' | '개입없음' | '판정제외' | '동명이인_확인필요'>('전체');
    const [categoryFilter, setCategoryFilter] = useState<string>('전체');
    const [departmentFilter, setDepartmentFilter] = useState<string>('전체');

    const hasAmbiguousHomonyms = useMemo(
        () => allJoinedMembers.some(m => m.joinStatus === '동명이인_확인필요'),
        [allJoinedMembers]
    );
    const isLegacySavedData = useMemo(
        () => Boolean(
            analysisResult &&
            !Array.isArray(analysisResult.briefingMembers) &&
            ((analysisResult.ispPlans?.length || 0) > 0 || (analysisResult.counselorPerformance?.length || 0) > 0)
        ),
        [analysisResult]
    );

    // 사용 가능한 부서 목록
    const departments = useMemo(() => {
        const depts = new Set<string>();
        allJoinedMembers.forEach(m => {
            if (m.department && m.department !== '부서정보없음') depts.add(m.department);
        });
        return ['전체', ...Array.from(depts).sort()];
    }, [allJoinedMembers]);

    // 4. 검색 및 필터 적용 (설계서 §3: 요약 바와 목록은 반드시 같은 필터 결과/모수를 사용)
    const filteredMembers = useMemo(() => {
        const cleanQuery = searchQuery.trim().replace(/\s+/g, '').toLowerCase();

        return allJoinedMembers.filter(member => {
            // 검색: 대상자명, 담당자(현 주상담자 + ISP 등록자), 회원등록번호(뒷자리 포함) 부분일치
            if (cleanQuery) {
                const nameMatch = member.normalizedName.toLowerCase().includes(cleanQuery);
                const counselorMatch = normalizePersonName(member.counselor).toLowerCase().includes(cleanQuery);
                const activeMatch = normalizePersonName(member.activeCounselor).toLowerCase().includes(cleanQuery);
                const registrantMatch = normalizePersonName(member.ispRegistrant || member.registrant).toLowerCase().includes(cleanQuery);
                const regNoClean = String(member.registrationNo || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                const regNoMatch = Boolean(regNoClean && regNoClean.includes(cleanQuery.replace(/^…/, '')));
                if (!nameMatch && !counselorMatch && !activeMatch && !registrantMatch && !regNoMatch) return false;
            }

            // 적절성/상태 필터
            if (suitabilityFilter !== '전체') {
                if (suitabilityFilter === '동명이인_확인필요') {
                    if (member.joinStatus !== '동명이인_확인필요') return false;
                } else if (member.suitability !== suitabilityFilter) {
                    return false;
                }
            }

            // 관리구분 필터
            if (categoryFilter !== '전체') {
                if (member.normalizedCategory !== categoryFilter) return false;
            }

            // 부서 필터
            if (departmentFilter !== '전체') {
                if (member.department !== departmentFilter) return false;
            }

            return true;
        });
    }, [allJoinedMembers, searchQuery, suitabilityFilter, categoryFilter, departmentFilter]);

    // 5. 선택된 대상자 상태
    const [selectedMemberId, setSelectedMemberId] = useState<string>('');

    // 목록이 변경되었을 때 첫 번째 대상자 자동 선택
    useEffect(() => {
        if (filteredMembers.length > 0) {
            const exists = filteredMembers.some(m => m.id === selectedMemberId);
            if (!exists) {
                setSelectedMemberId(filteredMembers[0].id);
            }
        } else {
            setSelectedMemberId('');
        }
    }, [filteredMembers, selectedMemberId]);

    const selectedMember = useMemo(() => {
        return filteredMembers.find(m => m.id === selectedMemberId) || null;
    }, [filteredMembers, selectedMemberId]);

    // 6. 요약 바 수치 계산 (필터 적용된 집합 기준 — 설계서 §3.1, §98)
    const summaryStats = useMemo(() => {
        const total = filteredMembers.length;
        const good = filteredMembers.filter(m => m.suitability === '적정').length;
        const warn = filteredMembers.filter(m => m.suitability === '부족').length;
        const none = filteredMembers.filter(m => m.suitability === '개입없음').length;
        // 재수립 도래: 오늘 기준 30일 이내 또는 경과 (기간 필터와 무관)
        const due = filteredMembers.filter(m => m.isExpiring).length;
        return { total, good, warn, none, due };
    }, [filteredMembers]);

    // 7. 타임라인 상세 보기 토글 (세션 인덱스별)
    const [expandedSessionIdx, setExpandedSessionIdx] = useState<Record<number, boolean>>({});
    const toggleSessionDetail = (idx: number) => {
        setExpandedSessionIdx(prev => ({ ...prev, [idx]: !prev[idx] }));
    };

    // 8. 상태평가 0점 영역 토글
    const [showZeroNeeds, setShowZeroNeeds] = useState(false);

    // 9. 수퍼비전 코멘트 로컬 상태
    const [commentsMap, setCommentsMap] = useState<Record<string, BriefingComment[]>>(() => {
        return analysisResult?.briefingComments || {};
    });

    useEffect(() => {
        if (analysisResult?.briefingComments) {
            setCommentsMap(prev => ({
                ...analysisResult.briefingComments,
                ...prev
            }));
        }
    }, [analysisResult?.briefingComments]);

    const [commentInput, setCommentInput] = useState('');
    const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
    const [savedFlash, setSavedFlash] = useState(false);
    const [commentError, setCommentError] = useState<string | null>(null);
    // 전체 화면 모드
    const rootRef = useRef<HTMLDivElement>(null);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [listCollapsed, setListCollapsed] = useState(false);
    // 수립 이력 칩 선택 (0=최근)
    const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);

    // 전체 화면 황금비(φ) 레이아웃 상태 (높이 기반 목록 폭, 상세 우측 최소 340px 보호)
    const [listWidth, setListWidth] = useState(400);
    const [isRightClamped, setIsRightClamped] = useState(false);

    useEffect(() => {
        const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', onFsChange);
        return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, []);

    useEffect(() => {
        if (!isFullscreen) return;

        const updateLayout = () => {
            if (typeof window === 'undefined') return;
            const h = window.innerHeight;
            const w = window.innerWidth;
            // 1. 목록 폭 = (window.innerHeight - 32) * 0.381966, 반올림 후 클램프 [280, 560]
            const rawListW = (h - 32) * 0.381966;
            const clampedListW = Math.min(560, Math.max(280, Math.round(rawListW)));
            setListWidth(clampedListW);

            // 2. 상세 우측 컬럼 최소 폭 보호: 우측 폭이 340px 미만이면 340px 고정
            const availW = w - 32; // 전체 화면 루트 p-4 패딩 (좌우 16px*2)
            const effectiveListW = listCollapsed ? 0 : clampedListW;
            const mainGap = listCollapsed ? 0 : 21;
            const detailW = availW - effectiveListW - mainGap;
            const subgridNetW = Math.max(0, detailW - 42 - 21); // 상세 패딩 21px*2, 서브그리드 gap 21px
            const rightW = subgridNetW * 0.381966;
            setIsRightClamped(rightW < 340);
        };

        updateLayout();
        window.addEventListener('resize', updateLayout);
        return () => {
            window.removeEventListener('resize', updateLayout);
        };
    }, [isFullscreen, listCollapsed]);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        } else {
            rootRef.current?.requestFullscreen?.().catch(() => {});
        }
    };

    // 대상자 전환 시: 이전 대상자의 작성 내용을 임시저장하고, 새 대상자의 임시 내용을 불러온다
    const prevMemberIdRef = useRef<string | null>(null);
    useEffect(() => {
        const prevId = prevMemberIdRef.current;
        if (prevId && prevId !== selectedMemberId) {
            setCommentDrafts(d => ({ ...d, [prevId]: commentInput }));
        }
        if (selectedMemberId) {
            setCommentInput(commentDrafts[selectedMemberId] || '');
        }
        prevMemberIdRef.current = selectedMemberId;
        setSelectedPlanIdx(0);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedMemberId]);
    const [isSavingComment, setIsSavingComment] = useState(false);
    const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
    const [editingText, setEditingText] = useState('');

    const currentMemberComments = useMemo(() => {
        if (!selectedMember) return [];
        const direct = commentsMap[selectedMember.id] || [];
        if (direct.length > 0) return direct;
        return (selectedMember.legacyIds || []).flatMap(lid => commentsMap[lid] || []);
    }, [commentsMap, selectedMember]);

    // 수립 이력 표시값: 칩으로 과거 건을 고르면 목표·ISP결과·욕구가 그 건으로 바뀐다 (판정은 항상 최근 기준)
    const planHistory = selectedMember?.planHistory || [];
    const planIdx = Math.min(selectedPlanIdx, Math.max(0, planHistory.length - 1));
    const displayPlan = planHistory[planIdx] || null;
    const dispNeeds = displayPlan ? displayPlan.unmetNeeds : (selectedMember?.needs || []);
    const dispZeroNeeds = displayPlan ? displayPlan.allNeeds.filter(n => n.score === 0) : (selectedMember?.zeroNeeds || []);
    const dispIspText = displayPlan ? displayPlan.ispResultText : (selectedMember?.ispResultText || '');
    const goalSplit = displayPlan ? displayPlan.isGoalSplit : (selectedMember?.isGoalSplit || false);
    const goalLong = displayPlan ? displayPlan.longTermGoal : (selectedMember?.longTermGoal || '');
    const goalShort = displayPlan ? displayPlan.shortTermGoal : (selectedMember?.shortTermGoal || '');
    const goalRaw = displayPlan ? displayPlan.longTermGoal : (selectedMember?.goalsRaw || '');

    const handleSaveComment = async () => {
        if (!selectedMember || !commentInput.trim()) return;
        const text = commentInput.trim();
        setIsSavingComment(true);
        setCommentError(null);

        try {
            const res = await apiClient.addBriefingComment(selectedMember.id, text);
            if (!res || !res.success || !Array.isArray(res.comments)) {
                throw new Error('서버에서 코멘트 저장 응답을 받지 못했습니다.');
            }
            setCommentsMap(prev => ({
                ...prev,
                [selectedMember.id]: res.comments
            }));
            setCommentInput('');
            setCommentDrafts(d => {
                const next = { ...d };
                delete next[selectedMember.id];
                return next;
            });
            setSavedFlash(true);
            setTimeout(() => setSavedFlash(false), 2000);
        } catch (err: any) {
            console.warn('[BriefingTab] 코멘트 서버 저장 실패:', err);
            setCommentError(`코멘트 저장 실패: ${err?.message || '서버 오류'} (작성한 내용은 그대로 유지됩니다)`);
        } finally {
            setIsSavingComment(false);
        }
    };

    const handleUpdateComment = async (commentId: string) => {
        if (!selectedMember || !editingText.trim()) return;
        setCommentError(null);
        try {
            const res = await apiClient.updateBriefingComment(selectedMember.id, commentId, editingText.trim());
            if (!res || !res.success || !Array.isArray(res.comments)) {
                throw new Error('서버에서 코멘트 수정 응답을 받지 못했습니다.');
            }
            setCommentsMap(prev => ({ ...prev, [selectedMember.id]: res.comments }));
            setEditingCommentId(null);
            setEditingText('');
        } catch (err: any) {
            console.warn('[BriefingTab] 코멘트 수정 실패:', err);
            setCommentError(`코멘트 수정 실패: ${err?.message || '서버 오류'} (수정한 내용은 유지됩니다)`);
        }
    };

    const handleDeleteComment = async (commentId: string) => {
        if (!selectedMember) return;
        if (!window.confirm('이 수퍼비전 코멘트를 삭제하시겠습니까?')) return;
        setCommentError(null);
        try {
            const res = await apiClient.deleteBriefingComment(selectedMember.id, commentId);
            if (!res || !res.success || !Array.isArray(res.comments)) {
                throw new Error('서버에서 코멘트 삭제 응답을 받지 못했습니다.');
            }
            setCommentsMap(prev => ({ ...prev, [selectedMember.id]: res.comments }));
        } catch (err: any) {
            console.warn('[BriefingTab] 코멘트 삭제 실패:', err);
            setCommentError(`코멘트 삭제 실패: ${err?.message || '서버 오류'}`);
        }
    };

    // 엑셀 다운로드 핸들러 (설계서 §3.4: 4개 열 강제, 익명화)
    const handleExcelDownload = () => {
        exportBriefingToExcel({
            members: filteredMembers,
            comments: commentsMap
        });
    };

    return (
        <div ref={rootRef} className={`space-y-4 text-slate-800 font-sans ${isFullscreen ? 'bg-slate-50 p-4 overflow-y-auto min-h-screen w-full' : ''}`}>
            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                <div className="p-4 text-left" style={isFullscreen ? { padding: '20px' } : undefined}>
                    <span className="block text-2xl font-bold text-slate-900 tabular-nums tracking-tight" style={isFullscreen ? { fontSize: '32px', lineHeight: '1.1' } : undefined}>{summaryStats.total}명</span>
                    <span className="block text-xs font-semibold text-slate-600 mt-1">브리핑 대상자</span>
                </div>

                <div className="p-4 text-left" style={isFullscreen ? { padding: '20px' } : undefined}>
                    <span className="block text-2xl font-bold text-teal-700 tabular-nums tracking-tight" style={isFullscreen ? { fontSize: '32px', lineHeight: '1.1' } : undefined}>{summaryStats.good}명</span>
                    <span className="block text-xs font-semibold text-slate-600 mt-1">적정</span>
                </div>

                <div className="p-4 text-left" style={isFullscreen ? { padding: '20px' } : undefined}>
                    <span className="block text-2xl font-bold text-amber-700 tabular-nums tracking-tight" style={isFullscreen ? { fontSize: '32px', lineHeight: '1.1' } : undefined}>{summaryStats.warn}명</span>
                    <span className="block text-xs font-semibold text-slate-600 mt-1">부족</span>
                </div>

                <div className="p-4 text-left" style={isFullscreen ? { padding: '20px' } : undefined}>
                    <span className="block text-2xl font-bold text-rose-700 tabular-nums tracking-tight" style={isFullscreen ? { fontSize: '32px', lineHeight: '1.1' } : undefined}>{summaryStats.none}명</span>
                    <span className="block text-xs font-semibold text-slate-600 mt-1">개입 없음</span>
                </div>

                <div className="p-4 text-left" style={isFullscreen ? { padding: '20px' } : undefined}>
                    <span className="block text-2xl font-bold text-amber-700 tabular-nums tracking-tight" style={isFullscreen ? { fontSize: '32px', lineHeight: '1.1' } : undefined}>{summaryStats.due}명</span>
                    <span className="block text-xs font-semibold text-slate-600 mt-1">ISP 재수립 도래</span>
                </div>

                <div className="p-3 flex items-center justify-center bg-slate-50">
                    <button
                        type="button"
                        onClick={handleExcelDownload}
                        className="w-full h-full flex items-center justify-center gap-2 bg-teal-700 hover:bg-teal-800 text-white rounded px-3 py-2 text-left transition-colors cursor-pointer"
                        title="현재 검색·필터 적용 대상자 목록을 엑셀로 내려받습니다 (수퍼비전 내용 포함)"
                    >
                        <FileSpreadsheet size={18} className="shrink-0" />
                        <div>
                            <span className="block text-xs font-bold leading-tight text-white">엑셀 다운로드</span>
                            <span className="block text-[11px] font-medium text-teal-100 mt-1">수퍼비전 포함</span>
                        </div>
                    </button>
                </div>
            </div>

            {isLegacySavedData && (
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 border-l-4 border-l-amber-500 bg-white px-4 py-3 text-xs font-semibold text-amber-900">
                    <AlertCircle size={15} className="shrink-0" />
                    <span>풀브리핑 상세 데이터가 없는 이전 저장본입니다. 엑셀 파일을 다시 업로드해 주세요.</span>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 px-4 py-2 rounded-lg border border-slate-200">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900">회의 기준:</span>
                    <span>개별상담+자원조정 합산 (집중 월 4회 / 유지·일시 월 1회, 노쇼 건 제외). 등퇴록대장을 첨부하면 퇴록자는 목록에서 제외됩니다.</span>
                    {(analysisResult?.deregisteredRegNos?.length || 0) > 0 && (
                        <span className="px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200 font-semibold tabular-nums">
                            등퇴록대장 적용 중 · 퇴록자 {countDeregisteredExclusions(analysisResult?.ispPlans || [], analysisResult?.deregisteredRegNos)}명 제외됨
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-3">
                    <button
                        type="button"
                        onClick={toggleFullscreen}
                        className="flex items-center gap-2 px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded transition-colors cursor-pointer shrink-0"
                    >
                        {isFullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
                        <span>{isFullscreen ? '전체 화면 종료' : '전체 화면'}</span>
                    </button>
                    <div className="text-[11px] text-slate-500">
                        재수립 도래는 오늘 기준(수립+180일) 산정이며 선택 기간 필터와 무관합니다.
                    </div>
                </div>
            </div>

            <div
                className={`grid items-start ${isFullscreen ? '' : 'grid-cols-1 lg:grid-cols-12 gap-4'}`}
                style={
                    isFullscreen
                        ? {
                              gridTemplateColumns: listCollapsed ? 'minmax(0, 1fr)' : `${listWidth}px minmax(0, 1fr)`,
                              gap: '20px'
                          }
                        : undefined
                }
            >
                <div className={`${isFullscreen ? 'col-span-1' : 'lg:col-span-4'} bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden ${isFullscreen && listCollapsed ? 'hidden' : ''}`}>
                    <div className="p-4 border-b border-slate-200 space-y-3 bg-slate-50" style={isFullscreen ? { padding: '20px' } : undefined}>
                        {isFullscreen && (
                            <div className="flex justify-end">
                                <button
                                    type="button"
                                    onClick={() => setListCollapsed(true)}
                                    className="flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-teal-700 cursor-pointer"
                                >
                                    <PanelLeftClose size={13} />
                                    <span>목록 접기</span>
                                </button>
                            </div>
                        )}
                        <div className="relative flex items-center text-slate-500">
                            <Search size={14} className="absolute left-3" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="대상자명·담당자명·등록번호 검색"
                                className="w-full pl-8 pr-7 py-2 text-xs bg-white border border-slate-200 rounded text-slate-800 focus:outline-none focus:border-teal-700 placeholder:text-slate-400"
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-2 text-slate-400 hover:text-slate-700"
                                >
                                    <X size={13} />
                                </button>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                            {(['전체', '개입없음', '부족', '적정', '판정제외', ...(hasAmbiguousHomonyms ? (['동명이인_확인필요'] as const) : [])] as const).map(f => (
                                <button
                                    key={f}
                                    type="button"
                                    onClick={() => setSuitabilityFilter(f)}
                                    className={`px-2 py-1 text-[11px] font-semibold rounded border transition-colors cursor-pointer ${
                                        suitabilityFilter === f
                                            ? 'bg-teal-700 text-white border-teal-700'
                                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                    }`}
                                >
                                    {f === '개입없음' ? '개입 없음' : f === '동명이인_확인필요' ? '동명이인 확인필요' : f}
                                </button>
                            ))}

                            <select
                                value={departmentFilter}
                                onChange={e => setDepartmentFilter(e.target.value)}
                                className="ml-auto text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded px-2 py-1 focus:outline-none focus:border-teal-700 cursor-pointer"
                            >
                                {departments.map(d => (
                                    <option key={d} value={d}>부서: {d}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="overflow-y-auto max-h-[660px] divide-y divide-slate-200 custom-scrollbar">
                        {filteredMembers.length === 0 ? (
                            <div className="py-12 text-center text-xs text-slate-400">
                                조건에 일치하는 대상자가 없습니다.
                            </div>
                        ) : (
                            filteredMembers.map(member => {
                                const isSelected = member.id === selectedMemberId;

                                let suitBadgeBg = 'bg-rose-50 text-rose-700 border-rose-200';
                                if (member.suitability === '적정') suitBadgeBg = 'bg-teal-50 text-teal-800 border-teal-200';
                                else if (member.suitability === '부족') suitBadgeBg = 'bg-amber-50 text-amber-800 border-amber-200';
                                else if (member.suitability === '판정제외') suitBadgeBg = 'bg-slate-100 text-slate-600 border-slate-200';

                                return (
                                    <div
                                        key={member.id}
                                        onClick={() => setSelectedMemberId(member.id)}
                                        className={`px-4 py-3 border-l-4 transition-colors cursor-pointer ${
                                            isSelected
                                                ? 'bg-teal-50/50 border-l-teal-700'
                                                : 'bg-white border-l-transparent hover:bg-slate-50'
                                        }`}
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-sm text-slate-900">{member.memberName}</span>
                                            {member.maskedRegNo && (
                                                <span className="text-[11px] text-slate-400 tabular-nums">{member.maskedRegNo}</span>
                                            )}
                                            <span className="text-[11px] font-medium px-2 py-1 rounded bg-slate-100 text-slate-700">
                                                {member.managementCategory}
                                            </span>
                                            <span className={`ml-auto text-[11px] font-semibold px-2 py-1 rounded border ${suitBadgeBg}`}>
                                                {member.suitability}
                                            </span>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-slate-600 tabular-nums">
                                            <span>
                                                담당 <b className="text-slate-800">{member.counselor}</b> · {member.department}
                                            </span>
                                            <span className="text-slate-300">|</span>
                                            <span>
                                                개별 {member.individualCount} · 자원 {member.resourceCount}
                                            </span>
                                            {member.latestSessionDate && (
                                                <span className="ml-auto text-[11px] text-slate-500">
                                                    최근 {member.latestSessionDate.slice(5)}
                                                </span>
                                            )}
                                        </div>

                                        {member.joinStatus === '동명이인_확인필요' && (
                                            <div className="mt-1 text-[11px] font-semibold text-amber-700 flex items-center gap-1">
                                                <AlertCircle size={12} />
                                                <span>동명이인 확인필요</span>
                                            </div>
                                        )}
                                        {member.isExpiring && (
                                            <div className="mt-1 text-[11px] font-semibold text-rose-700 flex items-center gap-1 tabular-nums">
                                                <Clock size={12} />
                                                <span>
                                                    {member.daysUntilReview < 0
                                                        ? `ISP 재수립 ${Math.abs(member.daysUntilReview)}일 경과`
                                                        : `ISP 재수립 D-${member.daysUntilReview}`}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>

                <div className={`${isFullscreen ? 'col-span-1' : (listCollapsed ? 'lg:col-span-12' : 'lg:col-span-8')} bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden`}>
                    {selectedMember ? (
                        <>
                            <div className="p-4 border-b border-slate-200 bg-white flex flex-wrap items-center gap-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                {isFullscreen && listCollapsed && (
                                    <button
                                        type="button"
                                        onClick={() => setListCollapsed(false)}
                                        className="flex items-center gap-1 text-xs font-semibold text-teal-700 hover:underline cursor-pointer"
                                    >
                                        <PanelLeftOpen size={14} />
                                        <span>목록 펼치기</span>
                                    </button>
                                )}
                                <span className="text-lg font-bold tracking-tight text-slate-900" style={isFullscreen ? { fontSize: '20px', lineHeight: '1.2' } : undefined}>
                                    {selectedMember.memberName}
                                </span>

                                <span className="text-xs font-semibold px-2 py-1 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                    {selectedMember.managementCategory}
                                </span>

                                <span className={`text-xs font-semibold px-2 py-1 rounded border ${
                                    selectedMember.suitability === '적정'
                                        ? 'bg-teal-50 text-teal-800 border-teal-200'
                                        : selectedMember.suitability === '부족'
                                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                                            : 'bg-rose-50 text-rose-700 border-rose-200'
                                }`}>
                                    {selectedMember.suitability}
                                </span>

                                {selectedMember.hasHighSuicideRisk && (
                                    <span className="text-xs font-semibold px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                        자살 고위험 신호
                                    </span>
                                )}

                                <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
                                    <span>담당 <b className="text-slate-900">{selectedMember.counselor}</b> {selectedMember.registrant && selectedMember.registrant !== selectedMember.counselor && `(등록자 ${selectedMember.registrant})`}</span>
                                    {selectedMember.counselorChanged && (
                                        <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2 py-1 rounded font-semibold">
                                            담당 변경 가능
                                        </span>
                                    )}
                                    <span>수립 <b className="text-slate-900">{selectedMember.establishedDate || '기록 없음'}</b></span>
                                    {selectedMember.reviewDueDate && (
                                        <span className={selectedMember.isExpiring ? 'text-rose-700 font-bold' : ''}>
                                            재수립 <b>{selectedMember.reviewDueDate} {selectedMember.daysUntilReview < 0 ? '경과' : `(D-${selectedMember.daysUntilReview})`}</b>
                                        </span>
                                    )}
                                    {selectedMember.diagnosis && (
                                        <span>진단 <b className="text-slate-900">{selectedMember.diagnosis}</b></span>
                                    )}
                                </div>
                            </div>

                            <div
                                className={`grid divide-y md:divide-y-0 md:divide-x divide-slate-200 ${isFullscreen ? '' : 'grid-cols-1 md:grid-cols-2 p-4 gap-4'}`}
                                style={
                                    isFullscreen
                                        ? {
                                              gridTemplateColumns: isRightClamped
                                                  ? 'minmax(0, 1fr) 340px'
                                                  : 'calc((100% - 20px) * 0.618034) calc((100% - 20px) * 0.381966)',
                                              gap: '20px',
                                              padding: '20px'
                                          }
                                        : undefined
                                }
                            >
                                <div className="space-y-4 pr-0 md:pr-2">
                                    {planHistory.length > 1 && (
                                        <div className="bg-white rounded-lg p-3 border border-slate-200" style={isFullscreen ? { padding: '20px' } : undefined}>
                                            <div className="flex items-center justify-between mb-2">
                                                <span className="text-xs font-bold text-slate-800 tabular-nums">
                                                    수립 이력 ({planHistory.length}건)
                                                </span>
                                                {planIdx > 0 && (
                                                    <span className="text-[11px] font-semibold px-2 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                                        과거 수립 보는 중 · 판정은 최근 기준
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap gap-2">
                                                {planHistory.map((plan, i) => (
                                                    <button
                                                        key={i}
                                                        type="button"
                                                        onClick={() => setSelectedPlanIdx(i)}
                                                        className={`px-2 py-1 text-xs font-semibold rounded border transition-colors cursor-pointer tabular-nums ${
                                                            i === planIdx
                                                                ? 'bg-teal-700 text-white border-teal-700'
                                                                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                                        }`}
                                                    >
                                                        {i === 0 ? '최근 · ' : ''}{plan.establishedDate || '날짜 없음'} · {plan.registrant || '등록자 없음'} · {plan.managementCategory}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    <div className="bg-white rounded-lg p-4 border border-slate-200 space-y-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                        <div className="text-xs font-bold text-slate-900">
                                            장단기 목표 (Q열)
                                        </div>
                                        {goalSplit ? (
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs text-slate-700 leading-relaxed">
                                                    <div className="text-[11px] font-bold text-teal-800 mb-1">장기목표</div>
                                                    <div className="whitespace-pre-wrap">{goalLong}</div>
                                                </div>
                                                <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs text-slate-700 leading-relaxed">
                                                    <div className="text-[11px] font-bold text-teal-800 mb-1">단기목표</div>
                                                    <div className="whitespace-pre-wrap">{goalShort}</div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs text-slate-700 leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto custom-scrollbar">
                                                {goalRaw || '기록된 목표가 없습니다.'}
                                            </div>
                                        )}
                                    </div>

                                    <div className="bg-white rounded-lg p-4 border border-slate-200 space-y-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                        <div className="text-xs font-bold text-slate-900">
                                            ISP 결과 (P열 원문)
                                        </div>
                                        <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs text-slate-700 leading-relaxed max-h-32 overflow-y-auto whitespace-pre-wrap custom-scrollbar">
                                            {dispIspText || '기록된 ISP 결과 내용이 없습니다.'}
                                        </div>
                                    </div>

                                    <div className="bg-white rounded-lg p-4 border border-slate-200 space-y-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-900">
                                                미충족 욕구 (상태평가 1점 이상)
                                            </span>
                                            {dispZeroNeeds.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setShowZeroNeeds(!showZeroNeeds)}
                                                    className="text-xs font-semibold text-teal-700 hover:underline cursor-pointer tabular-nums"
                                                >
                                                    {showZeroNeeds ? '0점 영역 접기' : `0점 영역 (${dispZeroNeeds.length}) 보기`}
                                                </button>
                                            )}
                                        </div>

                                        {dispNeeds.length === 0 ? (
                                            <div className="text-xs text-slate-500 py-1">
                                                상태평가 기록이 없거나 1점 이상 항목이 없습니다.
                                            </div>
                                        ) : (
                                            <div className="flex flex-wrap gap-2">
                                                {dispNeeds.map((item, idx) => (
                                                    <span
                                                        key={idx}
                                                        className="bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold px-2 py-1 rounded tabular-nums"
                                                    >
                                                        {item.label} ({item.score})
                                                    </span>
                                                ))}
                                            </div>
                                        )}

                                        {showZeroNeeds && dispZeroNeeds.length > 0 && (
                                            <div className="mt-2 pt-2 border-t border-slate-200 flex flex-wrap gap-1">
                                                {dispZeroNeeds.map((item, idx) => (
                                                    <span
                                                        key={idx}
                                                        className="bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-medium px-2 py-1 rounded tabular-nums"
                                                    >
                                                        {item.label} (0)
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="space-y-4 pl-0 md:pl-4 pt-4 md:pt-0">
                                    <div className="bg-white rounded-lg p-4 border border-slate-200 space-y-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-900">
                                                개입 내역 (개별상담 + 자원조정)
                                            </span>
                                            <span className="text-xs font-semibold text-slate-600 tabular-nums">
                                                총 {selectedMember.totalInterventionCount}건 (개별 {selectedMember.individualCount} · 자원 {selectedMember.resourceCount})
                                            </span>
                                        </div>

                                        <div className="divide-y divide-slate-200 border border-slate-200 rounded max-h-[360px] overflow-y-auto custom-scrollbar">
                                            {selectedMember.filteredSessions.length === 0 ? (
                                                <div className="bg-slate-50 p-4 text-center text-xs text-slate-500">
                                                    선택 기간 내 개입 내역이 없습니다 (개입 없음).
                                                </div>
                                            ) : (
                                                selectedMember.filteredSessions.map((session, idx) => {
                                                    const isDetailOpen = Boolean(expandedSessionIdx[idx]);
                                                    const isAbsent = session.absent;

                                                    return (
                                                        <div
                                                            key={idx}
                                                            className={`p-3 transition-colors ${
                                                                isAbsent
                                                                    ? 'bg-slate-50 text-slate-500'
                                                                    : 'bg-white'
                                                            }`}
                                                        >
                                                            <div className="flex items-center gap-2 text-xs">
                                                                <span className="font-semibold text-slate-800 w-20 shrink-0 tabular-nums">
                                                                    {session.date}
                                                                </span>

                                                                <span className={`text-[11px] font-semibold px-2 py-1 rounded ${
                                                                    session.category === 'individual'
                                                                        ? 'bg-teal-50 text-teal-800'
                                                                        : 'bg-slate-100 text-slate-700'
                                                                }`}>
                                                                    {session.category === 'individual' ? '개별' : '자원'}
                                                                </span>

                                                                <span className="text-xs text-slate-600 shrink-0">
                                                                    {session.rawType || session.type}
                                                                </span>

                                                                {isAbsent && (
                                                                    <span className="text-[11px] font-semibold px-2 py-1 rounded bg-slate-200 text-slate-700">
                                                                        부재
                                                                    </span>
                                                                )}

                                                                {session.emergency && (
                                                                    <span className="text-[11px] font-semibold px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                                                        응급
                                                                    </span>
                                                                )}

                                                                <span className="text-xs text-slate-700 truncate flex-1" title={session.topic}>
                                                                    {session.topic || '상담 진행'}
                                                                </span>

                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleSessionDetail(idx)}
                                                                    className={`shrink-0 text-[11px] font-semibold px-2 py-1 rounded border transition-colors cursor-pointer ${
                                                                        isDetailOpen
                                                                            ? 'bg-teal-700 text-white border-teal-700'
                                                                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                                                    }`}
                                                                >
                                                                    {isDetailOpen ? '상세 닫기' : '상세 보기'}
                                                                </button>
                                                            </div>

                                                            {isDetailOpen && (
                                                                <div className="mt-2 pt-2 border-t border-slate-200 text-xs text-slate-600 space-y-1 bg-slate-50 p-3 rounded">
                                                                    {session.content && (
                                                                        <div>
                                                                            <span className="font-bold text-slate-800">상담내용: </span>
                                                                            <span className="whitespace-pre-wrap">{session.content}</span>
                                                                        </div>
                                                                    )}
                                                                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-600">
                                                                        {session.problemArea && <span><b>문제영역:</b> {session.problemArea}</span>}
                                                                        {session.needItem && <span><b>욕구항목:</b> {session.needItem}</span>}
                                                                        <span><b>상담자:</b> {session.counselor}</span>
                                                                        {isAbsent && <span className="text-amber-800 font-semibold">부재(노쇼) 건은 건수에 포함되며 적절성 판정에서는 제외됩니다.</span>}
                                                                    </div>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </div>

                                    <div className="bg-white rounded-lg p-4 border border-slate-200 space-y-2" style={isFullscreen ? { padding: '20px' } : undefined}>
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs font-bold text-slate-900">
                                                적절성 판정
                                            </span>
                                            {selectedMember.isExcessive && (
                                                <span className="text-[11px] font-semibold px-2 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                                    과다 개입 (참고)
                                                </span>
                                            )}
                                        </div>

                                        <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs text-slate-700 leading-relaxed">
                                            <p>{selectedMember.suitabilityEval.verdictText}</p>

                                            {selectedMember.suitabilityEval.monthlyAchievements.length > 0 && (
                                                <div className="mt-3 pt-2 border-t border-slate-200">
                                                    <span className="block text-xs font-bold text-slate-800 mb-2 tabular-nums">
                                                        월별 개입 달성 현황 (목표 월 {selectedMember.suitabilityEval.targetMonthly}회)
                                                    </span>
                                                    <div className="flex flex-wrap gap-2 tabular-nums">
                                                        {selectedMember.suitabilityEval.monthlyAchievements.map(m => (
                                                            <div
                                                                key={m.yearMonth}
                                                                className={`px-2 py-1 rounded text-[11px] font-semibold border ${
                                                                    m.achieved
                                                                        ? 'bg-teal-50 text-teal-800 border-teal-200'
                                                                        : 'bg-amber-50 text-amber-800 border-amber-200'
                                                                }`}
                                                            >
                                                                {m.yearMonth.slice(5)}월: {m.actual}회 ({m.achieved ? '달성' : '미달'})
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div className="px-4 pb-4" style={isFullscreen ? { padding: '0 20px 20px 20px' } : undefined}>
                                <div className="bg-slate-50 rounded-lg p-4 border border-slate-200 space-y-3" style={isFullscreen ? { padding: '20px' } : undefined}>
                                    <div className="text-xs font-bold text-slate-900">
                                        수퍼비전 코멘트
                                    </div>

                                    <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar">
                                        {currentMemberComments.length === 0 ? (
                                            <div className="text-xs text-slate-500 bg-white p-3 rounded border border-slate-200">
                                                등록된 수퍼비전 코멘트가 없습니다. 회의 중 논의 내용을 작성하세요.
                                            </div>
                                        ) : (
                                            currentMemberComments.map(c => {
                                                const isAuthor = Boolean(currentUser && c.authorId && c.authorId === currentUser.id);
                                                const isEditing = editingCommentId === c.id;

                                                return (
                                                    <div key={c.id} className="bg-white border border-slate-200 rounded p-3 text-xs text-slate-700 space-y-1">
                                                        <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                                                            <span className="font-bold text-slate-800">{c.author}</span>
                                                            <span>{c.createdAt ? c.createdAt.slice(0, 16).replace('T', ' ') : ''}</span>
                                                        </div>

                                                        {isEditing ? (
                                                            <div className="space-y-2 pt-1">
                                                                <textarea
                                                                    value={editingText}
                                                                    onChange={e => setEditingText(e.target.value)}
                                                                    className="w-full text-xs p-2 border border-slate-300 rounded focus:outline-none focus:border-teal-700"
                                                                    rows={2}
                                                                />
                                                                <div className="flex justify-end gap-2">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleUpdateComment(c.id)}
                                                                        className="px-3 py-1 bg-teal-700 text-white text-xs font-semibold rounded"
                                                                    >
                                                                        수정완료
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setEditingCommentId(null)}
                                                                        className="px-3 py-1 bg-slate-200 text-slate-700 text-xs font-semibold rounded"
                                                                    >
                                                                        취소
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <div className="flex items-start justify-between gap-2">
                                                                <p className="whitespace-pre-wrap leading-relaxed flex-1">{c.text}</p>
                                                                {(isAuthor || currentUser?.role === 'admin') && (
                                                                    <div className="flex items-center gap-2 shrink-0">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => {
                                                                                setEditingCommentId(c.id);
                                                                                setEditingText(c.text);
                                                                            }}
                                                                            className="text-slate-500 hover:text-teal-700"
                                                                            title="수정"
                                                                        >
                                                                            <Edit3 size={12} />
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleDeleteComment(c.id)}
                                                                            className="text-slate-500 hover:text-rose-600"
                                                                            title="삭제"
                                                                        >
                                                                            <Trash2 size={12} />
                                                                        </button>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>

                                    <div className="pt-1 space-y-2">
                                        {commentError && (
                                            <div role="alert" className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
                                                {commentError}
                                            </div>
                                        )}
                                        <textarea
                                            value={commentInput}
                                            onChange={e => setCommentInput(e.target.value)}
                                            onKeyDown={e => {
                                                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                                    e.preventDefault();
                                                    handleSaveComment();
                                                }
                                            }}
                                            placeholder="회의 중 논의 내용을 적어 주세요 (Ctrl+Enter로 저장)"
                                            rows={4}
                                            style={isFullscreen ? { height: '220px' } : undefined}
                                            className="w-full bg-white border border-slate-300 rounded p-3 text-xs leading-relaxed focus:outline-none focus:border-teal-700 placeholder:text-slate-400"
                                        />
                                        <div className="flex items-center justify-between">
                                            <span className="text-xs text-slate-500 tabular-nums">
                                                {commentInput.length}자 · 저장 없이 대상자를 바꿔도 작성 중인 내용은 유지됩니다
                                            </span>
                                            <button
                                                type="button"
                                                onClick={handleSaveComment}
                                                disabled={isSavingComment || !commentInput.trim()}
                                                className="font-semibold text-xs px-4 py-2 rounded shrink-0 transition-colors cursor-pointer bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white"
                                            >
                                                {isSavingComment ? '저장 중...' : savedFlash ? '저장됨' : '수퍼비전 저장'}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </>
                    ) : (
                        <div className="py-24 text-center text-xs text-slate-500">
                            좌측 목록에서 브리핑할 대상자를 선택하세요.
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default BriefingTab;
