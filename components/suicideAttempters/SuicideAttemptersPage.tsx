
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { SuicideAttempterReferral, User, ReferralNote, Attachment } from '../../types';
import { apiClient } from '../../services/apiClient';
import PageContainer from '../layout/PageContainer';
import SuicideAttempterTable from './SuicideAttempterTable';
import SuicideAttempterFormModal from './SuicideAttempterFormModal';
import SuicideMailReviewInbox from '../home/SuicideMailReviewInbox';
import NotesModal from '../common/NotesModal';
import DocumentAttachmentModal from '../common/document-modal/DocumentAttachmentModal';
import { Plus, Search, Filter, Trash2, FileText, Paperclip, Calendar, UserCheck, Activity } from 'lucide-react';
import { INFO_TARGET_OPTIONS, PROCESSING_STATUS_OPTIONS } from '../../constants';
import { getOrgConfig, getRegions, getTeams } from '../../services/orgConfig';
import {
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    shouldMaskDestroyedSuicideRecord,
} from '../../shared/suicideAccess';
import {
    isSummarySuicideReferral,
    mergeFullSuicideReferralIntoList,
    normalizeFullSuicideReferral,
} from '../../utils/clientIdentity';

import _ from 'lodash';
declare const google: any;

interface SuicideAttemptersPageProps {
    allReferrals: SuicideAttempterReferral[];
    setAllReferrals: React.Dispatch<React.SetStateAction<SuicideAttempterReferral[]>>;
    onAddNewSAReferral: (newReferral: Omit<SuicideAttempterReferral, 'uid' | 'notes' | 'attachments'> & { uid: string, notes: ReferralNote[], attachments: Attachment[] }) => void;
    onUpdateSAReferral: (updatedReferral: SuicideAttempterReferral) => Promise<SuicideAttempterReferral>;
    onDeleteSAReferral: (uid: string) => Promise<boolean> | void;
    showToast: (message: string) => void;
    currentUser: User;
    users: User[];
    onTransferToReferral?: (sa: SuicideAttempterReferral) => void;
    suicideMailCandidates?: any[];
    mailIntakeEnabled?: boolean;
    onDismissSuicideCandidate?: (id: string) => void;
    onRegisterSuicideCandidate?: (candidate: any) => void;
    onSuicideCandidateUpdated?: (item: any) => void;
    onRefreshSuicideCandidates?: () => void | Promise<void>;
    initialFormData?: (Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null;
    onInitialFormConsumed?: () => void;
}

const SuicideAttemptersPage: React.FC<SuicideAttemptersPageProps> = ({
    allReferrals,
    setAllReferrals,
    onAddNewSAReferral,
    onUpdateSAReferral,
    onDeleteSAReferral,
    showToast,
    currentUser,
    users,
    onTransferToReferral,
    suicideMailCandidates = [],
    mailIntakeEnabled = true,
    onDismissSuicideCandidate,
    onRegisterSuicideCandidate,
    onSuicideCandidateUpdated,
    onRefreshSuicideCandidates,
    initialFormData = null,
    onInitialFormConsumed,
}) => {
    const [searchInput, setSearchInput] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    // Filters
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [agencyFilter, setAgencyFilter] = useState('all');
    const [targetFilter, setTargetFilter] = useState('all');
    const [regionFilter, setRegionFilter] = useState('all');
    const [assigneeFilter, setAssigneeFilter] = useState('all');
    const [processingStatusFilter, setProcessingStatusFilter] = useState('all');
    const [showFilters, setShowFilters] = useState(false); // Mobile filter toggle

    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [modalInitialData, setModalInitialData] = useState<(Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null>(null);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [editingReferral, setEditingReferral] = useState<SuicideAttempterReferral | null>(null);
    const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
    const [selectedReferralForNotes, setSelectedReferralForNotes] = useState<SuicideAttempterReferral | null>(null);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [isAttachmentModalOpen, setIsAttachmentModalOpen] = useState(false);
    const [selectedReferralForAttachment, setSelectedReferralForAttachment] = useState<SuicideAttempterReferral | null>(null);
    const allReferralsRef = useRef<SuicideAttempterReferral[]>(allReferrals);
    useEffect(() => {
        allReferralsRef.current = allReferrals;
    }, [allReferrals]);
    const inFlightHydrationRef = useRef(new Map<string, Promise<SuicideAttempterReferral>>());

    const ensureFullSuicideRecord = useCallback(async (uid: string): Promise<SuicideAttempterReferral | null> => {
        const current = allReferralsRef.current.find(r => r.uid === uid);
        if (!current) return null;
        if (!isSummarySuicideReferral(current)) return current;
        if (!apiClient.isAvailable() || typeof apiClient.getSuicideAttempter !== 'function') {
            return current;
        }
        let pending = inFlightHydrationRef.current.get(uid);
        if (!pending) {
            pending = apiClient.getSuicideAttempter(uid).then(loaded => {
                const full = normalizeFullSuicideReferral(loaded);
                allReferralsRef.current = mergeFullSuicideReferralIntoList(allReferralsRef.current, full);
                setAllReferrals(prev => mergeFullSuicideReferralIntoList(prev, full));
                return full;
            }).finally(() => {
                inFlightHydrationRef.current.delete(uid);
            });
            inFlightHydrationRef.current.set(uid, pending);
        }
        try {
            return await pending;
        } catch (err: any) {
            showToast(`상세 기록을 불러오지 못했습니다: ${err?.message || '네트워크 오류'}`);
            return null;
        }
    }, [setAllReferrals, showToast]);

    const debouncedSetSearchTerm = useMemo(() => _.debounce((value: string) => setSearchTerm(value), 300), []);

    const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const { value } = e.target;
        setSearchInput(value);
        debouncedSetSearchTerm(value);
    }, [debouncedSetSearchTerm]);

    const agencyOptions = useMemo(() => {
        const agencies = allReferrals
            .map(r => r.requestAgency)
            .filter(Boolean)
            .map(a => a.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|\p{Emoji_Presentation}|\p{Emoji}\uFE0F/gu, '').trim());
        return Array.from(new Set(agencies)).sort();
    }, [allReferrals]);

    const assigneeOptions = useMemo(() => {
        const assignees = allReferrals.map(r => r.assignee).filter(Boolean);
        return Array.from(new Set(assignees)).sort();
    }, [allReferrals]);

    const orgCfg = getOrgConfig();
    const suicideAccessScope = normalizeSuicideAccessScope(orgCfg?.suicideAccessScope);
    const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(orgCfg?.anonymizeDestroyedSuicide);
    const configuredTeams = getTeams();

    const filteredReferrals = useMemo(() => {
        const lowerSearch = searchTerm.toLowerCase();
        return allReferrals.filter(item => {
            const isMasked = shouldMaskDestroyedSuicideRecord(item, anonymizeDestroyed);
            const matchesSearch = !lowerSearch
                ? true
                : isMasked
                    ? Boolean((item.sn && item.sn.toLowerCase().includes(lowerSearch)) || (item.uid && item.uid.toLowerCase().includes(lowerSearch)))
                    : (item.name.toLowerCase().includes(lowerSearch) || Boolean(item.sn && item.sn.toLowerCase().includes(lowerSearch)));
            let matchesAgency = agencyFilter === 'all';
            if (!matchesAgency) {
                const agency = item.requestAgency || '';
                if (agencyFilter === 'police') matchesAgency = agency.includes('경찰');
                else if (agencyFilter === 'fire') matchesAgency = agency.includes('소방');
                else if (agencyFilter === 'medical') matchesAgency = agency.includes('의료') || agency.includes('병원');
                else if (agencyFilter === 'etc') matchesAgency = !agency.includes('경찰') && !agency.includes('소방') && !agency.includes('의료') && !agency.includes('병원');
                else matchesAgency = agency.includes(agencyFilter);
            }
            const matchesTarget = targetFilter === 'all' || item.infoTarget === targetFilter;
            const matchesRegion = regionFilter === 'all' || item.region === regionFilter;
            const matchesAssignee = assigneeFilter === 'all' || item.assignee === assigneeFilter;
            const matchesStatus = processingStatusFilter === 'all' || item.processingStatus === processingStatusFilter;
            const matchesDate = (!startDate || item.receiptDate >= startDate) && (!endDate || item.receiptDate <= endDate);
            return matchesSearch && matchesAgency && matchesTarget && matchesRegion && matchesAssignee && matchesStatus && matchesDate;
        }).sort((a, b) => new Date(b.receiptDate).getTime() - new Date(a.receiptDate).getTime());
    }, [allReferrals, searchTerm, agencyFilter, targetFilter, regionFilter, assigneeFilter, processingStatusFilter, startDate, endDate, anonymizeDestroyed]);

    const handleToggleSelect = useCallback((id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    useEffect(() => {
        const visible = new Set(filteredReferrals.map(r => r.uid));
        setSelectedIds(prev => {
            const kept = new Set([...prev].filter(id => visible.has(id)));
            return kept.size === prev.size ? prev : kept;
        });
    }, [filteredReferrals]);

    const handleToggleSelectAll = useCallback(() => {
        setSelectedIds(prev => {
            const allVisibleSelected = filteredReferrals.length > 0 && filteredReferrals.every(r => prev.has(r.uid));
            return allVisibleSelected ? new Set() : new Set(filteredReferrals.map(r => r.uid));
        });
    }, [filteredReferrals]);

    const handleDeleteSelected = useCallback(async () => {
        if (selectedIds.size === 0) return;
        if (!confirm(`선택한 ${selectedIds.size}건의 데이터를 삭제하시겠습니까?`)) return;

        const idsToDelete = Array.from(selectedIds);
        try {
            if (apiClient.isAvailable()) {
                await apiClient.deleteSuicideAttemptersBulk(idsToDelete as string[]);
                showToast(`${idsToDelete.length}건이 삭제되었습니다.`);
                setAllReferrals(prev => prev.filter(r => !selectedIds.has(r.uid)));
                setSelectedIds(new Set());
            } else {
                // Background GAS fallback if needed, though apiClient handles mapping
                setAllReferrals(prev => prev.filter(r => !selectedIds.has(r.uid)));
                setSelectedIds(new Set());
                showToast("로컬 삭제 완료 (API 서버 연결 없음)");
            }
        } catch (err) {
            console.error("Bulk delete error:", err);
            alert("삭제 중 오류가 발생했습니다: " + err);
        }
    }, [selectedIds, setAllReferrals, showToast, currentUser.name]);

    const handleOpenAddModal = useCallback(() => {
        setModalInitialData(null);
        setIsAddModalOpen(true);
    }, []);
    const handleCloseAddModal = useCallback(() => {
        setModalInitialData(null);
        setIsAddModalOpen(false);
    }, []);

    useEffect(() => {
        if (!initialFormData) return;
        setModalInitialData(initialFormData);
        setIsAddModalOpen(true);
        onInitialFormConsumed?.();
    }, [initialFormData, onInitialFormConsumed]);

    const handleEdit = useCallback(async (item: SuicideAttempterReferral) => {
        const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
        if (!resolved) return;
        setEditingReferral(resolved);
        setIsEditModalOpen(true);
    }, [ensureFullSuicideRecord]);

    const handleOpenNotes = useCallback(async (item: SuicideAttempterReferral) => {
        const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
        if (!resolved) return;
        setSelectedReferralForNotes(resolved);
        setIsNotesModalOpen(true);
    }, [ensureFullSuicideRecord]);

    const handleOpenAttachments = useCallback(async (item: SuicideAttempterReferral) => {
        const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
        if (!resolved) return;
        setSelectedReferralForAttachment(resolved);
        setIsAttachmentModalOpen(true);
    }, [ensureFullSuicideRecord]);

    const handleTransferToReferralResolved = useCallback(async (item: SuicideAttempterReferral) => {
        if (!onTransferToReferral) return;
        const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
        if (!resolved) return;
        onTransferToReferral(resolved);
    }, [onTransferToReferral, ensureFullSuicideRecord]);

    const saveReferralChange = useCallback(async (uid: string, change: Partial<SuicideAttempterReferral>): Promise<SuicideAttempterReferral> => {
        const current = allReferralsRef.current.find(r => r.uid === uid) || allReferrals.find(r => r.uid === uid);
        if (!apiClient.isAvailable()) {
            return onUpdateSAReferral({ ...current, ...change } as SuicideAttempterReferral);
        }
        try {
            const sanitizedChange: Partial<SuicideAttempterReferral> = { ...change };
            if (sanitizedChange.attachments) {
                sanitizedChange.attachments = sanitizedChange.attachments.map(att => {
                    const { content, data, ...rest } = att as any;
                    return rest;
                });
            }
            if (current?.version !== undefined && sanitizedChange.version === undefined) {
                sanitizedChange.version = current.version;
            }
            const res = await apiClient.patchSuicideAttempter(uid, sanitizedChange);
            const savedRecord = res?.record ? { ...current, ...res.record } as SuicideAttempterReferral : { ...current, ...change } as SuicideAttempterReferral;
            allReferralsRef.current = allReferralsRef.current.map(r => r.uid === uid ? savedRecord : r);
            setAllReferrals(prev => prev.map(r => r.uid === uid ? savedRecord : r));
            setSelectedReferralForNotes(prev => (prev && prev.uid === uid ? savedRecord : prev));
            setSelectedReferralForAttachment(prev => (prev && prev.uid === uid ? savedRecord : prev));
            setEditingReferral(prev => (prev && prev.uid === uid ? savedRecord : prev));
            return savedRecord;
        } catch (error: any) {
            console.error('[SuicideAttemptersPage] saveReferralChange error:', error);
            if (error?.status === 409) {
                showToast('저장 실패: 다른 직원이 먼저 수정한 항목입니다. 새로고침 후 다시 시도해주세요.');
            } else {
                showToast(`저장 실패: ${error instanceof Error ? error.message : '서버 오류'} (변경 내용이 저장되지 않았습니다)`);
            }
            throw error;
        }
    }, [allReferrals, onUpdateSAReferral, setAllReferrals, showToast]);

    const handleUpdateNotes = useCallback((uid: string, updatedNotes: ReferralNote[]) =>
        saveReferralChange(uid, { notes: updatedNotes }),
    [saveReferralChange]);

    const handleUpdateAttachments = useCallback((uid: string, updatedAttachments: Attachment[]) => {
        return saveReferralChange(uid, { attachments: updatedAttachments });
    }, [saveReferralChange]);

    const handleUpdateField = useCallback((uid: string, field: keyof SuicideAttempterReferral, value: any) => {
        return saveReferralChange(uid, { [field]: value });
    }, [saveReferralChange]);

    const headerContent = (
        <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 bg-indigo-50 border border-indigo-100 px-3 py-1 rounded-full shadow-sm">
                <span className="text-[10px] font-black text-indigo-600 uppercase tracking-tighter">Total</span>
                <span className="text-xs font-black text-indigo-900">{allReferrals.length}</span>
                <div className="w-[1px] h-3 bg-indigo-200 mx-0.5"></div>
                <span className="text-[10px] font-black text-emerald-600 uppercase tracking-tighter">Filt</span>
                <span className="text-xs font-black text-emerald-900">{filteredReferrals.length}</span>
            </div>
        </div>
    );

    const titlePrefix = (
        <button
            onClick={handleOpenAddModal}
            className="px-4 py-2 bg-black text-white rounded-xl shadow-lg hover:bg-slate-800 transition-all active:scale-95 flex items-center justify-center gap-2 -ml-1 md:-ml-2"
            title="신규 대상자 등록"
        >
            <Plus size={18} />
            <span className="text-xs font-black">신규 등록</span>
        </button>
    );

    return (
        <PageContainer
            title={(
                <div className="flex items-center gap-3">
                    {titlePrefix}
                    <span>자살시도자 관리</span>
                </div>
            )}
            subtitle="자살시도자 응급개입 대장"
            headerContent={headerContent}
        >
            <div className="space-y-2 md:space-y-3">
                {onDismissSuicideCandidate && onRegisterSuicideCandidate && (
                    <SuicideMailReviewInbox
                        candidates={suicideMailCandidates}
                        mailIntakeEnabled={mailIntakeEnabled}
                        showWhenEmpty={true}
                        onDismiss={onDismissSuicideCandidate}
                        onRegisterToLedger={onRegisterSuicideCandidate}
                        currentUser={currentUser}
                        users={users}
                        suicideAccessScope={suicideAccessScope}
                        onItemUpdated={onSuicideCandidateUpdated}
                        onRefreshComplete={onRefreshSuicideCandidates}
                        showToast={showToast}
                    />
                )}
                <div className="flex items-center justify-between px-2">
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setShowFilters(!showFilters)}
                            className={`flex items-center gap-2 px-[var(--space-3)] py-[var(--space-2)] rounded-xl font-black text-[10px] md:text-[10px] transition-all border ${showFilters ? 'bg-indigo-600 text-white border-indigo-700 shadow-md' : 'bg-white text-indigo-500 border-indigo-100 hover:bg-indigo-50'}`}
                        >
                            <Filter size={14} />
                            <span>{showFilters ? '필터 검색 닫기' : '상세 필터 검색'}</span>
                        </button>
                    </div>
                    {currentUser.role === 'admin' && selectedIds.size > 0 && (
                        <button
                            onClick={handleDeleteSelected}
                            className="bg-rose-500 hover:bg-rose-600 text-white px-3 py-2 rounded-xl font-black text-[10px] shadow-lg shadow-rose-200 flex items-center gap-2 transition-all active:scale-95"
                        >
                            <Trash2 size={14} />
                            <span>{selectedIds.size}건 삭제</span>
                        </button>
                    )}
                </div>

                <div className={`${showFilters ? 'grid' : 'hidden'} lg:grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-[var(--space-3)] p-[var(--space-3)] bg-white rounded-2xl border border-slate-100 shadow-lg transition-all`}>
                    {/* Compact Search */}
                    <div className="flex flex-col gap-1 col-span-2 md:col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">대상자 검색</label>
                        <div className="relative group">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-300 group-focus-within:text-indigo-500 transition-colors" />
                            <input
                                type="text"
                                className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-100 rounded-xl text-[length:var(--font-base)] font-bold text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-4 focus:ring-indigo-50 focus:border-indigo-400 transition-all font-sans"
                                placeholder="이름..."
                                value={searchInput}
                                onChange={handleSearchChange}
                            />
                        </div>
                    </div>
                    {/* Compact Date Range */}
                    <div className="col-span-2 md:col-span-1 lg:col-span-1 flex flex-col gap-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">접수 기간</label>
                        <div className="flex items-center gap-1 bg-slate-50/80 px-2 py-1.5 rounded-xl border border-slate-100 shadow-inner">
                            <input type="date" className="bg-transparent border-none focus:ring-0 text-[length:var(--font-base)] font-black text-slate-700 p-0 flex-1 min-w-0 font-sans" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                            <span className="text-slate-300">~</span>
                            <input type="date" className="bg-transparent border-none focus:ring-0 text-[length:var(--font-base)] font-black text-slate-700 p-0 flex-1 min-w-0 font-sans" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                        </div>
                    </div>
                    {/* Optimized Agency & Target Filters */}
                    <div className="flex flex-col gap-1 col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">의뢰 기관</label>
                        <select
                            value={agencyFilter}
                            onChange={(e) => setAgencyFilter(e.target.value)}
                            className="w-full bg-slate-50/80 border border-slate-100 text-slate-700 text-[length:var(--font-base)] font-black rounded-xl px-3 py-2 appearance-none focus:ring-4 focus:ring-indigo-50/30 outline-none font-sans cursor-pointer hover:bg-white transition-all shadow-sm"
                        >
                            <option value="all">📁 전체 기관</option>
                            <option value="police">🚨 경찰</option>
                            <option value="fire">🚑 소방</option>
                            <option value="medical">🏥 의료기관</option>
                            <option value="etc">🏠 본인/기타</option>
                            {/* Dynamically detected agencies if any */}
                            {allReferrals.length > 0 && agencyOptions
                                .filter(opt => !['경찰', '소방', '의료', '의료기관', '본인', '기타'].some(k => opt.includes(k)))
                                .map(opt => <option key={opt} value={opt}>📍 {opt}</option>)}
                        </select>
                    </div>
                    {/* Compact Assignee */}
                    <div className="flex flex-col gap-1 col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">담당자</label>
                        <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className="w-full bg-slate-50/80 border border-slate-100 text-slate-700 text-[length:var(--font-base)] font-black rounded-xl px-3 py-2 appearance-none focus:ring-4 focus:ring-indigo-50/30 outline-none font-sans">
                            <option value="all">전체</option>
                            {assigneeOptions.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                    </div>
                    {/* Compact Target */}
                    <div className="flex flex-col gap-1 col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">구분</label>
                        <select value={targetFilter} onChange={(e) => setTargetFilter(e.target.value)} className="w-full bg-slate-50/80 border border-slate-100 text-slate-700 text-[length:var(--font-base)] font-black rounded-xl px-3 py-2 appearance-none focus:ring-4 focus:ring-indigo-50/30 outline-none font-sans">
                            <option value="all">전체</option>
                            {INFO_TARGET_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                    </div>
                    {/* Compact Region */}
                    <div className="flex flex-col gap-1 col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">지역</label>
                        <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)} className="w-full bg-slate-50/80 border border-slate-100 text-slate-700 text-[length:var(--font-base)] font-black rounded-xl px-3 py-2 appearance-none focus:ring-4 focus:ring-indigo-50/30 outline-none font-sans">
                            <option value="all">전체</option>
                            {getRegions().map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                    </div>
                    {/* Compact Processing Status */}
                    <div className="flex flex-col gap-1 col-span-1">
                        <label className="text-[length:var(--font-xs)] font-black text-slate-400 uppercase ml-1">조치 결과</label>
                        <select value={processingStatusFilter} onChange={(e) => setProcessingStatusFilter(e.target.value)} className="w-full bg-slate-50/80 border border-slate-100 text-slate-700 text-[length:var(--font-base)] font-black rounded-xl px-3 py-2 appearance-none focus:ring-4 focus:ring-indigo-50/30 outline-none font-sans">
                            <option value="all">전체 내역</option>
                            {PROCESSING_STATUS_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                    </div>
                </div>
            </div>

            <div className="overflow-y-auto max-h-[72vh] custom-scrollbar pr-[var(--space-3)] pb-[var(--space-5)]">
                <SuicideAttempterTable
                    data={filteredReferrals}
                    onEdit={handleEdit}
                    onOpenNotes={handleOpenNotes}
                    selectedIds={selectedIds}
                    onToggleSelect={handleToggleSelect}
                    onToggleSelectAll={handleToggleSelectAll}
                    onOpenAttachments={handleOpenAttachments}
                    onUpdateField={handleUpdateField}
                    currentUser={currentUser}
                    users={users}
                    suicideAccessScope={suicideAccessScope}
                    anonymizeDestroyed={anonymizeDestroyed}
                    onTransferToReferral={onTransferToReferral ? handleTransferToReferralResolved : undefined}
                    onEnsureFullRecord={ensureFullSuicideRecord}
                />
            </div>

            <div className="mt-4 flex items-center justify-between px-[var(--space-5)] py-[var(--space-3)] bg-white/50 backdrop-blur-sm rounded-3xl border border-slate-100">
                <div className="text-[length:var(--font-base)] font-black text-slate-400">
                    Showing <span className="text-slate-900">All</span> of <span className="text-slate-900">{filteredReferrals.length}</span> records
                </div>
            </div>

            {isAddModalOpen && (
                <SuicideAttempterFormModal
                    isOpen={isAddModalOpen}
                    onClose={handleCloseAddModal}
                    onSubmit={onAddNewSAReferral}
                    initialData={modalInitialData}
                    currentUser={currentUser}
                    isEditing={false}
                    allReferrals={allReferrals}
                    showToast={showToast}
                    users={users}
                    teams={configuredTeams}
                    suicideAccessScope={suicideAccessScope}
                    anonymizeDestroyed={anonymizeDestroyed}
                />
            )}

            {isEditModalOpen && editingReferral && (
                <SuicideAttempterFormModal
                    isOpen={isEditModalOpen}
                    onClose={() => { setEditingReferral(null); setIsEditModalOpen(false); }}
                    onSubmit={onUpdateSAReferral}
                    onDelete={onDeleteSAReferral}
                    referralData={editingReferral}
                    currentUser={currentUser}
                    isEditing={true}
                    allReferrals={allReferrals}
                    showToast={showToast}
                    users={users}
                    teams={configuredTeams}
                    suicideAccessScope={suicideAccessScope}
                    anonymizeDestroyed={anonymizeDestroyed}
                />
            )}

            {isNotesModalOpen && selectedReferralForNotes && !shouldMaskDestroyedSuicideRecord(selectedReferralForNotes, anonymizeDestroyed) && (
                <NotesModal
                    isOpen={isNotesModalOpen}
                    onClose={() => { setSelectedReferralForNotes(null); setIsNotesModalOpen(false); }}
                    onUpdateNotes={(updated) => handleUpdateNotes(selectedReferralForNotes.uid, updated)}
                    currentUser={currentUser}
                    patientName={selectedReferralForNotes.name}
                    referralId={selectedReferralForNotes.uid}
                    initialNotes={selectedReferralForNotes.notes || []}
                />
            )}

            {isAttachmentModalOpen && selectedReferralForAttachment && (
                <DocumentAttachmentModal
                    isOpen={isAttachmentModalOpen}
                    onClose={() => setIsAttachmentModalOpen(false)}
                    referralId={selectedReferralForAttachment.uid}
                    currentUser={currentUser}
                    onUpdateAttachments={(updated) => handleUpdateAttachments(selectedReferralForAttachment.uid, updated)}
                    initialAttachments={selectedReferralForAttachment.attachments || []}
                    initialNotes={shouldMaskDestroyedSuicideRecord(selectedReferralForAttachment, anonymizeDestroyed) ? [] : (selectedReferralForAttachment.notes || [])}
                    onUpdateNotes={(updated) => handleUpdateNotes(selectedReferralForAttachment.uid, updated)}
                    folderType="suicideAttempter"
                    referralName={shouldMaskDestroyedSuicideRecord(selectedReferralForAttachment, anonymizeDestroyed) ? (selectedReferralForAttachment.sn || selectedReferralForAttachment.uid) : selectedReferralForAttachment.name}
                />
            )}
        </PageContainer>
    );
};

export default SuicideAttemptersPage;
