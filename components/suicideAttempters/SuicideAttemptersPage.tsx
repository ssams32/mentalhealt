import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { SuicideAttempterReferral, User, ReferralNote, Attachment } from '../../types';
import { apiClient } from '../../services/apiClient';
import PageContainer from '../layout/PageContainer';
import SuicideAttempterTable from './SuicideAttempterTable';
import SuicideAttempterFormModal from './SuicideAttempterFormModal';
import SuicideExcelGrid from './SuicideExcelGrid';
import SuicideMonthlyStatsTab from './SuicideMonthlyStatsTab';
import SuicideShareModal from './SuicideShareModal';
import SuicideMailReviewInbox from '../home/SuicideMailReviewInbox';
import NotesModal from '../common/NotesModal';
import DocumentAttachmentModal from '../common/document-modal/DocumentAttachmentModal';
import {
    Plus,
    Search,
    Filter,
    Trash2,
    Table2,
    BarChart3,
    LayoutList,
    Download,
    Link2,
    Maximize2,
    Minimize2,
    RefreshCw,
    Clock,
} from 'lucide-react';
import { INFO_TARGET_OPTIONS, PROCESSING_STATUS_OPTIONS } from '../../constants';
import { getOrgConfig, getRegions, getTeams } from '../../services/orgConfig';
import { safeLocalStorage } from '../../utils/safeLocalStorage';
import {
    computeSuicideAbsenceStatus,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
} from '../../shared/suicideAccess';
import {
    isSummarySuicideReferral,
    mergeFullSuicideReferralIntoList,
    normalizeFullSuicideReferral,
} from '../../utils/clientIdentity';
import {
    SUICIDE_AGE_FILTER_LABELS,
    SUICIDE_EMPTY_FILTER_LABEL,
    SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY,
    classifySuicideAgeBand,
    computeConsentSummary,
    deriveYearMonthFromDate,
    normalizeSuicideHiddenColumns,
    parseStoredSuicideHiddenColumns,
    resolveAvailableSuicideYears,
    resolveSuicideGridEscapeAction,
    type SuicideExcelColumnKey,
} from '../../shared/suicideExcelDomain';
import {
    downloadSuicideExcelWorkbook,
    downloadSuicideSelectedColumnsExcel,
} from '../../utils/suicideExcelDownload';
import _ from 'lodash';

export type SuicideLedgerViewMode = 'excel' | 'stats' | 'cards';

interface SuicideAttemptersPageProps {
    allReferrals: SuicideAttempterReferral[];
    setAllReferrals: React.Dispatch<React.SetStateAction<SuicideAttempterReferral[]>>;
    onAddNewSAReferral: (
        newReferral: Omit<SuicideAttempterReferral, 'uid' | 'notes' | 'attachments'> & {
            uid: string;
            notes: ReferralNote[];
            attachments: Attachment[];
        },
    ) => Promise<SuicideAttempterReferral> | void;
    onUpdateSAReferral: (updatedReferral: SuicideAttempterReferral) => Promise<SuicideAttempterReferral>;
    onDeleteSAReferral: (uid: string) => Promise<boolean> | void;
    showToast: (message: string) => void;
    currentUser: User;
    users: User[];
    onTransferToReferral?: (sa: SuicideAttempterReferral) => void;
    onOpenMhisTransfer?: (sa: SuicideAttempterReferral) => void;
    onCancelMhisQueue?: (queueId: string, sa: SuicideAttempterReferral) => void;
    transferredSaUids?: ReadonlySet<string>;
    suicideMailCandidates?: any[];
    mailIntakeEnabled?: boolean;
    onDismissSuicideCandidate?: (id: string) => void;
    onRegisterSuicideCandidate?: (candidate: any) => void;
    onSuicideCandidateUpdated?: (item: any) => void;
    onRefreshSuicideCandidates?: () => void | Promise<void>;
    initialFormData?: (Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null;
    onInitialFormConsumed?: () => void;
    isExcelFullscreen?: boolean;
    onExcelFullscreenChange?: (isFullscreen: boolean) => void;
}

const EMPTY_YEAR_MONTH_TOKEN = '__EMPTY_YM__';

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
    onOpenMhisTransfer,
    onCancelMhisQueue,
    transferredSaUids,
    suicideMailCandidates = [],
    mailIntakeEnabled = true,
    onDismissSuicideCandidate,
    onRegisterSuicideCandidate,
    onSuicideCandidateUpdated,
    onRefreshSuicideCandidates,
    initialFormData = null,
    onInitialFormConsumed,
    isExcelFullscreen,
    onExcelFullscreenChange,
}) => {
    const [viewMode, setViewMode] = useState<SuicideLedgerViewMode>('excel');
    const [localFullscreen, setLocalFullscreen] = useState(false);
    const [isDockedStatsOpen, setIsDockedStatsOpen] = useState(true);
    const [isRefreshingMail, setIsRefreshingMail] = useState(false);

    const rawFullscreen = isExcelFullscreen ?? localFullscreen;
    const isAnyFullscreen = Boolean(rawFullscreen) && (viewMode === 'excel' || viewMode === 'cards');
    const isExcelGridFullscreen = isAnyFullscreen && viewMode === 'excel';
    const isCardsFullscreen = isAnyFullscreen && viewMode === 'cards';

    const setPageFullscreen = useCallback(
        (next: boolean) => {
            setLocalFullscreen(next);
            onExcelFullscreenChange?.(next);
        },
        [onExcelFullscreenChange],
    );

    useEffect(() => {
        return () => {
            onExcelFullscreenChange?.(false);
        };
    }, [onExcelFullscreenChange]);

    const [searchInput, setSearchInput] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [yearMonthFilter, setYearMonthFilter] = useState('all');
    const [ageBandFilter, setAgeBandFilter] = useState('all');
    const [agencyFilter, setAgencyFilter] = useState('all');
    const [targetFilter, setTargetFilter] = useState('all');
    const [regionFilter, setRegionFilter] = useState('all');
    const [assigneeFilter, setAssigneeFilter] = useState('all');
    const [processingStatusFilter, setProcessingStatusFilter] = useState('all');
    const [absenceFilter, setAbsenceFilter] = useState<'all' | 'tracking' | 'active' | 'overdue' | 'completed'>('all');
    const [showFilters, setShowFilters] = useState(false);
    const [hiddenColumns, setHiddenColumns] = useState<SuicideExcelColumnKey[]>(() =>
        parseStoredSuicideHiddenColumns(safeLocalStorage.getItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY)),
    );

    const handleChangeHiddenColumns = useCallback((nextHidden: SuicideExcelColumnKey[]) => {
        const normalized = normalizeSuicideHiddenColumns(nextHidden);
        setHiddenColumns(normalized);
        safeLocalStorage.setItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(normalized));
    }, []);

    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [modalInitialData, setModalInitialData] = useState<
        (Partial<SuicideAttempterReferral> & { pendingReferralId?: string }) | null
    >(null);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [editingReferral, setEditingReferral] = useState<SuicideAttempterReferral | null>(null);
    const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
    const [selectedReferralForNotes, setSelectedReferralForNotes] = useState<SuicideAttempterReferral | null>(null);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [isAttachmentModalOpen, setIsAttachmentModalOpen] = useState(false);
    const [selectedReferralForAttachment, setSelectedReferralForAttachment] = useState<SuicideAttempterReferral | null>(
        null,
    );
    const isAdmin = currentUser.role === 'admin';
    const [isShareModalOpen, setIsShareModalOpen] = useState(false);
    const [shareEnabled, setShareEnabled] = useState(false);
    const [includeNotesInExcel, setIncludeNotesInExcel] = useState(false);

    const hasBlockingModal =
        isAddModalOpen || isEditModalOpen || isNotesModalOpen || isAttachmentModalOpen || isShareModalOpen;

    useEffect(() => {
        if (!isCardsFullscreen) return;
        const handleEscapeKey = (ev: KeyboardEvent) => {
            if (ev.key !== 'Escape' || ev.defaultPrevented) return;
            const action = resolveSuicideGridEscapeAction({
                isFullscreen: isCardsFullscreen,
                hasBlockingModal,
            });
            if (action === 'exit-fullscreen') {
                ev.preventDefault();
                setPageFullscreen(false);
            }
        };
        document.addEventListener('keydown', handleEscapeKey);
        return () => {
            document.removeEventListener('keydown', handleEscapeKey);
        };
    }, [isCardsFullscreen, hasBlockingModal, setPageFullscreen]);

    const normalizedAllReferrals = useMemo(
        () => allReferrals.map((r) => migrateLegacySuicidePicFields(r)),
        [allReferrals],
    );

    const availableYears = useMemo(
        () => resolveAvailableSuicideYears(normalizedAllReferrals, '2026'),
        [normalizedAllReferrals],
    );
    const [selectedStatsYear, setSelectedStatsYear] = useState<string>(() => availableYears[0] || '2026');
    useEffect(() => {
        if (availableYears.length > 0 && !availableYears.includes(selectedStatsYear)) {
            setSelectedStatsYear(availableYears[0]);
        }
    }, [availableYears, selectedStatsYear]);

    useEffect(() => {
        if (!isAdmin) return;
        if (!apiClient.isAvailable() || typeof apiClient.getSuicideShareAdmin !== 'function') return;
        apiClient
            .getSuicideShareAdmin()
            .then((res) => setShareEnabled(Boolean(res?.enabled)))
            .catch(() => {});
    }, [isAdmin]);

    const allReferralsRef = useRef<SuicideAttempterReferral[]>(normalizedAllReferrals);
    useEffect(() => {
        allReferralsRef.current = normalizedAllReferrals;
    }, [normalizedAllReferrals]);
    const inFlightHydrationRef = useRef(new Map<string, Promise<SuicideAttempterReferral>>());

    const ensureFullSuicideRecord = useCallback(
        async (uid: string): Promise<SuicideAttempterReferral | null> => {
            const current = allReferralsRef.current.find((r) => r.uid === uid);
            if (!current) return null;
            if (!isSummarySuicideReferral(current)) return current;
            if (!apiClient.isAvailable() || typeof apiClient.getSuicideAttempter !== 'function') {
                return current;
            }
            let pending = inFlightHydrationRef.current.get(uid);
            if (!pending) {
                pending = apiClient
                    .getSuicideAttempter(uid)
                    .then((loaded) => {
                        const full = migrateLegacySuicidePicFields(normalizeFullSuicideReferral(loaded));
                        allReferralsRef.current = mergeFullSuicideReferralIntoList(allReferralsRef.current, full);
                        setAllReferrals((prev) => mergeFullSuicideReferralIntoList(prev, full));
                        return full;
                    })
                    .finally(() => {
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
        },
        [setAllReferrals, showToast],
    );

    const refreshAllSuicideRecords = useCallback(async () => {
        if (!apiClient.isAvailable() || typeof apiClient.getSuicideAttempters !== 'function') return;
        const latestSummary = await apiClient.getSuicideAttempters({ view: 'summary' });
        if (!Array.isArray(latestSummary)) return;
        setAllReferrals((prev) => {
            const fullByUid = new Map<string, SuicideAttempterReferral>();
            for (const item of prev) {
                if (item && !isSummarySuicideReferral(item)) {
                    fullByUid.set(item.uid, migrateLegacySuicidePicFields(item));
                }
            }
            const next = latestSummary.map((rawSummaryItem) => {
                const summaryItem = migrateLegacySuicidePicFields(rawSummaryItem);
                const existingFull = fullByUid.get(summaryItem.uid);
                if (existingFull && existingFull.version === summaryItem.version) {
                    return existingFull;
                }
                return summaryItem;
            });
            allReferralsRef.current = next;
            return next;
        });
    }, [setAllReferrals]);

    const handleQuickMailCheck = useCallback(async () => {
        if (isRefreshingMail) return;
        setIsRefreshingMail(true);
        try {
            if (apiClient.isAvailable() && typeof apiClient.refreshMailIntake === 'function') {
                await apiClient.refreshMailIntake();
            }
            if (onRefreshSuicideCandidates) {
                await onRefreshSuicideCandidates();
            }
            showToast('자살시도자 대장 검토함을 새로 확인했습니다.');
        } catch (err: any) {
            showToast(`메일 확인 실패: ${err?.message || '네트워크 오류'}`);
        } finally {
            setIsRefreshingMail(false);
        }
    }, [isRefreshingMail, onRefreshSuicideCandidates, showToast]);

    const debouncedSetSearchTerm = useMemo(() => _.debounce((value: string) => setSearchTerm(value), 300), []);

    const handleSearchChange = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const { value } = e.target;
            setSearchInput(value);
            debouncedSetSearchTerm(value);
        },
        [debouncedSetSearchTerm],
    );

    const assigneeOptions = useMemo(() => {
        const assignees = normalizedAllReferrals.map((r) => r.assignee).filter(Boolean);
        return Array.from(new Set(assignees)).sort();
    }, [normalizedAllReferrals]);

    const yearMonthOptions = useMemo(() => {
        const set = new Set<string>();
        let hasEmpty = false;
        for (const r of normalizedAllReferrals) {
            const ym = deriveYearMonthFromDate(r.receiptDate || r.privacyAcquisitionDate);
            if (ym) set.add(ym);
            else hasEmpty = true;
        }
        const sorted = Array.from(set).sort((a, b) => b.localeCompare(a));
        return { sorted, hasEmpty };
    }, [normalizedAllReferrals]);

    const orgCfg = getOrgConfig();
    const suicideAccessScope = normalizeSuicideAccessScope(orgCfg?.suicideAccessScope);
    const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(orgCfg?.anonymizeDestroyedSuicide);
    const configuredTeams = getTeams();
    const configuredRegions = getRegions();

    const filteredReferrals = useMemo(() => {
        const lowerSearch = searchTerm.toLowerCase();
        return normalizedAllReferrals
            .filter((item) => {
                const isMasked = shouldMaskDestroyedSuicideRecord(item, anonymizeDestroyed);
                const matchesCommon =
                    Boolean(item.sn && item.sn.toLowerCase().includes(lowerSearch)) ||
                    Boolean(item.uid && item.uid.toLowerCase().includes(lowerSearch)) ||
                    Boolean(item.pic && item.pic.toLowerCase().includes(lowerSearch)) ||
                    (!isMasked && Boolean(item.requesterInfo && item.requesterInfo.toLowerCase().includes(lowerSearch))) ||
                    (!isMasked && Boolean(item.remarks && item.remarks.toLowerCase().includes(lowerSearch)));
                const matchesSearch = !lowerSearch
                    ? true
                    : isMasked
                      ? matchesCommon
                      : item.name.toLowerCase().includes(lowerSearch) || matchesCommon;
                let matchesAgency = agencyFilter === 'all';
                if (!matchesAgency) {
                    const agency = item.requestAgency || '';
                    if (agencyFilter === 'police') matchesAgency = agency.includes('경찰');
                    else if (agencyFilter === 'fire') matchesAgency = agency.includes('소방');
                    else if (agencyFilter === 'medical') matchesAgency = agency.includes('의료') || agency.includes('병원');
                    else if (agencyFilter === 'etc')
                        matchesAgency =
                            !agency.includes('경찰') &&
                            !agency.includes('소방') &&
                            !agency.includes('의료') &&
                            !agency.includes('병원');
                    else matchesAgency = agency.includes(agencyFilter);
                }
                const matchesTarget = targetFilter === 'all' || item.infoTarget === targetFilter;
                const matchesRegion = regionFilter === 'all' || item.region === regionFilter;
                const matchesAssignee = assigneeFilter === 'all' || item.assignee === assigneeFilter;
                const matchesStatus =
                    processingStatusFilter === 'all' || item.processingStatus === processingStatusFilter;
                const matchesDate =
                    (!startDate || item.receiptDate >= startDate) && (!endDate || item.receiptDate <= endDate);
                const itemYearMonth = deriveYearMonthFromDate(item.receiptDate || item.privacyAcquisitionDate);
                const matchesYearMonth =
                    yearMonthFilter === 'all'
                        ? true
                        : yearMonthFilter === EMPTY_YEAR_MONTH_TOKEN
                          ? itemYearMonth === ''
                          : itemYearMonth === yearMonthFilter;
                const itemAgeBand = classifySuicideAgeBand(item, anonymizeDestroyed).label;
                const matchesAgeBand = ageBandFilter === 'all' || itemAgeBand === ageBandFilter;
                let matchesAbsence = true;
                if (absenceFilter !== 'all') {
                    const abs = computeSuicideAbsenceStatus(item);
                    if (absenceFilter === 'tracking') matchesAbsence = abs.hasAbsenceTracking;
                    else matchesAbsence = abs.status === absenceFilter;
                }
                return (
                    matchesSearch &&
                    matchesAgency &&
                    matchesTarget &&
                    matchesRegion &&
                    matchesAssignee &&
                    matchesStatus &&
                    matchesDate &&
                    matchesYearMonth &&
                    matchesAgeBand &&
                    matchesAbsence
                );
            })
            .sort((a, b) => new Date(b.receiptDate).getTime() - new Date(a.receiptDate).getTime());
    }, [
        normalizedAllReferrals,
        searchTerm,
        agencyFilter,
        targetFilter,
        regionFilter,
        assigneeFilter,
        processingStatusFilter,
        absenceFilter,
        startDate,
        endDate,
        yearMonthFilter,
        ageBandFilter,
        anonymizeDestroyed,
    ]);

    const absenceTrackingCount = useMemo(
        () => normalizedAllReferrals.filter((r) => computeSuicideAbsenceStatus(r).hasAbsenceTracking).length,
        [normalizedAllReferrals],
    );

    const consentSummary = useMemo(() => computeConsentSummary(filteredReferrals), [filteredReferrals]);

    const handleToggleSelect = useCallback((id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    useEffect(() => {
        const visible = new Set(filteredReferrals.map((r) => r.uid));
        setSelectedIds((prev) => {
            const kept = new Set([...prev].filter((id) => visible.has(id)));
            return kept.size === prev.size ? prev : kept;
        });
    }, [filteredReferrals]);

    const handleToggleSelectAll = useCallback(() => {
        setSelectedIds((prev) => {
            const allVisibleSelected =
                filteredReferrals.length > 0 && filteredReferrals.every((r) => prev.has(r.uid));
            return allVisibleSelected ? new Set() : new Set(filteredReferrals.map((r) => r.uid));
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
                setAllReferrals((prev) => prev.filter((r) => !selectedIds.has(r.uid)));
                setSelectedIds(new Set());
            } else {
                setAllReferrals((prev) => prev.filter((r) => !selectedIds.has(r.uid)));
                setSelectedIds(new Set());
                showToast('로컬 삭제 완료 (API 서버 연결 없음)');
            }
        } catch (err) {
            console.error('Bulk delete error:', err);
            alert('삭제 중 오류가 발생했습니다: ' + err);
        }
    }, [selectedIds, setAllReferrals, showToast]);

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

    const handleEdit = useCallback(
        async (item: SuicideAttempterReferral) => {
            const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
            if (!resolved) return;
            setEditingReferral(migrateLegacySuicidePicFields(resolved));
            setIsEditModalOpen(true);
        },
        [ensureFullSuicideRecord],
    );

    const handleOpenNotes = useCallback(
        async (item: SuicideAttempterReferral) => {
            const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
            if (!resolved) return;
            setSelectedReferralForNotes(migrateLegacySuicidePicFields(resolved));
            setIsNotesModalOpen(true);
        },
        [ensureFullSuicideRecord],
    );

    const handleOpenAttachments = useCallback(
        async (item: SuicideAttempterReferral) => {
            const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
            if (!resolved) return;
            setSelectedReferralForAttachment(migrateLegacySuicidePicFields(resolved));
            setIsAttachmentModalOpen(true);
        },
        [ensureFullSuicideRecord],
    );

    const handleTransferToReferralResolved = useCallback(
        async (item: SuicideAttempterReferral) => {
            if (!onTransferToReferral) return;
            const resolved = isSummarySuicideReferral(item) ? await ensureFullSuicideRecord(item.uid) : item;
            if (!resolved) return;
            onTransferToReferral(migrateLegacySuicidePicFields(resolved));
        },
        [onTransferToReferral, ensureFullSuicideRecord],
    );

    const saveReferralChange = useCallback(
        async (uid: string, change: Partial<SuicideAttempterReferral>): Promise<SuicideAttempterReferral> => {
            const current =
                allReferralsRef.current.find((r) => r.uid === uid) ||
                normalizedAllReferrals.find((r) => r.uid === uid);
            if (!apiClient.isAvailable()) {
                return onUpdateSAReferral(
                    migrateLegacySuicidePicFields({ ...current, ...change } as SuicideAttempterReferral),
                );
            }
            try {
                const sanitizedChange: Partial<SuicideAttempterReferral> = { ...change };
                if (sanitizedChange.attachments) {
                    sanitizedChange.attachments = sanitizedChange.attachments.map((att) => {
                        const { content, data, ...rest } = att as any;
                        return rest;
                    });
                }
                if (current?.version !== undefined && sanitizedChange.version === undefined) {
                    sanitizedChange.version = current.version;
                }
                const res = await apiClient.patchSuicideAttempter(uid, sanitizedChange);
                const savedRecord = res?.record
                    ? migrateLegacySuicidePicFields(
                          normalizeFullSuicideReferral({ ...current, ...res.record } as SuicideAttempterReferral),
                      )
                    : migrateLegacySuicidePicFields({ ...current, ...change } as SuicideAttempterReferral);
                allReferralsRef.current = allReferralsRef.current.map((r) => (r.uid === uid ? savedRecord : r));
                setAllReferrals((prev) => prev.map((r) => (r.uid === uid ? savedRecord : r)));
                setSelectedReferralForNotes((prev) => (prev && prev.uid === uid ? savedRecord : prev));
                setSelectedReferralForAttachment((prev) => (prev && prev.uid === uid ? savedRecord : prev));
                setEditingReferral((prev) => (prev && prev.uid === uid ? savedRecord : prev));
                return savedRecord;
            } catch (error: any) {
                console.error('[SuicideAttemptersPage] saveReferralChange error:', error);
                if (error?.status === 409) {
                    showToast('저장 실패: 다른 직원이 먼저 수정한 항목입니다. 최신값을 확인해 주세요.');
                } else {
                    showToast(
                        `저장 실패: ${error instanceof Error ? error.message : '서버 오류'} (변경 내용이 저장되지 않았습니다)`,
                    );
                }
                throw error;
            }
        },
        [normalizedAllReferrals, onUpdateSAReferral, setAllReferrals, showToast],
    );

    const handleCreateFromExcelGrid = useCallback(
        async (newRec: SuicideAttempterReferral): Promise<SuicideAttempterReferral> => {
            const created = await Promise.resolve(onAddNewSAReferral(newRec));
            return (created || newRec) as SuicideAttempterReferral;
        },
        [onAddNewSAReferral],
    );

    const handleReplaceLocalRecord = useCallback(
        (latest: SuicideAttempterReferral) => {
            const normalizedLatest = migrateLegacySuicidePicFields(latest);
            allReferralsRef.current = allReferralsRef.current.map((r) =>
                r.uid === normalizedLatest.uid ? { ...r, ...normalizedLatest } : r,
            );
            setAllReferrals((prev) =>
                prev.map((r) => (r.uid === normalizedLatest.uid ? { ...r, ...normalizedLatest } : r)),
            );
        },
        [setAllReferrals],
    );

    const handleUpdateNotes = useCallback(
        (uid: string, updatedNotes: ReferralNote[]) => saveReferralChange(uid, { notes: updatedNotes }),
        [saveReferralChange],
    );

    const handleUpdateAttachments = useCallback(
        (uid: string, updatedAttachments: Attachment[]) =>
            saveReferralChange(uid, { attachments: updatedAttachments }),
        [saveReferralChange],
    );

    const handleUpdateField = useCallback(
        (uid: string, field: keyof SuicideAttempterReferral, value: any) =>
            saveReferralChange(uid, { [field]: value }),
        [saveReferralChange],
    );

    const handleExportOfficialExcel = useCallback(async () => {
        const exportYear = selectedStatsYear || availableYears[0] || '2026';
        downloadSuicideExcelWorkbook({
            records: normalizedAllReferrals,
            year: exportYear,
            regions: configuredRegions,
            users,
            suicideAccessScope,
            anonymizeDestroyed,
            includeNotes: includeNotesInExcel,
        });
        showToast(
            includeNotesInExcel
                ? `${exportYear}년 경찰·소방 의뢰자 엑셀 양식(상담 메모·비고 포함)을 내려받았습니다.`
                : `${exportYear}년 경찰·소방 의뢰자 공식 엑셀 양식(대장+통계 수식)을 내려받았습니다.`,
        );
        if (apiClient.isAvailable() && typeof apiClient.logActivity === 'function') {
            apiClient
                .logActivity(
                    '자살시도자',
                    '공식 양식 엑셀 다운로드',
                    `${exportYear}년 경찰, 소방 의뢰자 (${normalizedAllReferrals.length}건${includeNotesInExcel ? ', 메모·비고 포함' : ''})`,
                )
                .catch(() => {});
        }
    }, [
        selectedStatsYear,
        availableYears,
        normalizedAllReferrals,
        configuredRegions,
        users,
        suicideAccessScope,
        anonymizeDestroyed,
        includeNotesInExcel,
        showToast,
    ]);

    const handleExportSelectedExcel = useCallback(() => {
        const exportYear = selectedStatsYear || availableYears[0] || '2026';
        downloadSuicideSelectedColumnsExcel({
            records: filteredReferrals,
            year: exportYear,
            hiddenColumns,
            anonymizeDestroyed,
            includeNotes: includeNotesInExcel,
        });
        showToast(
            `${exportYear}년 자살시도자 대장 선택 열 엑셀(${filteredReferrals.length}건)을 내려받았습니다.`,
        );
        if (apiClient.isAvailable() && typeof apiClient.logActivity === 'function') {
            apiClient
                .logActivity(
                    '자살시도자',
                    '선택 열 엑셀 다운로드',
                    `${exportYear}년 선택 열 출력 (${filteredReferrals.length}건${includeNotesInExcel ? ', 메모 포함' : ''})`,
                )
                .catch(() => {});
        }
    }, [
        selectedStatsYear,
        availableYears,
        filteredReferrals,
        hiddenColumns,
        anonymizeDestroyed,
        includeNotesInExcel,
        showToast,
    ]);

    const dockedStatsElement = (
        <SuicideMonthlyStatsTab
            variant="docked"
            records={normalizedAllReferrals}
            year={selectedStatsYear}
            availableYears={availableYears}
            onChangeYear={setSelectedStatsYear}
            regions={configuredRegions}
            users={users}
            suicideAccessScope={suicideAccessScope}
            anonymizeDestroyed={anonymizeDestroyed}
            onCollapseDocked={() => setIsDockedStatsOpen(false)}
            onOpenFullStats={() => {
                setPageFullscreen(false);
                setViewMode('stats');
            }}
        />
    );

    const renderDetailFilterPanel = (forceVisible = false) => (
        <div
            className={`${
                forceVisible
                    ? 'grid'
                    : viewMode === 'cards'
                      ? `${showFilters ? 'grid' : 'hidden'} lg:grid`
                      : showFilters
                        ? 'grid'
                        : 'hidden'
            } grid-cols-2 md:grid-cols-3 lg:grid-cols-10 gap-2 p-2.5 bg-white rounded-lg border border-[#C8D0DC]`}
        >
            <div className="flex flex-col gap-1 col-span-2 md:col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">대상자 검색</label>
                <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8A94A6]" />
                    <input
                        type="text"
                        className="w-full pl-8 pr-2.5 py-1.5 bg-[#F7F8FA] border border-[#C8D0DC] rounded-md text-xs font-semibold text-[#182230] placeholder:text-[#8A94A6] focus:outline-none focus:border-[#1D5C4B]"
                        placeholder="이름, 고유번호, 의뢰자, PIC"
                        value={searchInput}
                        onChange={handleSearchChange}
                    />
                </div>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">접수 연-월</label>
                <select
                    aria-label="접수 연-월 필터"
                    data-testid="detail-filter-year-month"
                    value={yearMonthFilter}
                    onChange={(e) => setYearMonthFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체 연-월</option>
                    {yearMonthOptions.sorted.map((ym) => (
                        <option key={ym} value={ym}>
                            {ym}
                        </option>
                    ))}
                    {yearMonthOptions.hasEmpty && (
                        <option value={EMPTY_YEAR_MONTH_TOKEN}>{SUICIDE_EMPTY_FILTER_LABEL}</option>
                    )}
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">연령대</label>
                <select
                    aria-label="연령대 필터"
                    data-testid="detail-filter-age-band"
                    value={ageBandFilter}
                    onChange={(e) => setAgeBandFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체 연령대</option>
                    {SUICIDE_AGE_FILTER_LABELS.map((bandLabel) => (
                        <option key={bandLabel} value={bandLabel}>
                            {bandLabel}
                        </option>
                    ))}
                </select>
            </div>

            <div className="col-span-2 md:col-span-1 lg:col-span-1 flex flex-col gap-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">접수 기간</label>
                <div className="flex items-center gap-1 bg-[#F7F8FA] px-2 py-1 rounded-md border border-[#C8D0DC]">
                    <input
                        type="date"
                        className="bg-transparent border-none focus:ring-0 text-xs font-semibold text-[#182230] p-0 flex-1 min-w-0"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                    />
                    <span className="text-[#8A94A6]">~</span>
                    <input
                        type="date"
                        className="bg-transparent border-none focus:ring-0 text-xs font-semibold text-[#182230] p-0 flex-1 min-w-0"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                    />
                </div>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">의뢰 기관</label>
                <select
                    value={agencyFilter}
                    onChange={(e) => setAgencyFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none cursor-pointer"
                >
                    <option value="all">전체 기관</option>
                    <option value="police">경찰</option>
                    <option value="fire">소방</option>
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">담당자</label>
                <select
                    value={assigneeFilter}
                    onChange={(e) => setAssigneeFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체</option>
                    {assigneeOptions.map((opt) => (
                        <option key={opt} value={opt}>
                            {opt}
                        </option>
                    ))}
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">대상 구분</label>
                <select
                    value={targetFilter}
                    onChange={(e) => setTargetFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체</option>
                    {INFO_TARGET_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                            {opt}
                        </option>
                    ))}
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">지역</label>
                <select
                    value={regionFilter}
                    onChange={(e) => setRegionFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체</option>
                    {configuredRegions.map((opt) => (
                        <option key={opt} value={opt}>
                            {opt}
                        </option>
                    ))}
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">처리구분</label>
                <select
                    value={processingStatusFilter}
                    onChange={(e) => setProcessingStatusFilter(e.target.value)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체 내역</option>
                    {PROCESSING_STATUS_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                            {opt}
                        </option>
                    ))}
                </select>
            </div>

            <div className="flex flex-col gap-1 col-span-1">
                <label className="text-[11px] font-bold text-[#5A6577] ml-0.5">부재 개입</label>
                <select
                    aria-label="부재 개입 필터"
                    data-testid="detail-filter-absence"
                    value={absenceFilter}
                    onChange={(e) => setAbsenceFilter(e.target.value as any)}
                    className="w-full bg-[#F7F8FA] border border-[#C8D0DC] text-[#182230] text-xs font-semibold rounded-md px-2 py-1.5 outline-none"
                >
                    <option value="all">전체 대상</option>
                    <option value="tracking">부재 개입 전체</option>
                    <option value="active">개입 진행중</option>
                    <option value="overdue">개입 기간 지남</option>
                    <option value="completed">개입 회차 완료</option>
                </select>
            </div>
        </div>
    );

    const headerContent = (
        <div className="flex flex-wrap items-center gap-2">
            <div
                data-testid="ledger-consent-summary"
                className="flex items-center gap-2 bg-[#E7F4EE] border border-[#B7DEC9] px-3 py-1.5 rounded-lg text-xs text-[#182230]"
                style={{ fontVariantNumeric: 'tabular-nums' }}
            >
                <span>
                    총 <strong>{consentSummary.total}</strong>건
                </span>
                <span className="text-[#B7DEC9]">|</span>
                <span>
                    동의 <strong>{consentSummary.consented}</strong>건
                </span>
                <span className="text-[#B7DEC9]">|</span>
                <span className="font-bold text-[#14533E]">
                    서비스동의율 {consentSummary.rate.toFixed(1)}%
                </span>
            </div>

            {mailIntakeEnabled && suicideMailCandidates.length === 0 && (
                <button
                    type="button"
                    data-testid="suicide-quick-mail-check-btn"
                    onClick={handleQuickMailCheck}
                    disabled={isRefreshingMail}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#182230] transition-colors disabled:opacity-50"
                >
                    <RefreshCw size={13} className={isRefreshingMail ? 'animate-spin text-[#1D5C4B]' : ''} />
                    <span>{isRefreshingMail ? '확인 중...' : '메일 확인'}</span>
                </button>
            )}

            <div className="inline-flex items-center rounded-lg border border-[#C8D0DC] bg-white overflow-hidden">
                <label
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#182230] border-r border-[#E5E9F0] bg-[#F7F8FA] cursor-pointer select-none"
                    title="체크하면 공식 양식(A~R 대장 + 통계) 맨 뒤에 상담 메모·비고 열을 함께 추가합니다 (기본: 미포함)"
                >
                    <input
                        type="checkbox"
                        data-testid="page-export-include-notes-checkbox"
                        checked={includeNotesInExcel}
                        onChange={(e) => setIncludeNotesInExcel(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                    />
                    <span>메모·비고 포함</span>
                </label>
                <button
                    type="button"
                    data-testid="suicide-selected-excel-export-btn"
                    onClick={handleExportSelectedExcel}
                    title="표에서 켠 열(의뢰기관·의뢰자 정보 숨김/표시 선택 반영)만 엑셀로 내려받습니다"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#14533E] border-r border-[#E5E9F0] transition-colors"
                >
                    <Download size={14} />
                    <span>선택 열 내려받기</span>
                </button>
                <button
                    type="button"
                    data-testid="suicide-excel-export-btn"
                    onClick={handleExportOfficialExcel}
                    title="공식 제12조 2 양식(A~R 고정 열 + 월별 통계 수식) 그대로 내려받습니다"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#182230] transition-colors"
                >
                    <Download size={14} />
                    <span>공식 양식 내려받기</span>
                </button>
            </div>

            {isAdmin && (
                <button
                    type="button"
                    data-testid="suicide-share-open-btn"
                    onClick={() => setIsShareModalOpen(true)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors ${
                        shareEnabled
                            ? 'border-[#1D5C4B] bg-[#E7F4EE] text-[#14533E] hover:bg-[#D5ECDF]'
                            : 'border-[#C8D0DC] bg-white text-[#182230] hover:bg-[#F7F8FA]'
                    }`}
                >
                    <span
                        className={`inline-block w-2 h-2 rounded-full ${
                            shareEnabled ? 'bg-[#1D5C4B]' : 'bg-[#98A2B3]'
                        }`}
                    />
                    <Link2 size={14} />
                    <span>팀즈 링크 공유</span>
                </button>
            )}
        </div>
    );

    const titlePrefix = (
        <button
            onClick={handleOpenAddModal}
            className="px-3.5 py-2 bg-[#182230] text-white rounded-lg shadow-sm hover:bg-[#2A374B] transition-colors flex items-center justify-center gap-1.5 -ml-1 md:-ml-2"
            title="양식 창으로 신규 대상자 등록"
        >
            <Plus size={16} />
            <span className="text-xs font-bold">신규 등록</span>
        </button>
    );

    return (
        <PageContainer
            title={
                <div className="flex items-center gap-3">
                    {titlePrefix}
                    <span>자살시도자 관리</span>
                </div>
            }
            subtitle="경찰·소방 의뢰자 대장 및 제12조 2 처리 현황"
            headerContent={headerContent}
        >
            {!isAnyFullscreen && (
                <div className="space-y-2">
                    {onDismissSuicideCandidate && onRegisterSuicideCandidate && suicideMailCandidates.length > 0 && (
                        <SuicideMailReviewInbox
                            candidates={suicideMailCandidates}
                            mailIntakeEnabled={mailIntakeEnabled}
                            showWhenEmpty={false}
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

                    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                        <div className="inline-flex items-center rounded-lg border border-[#C8D0DC] bg-white p-0.5 shadow-sm">
                            <button
                                type="button"
                                data-testid="tab-suicide-excel"
                                onClick={() => setViewMode('excel')}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                                    viewMode === 'excel'
                                        ? 'bg-[#1D5C4B] text-white'
                                        : 'text-[#182230] hover:bg-[#F7F8FA]'
                                }`}
                            >
                                <Table2 size={14} />
                                <span>표 · 통계 한눈에</span>
                            </button>
                            <button
                                type="button"
                                data-testid="tab-suicide-stats"
                                onClick={() => {
                                    setPageFullscreen(false);
                                    setViewMode('stats');
                                }}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                                    viewMode === 'stats'
                                        ? 'bg-[#1D5C4B] text-white'
                                        : 'text-[#182230] hover:bg-[#F7F8FA]'
                                }`}
                            >
                                <BarChart3 size={14} />
                                <span>전체 통계표 (제12조 2)</span>
                            </button>
                            <button
                                type="button"
                                data-testid="tab-suicide-cards"
                                onClick={() => {
                                    setPageFullscreen(false);
                                    setViewMode('cards');
                                }}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold transition-colors ${
                                    viewMode === 'cards'
                                        ? 'bg-[#1D5C4B] text-white'
                                        : 'text-[#182230] hover:bg-[#F7F8FA]'
                                }`}
                            >
                                <LayoutList size={14} />
                                <span>기존 카드 보기</span>
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {viewMode === 'excel' && !showFilters && (
                                <div className="relative w-52">
                                    <Search
                                        size={13}
                                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8A94A6]"
                                    />
                                    <input
                                        type="text"
                                        aria-label="대상자 빠른 검색"
                                        className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-[#C8D0DC] rounded-lg text-xs font-semibold text-[#182230] placeholder:text-[#8A94A6] focus:outline-none focus:border-[#1D5C4B]"
                                        placeholder="이름·고유번호·의뢰자·PIC 검색"
                                        value={searchInput}
                                        onChange={handleSearchChange}
                                    />
                                </div>
                            )}
                            {viewMode !== 'stats' && (
                                <button
                                    type="button"
                                    data-testid="quick-absence-filter-btn"
                                    aria-pressed={absenceFilter !== 'all'}
                                    onClick={() =>
                                        setAbsenceFilter((prev) => (prev === 'all' ? 'tracking' : 'all'))
                                    }
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-colors border ${
                                        absenceFilter !== 'all'
                                            ? 'bg-[#1D5C4B] text-white border-[#1D5C4B]'
                                            : 'bg-white text-[#182230] border-[#C8D0DC] hover:bg-[#F7F8FA]'
                                    }`}
                                >
                                    <Clock size={13} />
                                    <span>부재 개입 대상</span>
                                    <span
                                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                                            absenceFilter !== 'all'
                                                ? 'bg-white text-[#14533E]'
                                                : 'bg-[#E7F4EE] text-[#14533E]'
                                        }`}
                                    >
                                        {absenceTrackingCount}
                                    </span>
                                </button>
                            )}
                            {viewMode !== 'stats' && (
                                <button
                                    type="button"
                                    onClick={() => setShowFilters(!showFilters)}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-xs transition-colors border ${
                                        showFilters
                                            ? 'bg-[#182230] text-white border-[#182230]'
                                            : 'bg-white text-[#182230] border-[#C8D0DC] hover:bg-[#F7F8FA]'
                                    }`}
                                >
                                    <Filter size={13} />
                                    <span>{showFilters ? '상세 필터 닫기' : '기간·상세 필터'}</span>
                                </button>
                            )}
                            {viewMode === 'cards' && currentUser.role === 'admin' && selectedIds.size > 0 && (
                                <button
                                    onClick={handleDeleteSelected}
                                    className="bg-rose-500 hover:bg-rose-600 text-white px-3 py-1.5 rounded-lg font-bold text-xs flex items-center gap-1.5 transition-colors"
                                >
                                    <Trash2 size={13} />
                                    <span>{selectedIds.size}건 삭제</span>
                                </button>
                            )}
                            {viewMode === 'cards' && (
                                <button
                                    type="button"
                                    data-testid="cards-fullscreen-toggle-btn"
                                    aria-pressed={isCardsFullscreen}
                                    onClick={() => setPageFullscreen(true)}
                                    title="주변 요소를 숨기고 기존 카드 보기를 전체화면으로 열기"
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#182230] transition-colors"
                                >
                                    <Maximize2 size={13} />
                                    <span>전체화면</span>
                                </button>
                            )}
                        </div>
                    </div>

                    {viewMode !== 'stats' && renderDetailFilterPanel(false)}
                </div>
            )}

            {viewMode === 'excel' && (
                <div className={isExcelGridFullscreen ? '' : 'mt-2 space-y-2'}>
                    {!isExcelGridFullscreen && isDockedStatsOpen && dockedStatsElement}

                    <SuicideExcelGrid
                        records={filteredReferrals}
                        allRecords={normalizedAllReferrals}
                        users={users}
                        regions={configuredRegions}
                        suicideAccessScope={suicideAccessScope}
                        anonymizeDestroyed={anonymizeDestroyed}
                        onPatchRecord={saveReferralChange}
                        onCreateRecord={handleCreateFromExcelGrid}
                        onEnsureFullRecord={ensureFullSuicideRecord}
                        onReplaceLocalRecord={handleReplaceLocalRecord}
                        onRefreshRecords={refreshAllSuicideRecords}
                        onOpenDetailModal={handleEdit}
                        onOpenNotes={handleOpenNotes}
                        onOpenAttachments={handleOpenAttachments}
                        onTransferToReferral={onTransferToReferral ? handleTransferToReferralResolved : undefined}
                        currentUserName={currentUser.name}
                        isAdmin={isAdmin}
                        includeNotesInExcel={includeNotesInExcel}
                        onChangeIncludeNotesInExcel={setIncludeNotesInExcel}
                        showToast={showToast}
                        isFullscreen={isExcelGridFullscreen}
                        onToggleFullscreen={() => setPageFullscreen(!isExcelGridFullscreen)}
                        hasBlockingModal={hasBlockingModal}
                        fullscreenMeta={{
                            badge: '전체화면',
                            title: '자살시도자 의뢰대장',
                            totalCount: consentSummary.total,
                            consentedCount: consentSummary.consented,
                            consentRate: consentSummary.rate,
                        }}
                        onExportExcel={handleExportOfficialExcel}
                        onExportSelectedExcel={handleExportSelectedExcel}
                        hiddenColumns={hiddenColumns}
                        onChangeHiddenColumns={handleChangeHiddenColumns}
                        onSwitchToStats={() => {
                            setPageFullscreen(false);
                            setViewMode('stats');
                        }}
                        dockedStatsSlot={dockedStatsElement}
                        isDockedStatsOpen={isDockedStatsOpen}
                        onToggleDockedStats={() => setIsDockedStatsOpen((prev) => !prev)}
                    />
                </div>
            )}

            {viewMode === 'stats' && (
                <div className="mt-2 pb-6">
                    <SuicideMonthlyStatsTab
                        variant="full"
                        records={normalizedAllReferrals}
                        year={selectedStatsYear}
                        availableYears={availableYears}
                        onChangeYear={setSelectedStatsYear}
                        regions={configuredRegions}
                        users={users}
                        suicideAccessScope={suicideAccessScope}
                        anonymizeDestroyed={anonymizeDestroyed}
                        onBackToCombined={() => {
                            setIsDockedStatsOpen(true);
                            setViewMode('excel');
                        }}
                    />
                </div>
            )}

            {viewMode === 'cards' && !isCardsFullscreen && (
                <>
                    <div className="overflow-y-auto max-h-[72vh] custom-scrollbar pr-[var(--space-3)] pb-[var(--space-5)] mt-2">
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
                            onOpenMhisTransfer={onOpenMhisTransfer}
                            onCancelMhisQueue={onCancelMhisQueue}
                            transferredSaUids={transferredSaUids}
                            onEnsureFullRecord={ensureFullSuicideRecord}
                            hiddenColumns={hiddenColumns}
                        />
                    </div>

                    <div className="mt-3 flex items-center justify-between px-4 py-2.5 bg-white rounded-lg border border-[#C8D0DC]">
                        <div className="text-xs font-semibold text-[#5A6577]">
                            표시 건수 <strong className="text-[#182230]">{filteredReferrals.length}</strong>건 / 전체{' '}
                            <strong className="text-[#182230]">{normalizedAllReferrals.length}</strong>건
                        </div>
                    </div>
                </>
            )}

            {viewMode === 'cards' && isCardsFullscreen && (
                <div
                    data-testid="suicide-cards-fullscreen-root"
                    data-fullscreen="true"
                    className="fixed inset-0 z-40 h-screen supports-[height:100dvh]:h-[100dvh] w-screen flex flex-col bg-[#F7F8FA] overflow-hidden"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-white border-b border-[#C8D0DC] shrink-0">
                        <div className="flex flex-wrap items-center gap-2" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            <span className="px-2 py-0.5 rounded bg-[#E7F4EE] border border-[#B7DEC9] text-[11px] font-bold text-[#14533E]">
                                전체화면
                            </span>
                            <span className="text-xs font-bold text-[#182230]">
                                자살시도자 의뢰대장 · 기존 카드 보기
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#F7F8FA] border border-[#C8D0DC] text-[11px] text-[#182230]">
                                <span>
                                    표시 <strong>{filteredReferrals.length}</strong> / 전체{' '}
                                    <strong>{normalizedAllReferrals.length}</strong>건
                                </span>
                                <span className="text-[#C8D0DC]">|</span>
                                <span className="font-bold text-[#14533E]">
                                    동의율 {consentSummary.rate.toFixed(1)}%
                                </span>
                            </span>
                            <button
                                type="button"
                                onClick={handleOpenAddModal}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-bold"
                            >
                                <Plus size={14} />
                                <span>신규 등록</span>
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative w-52">
                                <Search
                                    size={13}
                                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8A94A6]"
                                />
                                <input
                                    type="text"
                                    aria-label="카드 전체화면 검색"
                                    className="w-full pl-8 pr-2.5 py-1.5 bg-[#F7F8FA] border border-[#C8D0DC] rounded-md text-xs font-semibold text-[#182230] placeholder:text-[#8A94A6] focus:outline-none focus:border-[#1D5C4B]"
                                    placeholder="이름·고유번호·의뢰자·PIC 검색"
                                    value={searchInput}
                                    onChange={handleSearchChange}
                                />
                            </div>

                            <button
                                type="button"
                                onClick={() => setShowFilters((prev) => !prev)}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-bold transition-colors ${
                                    showFilters
                                        ? 'bg-[#182230] border-[#182230] text-white'
                                        : 'bg-white border-[#C8D0DC] text-[#182230] hover:bg-[#F7F8FA]'
                                }`}
                            >
                                <Filter size={13} />
                                <span>{showFilters ? '상세 필터 닫기' : '상세 필터'}</span>
                            </button>

                            {currentUser.role === 'admin' && selectedIds.size > 0 && (
                                <button
                                    type="button"
                                    onClick={handleDeleteSelected}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold"
                                >
                                    <Trash2 size={13} />
                                    <span>{selectedIds.size}건 삭제</span>
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => setViewMode('excel')}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-semibold text-[#182230]"
                            >
                                <Table2 size={13} />
                                <span>표 편집으로</span>
                            </button>

                            <button
                                type="button"
                                data-testid="cards-fullscreen-toggle-btn"
                                aria-pressed={true}
                                onClick={() => setPageFullscreen(false)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#182230] hover:bg-[#2A374B] text-white text-xs font-bold"
                            >
                                <Minimize2 size={13} />
                                <span>전체화면 종료 (Esc)</span>
                            </button>
                        </div>
                    </div>

                    {showFilters && (
                        <div className="px-4 py-2 bg-[#F7F8FA] border-b border-[#C8D0DC] shrink-0">
                            {renderDetailFilterPanel(true)}
                        </div>
                    )}

                    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 custom-scrollbar">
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
                            onOpenMhisTransfer={onOpenMhisTransfer}
                            onCancelMhisQueue={onCancelMhisQueue}
                            transferredSaUids={transferredSaUids}
                            onEnsureFullRecord={ensureFullSuicideRecord}
                            isFullscreen={true}
                            hiddenColumns={hiddenColumns}
                        />
                    </div>
                </div>
            )}

            {isAddModalOpen && (
                <SuicideAttempterFormModal
                    isOpen={isAddModalOpen}
                    onClose={handleCloseAddModal}
                    onSubmit={onAddNewSAReferral}
                    initialData={modalInitialData}
                    currentUser={currentUser}
                    isEditing={false}
                    allReferrals={normalizedAllReferrals}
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
                    onClose={() => {
                        setEditingReferral(null);
                        setIsEditModalOpen(false);
                    }}
                    onSubmit={onUpdateSAReferral}
                    onDelete={onDeleteSAReferral}
                    referralData={editingReferral}
                    currentUser={currentUser}
                    isEditing={true}
                    allReferrals={normalizedAllReferrals}
                    showToast={showToast}
                    users={users}
                    teams={configuredTeams}
                    suicideAccessScope={suicideAccessScope}
                    anonymizeDestroyed={anonymizeDestroyed}
                />
            )}

            {isNotesModalOpen &&
                selectedReferralForNotes &&
                !shouldMaskDestroyedSuicideRecord(selectedReferralForNotes, anonymizeDestroyed) && (
                    <NotesModal
                        isOpen={isNotesModalOpen}
                        onClose={() => {
                            setSelectedReferralForNotes(null);
                            setIsNotesModalOpen(false);
                        }}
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
                    onUpdateAttachments={(updated) =>
                        handleUpdateAttachments(selectedReferralForAttachment.uid, updated)
                    }
                    initialAttachments={selectedReferralForAttachment.attachments || []}
                    initialNotes={
                        shouldMaskDestroyedSuicideRecord(selectedReferralForAttachment, anonymizeDestroyed)
                            ? []
                            : selectedReferralForAttachment.notes || []
                    }
                    onUpdateNotes={(updated) => handleUpdateNotes(selectedReferralForAttachment.uid, updated)}
                    folderType="suicideAttempter"
                    referralName={
                        shouldMaskDestroyedSuicideRecord(selectedReferralForAttachment, anonymizeDestroyed)
                            ? resolveSuicideDisplayCode(selectedReferralForAttachment)
                            : selectedReferralForAttachment.name
                    }
                />
            )}

            {isAdmin && (
                <SuicideShareModal
                    isOpen={isShareModalOpen}
                    onClose={() => setIsShareModalOpen(false)}
                    showToast={showToast}
                    onShareStateChanged={setShareEnabled}
                />
            )}
        </PageContainer>
    );
};

export default SuicideAttemptersPage;
