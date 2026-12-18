import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
    Plus,
    RefreshCw,
    CheckCircle2,
    Loader2,
    AlertTriangle,
    ChevronDown,
    Paperclip,
    ExternalLink,
    Lock,
    Filter,
    FilterX,
    Search,
    X,
    Maximize2,
    Minimize2,
    Download,
    BarChart3,
    LogOut,
    ArrowRightCircle,
    MessageSquareText,
    PanelRightClose,
    PanelRightOpen,
    Pencil,
    Send,
    Columns3,
} from 'lucide-react';
import type { ReferralNote, SuicideAttempterReferral, User } from '../../types';
import { isSummarySuicideReferral } from '../../utils/clientIdentity';
import { todayKST } from '../../utils/date';
import { safeLocalStorage } from '../../utils/safeLocalStorage';
import {
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    computeSuicideAbsenceStatus,
    filterSuicideAssigneeUsers,
    normalizeSuicideDisposalProofMethods,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
    type SuicideAccessCandidate,
    type SuicideAccessScope,
} from '../../shared/suicideAccess';
import {
    SUICIDE_DEFAULT_HIDDEN_COLUMNS,
    SUICIDE_EXCEL_COLUMNS,
    SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY,
    SUICIDE_LOCKED_VISIBLE_COLUMNS,
    SUICIDE_MASKED_NAME_LABEL,
    buildMultiCellPastePatches,
    buildRegionOptionList,
    collectSuicideColumnFilterOptions,
    filterSuicideExcelRecords,
    getActiveSuicideFilterColumns,
    getExcelCellDisplayValue,
    getSuicideColumnFilterGroupMeta,
    isCellEditable,
    isSuicideColumnFilterActive,
    normalizeSuicideHiddenColumns,
    parseExcelCellInputToPatch,
    parseStoredSuicideHiddenColumns,
    parseTsvClipboard,
    resolveSuicideGridEscapeAction,
    resolveVisibleSuicideColumns,
    type SuicideColumnFilterMap,
    type SuicideColumnFilterRule,
    type SuicideExcelColumnDef,
    type SuicideExcelColumnKey,
} from '../../shared/suicideExcelDomain';
import { nextSuicideAttempterUid } from './SuicideAttempterFormModal';

export type ExcelFontSizeStep = 'sm' | 'md' | 'lg';
export type ExcelRowHeightStep = 'compact' | 'normal' | 'tall';
export type GridSyncState = 'idle' | 'saving' | 'saved' | 'conflict' | 'error';

interface CellCoord {
    row: number;
    col: number;
}

interface ConflictState {
    uid: string;
    rowCode: string;
    columnKey: SuicideExcelColumnKey;
    columnLabel: string;
    myInput: string;
    myPatch: Partial<SuicideAttempterReferral>;
    latestRecord: SuicideAttempterReferral;
}

export interface SuicideExcelFullscreenMeta {
    badge?: string;
    title: string;
    totalCount: number;
    consentedCount: number;
    consentRate: number;
}

export interface SuicideExcelGridProps {
    records: SuicideAttempterReferral[];
    allRecords?: SuicideAttempterReferral[];
    users: Array<User | SuicideAccessCandidate>;
    regions?: string[];
    suicideAccessScope: SuicideAccessScope;
    anonymizeDestroyed: boolean;
    onPatchRecord: (uid: string, patch: Partial<SuicideAttempterReferral>) => Promise<SuicideAttempterReferral>;
    onCreateRecord: (newRecord: SuicideAttempterReferral) => Promise<SuicideAttempterReferral>;
    onEnsureFullRecord?: (uid: string) => Promise<SuicideAttempterReferral | null>;
    onReplaceLocalRecord?: (record: SuicideAttempterReferral) => void;
    onRefreshRecords?: () => Promise<void> | void;
    onOpenDetailModal?: (record: SuicideAttempterReferral) => void;
    onOpenNotes?: (record: SuicideAttempterReferral) => void;
    onOpenAttachments?: (record: SuicideAttempterReferral) => void;
    onTransferToReferral?: (record: SuicideAttempterReferral) => void | Promise<void>;
    currentUserName?: string;
    includeNotesInExcel?: boolean;
    onChangeIncludeNotesInExcel?: (include: boolean) => void;
    showToast?: (msg: string) => void;
    isShareMode?: boolean;
    isAdmin?: boolean;
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void;
    hasBlockingModal?: boolean;
    fullscreenMeta?: SuicideExcelFullscreenMeta;
    onExportExcel?: () => void;
    onExportSelectedExcel?: () => void;
    hiddenColumns?: SuicideExcelColumnKey[];
    onChangeHiddenColumns?: (nextHidden: SuicideExcelColumnKey[]) => void;
    onSwitchToStats?: () => void;
    onLockShareSession?: () => void;
    dockedStatsSlot?: React.ReactNode;
    isDockedStatsOpen?: boolean;
    onToggleDockedStats?: () => void;
}

const FONT_SIZE_CONFIG: Record<ExcelFontSizeStep, { label: string; textClass: string; badgeClass: string }> = {
    sm: { label: '작게', textClass: 'text-[12px]', badgeClass: 'text-[11px]' },
    md: { label: '보통', textClass: 'text-[14px]', badgeClass: 'text-[12px]' },
    lg: { label: '크게', textClass: 'text-[16px]', badgeClass: 'text-[14px]' },
};

const ROW_HEIGHT_CONFIG: Record<ExcelRowHeightStep, { label: string; heightPx: number }> = {
    compact: { label: '촘촘', heightPx: 32 },
    normal: { label: '표준', heightPx: 40 },
    tall: { label: '넉넉', heightPx: 48 },
};

const FONT_STORAGE_KEY = 'imhc_sa_excel_font_step';
const HEIGHT_STORAGE_KEY = 'imhc_sa_excel_height_step';
const MEMO_PANEL_STORAGE_KEY = 'imhc_sa_excel_memo_panel_open';

function readInitialMemoPanelOpen(): boolean {
    const saved = safeLocalStorage.getItem(MEMO_PANEL_STORAGE_KEY);
    if (saved === '1') return true;
    return false;
}

function readInitialFontStep(): ExcelFontSizeStep {
    const saved = safeLocalStorage.getItem(FONT_STORAGE_KEY);
    if (saved === 'sm' || saved === 'md' || saved === 'lg') return saved;
    return 'md';
}

function readInitialHeightStep(): ExcelRowHeightStep {
    const saved = safeLocalStorage.getItem(HEIGHT_STORAGE_KEY);
    if (saved === 'compact' || saved === 'normal' || saved === 'tall') return saved;
    return 'normal';
}

function getProcessingTone(status: string): string {
    if (status === '서비스동의') return 'bg-[#E7F4EE] text-[#14533E] font-semibold';
    if (status === '처리중') return 'bg-[#EAF1FB] text-[#1E4785] font-semibold';
    if (status === '개인정보파기' || status === '거부') return 'bg-[#F1F3F6] text-[#5A6577]';
    return 'text-[#182230]';
}

const SuicideExcelGrid: React.FC<SuicideExcelGridProps> = ({
    records,
    allRecords,
    users,
    regions = [],
    suicideAccessScope,
    anonymizeDestroyed,
    onPatchRecord,
    onCreateRecord,
    onEnsureFullRecord,
    onReplaceLocalRecord,
    onRefreshRecords,
    onOpenDetailModal,
    onOpenAttachments,
    onTransferToReferral,
    currentUserName,
    includeNotesInExcel = false,
    onChangeIncludeNotesInExcel,
    showToast,
    isShareMode = false,
    isAdmin = false,
    isFullscreen = false,
    onToggleFullscreen,
    hasBlockingModal = false,
    fullscreenMeta,
    onExportExcel,
    onExportSelectedExcel,
    hiddenColumns: controlledHiddenColumns,
    onChangeHiddenColumns,
    onSwitchToStats,
    onLockShareSession,
    dockedStatsSlot,
    isDockedStatsOpen = false,
    onToggleDockedStats,
}) => {
    const [fontStep, setFontStep] = useState<ExcelFontSizeStep>(readInitialFontStep);
    const [heightStep, setHeightStep] = useState<ExcelRowHeightStep>(readInitialHeightStep);
    const [isMemoPanelOpen, setIsMemoPanelOpen] = useState<boolean>(readInitialMemoPanelOpen);
    const [selectedCell, setSelectedCell] = useState<CellCoord | null>(null);
    const [activeRowUid, setActiveRowUid] = useState<string | null>(null);
    const [memoDraftByUid, setMemoDraftByUid] = useState<Record<string, string>>({});
    const [editingMemoId, setEditingMemoId] = useState<string | null>(null);
    const effectiveIsAdmin = !isShareMode && Boolean(isAdmin);
    const [editingMemoText, setEditingMemoText] = useState<string>('');
    const [isSavingMemo, setIsSavingMemo] = useState<boolean>(false);
    const [isHydratingMemo, setIsHydratingMemo] = useState<boolean>(false);
    const [editingCell, setEditingCell] = useState<CellCoord | null>(null);
    const [draftValue, setDraftValue] = useState<string>('');
    const [dropdownHighlightIdx, setDropdownHighlightIdx] = useState<number>(0);
    const [syncState, setSyncState] = useState<GridSyncState>('saved');
    const [lastSavedLabel, setLastSavedLabel] = useState<string>('저장됨');
    const [savingRowUids, setSavingRowUids] = useState<Set<string>>(new Set());
    const [conflict, setConflict] = useState<ConflictState | null>(null);
    const [isAddingRow, setIsAddingRow] = useState<boolean>(false);
    const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
    const [columnFilters, setColumnFilters] = useState<SuicideColumnFilterMap>({});
    const [openFilterCol, setOpenFilterCol] = useState<SuicideExcelColumnKey | null>(null);
    const [filterPopoverPos, setFilterPopoverPos] = useState<{ top: number; left: number } | null>(null);
    const [lastFocusedColIdx, setLastFocusedColIdx] = useState<number>(0);
    const [localHiddenColumns, setLocalHiddenColumns] = useState<SuicideExcelColumnKey[]>(() =>
        parseStoredSuicideHiddenColumns(safeLocalStorage.getItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY)),
    );
    const [isColumnPickerOpen, setIsColumnPickerOpen] = useState<boolean>(false);
    const [columnPickerPos, setColumnPickerPos] = useState<{ top: number; left: number } | null>(null);
    const [draftProofMethods, setDraftProofMethods] = useState<string[]>([]);
    const [draftProofOther, setDraftProofOther] = useState<string>('');
    const [proofPopoverPos, setProofPopoverPos] = useState<{ top: number; left: number } | null>(null);

    const effectiveHiddenColumns = controlledHiddenColumns ?? localHiddenColumns;
    const visibleColumns = useMemo(
        () => resolveVisibleSuicideColumns(effectiveHiddenColumns),
        [effectiveHiddenColumns],
    );

    const updateHiddenColumns = useCallback(
        (nextRaw: SuicideExcelColumnKey[]) => {
            const normalized = normalizeSuicideHiddenColumns(nextRaw);
            safeLocalStorage.setItem(SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(normalized));
            if (onChangeHiddenColumns) {
                onChangeHiddenColumns(normalized);
            } else {
                setLocalHiddenColumns(normalized);
            }
            setEditingCell(null);
            setSelectedCell(null);
        },
        [onChangeHiddenColumns],
    );

    const handleToggleColumnVisibility = useCallback(
        (colKey: SuicideExcelColumnKey) => {
            if (SUICIDE_LOCKED_VISIBLE_COLUMNS.includes(colKey)) return;
            const currentSet = new Set(effectiveHiddenColumns);
            if (currentSet.has(colKey)) {
                currentSet.delete(colKey);
            } else {
                currentSet.add(colKey);
            }
            if (openFilterCol === colKey && currentSet.has(colKey)) {
                setOpenFilterCol(null);
            }
            updateHiddenColumns(Array.from(currentSet));
        },
        [effectiveHiddenColumns, openFilterCol, updateHiddenColumns],
    );

    const handleResetColumnVisibility = useCallback(() => {
        updateHiddenColumns([...SUICIDE_DEFAULT_HIDDEN_COLUMNS]);
    }, [updateHiddenColumns]);

    const columnPickerRef = useRef<HTMLDivElement | null>(null);
    const columnPickerBtnRef = useRef<HTMLButtonElement | null>(null);

    const gridContainerRef = useRef<HTMLDivElement | null>(null);
    const activeInputRef = useRef<HTMLInputElement | null>(null);
    const memoTextareaRef = useRef<HTMLTextAreaElement | null>(null);
    const filterPopoverRef = useRef<HTMLDivElement | null>(null);
    const filterSearchInputRef = useRef<HTMLInputElement | null>(null);
    const filterBtnRefs = useRef<Map<SuicideExcelColumnKey, HTMLButtonElement>>(new Map());
    const cellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
    const committingRef = useRef<boolean>(false);

    const visibleRows = useMemo(
        () => filterSuicideExcelRecords(records, columnFilters, anonymizeDestroyed),
        [records, columnFilters, anonymizeDestroyed],
    );
    const visibleRecords = useMemo(() => visibleRows.map((entry) => entry.record), [visibleRows]);
    const activeFilterCols = useMemo(() => getActiveSuicideFilterColumns(columnFilters), [columnFilters]);
    const uidPoolRecords = allRecords ?? records;

    const eligibleUsers = useMemo(
        () => filterSuicideAssigneeUsers(users, suicideAccessScope),
        [users, suicideAccessScope],
    );
    const eligibleAssigneeNames = useMemo(
        () => Array.from(new Set(eligibleUsers.map((u) => String(u.name || '').trim()).filter(Boolean))),
        [eligibleUsers],
    );
    const regionOptions = useMemo(() => buildRegionOptionList(regions), [regions]);

    const handleChangeFontStep = useCallback((step: ExcelFontSizeStep) => {
        setFontStep(step);
        safeLocalStorage.setItem(FONT_STORAGE_KEY, step);
    }, []);

    const handleChangeHeightStep = useCallback((step: ExcelRowHeightStep) => {
        setHeightStep(step);
        safeLocalStorage.setItem(HEIGHT_STORAGE_KEY, step);
    }, []);

    const handleToggleMemoPanel = useCallback(() => {
        setIsMemoPanelOpen((prev) => {
            const next = !prev;
            safeLocalStorage.setItem(MEMO_PANEL_STORAGE_KEY, next ? '1' : '0');
            return next;
        });
    }, []);

    useEffect(() => {
        if (selectedCell && visibleRows[selectedCell.row]) {
            const uid = visibleRows[selectedCell.row].record.uid;
            setActiveRowUid((prev) => (prev === uid ? prev : uid));
            return;
        }
        if (visibleRows.length === 0) {
            setActiveRowUid(null);
            return;
        }
        setActiveRowUid((prev) => {
            if (prev && visibleRows.some((r) => r.record.uid === prev)) {
                return prev;
            }
            return visibleRows[0].record.uid;
        });
    }, [selectedCell, visibleRows]);

    const activeRowEntry = useMemo(() => {
        if (selectedCell && visibleRows[selectedCell.row]) {
            return visibleRows[selectedCell.row];
        }
        if (activeRowUid) {
            const found = visibleRows.find((r) => r.record.uid === activeRowUid);
            if (found) return found;
        }
        return visibleRows[0] ?? null;
    }, [selectedCell, activeRowUid, visibleRows]);

    const activeRecord = activeRowEntry?.record ?? null;
    const isActiveMasked = useMemo(
        () => (activeRecord ? shouldMaskDestroyedSuicideRecord(activeRecord, anonymizeDestroyed) : false),
        [activeRecord, anonymizeDestroyed],
    );

    useEffect(() => {
        setEditingMemoId(null);
        setEditingMemoText('');
    }, [activeRecord?.uid]);

    useEffect(() => {
        if (!activeRecord || isActiveMasked || !onEnsureFullRecord) return;
        if (!isSummarySuicideReferral(activeRecord)) return;
        let cancelled = false;
        setIsHydratingMemo(true);
        onEnsureFullRecord(activeRecord.uid)
            .catch(() => null)
            .finally(() => {
                if (!cancelled) setIsHydratingMemo(false);
            });
        return () => {
            cancelled = true;
        };
    }, [activeRecord, isActiveMasked, onEnsureFullRecord]);

    const getOptionsForColumn = useCallback(
        (col: SuicideExcelColumnDef, record?: SuicideAttempterReferral): string[] => {
            if (col.key === 'region') {
                const cur = String(record?.region ?? '').trim();
                return cur && !regionOptions.includes(cur) ? [cur, ...regionOptions] : regionOptions;
            }
            if (col.key === 'assignee') {
                const cur = String(record?.assignee ?? '').trim();
                const base = [...eligibleAssigneeNames];
                if (cur && !base.includes(cur)) {
                    base.unshift(cur);
                }
                return base;
            }
            if (col.key === 'requestAgency' || col.key === 'infoTarget') {
                return col.options ? [...col.options] : [];
            }
            const baseOpts = col.options ? [...col.options] : [];
            if (record) {
                const displayCur = getExcelCellDisplayValue(record, col.key, 0, anonymizeDestroyed);
                if (displayCur && !baseOpts.includes(displayCur)) {
                    baseOpts.push(displayCur);
                }
            }
            return baseOpts;
        },
        [regionOptions, eligibleAssigneeNames, anonymizeDestroyed],
    );

    const focusCellElement = useCallback((coord: CellCoord) => {
        const key = `${coord.row}:${coord.col}`;
        requestAnimationFrame(() => {
            const el = cellRefs.current.get(key);
            if (el && document.activeElement !== activeInputRef.current) {
                el.focus({ preventScroll: false });
            }
        });
    }, []);

    useEffect(() => {
        if (editingCell && activeInputRef.current) {
            activeInputRef.current.focus();
            if (activeInputRef.current.type === 'text' || activeInputRef.current.type === 'number') {
                activeInputRef.current.select();
            }
        }
    }, [editingCell]);

    useEffect(() => {
        if (!onRefreshRecords) return;
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            if (editingCell || conflict || isAddingRow) return;
            Promise.resolve(onRefreshRecords()).catch(() => {});
        }, 15000);
        return () => clearInterval(timer);
    }, [onRefreshRecords, editingCell, conflict, isAddingRow]);

    const markRowSaving = useCallback((uid: string, saving: boolean) => {
        setSavingRowUids((prev) => {
            const next = new Set(prev);
            if (saving) next.add(uid);
            else next.delete(uid);
            return next;
        });
    }, []);

    const updateFilterPopoverPosition = useCallback((colKey: SuicideExcelColumnKey) => {
        const btn = filterBtnRefs.current.get(colKey);
        if (!btn || typeof window === 'undefined') return;
        const rect = btn.getBoundingClientRect();
        const popoverWidth = 264;
        const popoverMaxHeight = 380;
        const clampedLeft = Math.max(12, Math.min(rect.left - 8, window.innerWidth - popoverWidth - 12));
        const spaceBelow = window.innerHeight - rect.bottom;
        const top =
            spaceBelow < popoverMaxHeight && rect.top > popoverMaxHeight
                ? Math.max(12, rect.top - popoverMaxHeight - 4)
                : rect.bottom + 4;
        setFilterPopoverPos({ top, left: clampedLeft });
    }, []);

    const handleToggleFilterPopover = useCallback(
        (e: React.MouseEvent<HTMLButtonElement>, colKey: SuicideExcelColumnKey) => {
            e.preventDefault();
            e.stopPropagation();
            if (editingCell) {
                setEditingCell(null);
            }
            if (openFilterCol === colKey) {
                setOpenFilterCol(null);
                return;
            }
            setOpenFilterCol(colKey);
            updateFilterPopoverPosition(colKey);
        },
        [editingCell, openFilterCol, updateFilterPopoverPosition],
    );

    useEffect(() => {
        if (!openFilterCol) return;
        requestAnimationFrame(() => {
            filterSearchInputRef.current?.focus();
        });
        const handleOutsideMouseDown = (ev: MouseEvent) => {
            const target = ev.target as Node | null;
            if (!target) return;
            if (filterPopoverRef.current?.contains(target)) return;
            const activeBtn = filterBtnRefs.current.get(openFilterCol);
            if (activeBtn?.contains(target)) return;
            setOpenFilterCol(null);
        };
        const handleReposition = () => {
            updateFilterPopoverPosition(openFilterCol);
        };
        const scroller = gridContainerRef.current;
        document.addEventListener('mousedown', handleOutsideMouseDown);
        window.addEventListener('resize', handleReposition);
        window.addEventListener('scroll', handleReposition, true);
        scroller?.addEventListener('scroll', handleReposition);
        return () => {
            document.removeEventListener('mousedown', handleOutsideMouseDown);
            window.removeEventListener('resize', handleReposition);
            window.removeEventListener('scroll', handleReposition, true);
            scroller?.removeEventListener('scroll', handleReposition);
        };
    }, [openFilterCol, updateFilterPopoverPosition]);

    useEffect(() => {
        if (!openFilterCol && !isColumnPickerOpen && !isFullscreen) return;
        const handleEscapeKey = (ev: KeyboardEvent) => {
            if (ev.key !== 'Escape' || ev.defaultPrevented) return;
            if (isColumnPickerOpen) {
                ev.preventDefault();
                setIsColumnPickerOpen(false);
                return;
            }
            const action = resolveSuicideGridEscapeAction({
                hasOpenFilter: Boolean(openFilterCol),
                isEditingCell: Boolean(editingCell),
                hasConflict: Boolean(conflict),
                hasBlockingModal,
                isFullscreen,
            });
            if (action === 'close-filter') {
                ev.preventDefault();
                setOpenFilterCol(null);
            } else if (action === 'exit-fullscreen' && onToggleFullscreen) {
                ev.preventDefault();
                onToggleFullscreen();
            }
        };
        document.addEventListener('keydown', handleEscapeKey);
        return () => {
            document.removeEventListener('keydown', handleEscapeKey);
        };
    }, [openFilterCol, isColumnPickerOpen, isFullscreen, editingCell, conflict, hasBlockingModal, onToggleFullscreen]);

    const applyColumnFilterRule = useCallback(
        (colKey: SuicideExcelColumnKey, updater: (prev: SuicideColumnFilterRule) => SuicideColumnFilterRule | null) => {
            setEditingCell(null);
            setSelectedCell(null);
            setColumnFilters((prevMap) => {
                const prevRule = prevMap[colKey] || { query: '', selectedValues: null };
                const nextRule = updater(prevRule);
                const nextMap: SuicideColumnFilterMap = { ...prevMap };
                if (!nextRule || !isSuicideColumnFilterActive(nextRule)) {
                    delete nextMap[colKey];
                } else {
                    nextMap[colKey] = nextRule;
                }
                return nextMap;
            });
        },
        [],
    );

    const handleClearColumnFilter = useCallback((colKey: SuicideExcelColumnKey) => {
        setEditingCell(null);
        setSelectedCell(null);
        setColumnFilters((prev) => {
            if (!prev[colKey]) return prev;
            const next = { ...prev };
            delete next[colKey];
            return next;
        });
    }, []);

    const handleClearAllColumnFilters = useCallback(() => {
        setEditingCell(null);
        setSelectedCell(null);
        setColumnFilters({});
        setOpenFilterCol(null);
    }, []);

    const openFilterOptions = useMemo(() => {
        if (!openFilterCol) return [];
        return collectSuicideColumnFilterOptions(records, openFilterCol, columnFilters, anonymizeDestroyed);
    }, [openFilterCol, records, columnFilters, anonymizeDestroyed]);

    const updateColumnPickerPosition = useCallback(() => {
        const btn = columnPickerBtnRef.current;
        if (!btn || typeof window === 'undefined') return;
        const rect = btn.getBoundingClientRect();
        const width = 256;
        const clampedLeft = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
        setColumnPickerPos({ top: rect.bottom + 6, left: clampedLeft });
    }, []);

    useEffect(() => {
        if (!isColumnPickerOpen) return;
        updateColumnPickerPosition();
        const handleOutside = (ev: MouseEvent) => {
            const target = ev.target as Node | null;
            if (!target) return;
            if (columnPickerRef.current?.contains(target)) return;
            if (columnPickerBtnRef.current?.contains(target)) return;
            setIsColumnPickerOpen(false);
        };
        const handleReposition = () => updateColumnPickerPosition();
        document.addEventListener('mousedown', handleOutside);
        window.addEventListener('resize', handleReposition);
        window.addEventListener('scroll', handleReposition, true);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            window.removeEventListener('resize', handleReposition);
            window.removeEventListener('scroll', handleReposition, true);
        };
    }, [isColumnPickerOpen, updateColumnPickerPosition]);

    const startEditing = useCallback(
        (rowIdx: number, colIdx: number, initialOverride?: string) => {
            if (rowIdx < 0 || rowIdx >= visibleRows.length) return;
            if (colIdx < 0 || colIdx >= visibleColumns.length) return;
            const { record, baseIndex } = visibleRows[rowIdx];
            const col = visibleColumns[colIdx];
            if (!isCellEditable(record, col.key, anonymizeDestroyed, { isAdmin: effectiveIsAdmin })) {
                if (col.key === 'disposalProof') {
                    showToast?.('처리구분이 개인정보파기인 행에서만 파기 증빙자료를 선택할 수 있습니다.');
                } else if (
                    col.key === 'processingStatus' &&
                    String(record?.processingStatus ?? '').trim() === '개인정보파기'
                ) {
                    showToast?.(
                        isShareMode
                            ? '개인정보파기 처리된 기록의 처리구분은 공유 링크에서 되돌릴 수 없습니다.'
                            : '개인정보파기 상태 해제는 관리자만 수행할 수 있습니다.',
                    );
                } else if (col.key === 'absenceIntervention') {
                    onOpenDetailModal?.(record);
                } else if (shouldMaskDestroyedSuicideRecord(record, anonymizeDestroyed)) {
                    showToast?.('개인정보파기 익명 처리된 항목의 인적사항·비고는 편집할 수 없습니다.');
                } else if (col.key === 'age') {
                    showToast?.('연령은 생년월일 기준 오늘 만나이로 자동 계산됩니다.');
                }
                return;
            }
            const currentVal =
                initialOverride !== undefined
                    ? initialOverride
                    : getExcelCellDisplayValue(record, col.key, baseIndex, anonymizeDestroyed);
            setSelectedCell({ row: rowIdx, col: colIdx });
            setEditingCell({ row: rowIdx, col: colIdx });
            setDraftValue(currentVal);
            if (col.kind === 'multiselect' && col.key === 'disposalProof') {
                setDraftProofMethods(normalizeSuicideDisposalProofMethods(record.disposalProofMethods));
                setDraftProofOther(String(record.disposalProofOther ?? ''));
                const cellEl = cellRefs.current.get(`${rowIdx}:${colIdx}`);
                if (cellEl && typeof window !== 'undefined') {
                    const rect = cellEl.getBoundingClientRect();
                    const width = 240;
                    const clampedLeft = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
                    setProofPopoverPos({ top: rect.bottom + 4, left: clampedLeft });
                } else {
                    setProofPopoverPos(null);
                }
            } else if (col.kind === 'select') {
                const opts = getOptionsForColumn(col, record);
                const foundIdx = opts.indexOf(currentVal);
                setDropdownHighlightIdx(foundIdx >= 0 ? foundIdx : 0);
            }
        },
        [visibleRows, visibleColumns, anonymizeDestroyed, getOptionsForColumn, showToast, onOpenDetailModal],
    );

    const cancelEditing = useCallback(
        (restoreFocusCoord?: CellCoord | null) => {
            const target = restoreFocusCoord ?? editingCell ?? selectedCell;
            setEditingCell(null);
            setDraftValue('');
            if (target) {
                focusCellElement(target);
            }
        },
        [editingCell, selectedCell, focusCellElement],
    );

    const executeCellSave = useCallback(
        async (
            record: SuicideAttempterReferral,
            col: SuicideExcelColumnDef,
            inputValue: string,
        ): Promise<boolean> => {
            let baseRecord = record;
            if (isSummarySuicideReferral(baseRecord) && onEnsureFullRecord) {
                const hydrated = await onEnsureFullRecord(baseRecord.uid);
                if (!hydrated) {
                    setSyncState('error');
                    return false;
                }
                baseRecord = hydrated;
            }

            const patchOrErr = parseExcelCellInputToPatch(baseRecord, col.key, inputValue, {
                anonymizeDestroyed,
                isAdmin: effectiveIsAdmin,
                eligibleAssignees: eligibleAssigneeNames,
            });
            if (!patchOrErr) {
                return true;
            }
            if ('error' in patchOrErr) {
                showToast?.(patchOrErr.error);
                setSyncState('error');
                setLastSavedLabel(patchOrErr.error);
                return false;
            }

            setSyncState('saving');
            markRowSaving(baseRecord.uid, true);
            try {
                await onPatchRecord(baseRecord.uid, {
                    ...patchOrErr,
                    version: baseRecord.version ?? 1,
                });
                setSyncState('saved');
                setLastSavedLabel(`저장됨 (${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`);
                return true;
            } catch (err: any) {
                if (err?.status === 409 || err?.code === 'VERSION_CONFLICT') {
                    setSyncState('conflict');
                    const latestRec: SuicideAttempterReferral = err?.latestRecord || {
                        ...baseRecord,
                        version: err?.currentVersion ?? (Number(baseRecord.version) || 1) + 1,
                    };
                    setConflict({
                        uid: baseRecord.uid,
                        rowCode: resolveSuicideDisplayCode(baseRecord),
                        columnKey: col.key,
                        columnLabel: col.label,
                        myInput: inputValue,
                        myPatch: patchOrErr,
                        latestRecord: latestRec,
                    });
                    return false;
                }
                setSyncState('error');
                showToast?.(`저장 실패: ${err?.message || '서버 오류'}`);
                return false;
            } finally {
                markRowSaving(baseRecord.uid, false);
            }
        },
        [onEnsureFullRecord, anonymizeDestroyed, effectiveIsAdmin, eligibleAssigneeNames, markRowSaving, onPatchRecord, showToast],
    );

    const commitDisposalProof = useCallback(
        async (record: SuicideAttempterReferral, methods: string[], otherText: string, restoreCoord?: CellCoord) => {
            if (committingRef.current) return;
            committingRef.current = true;
            setEditingCell(null);
            try {
                let baseRecord = record;
                if (isSummarySuicideReferral(baseRecord) && onEnsureFullRecord) {
                    const hydrated = await onEnsureFullRecord(baseRecord.uid);
                    if (!hydrated) {
                        setSyncState('error');
                        return;
                    }
                    baseRecord = hydrated;
                }
                const normalizedMethods = normalizeSuicideDisposalProofMethods(methods);
                const normalizedOther = normalizedMethods.includes('기타') ? otherText.trim() : '';
                const prevMethods = normalizeSuicideDisposalProofMethods(baseRecord.disposalProofMethods);
                const prevOther = String(baseRecord.disposalProofOther ?? '').trim();
                if (
                    JSON.stringify(prevMethods) === JSON.stringify(normalizedMethods) &&
                    prevOther === normalizedOther
                ) {
                    if (restoreCoord) focusCellElement(restoreCoord);
                    return;
                }
                setSyncState('saving');
                markRowSaving(baseRecord.uid, true);
                try {
                    await onPatchRecord(baseRecord.uid, {
                        disposalProofMethods: normalizedMethods,
                        disposalProofOther: normalizedOther,
                        version: baseRecord.version ?? 1,
                    });
                    setSyncState('saved');
                    setLastSavedLabel(
                        `저장됨 (${new Date().toLocaleTimeString('ko-KR', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                        })})`,
                    );
                } catch (err: any) {
                    setSyncState('error');
                    showToast?.(`파기 증빙자료 저장 실패: ${err?.message || '서버 오류'}`);
                } finally {
                    markRowSaving(baseRecord.uid, false);
                }
                if (restoreCoord) focusCellElement(restoreCoord);
            } finally {
                committingRef.current = false;
            }
        },
        [onEnsureFullRecord, markRowSaving, onPatchRecord, showToast, focusCellElement],
    );

    const moveSelection = useCallback(
        (fromRow: number, fromCol: number, dRow: number, dCol: number) => {
            if (visibleRows.length === 0 || visibleColumns.length === 0) return;
            let nextRow = fromRow + dRow;
            let nextCol = fromCol + dCol;
            if (nextCol >= visibleColumns.length) {
                nextCol = 0;
                nextRow += 1;
            } else if (nextCol < 0) {
                nextCol = visibleColumns.length - 1;
                nextRow -= 1;
            }
            nextRow = Math.max(0, Math.min(visibleRows.length - 1, nextRow));
            nextCol = Math.max(0, Math.min(visibleColumns.length - 1, nextCol));
            const nextCoord = { row: nextRow, col: nextCol };
            setSelectedCell(nextCoord);
            focusCellElement(nextCoord);
        },
        [visibleRows.length, visibleColumns.length, focusCellElement],
    );

    const commitEditing = useCallback(
        async (overrideValue?: string, moveDelta?: { dRow: number; dCol: number }, restoreFocus = false) => {
            if (!editingCell || committingRef.current) return;
            const { row, col } = editingCell;
            const record = visibleRows[row]?.record;
            const colDef = visibleColumns[col];
            if (colDef?.kind === 'multiselect') {
                setEditingCell(null);
                return;
            }
            const valToSave = overrideValue !== undefined ? overrideValue : draftValue;
            committingRef.current = true;
            setEditingCell(null);
            try {
                if (record && colDef) {
                    await executeCellSave(record, colDef, valToSave);
                }
                if (moveDelta) {
                    moveSelection(row, col, moveDelta.dRow, moveDelta.dCol);
                } else if (restoreFocus) {
                    focusCellElement({ row, col });
                }
            } finally {
                committingRef.current = false;
            }
        },
        [editingCell, visibleRows, visibleColumns, draftValue, executeCellSave, moveSelection, focusCellElement],
    );

    const handleAddNewRow = useCallback(async () => {
        if (isAddingRow) return;
        setIsAddingRow(true);
        setSyncState('saving');
        try {
            const today = todayKST();
            const newUid = nextSuicideAttempterUid(uidPoolRecords, today.slice(0, 4));
            const nameColIdx = Math.max(0, visibleColumns.findIndex((c) => c.key === 'name'));
            const blankRecord: SuicideAttempterReferral = {
                uid: newUid,
                sn: newUid,
                requestAgency: '경찰',
                requesterInfo: '',
                privacyAcquisitionDate: today,
                receiptDate: today,
                pic: '',
                name: '',
                gender: '기타',
                birthDate: '',
                age: 0,
                infoTarget: '자살시도자',
                processingStatus: '처리중',
                disposalReason: '',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                region: '',
                assignee: eligibleAssigneeNames[0] || '',
                remarks: '',
                notes: [],
                attachments: [],
            };
            const created = await onCreateRecord(blankRecord);
            const targetUid = created?.uid || newUid;
            setActiveRowUid(targetUid);
            setSyncState('saved');
            setLastSavedLabel(`신규 행 추가됨 (${targetUid})`);
            requestAnimationFrame(() => {
                setSelectedCell({ row: 0, col: nameColIdx });
                setLastFocusedColIdx(nameColIdx);
                focusCellElement({ row: 0, col: nameColIdx });
            });
        } catch (err: any) {
            setSyncState('error');
            showToast?.(`새 행 추가 실패: ${err?.message || '서버 오류'}`);
        } finally {
            setIsAddingRow(false);
        }
    }, [isAddingRow, uidPoolRecords, visibleColumns, eligibleAssigneeNames, onCreateRecord, focusCellElement, showToast]);

    const applyMultiCellPaste = useCallback(
        async (clipboardText: string, anchor: CellCoord) => {
            const matrix = parseTsvClipboard(clipboardText);
            if (matrix.length === 0) return;

            committingRef.current = true;
            setEditingCell(null);
            try {
                const hydratedRecords = [...visibleRecords];
                if (onEnsureFullRecord) {
                    const targetEnd = Math.min(visibleRecords.length, anchor.row + matrix.length);
                    for (let r = anchor.row; r < targetEnd; r++) {
                        if (isSummarySuicideReferral(hydratedRecords[r])) {
                            const full = await onEnsureFullRecord(hydratedRecords[r].uid);
                            if (full) hydratedRecords[r] = full;
                        }
                    }
                }

                const { rowPatches, newRows, errors } = buildMultiCellPastePatches({
                    records: hydratedRecords,
                    startRowIndex: anchor.row,
                    startColumnIndex: anchor.col,
                    matrix,
                    columns: visibleColumns,
                    anonymizeDestroyed,
                    isAdmin: effectiveIsAdmin,
                    eligibleAssignees: eligibleAssigneeNames,
                });

                if (errors.length > 0) {
                    showToast?.(`붙여넣기 일부 제외: ${errors[0]}`);
                }
                if (rowPatches.length === 0 && newRows.length === 0) {
                    return;
                }

                setSyncState('saving');
                let updatedCount = 0;
                try {
                    for (const item of rowPatches) {
                        const baseRec = hydratedRecords[item.rowIndex];
                        markRowSaving(item.uid, true);
                        try {
                            await onPatchRecord(item.uid, {
                                ...item.patch,
                                version: baseRec?.version ?? 1,
                            });
                            updatedCount += 1;
                        } finally {
                            markRowSaving(item.uid, false);
                        }
                    }
                    const runningList = [...uidPoolRecords];
                    const today = todayKST();
                    for (const draftNew of newRows) {
                        const nextUid = nextSuicideAttempterUid(runningList, today.slice(0, 4));
                        const createdPayload: SuicideAttempterReferral = {
                            uid: nextUid,
                            sn: String(draftNew.sn || nextUid),
                            requestAgency: String(draftNew.requestAgency || '경찰'),
                            requesterInfo: String(draftNew.requesterInfo || ''),
                            privacyAcquisitionDate: String(draftNew.privacyAcquisitionDate || draftNew.receiptDate || today),
                            receiptDate: String(draftNew.receiptDate || today),
                            pic: String(draftNew.pic || ''),
                            name: String(draftNew.name || ''),
                            gender: String(draftNew.gender || '기타'),
                            birthDate: String(draftNew.birthDate || ''),
                            age: Number(draftNew.age || 0),
                            infoTarget: String(draftNew.infoTarget || '자살시도자'),
                            processingStatus: (draftNew.processingStatus as any) || '처리중',
                            disposalReason: (draftNew.disposalReason as any) || '',
                            interventionStatus: (draftNew.interventionStatus as any) || '일반상담(미등록)',
                            registrationStatus: (draftNew.registrationStatus as any) || '미등록',
                            region: String(draftNew.region || ''),
                            assignee: String(draftNew.assignee || ''),
                            remarks: String(draftNew.remarks || ''),
                            notes: [],
                            attachments: [],
                        };
                        const saved = await onCreateRecord(createdPayload);
                        runningList.push(saved);
                        updatedCount += 1;
                    }
                    setSyncState('saved');
                    setLastSavedLabel(`${updatedCount}행 붙여넣기 저장 완료`);
                    showToast?.(`엑셀 붙여넣기 완료 (${updatedCount}행 반영)`);
                } catch (err: any) {
                    if (err?.status === 409 || err?.code === 'VERSION_CONFLICT') {
                        setSyncState('conflict');
                        showToast?.('붙여넣기 중 다른 직원이 먼저 수정한 행이 감지되어 중단했습니다. 새로고침 후 확인해 주세요.');
                    } else {
                        setSyncState('error');
                        showToast?.(`붙여넣기 저장 실패: ${err?.message || '오류'}`);
                    }
                }
            } finally {
                committingRef.current = false;
            }
        },
        [
            visibleRecords,
            uidPoolRecords,
            visibleColumns,
            onEnsureFullRecord,
            anonymizeDestroyed,
            effectiveIsAdmin,
            eligibleAssigneeNames,
            showToast,
            markRowSaving,
            onPatchRecord,
            onCreateRecord,
        ],
    );

    const handleGridPaste = useCallback(
        (e: React.ClipboardEvent) => {
            const targetAnchor = editingCell ?? selectedCell ?? { row: 0, col: lastFocusedColIdx };
            const text = e.clipboardData?.getData('text/plain') ?? '';
            if (!text) return;
            const isMultiCell = text.includes('\t') || text.includes('\n');
            if (editingCell && !isMultiCell) {
                return;
            }
            e.preventDefault();
            applyMultiCellPaste(text, targetAnchor);
        },
        [editingCell, selectedCell, lastFocusedColIdx, applyMultiCellPaste],
    );

    const handleCellKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLTableCellElement>, rowIdx: number, colIdx: number) => {
            if (editingCell && editingCell.row === rowIdx && editingCell.col === colIdx) {
                return;
            }
            const col = visibleColumns[colIdx];
            const record = visibleRows[rowIdx]?.record;
            if (!col || !record) return;

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                moveSelection(rowIdx, colIdx, 1, 0);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                moveSelection(rowIdx, colIdx, -1, 0);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                moveSelection(rowIdx, colIdx, 0, 1);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                moveSelection(rowIdx, colIdx, 0, -1);
            } else if (e.key === 'Tab') {
                e.preventDefault();
                moveSelection(rowIdx, colIdx, 0, e.shiftKey ? -1 : 1);
            } else if (e.key === 'Enter' || e.key === 'F2') {
                e.preventDefault();
                startEditing(rowIdx, colIdx);
            } else if (e.key === ' ' && (col.kind === 'select' || col.kind === 'multiselect')) {
                e.preventDefault();
                startEditing(rowIdx, colIdx);
            } else if (e.key === 'Delete' || e.key === 'Backspace') {
                if (isCellEditable(record, col.key, anonymizeDestroyed, { isAdmin: effectiveIsAdmin })) {
                    e.preventDefault();
                    executeCellSave(record, col, '');
                }
            } else if (
                e.key.length === 1 &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                col.kind !== 'select' &&
                col.kind !== 'multiselect' &&
                col.kind !== 'readonly'
            ) {
                if (isCellEditable(record, col.key, anonymizeDestroyed, { isAdmin: effectiveIsAdmin })) {
                    e.preventDefault();
                    startEditing(rowIdx, colIdx, e.key);
                }
            }
        },
        [editingCell, visibleColumns, visibleRows, moveSelection, startEditing, anonymizeDestroyed, effectiveIsAdmin, executeCellSave],
    );

    const handleManualRefresh = useCallback(async () => {
        if (!onRefreshRecords || isRefreshing) return;
        setIsRefreshing(true);
        try {
            await onRefreshRecords();
            setSyncState('saved');
            setLastSavedLabel(`동기화됨 (${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`);
        } finally {
            setIsRefreshing(false);
        }
    }, [onRefreshRecords, isRefreshing]);

    const handleAcceptLatestOnConflict = useCallback(async () => {
        if (!conflict) return;
        if (onReplaceLocalRecord && conflict.latestRecord) {
            onReplaceLocalRecord(conflict.latestRecord);
        }
        if (onRefreshRecords) {
            await onRefreshRecords();
        }
        setConflict(null);
        setSyncState('saved');
        setLastSavedLabel('최신 내용으로 새로고침됨');
    }, [conflict, onReplaceLocalRecord, onRefreshRecords]);

    const handleRetryMineOnTopOfLatest = useCallback(async () => {
        if (!conflict) return;
        const { uid, myPatch, latestRecord } = conflict;
        setConflict(null);
        setSyncState('saving');
        markRowSaving(uid, true);
        try {
            await onPatchRecord(uid, {
                ...myPatch,
                version: latestRecord.version ?? 1,
            });
            setSyncState('saved');
            setLastSavedLabel('최신 버전 위에 내 변경 저장됨');
        } catch (err: any) {
            setSyncState('error');
            showToast?.(`재저장 실패: ${err?.message || '새로고침 후 다시 시도해 주세요.'}`);
        } finally {
            markRowSaving(uid, false);
        }
    }, [conflict, markRowSaving, onPatchRecord, showToast]);

    const activeMemoDraft = activeRecord ? memoDraftByUid[activeRecord.uid] || '' : '';

    const handleChangeActiveMemoDraft = useCallback(
        (nextText: string) => {
            if (!activeRecord) return;
            const uid = activeRecord.uid;
            setMemoDraftByUid((prev) => ({ ...prev, [uid]: nextText }));
        },
        [activeRecord],
    );

    const handleAddMemo = useCallback(async () => {
        if (!activeRecord || isActiveMasked || isSavingMemo) return;
        const content = (memoDraftByUid[activeRecord.uid] || '').trim();
        if (!content) return;

        setIsSavingMemo(true);
        setSyncState('saving');
        markRowSaving(activeRecord.uid, true);
        try {
            let baseRecord = activeRecord;
            if (isSummarySuicideReferral(baseRecord) && onEnsureFullRecord) {
                const hydrated = await onEnsureFullRecord(baseRecord.uid);
                if (!hydrated) {
                    setSyncState('error');
                    return;
                }
                baseRecord = hydrated;
            }
            const existingNotes: ReferralNote[] = Array.isArray(baseRecord.notes) ? baseRecord.notes : [];
            const newNote: ReferralNote = {
                id: `sa_note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                content,
                author: isShareMode ? '팀즈 공유 링크' : (currentUserName || '담당자'),
                createdAt: new Date().toLocaleString('ko-KR'),
            };
            await onPatchRecord(baseRecord.uid, {
                notes: [...existingNotes, newNote],
                version: baseRecord.version ?? 1,
            });
            setMemoDraftByUid((prev) => ({ ...prev, [baseRecord.uid]: '' }));
            setSyncState('saved');
            setLastSavedLabel(`상담 메모 저장됨 (${resolveSuicideDisplayCode(baseRecord)})`);
            showToast?.('상담 메모가 저장되었습니다.');
        } catch (err: any) {
            if (err?.status === 409 || err?.code === 'VERSION_CONFLICT') {
                setSyncState('conflict');
                showToast?.('다른 직원이 먼저 수정한 행입니다. 새로고침 후 메모를 다시 저장해 주세요.');
            } else {
                setSyncState('error');
                showToast?.(`상담 메모 저장 실패: ${err?.message || '서버 오류'}`);
            }
        } finally {
            markRowSaving(activeRecord.uid, false);
            setIsSavingMemo(false);
        }
    }, [
        isShareMode,
        activeRecord,
        isActiveMasked,
        isSavingMemo,
        memoDraftByUid,
        markRowSaving,
        onEnsureFullRecord,
        isShareMode,
        currentUserName,
        onPatchRecord,
        showToast,
    ]);

    const handleSaveEditedMemo = useCallback(async () => {
        if (isShareMode || !activeRecord || isActiveMasked || !editingMemoId || isSavingMemo) return;
        const trimmed = editingMemoText.trim();
        if (!trimmed) {
            showToast?.('메모 내용을 입력해 주세요.');
            return;
        }
        setIsSavingMemo(true);
        setSyncState('saving');
        markRowSaving(activeRecord.uid, true);
        try {
            let baseRecord = activeRecord;
            if (isSummarySuicideReferral(baseRecord) && onEnsureFullRecord) {
                const hydrated = await onEnsureFullRecord(baseRecord.uid);
                if (!hydrated) {
                    setSyncState('error');
                    return;
                }
                baseRecord = hydrated;
            }
            const existingNotes: ReferralNote[] = Array.isArray(baseRecord.notes) ? baseRecord.notes : [];
            const nextNotes = existingNotes.map((n) =>
                n.id === editingMemoId ? { ...n, content: trimmed } : n,
            );
            await onPatchRecord(baseRecord.uid, {
                notes: nextNotes,
                version: baseRecord.version ?? 1,
            });
            setEditingMemoId(null);
            setEditingMemoText('');
            setSyncState('saved');
            setLastSavedLabel(`상담 메모 수정됨 (${resolveSuicideDisplayCode(baseRecord)})`);
        } catch (err: any) {
            setSyncState('error');
            showToast?.(`상담 메모 수정 실패: ${err?.message || '서버 오류'}`);
        } finally {
            markRowSaving(activeRecord.uid, false);
            setIsSavingMemo(false);
        }
    }, [
        isShareMode,
        activeRecord,
        isActiveMasked,
        editingMemoId,
        editingMemoText,
        isSavingMemo,
        markRowSaving,
        onEnsureFullRecord,
        onPatchRecord,
        showToast,
    ]);

    const activeMemoList: ReferralNote[] = useMemo(() => {
        if (!activeRecord || isActiveMasked) return [];
        if (Array.isArray(activeRecord.notes) && activeRecord.notes.length > 0) {
            return activeRecord.notes;
        }
        if (isSummarySuicideReferral(activeRecord) && activeRecord.latestNote) {
            return [
                {
                    id: '__summary_preview__',
                    content: activeRecord.latestNote,
                    author: activeRecord.latestNoteAuthor || '',
                    createdAt: activeRecord.latestNoteDate || '',
                },
            ];
        }
        return [];
    }, [activeRecord, isActiveMasked]);

    const activeMemoCount = useMemo(() => {
        if (!activeRecord || isActiveMasked) return 0;
        if (Array.isArray(activeRecord.notes) && !isSummarySuicideReferral(activeRecord)) {
            return activeRecord.notes.length;
        }
        return activeRecord.noteCount ?? activeRecord.notes?.length ?? 0;
    }, [activeRecord, isActiveMasked]);

    const fontCfg = FONT_SIZE_CONFIG[fontStep];
    const rowHeightPx = ROW_HEIGHT_CONFIG[heightStep].heightPx;
    const hasExtraActionCol = !isShareMode && Boolean(onOpenDetailModal || onOpenAttachments);

    return (
        <div
            data-testid="suicide-excel-grid-root"
            data-fullscreen={isFullscreen ? 'true' : 'false'}
            className={
                isFullscreen
                    ? 'fixed inset-0 z-40 h-screen supports-[height:100dvh]:h-[100dvh] w-screen flex flex-col bg-[#F7F8FA] overflow-hidden'
                    : 'flex flex-col bg-[#F7F8FA] border border-[#C8D0DC] rounded-lg overflow-hidden'
            }
        >
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white border-b border-[#C8D0DC] shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                    {isFullscreen && fullscreenMeta && (
                        <div
                            data-testid="excel-fullscreen-header-meta"
                            className="inline-flex items-center gap-2 pr-2 mr-0.5 border-r border-[#D0D7E2]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                            {fullscreenMeta.badge && (
                                <span className="px-2 py-0.5 rounded bg-[#E7F4EE] border border-[#B7DEC9] text-[11px] font-bold text-[#14533E]">
                                    {fullscreenMeta.badge}
                                </span>
                            )}
                            <span className="text-xs font-bold text-[#182230] whitespace-nowrap">
                                {fullscreenMeta.title}
                            </span>
                            <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#F7F8FA] border border-[#C8D0DC] text-[11px] text-[#182230]">
                                <span>
                                    총 <strong>{fullscreenMeta.totalCount}</strong>건
                                </span>
                                <span className="text-[#C8D0DC]">|</span>
                                <span className="font-bold text-[#14533E]">
                                    동의율 {fullscreenMeta.consentRate.toFixed(1)}%
                                </span>
                            </span>
                        </div>
                    )}

                    <button
                        type="button"
                        data-testid="excel-add-row-btn"
                        onClick={handleAddNewRow}
                        disabled={isAddingRow}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white font-semibold text-xs transition-colors disabled:opacity-50"
                    >
                        {isAddingRow ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                        <span>새 행 추가</span>
                    </button>

                    {!isShareMode && onTransferToReferral && (
                        <button
                            type="button"
                            data-testid="excel-transfer-referral-btn"
                            disabled={!activeRecord || isActiveMasked}
                            onClick={() => {
                                if (activeRecord && !isActiveMasked) {
                                    onTransferToReferral(activeRecord);
                                }
                            }}
                            title={
                                !activeRecord
                                    ? '의뢰대장으로 작성할 행을 먼저 선택해 주세요'
                                    : isActiveMasked
                                      ? '개인정보파기 익명 처리된 건은 의뢰대장으로 작성할 수 없습니다'
                                      : `선택한 행(${activeRecord.name || resolveSuicideDisplayCode(activeRecord)}) 정보로 의뢰대장 바로 작성`
                            }
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#182230] bg-[#182230] hover:bg-[#2A374B] text-white font-semibold text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            <ArrowRightCircle size={14} />
                            <span>의뢰대장 작성</span>
                        </button>
                    )}

                    <div
                        className="inline-flex items-center border border-[#C8D0DC] rounded-md bg-[#F7F8FA] p-0.5"
                        role="group"
                        aria-label="글자 크기 조절"
                    >
                        <span className="px-2 text-[11px] font-semibold text-[#5A6577]">글자</span>
                        {(['sm', 'md', 'lg'] as ExcelFontSizeStep[]).map((step) => (
                            <button
                                key={step}
                                type="button"
                                data-testid={`font-step-${step}`}
                                onClick={() => handleChangeFontStep(step)}
                                className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors ${
                                    fontStep === step
                                        ? 'bg-[#182230] text-white'
                                        : 'text-[#182230] hover:bg-white'
                                }`}
                            >
                                {FONT_SIZE_CONFIG[step].label}
                            </button>
                        ))}
                    </div>

                    <div
                        className="inline-flex items-center border border-[#C8D0DC] rounded-md bg-[#F7F8FA] p-0.5"
                        role="group"
                        aria-label="행 높이 조절"
                    >
                        <span className="px-2 text-[11px] font-semibold text-[#5A6577]">행 높이</span>
                        {(['compact', 'normal', 'tall'] as ExcelRowHeightStep[]).map((step) => (
                            <button
                                key={step}
                                type="button"
                                data-testid={`height-step-${step}`}
                                onClick={() => handleChangeHeightStep(step)}
                                className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors ${
                                    heightStep === step
                                        ? 'bg-[#182230] text-white'
                                        : 'text-[#182230] hover:bg-white'
                                }`}
                            >
                                {ROW_HEIGHT_CONFIG[step].label}
                            </button>
                        ))}
                    </div>

                    <div className="relative">
                        <button
                            ref={columnPickerBtnRef}
                            type="button"
                            data-testid="excel-column-visibility-btn"
                            aria-expanded={isColumnPickerOpen}
                            onClick={() => {
                                updateColumnPickerPosition();
                                setIsColumnPickerOpen((prev) => !prev);
                            }}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                                isColumnPickerOpen
                                    ? 'bg-[#182230] border-[#182230] text-white'
                                    : 'bg-white border-[#C8D0DC] text-[#182230] hover:bg-[#F7F8FA]'
                            }`}
                            title="표에 표시할 열(의뢰기관·의뢰자 정보 등)을 켜고 끕니다. 선택은 브라우저에 저장됩니다."
                        >
                            <Columns3 size={13} />
                            <span>열 표시</span>
                            <span className="px-1.5 py-0.2 rounded bg-[#E7F4EE] text-[#14533E] text-[10px] font-bold">
                                {visibleColumns.length}/{SUICIDE_EXCEL_COLUMNS.length}
                            </span>
                        </button>

                        {isColumnPickerOpen && columnPickerPos && (
                            <div
                                ref={columnPickerRef}
                                role="dialog"
                                aria-label="표 열 표시 설정"
                                data-testid="excel-column-visibility-popover"
                                style={{
                                    position: 'fixed',
                                    top: columnPickerPos.top,
                                    left: columnPickerPos.left,
                                    width: 256,
                                }}
                                className="z-[70] bg-white border-2 border-[#182230] rounded-xl shadow-2xl overflow-hidden text-xs text-[#182230]"
                            >
                                <div className="flex items-center justify-between px-3 py-2 bg-[#182230] text-white">
                                    <span className="font-bold">표시할 열 선택</span>
                                    <button
                                        type="button"
                                        data-testid="column-visibility-reset-btn"
                                        onClick={handleResetColumnVisibility}
                                        className="px-1.5 py-0.5 rounded bg-[#1D5C4B] hover:bg-[#16493B] text-[11px] font-semibold text-white"
                                    >
                                        기본값
                                    </button>
                                </div>
                                <div className="max-h-72 overflow-y-auto divide-y divide-[#F1F3F6] py-1">
                                    {SUICIDE_EXCEL_COLUMNS.map((col) => {
                                        const isLocked = SUICIDE_LOCKED_VISIBLE_COLUMNS.includes(col.key);
                                        const isVisible = !effectiveHiddenColumns.includes(col.key);
                                        return (
                                            <label
                                                key={col.key}
                                                data-testid={`column-toggle-label-${col.key}`}
                                                className={`flex items-center justify-between gap-2 px-3 py-1.5 select-none ${
                                                    isLocked
                                                        ? 'opacity-60 cursor-not-allowed bg-[#F7F8FA]'
                                                        : 'cursor-pointer hover:bg-[#F7F8FA]'
                                                }`}
                                            >
                                                <span className="inline-flex items-center gap-2 min-w-0">
                                                    <input
                                                        type="checkbox"
                                                        data-testid={`column-toggle-${col.key}`}
                                                        checked={isVisible}
                                                        disabled={isLocked}
                                                        onChange={() => handleToggleColumnVisibility(col.key)}
                                                        className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                                                    />
                                                    <span className="font-semibold truncate">{col.label}</span>
                                                </span>
                                                {isLocked ? (
                                                    <span className="text-[10px] font-bold text-[#667085]">고정</span>
                                                ) : SUICIDE_DEFAULT_HIDDEN_COLUMNS.includes(col.key) ? (
                                                    <span className="text-[10px] font-semibold text-[#9A5B00]">기본 숨김</span>
                                                ) : null}
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

                    {activeFilterCols.length > 0 && (
                        <div
                            data-testid="excel-active-filter-bar"
                            className="inline-flex flex-wrap items-center gap-1.5"
                        >
                            <span
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#E7F4EE] border border-[#B7DEC9] text-[11px] font-bold text-[#14533E]"
                                style={{ fontVariantNumeric: 'tabular-nums' }}
                            >
                                <Filter size={11} />
                                <span>
                                    헤더 필터 {activeFilterCols.length}개 열 · {visibleRows.length}/{records.length}건
                                </span>
                            </span>
                            {activeFilterCols.map((colKey) => {
                                const def = SUICIDE_EXCEL_COLUMNS.find((c) => c.key === colKey);
                                if (!def) return null;
                                return (
                                    <button
                                        key={colKey}
                                        type="button"
                                        data-testid={`active-filter-chip-${colKey}`}
                                        onClick={() => handleClearColumnFilter(colKey)}
                                        title={`${def.label} 열 필터 해제`}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#182230] text-white text-[11px] font-semibold hover:bg-[#2A374B]"
                                    >
                                        <span>{def.label}</span>
                                        <X size={11} />
                                    </button>
                                );
                            })}
                            <button
                                type="button"
                                data-testid="excel-clear-all-filters-btn"
                                onClick={handleClearAllColumnFilters}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#F1B5AD] bg-[#FDF0EE] hover:bg-[#FCE4E1] text-[11px] font-bold text-[#B42318] transition-colors"
                            >
                                <FilterX size={12} />
                                <span>전체 필터 해제</span>
                            </button>
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <div
                        data-testid="excel-sync-status"
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold ${
                            syncState === 'saving'
                                ? 'bg-[#FEF6E7] border-[#F3D08E] text-[#9A5B00]'
                                : syncState === 'conflict' || syncState === 'error'
                                  ? 'bg-[#FDF0EE] border-[#F1B5AD] text-[#B42318]'
                                  : 'bg-[#E7F4EE] border-[#B7DEC9] text-[#14533E]'
                        }`}
                    >
                        {syncState === 'saving' && <Loader2 size={13} className="animate-spin" />}
                        {(syncState === 'saved' || syncState === 'idle') && <CheckCircle2 size={13} />}
                        {(syncState === 'conflict' || syncState === 'error') && <AlertTriangle size={13} />}
                        <span className="max-w-[260px] truncate">
                            {syncState === 'saving'
                                ? '저장 중...'
                                : syncState === 'conflict'
                                  ? '동시 편집 충돌 (덮어쓰기 차단됨)'
                                  : lastSavedLabel}
                        </span>
                    </div>

                    {onToggleDockedStats && (
                        <button
                            type="button"
                            data-testid="excel-docked-stats-toggle-btn"
                            aria-pressed={isDockedStatsOpen}
                            onClick={onToggleDockedStats}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                                isDockedStatsOpen
                                    ? 'bg-[#E7F4EE] border-[#1D5C4B] text-[#14533E]'
                                    : 'bg-white border-[#C8D0DC] text-[#182230] hover:bg-[#F7F8FA]'
                            }`}
                        >
                            <BarChart3 size={13} />
                            <span>{isDockedStatsOpen ? '통계 요약 표시중' : '통계 요약 보기'}</span>
                        </button>
                    )}

                    <button
                        type="button"
                        data-testid="excel-memo-panel-toggle-btn"
                        aria-pressed={isMemoPanelOpen}
                        onClick={handleToggleMemoPanel}
                        title={isMemoPanelOpen ? '상담 메모 패널 접기 (표 넓게 보기)' : '상담 메모 패널 열기'}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                            isMemoPanelOpen
                                ? 'bg-[#E7F4EE] border-[#1D5C4B] text-[#14533E]'
                                : 'bg-white border-[#C8D0DC] text-[#182230] hover:bg-[#F7F8FA]'
                        }`}
                    >
                        {isMemoPanelOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
                        <span>상담 메모</span>
                        {!isActiveMasked && activeMemoCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-[#1D5C4B] text-white text-[10px] font-bold">
                                {activeMemoCount}
                            </span>
                        )}
                    </button>

                    {onRefreshRecords && (
                        <button
                            type="button"
                            onClick={handleManualRefresh}
                            disabled={isRefreshing}
                            title="최신 데이터 새로고침"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-semibold text-[#182230]"
                        >
                            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
                            <span>새로고침</span>
                        </button>
                    )}

                    {isFullscreen && onSwitchToStats && (
                        <button
                            type="button"
                            data-testid="excel-fullscreen-stats-btn"
                            onClick={onSwitchToStats}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-semibold text-[#182230]"
                        >
                            <BarChart3 size={13} />
                            <span>통계 집계</span>
                        </button>
                    )}

                    {isFullscreen && onExportExcel && (
                        <div className="inline-flex items-center rounded-md border border-[#C8D0DC] bg-white overflow-hidden">
                            {onChangeIncludeNotesInExcel && (
                                <label
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#182230] border-r border-[#E5E9F0] bg-[#F7F8FA] cursor-pointer select-none"
                                    title="체크하면 공식 양식 뒤에 상담 메모·비고 열을 함께 추가해 내려받습니다 (기본: 미포함)"
                                >
                                    <input
                                        type="checkbox"
                                        data-testid="excel-export-include-notes-checkbox"
                                        checked={includeNotesInExcel}
                                        onChange={(e) => onChangeIncludeNotesInExcel(e.target.checked)}
                                        className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                                    />
                                    <span>메모·비고 포함</span>
                                </label>
                            )}
                            {onExportSelectedExcel && (
                                <button
                                    type="button"
                                    data-testid="excel-fullscreen-selected-export-btn"
                                    onClick={onExportSelectedExcel}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#F7F8FA] text-xs font-semibold text-[#14533E] border-r border-[#E5E9F0]"
                                >
                                    <Download size={13} />
                                    <span>선택 열 내려받기</span>
                                </button>
                            )}
                            <button
                                type="button"
                                data-testid="excel-fullscreen-export-btn"
                                onClick={onExportExcel}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#F7F8FA] text-xs font-semibold text-[#182230]"
                            >
                                <Download size={13} />
                                <span>공식 양식 내려받기</span>
                            </button>
                        </div>
                    )}

                    {isFullscreen && isShareMode && onLockShareSession && (
                        <button
                            type="button"
                            data-testid="excel-fullscreen-lock-btn"
                            onClick={onLockShareSession}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#C8D0DC] bg-white hover:bg-[#FDF0EE] text-xs font-semibold text-[#5A6577] hover:text-[#B42318]"
                        >
                            <LogOut size={13} />
                            <span>잠그기</span>
                        </button>
                    )}

                    {onToggleFullscreen && (
                        <button
                            type="button"
                            data-testid="excel-fullscreen-toggle-btn"
                            aria-pressed={isFullscreen}
                            onClick={onToggleFullscreen}
                            title={isFullscreen ? '전체화면 모드 종료 (Esc)' : '주변 요소를 숨기고 표 전체화면으로 보기'}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-bold transition-colors ${
                                isFullscreen
                                    ? 'bg-[#182230] border-[#182230] text-white hover:bg-[#2A374B]'
                                    : 'bg-white border-[#C8D0DC] text-[#182230] hover:bg-[#F7F8FA]'
                            }`}
                        >
                            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                            <span>{isFullscreen ? '전체화면 종료 (Esc)' : '전체화면'}</span>
                        </button>
                    )}
                </div>
            </div>

            {isFullscreen && isDockedStatsOpen && dockedStatsSlot && (
                <div className="px-3 pt-2 pb-1 bg-[#F7F8FA] border-b border-[#C8D0DC] shrink-0">
                    {dockedStatsSlot}
                </div>
            )}

            <div className="flex flex-col xl:flex-row flex-1 min-h-0">
                <div
                    ref={gridContainerRef}
                    tabIndex={visibleRows.length === 0 ? 0 : -1}
                    onPaste={handleGridPaste}
                    className={
                        isFullscreen
                            ? 'overflow-auto flex-1 min-w-0 min-h-0 bg-white outline-none'
                            : isDockedStatsOpen
                              ? 'overflow-auto flex-1 min-w-0 max-h-[54vh] bg-white outline-none'
                              : 'overflow-auto flex-1 min-w-0 max-h-[72vh] bg-white outline-none'
                    }
                >
                    <table
                        data-testid="suicide-excel-table"
                        className={`w-max min-w-full border-separate border-spacing-0 ${fontCfg.textClass} text-[#182230]`}
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                        <thead>
                            <tr>
                                {visibleColumns.map((col, headerColIdx) => {
                                    const isSticky = col.stickyLeft !== undefined;
                                    const isFilterActive = isSuicideColumnFilterActive(columnFilters[col.key]);
                                    const isPopoverOpen = openFilterCol === col.key;
                                    return (
                                        <th
                                            key={col.key}
                                            scope="col"
                                            data-testid={`excel-th-${col.key}`}
                                            data-filter-active={isFilterActive ? 'true' : 'false'}
                                            onClick={() => setLastFocusedColIdx(headerColIdx)}
                                            style={{
                                                width: col.px,
                                                minWidth: col.px,
                                                maxWidth: col.px,
                                                left: isSticky ? col.stickyLeft : undefined,
                                                height: Math.max(44, rowHeightPx),
                                            }}
                                            className={`sticky top-0 px-1.5 border-b-2 border-r font-bold text-center select-none whitespace-nowrap transition-colors ${
                                                isFilterActive
                                                    ? isSticky
                                                        ? 'z-40 bg-[#CFE8DA] border-b-[#1D5C4B] border-r-[#9DCBB3] text-[#14533E]'
                                                        : 'z-30 bg-[#D7EFE1] border-b-[#1D5C4B] border-r-[#9DCBB3] text-[#14533E]'
                                                    : isSticky
                                                      ? 'z-40 bg-[#DFE5EA] border-[#B8C2D0]'
                                                      : 'z-30 bg-[#E8ECEF] border-[#B8C2D0]'
                                            } ${col.key === 'name' ? 'shadow-[2px_0_4px_rgba(24,34,48,0.08)]' : ''}`}
                                        >
                                            <div className="flex items-center justify-between gap-1 w-full">
                                                <div className="flex flex-col items-center justify-center flex-1 min-w-0 leading-tight">
                                                    <span className="truncate">{col.label}</span>
                                                    {col.subLabel && (
                                                        <span
                                                            data-testid={`header-sub-${col.key}`}
                                                            title="재단 보고(제12조 2 공식 엑셀 기본 양식) 제외 항목 · 마음이음 플랫폼 등 내부 활용용"
                                                            className="mt-0.5 px-1.5 py-0.2 rounded bg-[#FEF3C7] border border-[#F59E0B]/50 text-[10px] font-bold text-[#B45309] whitespace-nowrap"
                                                        >
                                                            {col.subLabel}
                                                        </span>
                                                    )}
                                                </div>
                                                <button
                                                    type="button"
                                                    ref={(el) => {
                                                        if (el) filterBtnRefs.current.set(col.key, el);
                                                        else filterBtnRefs.current.delete(col.key);
                                                    }}
                                                    data-testid={`header-filter-btn-${col.key}`}
                                                    aria-label={`${col.label} 열 필터`}
                                                    aria-expanded={isPopoverOpen}
                                                    aria-pressed={isFilterActive}
                                                    title={
                                                        isFilterActive
                                                            ? `${col.label} 필터 적용 중 (클릭하여 변경)`
                                                            : `${col.label} 열 필터 열기`
                                                    }
                                                    onClick={(e) => handleToggleFilterPopover(e, col.key)}
                                                    className={`inline-flex items-center justify-center w-5 h-5 rounded shrink-0 transition-colors ${
                                                        isFilterActive
                                                            ? 'bg-[#1D5C4B] text-white shadow-sm hover:bg-[#16493B]'
                                                            : isPopoverOpen
                                                              ? 'bg-[#182230] text-white'
                                                              : 'text-[#5A6577] hover:bg-white/80 hover:text-[#182230]'
                                                    }`}
                                                >
                                                    <Filter size={11} />
                                                </button>
                                            </div>
                                        </th>
                                    );
                                })}
                                {hasExtraActionCol && (
                                    <th
                                        scope="col"
                                        style={{ width: 76, minWidth: 76, height: Math.max(44, rowHeightPx) }}
                                        className="sticky top-0 z-30 px-2 border-b-2 border-r border-[#B8C2D0] bg-[#E8ECEF] font-bold text-center whitespace-nowrap"
                                    >
                                        첨부/상세
                                    </th>
                                )}
                            </tr>
                        </thead>
                    <tbody>
                        {visibleRows.length === 0 && (
                            <tr>
                                <td
                                    colSpan={visibleColumns.length + (hasExtraActionCol ? 1 : 0)}
                                    className="py-12 text-center text-sm text-[#5A6577] border-b border-[#C8D0DC]"
                                >
                                    {activeFilterCols.length > 0 && records.length > 0 ? (
                                        <div className="inline-flex flex-col items-center gap-2">
                                            <span>선택한 헤더 필터 조건에 맞는 대장 행이 없습니다.</span>
                                            <button
                                                type="button"
                                                onClick={handleClearAllColumnFilters}
                                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-bold"
                                            >
                                                <FilterX size={13} />
                                                <span>전체 필터 해제</span>
                                            </button>
                                        </div>
                                    ) : (
                                        '표시할 대장 행이 없습니다. 상단 「새 행 추가」를 누르거나 엑셀에서 복사한 행을 붙여넣으세요.'
                                    )}
                                </td>
                            </tr>
                        )}
                        {visibleRows.map(({ record, baseIndex }, rowIdx) => {
                            const isMasked = shouldMaskDestroyedSuicideRecord(record, anonymizeDestroyed);
                            const isRowSaving = savingRowUids.has(record.uid);
                            const isSelectedRow =
                                selectedCell?.row === rowIdx ||
                                (selectedCell === null && activeRecord?.uid === record.uid);
                            const rowBaseBg = isSelectedRow
                                ? 'bg-[#F2F7F5]'
                                : rowIdx % 2 === 1
                                  ? 'bg-[#FAFBFD]'
                                  : 'bg-white';
                            const stickyBaseBg = isSelectedRow
                                ? 'bg-[#E9F2EE]'
                                : rowIdx % 2 === 1
                                  ? 'bg-[#F3F5F8]'
                                  : 'bg-[#F8F9FB]';

                            return (
                                <tr key={record.uid} data-testid={`excel-row-${record.uid}`} className={rowBaseBg}>
                                    {visibleColumns.map((col, colIdx) => {
                                        const isSelected =
                                            selectedCell?.row === rowIdx && selectedCell?.col === colIdx;
                                        const isEditing =
                                            editingCell?.row === rowIdx && editingCell?.col === colIdx;
                                        const editable = isCellEditable(record, col.key, anonymizeDestroyed, {
                                            isAdmin: effectiveIsAdmin,
                                        });
                                        const displayVal = getExcelCellDisplayValue(
                                            record,
                                            col.key,
                                            baseIndex,
                                            anonymizeDestroyed,
                                        );
                                        const isSticky = col.stickyLeft !== undefined;
                                        const cellKey = `${rowIdx}:${colIdx}`;
                                        const selectOptions =
                                            col.kind === 'select' ? getOptionsForColumn(col, record) : [];

                                        let toneClass = '';
                                        if (col.key === 'processingStatus') {
                                            toneClass = getProcessingTone(displayVal);
                                        } else if (!editable) {
                                            toneClass = 'text-[#667085]';
                                        }

                                        return (
                                            <td
                                                key={col.key}
                                                ref={(el) => {
                                                    if (el) cellRefs.current.set(cellKey, el);
                                                    else cellRefs.current.delete(cellKey);
                                                }}
                                                tabIndex={isSelected || (selectedCell === null && rowIdx === 0 && colIdx === 0) ? 0 : -1}
                                                role="gridcell"
                                                aria-selected={isSelected}
                                                data-testid={`cell-${rowIdx}-${col.key}`}
                                                style={{
                                                    width: col.px,
                                                    minWidth: col.px,
                                                    maxWidth: col.px,
                                                    height: rowHeightPx,
                                                    left: isSticky ? col.stickyLeft : undefined,
                                                }}
                                                onClick={() => {
                                                    setLastFocusedColIdx(colIdx);
                                                    setActiveRowUid(record.uid);
                                                    if (isEditing) return;
                                                    if (isSelected && editable) {
                                                        startEditing(rowIdx, colIdx);
                                                    } else {
                                                        if (editingCell) {
                                                            commitEditing();
                                                        }
                                                        setSelectedCell({ row: rowIdx, col: colIdx });
                                                        if ((col.kind === 'select' || col.kind === 'multiselect') && editable) {
                                                            startEditing(rowIdx, colIdx);
                                                        }
                                                    }
                                                }}
                                                onDoubleClick={() => {
                                                    if (col.key === 'absenceIntervention') {
                                                        onOpenDetailModal?.(record);
                                                    } else if (editable) {
                                                        startEditing(rowIdx, colIdx);
                                                    }
                                                }}
                                                onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                                                className={`${
                                                    isSticky
                                                        ? `sticky ${isEditing ? 'z-50' : 'z-20'} ${stickyBaseBg}`
                                                        : `relative ${isEditing ? 'z-30' : 'z-0'}`
                                                } px-2 border-b border-r border-[#D0D7E2] align-middle outline-none select-none ${
                                                    col.key === 'name' ? 'shadow-[2px_0_4px_rgba(24,34,48,0.06)]' : ''
                                                } ${
                                                    isSelected
                                                        ? 'ring-2 ring-inset ring-[#1D5C4B]'
                                                        : ''
                                                } ${toneClass} ${editable ? 'cursor-cell' : 'cursor-default'}`}
                                            >
                                                {isEditing ? (
                                                    col.kind === 'multiselect' && col.key === 'disposalProof' ? (
                                                        <div
                                                            data-testid="multiselect-editor-disposalProof"
                                                            className="relative w-full h-full flex items-center"
                                                            onClick={(e) => e.stopPropagation()}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Escape') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    cancelEditing({ row: rowIdx, col: colIdx });
                                                                }
                                                            }}
                                                        >
                                                            <span className="truncate text-xs font-semibold text-[#14533E]">
                                                                {draftProofMethods.length > 0
                                                                    ? draftProofMethods.join(', ')
                                                                    : '증빙수단 선택 중...'}
                                                            </span>
                                                            <div
                                                                style={
                                                                    proofPopoverPos
                                                                        ? {
                                                                              position: 'fixed',
                                                                              top: proofPopoverPos.top,
                                                                              left: proofPopoverPos.left,
                                                                              width: 240,
                                                                          }
                                                                        : undefined
                                                                }
                                                                className={`${
                                                                    proofPopoverPos ? 'z-[75]' : 'absolute left-[-8px] top-full mt-0.5 w-60 z-50'
                                                                } bg-white border-2 border-[#1D5C4B] rounded-lg shadow-xl p-2.5 space-y-2 text-left`}
                                                            >
                                                                <div className="text-[11px] font-bold text-[#182230] border-b border-[#E5E9F0] pb-1">
                                                                    파기 증빙자료 (다중 선택)
                                                                </div>
                                                                <div className="grid grid-cols-2 gap-1.5">
                                                                    {SUICIDE_DISPOSAL_PROOF_OPTIONS.map((opt) => {
                                                                        const checked = draftProofMethods.includes(opt);
                                                                        return (
                                                                            <label
                                                                                key={opt}
                                                                                className="inline-flex items-center gap-1.5 text-xs text-[#182230] cursor-pointer select-none"
                                                                            >
                                                                                <input
                                                                                    type="checkbox"
                                                                                    data-testid={`grid-proof-opt-${opt}`}
                                                                                    checked={checked}
                                                                                    onChange={() => {
                                                                                        setDraftProofMethods((prev) =>
                                                                                            prev.includes(opt)
                                                                                                ? prev.filter((x) => x !== opt)
                                                                                                : [...prev, opt],
                                                                                        );
                                                                                    }}
                                                                                    className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                                                                                />
                                                                                <span>{opt}</span>
                                                                            </label>
                                                                        );
                                                                    })}
                                                                </div>
                                                                {draftProofMethods.includes('기타') && (
                                                                    <input
                                                                        type="text"
                                                                        data-testid="grid-proof-other-input"
                                                                        value={draftProofOther}
                                                                        onChange={(e) => setDraftProofOther(e.target.value)}
                                                                        placeholder="기타 증빙 내용 입력"
                                                                        className="w-full px-2 py-1 rounded border border-[#C8D0DC] text-xs text-[#182230] focus:outline-none focus:border-[#1D5C4B]"
                                                                    />
                                                                )}
                                                                <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-[#E5E9F0]">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => cancelEditing({ row: rowIdx, col: colIdx })}
                                                                        className="px-2 py-1 rounded border border-[#C8D0DC] bg-white text-[11px] font-semibold text-[#5A6577]"
                                                                    >
                                                                        취소
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        data-testid="grid-proof-save-btn"
                                                                        onClick={() =>
                                                                            commitDisposalProof(
                                                                                record,
                                                                                draftProofMethods,
                                                                                draftProofOther,
                                                                                { row: rowIdx, col: colIdx },
                                                                            )
                                                                        }
                                                                        className="px-2.5 py-1 rounded bg-[#1D5C4B] text-white text-[11px] font-bold"
                                                                    >
                                                                        적용
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ) : col.kind === 'select' ? (
                                                        <div
                                                            data-testid={`dropdown-editor-${col.key}`}
                                                            className="relative w-full h-full flex items-center"
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Escape') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    cancelEditing({ row: rowIdx, col: colIdx });
                                                                } else if (e.key === 'ArrowDown') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    setDropdownHighlightIdx((prev) =>
                                                                        selectOptions.length > 0
                                                                            ? (prev + 1) % selectOptions.length
                                                                            : 0,
                                                                    );
                                                                } else if (e.key === 'ArrowUp') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    setDropdownHighlightIdx((prev) =>
                                                                        selectOptions.length > 0
                                                                            ? (prev - 1 + selectOptions.length) %
                                                                              selectOptions.length
                                                                            : 0,
                                                                    );
                                                                } else if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    const picked =
                                                                        selectOptions[dropdownHighlightIdx] ?? draftValue;
                                                                    commitEditing(picked, { dRow: 1, dCol: 0 });
                                                                } else if (e.key === 'Tab') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    const picked =
                                                                        selectOptions[dropdownHighlightIdx] ?? draftValue;
                                                                    commitEditing(picked, {
                                                                        dRow: 0,
                                                                        dCol: e.shiftKey ? -1 : 1,
                                                                    });
                                                                }
                                                            }}
                                                        >
                                                            <input
                                                                ref={activeInputRef}
                                                                type="text"
                                                                readOnly
                                                                onBlur={() => cancelEditing(null)}
                                                                value={selectOptions[dropdownHighlightIdx] ?? draftValue}
                                                                className={`w-full h-full bg-white text-[#182230] font-semibold pr-5 outline-none cursor-pointer ${fontCfg.textClass}`}
                                                            />
                                                            <ChevronDown
                                                                size={14}
                                                                className="absolute right-0.5 text-[#1D5C4B] pointer-events-none"
                                                            />
                                                            <ul
                                                                role="listbox"
                                                                aria-label={`${col.label} 선택 목록`}
                                                                data-testid={`dropdown-menu-${col.key}`}
                                                                className="absolute left-[-8px] top-full mt-0.5 min-w-[calc(100%+16px)] max-h-56 overflow-y-auto bg-white border-2 border-[#1D5C4B] rounded-md shadow-xl py-1 z-50"
                                                            >
                                                                {selectOptions.map((opt, oIdx) => {
                                                                    const isActiveOpt = oIdx === dropdownHighlightIdx;
                                                                    return (
                                                                        <li
                                                                            key={`${opt}-${oIdx}`}
                                                                            role="option"
                                                                            aria-selected={isActiveOpt}
                                                                            onMouseDown={(e) => {
                                                                                e.preventDefault();
                                                                                e.stopPropagation();
                                                                                commitEditing(opt, undefined, true);
                                                                            }}
                                                                            onMouseEnter={() => setDropdownHighlightIdx(oIdx)}
                                                                            className={`px-2.5 py-1.5 cursor-pointer whitespace-nowrap text-left ${fontCfg.badgeClass} ${
                                                                                isActiveOpt
                                                                                    ? 'bg-[#1D5C4B] text-white font-semibold'
                                                                                    : 'text-[#182230] hover:bg-[#E7F4EE]'
                                                                            }`}
                                                                        >
                                                                            {opt || '(비움)'}
                                                                        </li>
                                                                    );
                                                                })}
                                                                {col.key !== 'processingStatus' && (
                                                                    <li
                                                                        role="option"
                                                                        aria-selected={false}
                                                                        onMouseDown={(e) => {
                                                                            e.preventDefault();
                                                                            e.stopPropagation();
                                                                            commitEditing('', undefined, true);
                                                                        }}
                                                                        className={`px-2.5 py-1.5 cursor-pointer whitespace-nowrap text-left border-t border-[#E5E9F0] text-[#667085] hover:bg-[#F7F8FA] ${fontCfg.badgeClass}`}
                                                                    >
                                                                        값 비우기
                                                                    </li>
                                                                )}
                                                            </ul>
                                                        </div>
                                                    ) : (
                                                        <input
                                                            ref={activeInputRef}
                                                            data-testid={`cell-input-${col.key}`}
                                                            type={
                                                                col.kind === 'number'
                                                                    ? 'number'
                                                                    : 'text'
                                                            }
                                                            inputMode={
                                                                col.kind === 'date_text' || col.kind === 'number'
                                                                    ? 'numeric'
                                                                    : undefined
                                                            }
                                                            placeholder={col.placeholder}
                                                            value={draftValue}
                                                            onChange={(e) => setDraftValue(e.target.value)}
                                                            onBlur={() => commitEditing()}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Escape') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    cancelEditing({ row: rowIdx, col: colIdx });
                                                                } else if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    commitEditing(undefined, {
                                                                        dRow: e.shiftKey ? -1 : 1,
                                                                        dCol: 0,
                                                                    });
                                                                } else if (e.key === 'Tab') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    commitEditing(undefined, {
                                                                        dRow: 0,
                                                                        dCol: e.shiftKey ? -1 : 1,
                                                                    });
                                                                }
                                                            }}
                                                            className={`w-full h-full bg-white text-[#182230] px-1 outline-none ${fontCfg.textClass}`}
                                                        />
                                                    )
                                                ) : (
                                                    <div className="flex items-center justify-between gap-1 w-full overflow-hidden">
                                                        <span
                                                            className={`truncate flex-1 ${
                                                                col.key === 'rowNumber' ||
                                                                col.key === 'month' ||
                                                                col.key === 'age' ||
                                                                col.key === 'gender' ||
                                                                col.kind === 'select' ||
                                                                col.kind === 'date' ||
                                                                col.kind === 'date_text'
                                                                    ? 'text-center'
                                                                    : 'text-left'
                                                            }`}
                                                        >
                                                            {isMasked && col.key === 'name' ? (
                                                                <span
                                                                    data-testid="excel-masked-name"
                                                                    title="개인정보파기 처리된 건으로 이름이 가려져 있습니다. 처리구분을 변경하면 다시 표시됩니다."
                                                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#E8ECF2] border border-[#CBD5E1] text-[#344054] text-[11px] font-bold not-italic whitespace-nowrap"
                                                                >
                                                                    <Lock size={11} className="text-[#475467] shrink-0" />
                                                                    <span>{SUICIDE_MASKED_NAME_LABEL}</span>
                                                                </span>
                                                            ) : col.key === 'absenceIntervention' ? (
                                                                (() => {
                                                                    const abs = computeSuicideAbsenceStatus(record);
                                                                    if (!abs.hasAbsenceTracking) return '';
                                                                    const badgeClass =
                                                                        abs.status === 'completed'
                                                                            ? 'bg-[#E7F4EE] border-[#B7DEC9] text-[#14533E]'
                                                                            : abs.status === 'overdue'
                                                                              ? 'bg-[#FDF0EE] border-[#F1B5AD] text-[#B42318]'
                                                                              : 'bg-[#FEF6E7] border-[#F3D08E] text-[#9A5B00]';
                                                                    return (
                                                                        <span
                                                                            data-testid={`absence-cell-badge-${record.uid}`}
                                                                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[11px] font-bold whitespace-nowrap ${badgeClass}`}
                                                                            title={abs.summaryText}
                                                                        >
                                                                            <span>{abs.summaryText}</span>
                                                                        </span>
                                                                    );
                                                                })()
                                                            ) : col.key === 'disposalProof' &&
                                                              record.processingStatus !== '개인정보파기' ? (
                                                                <span className="text-[#98A2B3] text-[11px]">-</span>
                                                            ) : col.key === 'remarks' &&
                                                              !displayVal &&
                                                              record.disposalReason === '기타' ? (
                                                                <span className="text-[#9A5B00]/80 text-[11px] font-medium">
                                                                    기타 사유 입력 (예: 정신과 입원)
                                                                </span>
                                                            ) : (
                                                                displayVal
                                                            )}
                                                        </span>
                                                        {(col.kind === 'select' || col.kind === 'multiselect') && editable && (
                                                            <ChevronDown
                                                                size={12}
                                                                className="text-[#8A94A6] shrink-0 opacity-70"
                                                            />
                                                        )}
                                                        {col.key === 'code' && isRowSaving && (
                                                            <Loader2
                                                                size={12}
                                                                className="text-[#1D5C4B] animate-spin shrink-0"
                                                            />
                                                        )}
                                                    </div>
                                                )}
                                            </td>
                                        );
                                    })}

                                    {hasExtraActionCol && (
                                        <td
                                            style={{ height: rowHeightPx }}
                                            className="px-1.5 border-b border-r border-[#D0D7E2] text-center whitespace-nowrap"
                                        >
                                            <div className="inline-flex items-center gap-1">
                                                {onOpenAttachments && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenAttachments(record)}
                                                        title="첨부파일"
                                                        className="px-1.5 py-0.5 rounded border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-[11px] font-semibold text-[#182230] inline-flex items-center gap-0.5"
                                                    >
                                                        <Paperclip size={11} />
                                                        <span>
                                                            {record.attachmentCount ?? record.attachments?.length ?? 0}
                                                        </span>
                                                    </button>
                                                )}
                                                {onOpenDetailModal && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenDetailModal(record)}
                                                        title="상세 양식 열기"
                                                        className="p-1 rounded border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-[#182230]"
                                                    >
                                                        <ExternalLink size={11} />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    )}
                                </tr>
                            );
                        })}
                        <tr className="bg-[#F7F8FA] hover:bg-[#EBF3F0] transition-colors">
                            <td
                                colSpan={SUICIDE_EXCEL_COLUMNS.length + (hasExtraActionCol ? 1 : 0)}
                                className="px-3 py-2 border-b border-[#C8D0DC]"
                            >
                                <button
                                    type="button"
                                    onClick={handleAddNewRow}
                                    disabled={isAddingRow}
                                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D5C4B] hover:underline disabled:opacity-50"
                                >
                                    <Plus size={14} />
                                    <span>맨 아래에 새 행 추가</span>
                                </button>
                            </td>
                        </tr>
                    </tbody>
                </table>
                </div>

                {isMemoPanelOpen && (
                    <aside
                        data-testid="excel-memo-panel"
                        aria-label="선택 행 신규상담 메모 패널"
                        className={`w-full xl:w-[304px] shrink-0 border-t xl:border-t-0 xl:border-l border-[#C8D0DC] bg-[#F8FAFC] flex flex-col ${
                            isFullscreen ? 'xl:h-full min-h-0' : 'max-h-[38vh] xl:max-h-[70vh]'
                        }`}
                    >
                        <div className="px-3 py-2 bg-white border-b border-[#D0D7E2] flex items-center justify-between gap-2 shrink-0">
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                    <MessageSquareText size={14} className="text-[#1D5C4B] shrink-0" />
                                    <span className="text-xs font-bold text-[#182230]">신규상담 메모</span>
                                    {!isActiveMasked && activeRecord && (
                                        <span className="px-1.5 py-0.5 rounded bg-[#E7F4EE] text-[10px] font-bold text-[#14533E]">
                                            {activeMemoCount}건
                                        </span>
                                    )}
                                </div>
                                {activeRecord ? (
                                    <div className="text-[11px] text-[#5A6577] truncate mt-0.5">
                                        <span className="font-semibold text-[#182230]">
                                            {resolveSuicideDisplayCode(activeRecord)}
                                        </span>
                                        <span> · </span>
                                        <span>
                                            {isActiveMasked
                                                ? '개인정보파기 건 (익명 처리됨)'
                                                : activeRecord.name || '(성명 미입력)'}
                                        </span>
                                        <span> · </span>
                                        <span>{activeRecord.processingStatus}</span>
                                    </div>
                                ) : (
                                    <div className="text-[11px] text-[#667085] mt-0.5">선택된 행 없음</div>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={handleToggleMemoPanel}
                                title="상담 메모 패널 접기"
                                aria-label="상담 메모 패널 접기"
                                className="p-1 rounded text-[#5A6577] hover:bg-[#F1F3F6] hover:text-[#182230]"
                            >
                                <PanelRightClose size={14} />
                            </button>
                        </div>

                        {!activeRecord ? (
                            <div className="flex-1 p-4 flex flex-col items-center justify-center text-center gap-2 text-xs text-[#5A6577]">
                                <p>행을 선택하거나 새 행을 추가하면 상담 메모를 작성할 수 있습니다.</p>
                                <button
                                    type="button"
                                    onClick={handleAddNewRow}
                                    disabled={isAddingRow}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-semibold"
                                >
                                    <Plus size={13} />
                                    <span>새 행 추가 후 메모 입력</span>
                                </button>
                            </div>
                        ) : isActiveMasked ? (
                            <div
                                data-testid="excel-memo-masked-notice"
                                className="flex-1 p-4 flex flex-col items-center justify-center text-center gap-2"
                            >
                                <div className="w-8 h-8 rounded-lg bg-[#E8ECEF] text-[#5A6577] flex items-center justify-center">
                                    <Lock size={15} />
                                </div>
                                <div className="text-xs font-bold text-[#182230]">
                                    개인정보파기 익명 처리로 상담 메모 숨김
                                </div>
                                <p className="text-[11px] text-[#5A6577] leading-relaxed">
                                    {effectiveIsAdmin
                                        ? '원본 메모는 삭제되지 않고 가려져 있습니다. 관리자는 표에서 처리구분을 변경해 파기 상태를 해제할 수 있습니다.'
                                        : '개인정보파기 처리되어 상담 메모와 인적사항이 비공개 상태입니다. 파기 상태 해제는 내부 시스템에서 관리자만 수행할 수 있습니다.'}
                                </p>
                            </div>
                        ) : (
                            <>
                                <div
                                    data-testid="excel-memo-list"
                                    className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2"
                                >
                                    {isHydratingMemo && (
                                        <div className="flex items-center gap-1.5 text-[11px] text-[#5A6577] px-1">
                                            <Loader2 size={12} className="animate-spin text-[#1D5C4B]" />
                                            <span>전체 상담 메모 불러오는 중...</span>
                                        </div>
                                    )}
                                    {activeMemoList.length === 0 && !isHydratingMemo ? (
                                        <div className="py-6 px-3 text-center text-[11px] text-[#667085] bg-white border border-dashed border-[#C8D0DC] rounded-lg">
                                            등록된 상담 메모가 없습니다. 아래 입력칸에 신규상담 내용을 적어 저장하세요.
                                        </div>
                                    ) : (
                                        activeMemoList.map((note) => {
                                            const isEditingThisMemo = editingMemoId === note.id;
                                            const canEditNote = !isShareMode && note.id !== '__summary_preview__';
                                            return (
                                                <div
                                                    key={note.id}
                                                    data-testid={`excel-memo-item-${note.id}`}
                                                    className="p-2.5 rounded-lg bg-white border border-[#D0D7E2] shadow-2xs space-y-1.5"
                                                >
                                                    <div className="flex items-center justify-between gap-1 text-[10px] text-[#5A6577]">
                                                        <span className="font-semibold text-[#182230] truncate">
                                                            {note.author || '담당자'}
                                                        </span>
                                                        <div className="flex items-center gap-1.5 shrink-0">
                                                            <span>{note.createdAt}</span>
                                                            {canEditNote && !isEditingThisMemo && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setEditingMemoId(note.id);
                                                                        setEditingMemoText(note.content);
                                                                    }}
                                                                    title="메모 수정"
                                                                    className="text-[#5A6577] hover:text-[#1D5C4B]"
                                                                >
                                                                    <Pencil size={11} />
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                    {isEditingThisMemo ? (
                                                        <div className="space-y-1.5">
                                                            <textarea
                                                                rows={3}
                                                                value={editingMemoText}
                                                                onChange={(e) => setEditingMemoText(e.target.value)}
                                                                className="w-full p-2 rounded border border-[#1D5C4B] text-xs text-[#182230] focus:outline-none"
                                                            />
                                                            <div className="flex items-center justify-end gap-1">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setEditingMemoId(null);
                                                                        setEditingMemoText('');
                                                                    }}
                                                                    className="px-2 py-0.5 rounded border border-[#C8D0DC] bg-white text-[11px] font-semibold text-[#5A6577]"
                                                                >
                                                                    취소
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={isSavingMemo}
                                                                    onClick={handleSaveEditedMemo}
                                                                    className="px-2 py-0.5 rounded bg-[#1D5C4B] text-white text-[11px] font-bold disabled:opacity-50"
                                                                >
                                                                    수정 저장
                                                                </button>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <p className="text-xs text-[#182230] whitespace-pre-wrap break-words leading-relaxed">
                                                            {note.content}
                                                        </p>
                                                    )}
                                                </div>
                                            );
                                        })
                                    )}
                                </div>

                                <div className="p-2.5 bg-white border-t border-[#D0D7E2] space-y-1.5 shrink-0">
                                    <textarea
                                        ref={memoTextareaRef}
                                        rows={3}
                                        data-testid="excel-memo-input"
                                        value={activeMemoDraft}
                                        onChange={(e) => handleChangeActiveMemoDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                                e.preventDefault();
                                                handleAddMemo();
                                            }
                                        }}
                                        placeholder="신규상담 메모 입력 (Ctrl+Enter 저장)"
                                        className="w-full p-2 rounded-md border border-[#C8D0DC] bg-[#F9FAFB] focus:bg-white text-xs text-[#182230] placeholder:text-[#8A94A6] focus:outline-none focus:border-[#1D5C4B] resize-none"
                                    />
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-[10px] text-[#667085]">Ctrl+Enter 바로 저장</span>
                                        <button
                                            type="button"
                                            data-testid="excel-memo-save-btn"
                                            disabled={isSavingMemo || !activeMemoDraft.trim()}
                                            onClick={handleAddMemo}
                                            className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-[#1D5C4B] hover:bg-[#16493B] text-white text-xs font-bold transition-colors disabled:opacity-40"
                                        >
                                            {isSavingMemo ? (
                                                <Loader2 size={12} className="animate-spin" />
                                            ) : (
                                                <Send size={12} />
                                            )}
                                            <span>메모 저장</span>
                                        </button>
                                    </div>
                                </div>
                            </>
                        )}
                    </aside>
                )}
            </div>

            {openFilterCol &&
                filterPopoverPos &&
                (() => {
                    const colDef = SUICIDE_EXCEL_COLUMNS.find((c) => c.key === openFilterCol);
                    if (!colDef) return null;
                    const currentRule = columnFilters[openFilterCol] || { query: '', selectedValues: null };
                    const queryText = currentRule.query || '';
                    const trimmedNeedle = queryText.trim().toLowerCase();
                    const allValues = openFilterOptions.map((o) => o.value);
                    const displayedOptions = trimmedNeedle
                        ? openFilterOptions.filter(
                              (o) =>
                                  o.value.toLowerCase().includes(trimmedNeedle) ||
                                  o.label.toLowerCase().includes(trimmedNeedle),
                          )
                        : openFilterOptions;
                    const isValueChecked = (val: string) =>
                        !Array.isArray(currentRule.selectedValues) || currentRule.selectedValues.includes(val);
                    const allDisplayedChecked =
                        displayedOptions.length > 0 && displayedOptions.every((o) => isValueChecked(o.value));
                    const someDisplayedChecked = displayedOptions.some((o) => isValueChecked(o.value));
                    const isColFiltered = isSuicideColumnFilterActive(currentRule);

                    const handleQueryChange = (nextQuery: string) => {
                        applyColumnFilterRule(openFilterCol, (prev) => ({
                            ...prev,
                            query: nextQuery,
                        }));
                    };

                    const handleToggleSelectAllDisplayed = () => {
                        applyColumnFilterRule(openFilterCol, (prev) => {
                            const prevSelected = Array.isArray(prev.selectedValues)
                                ? prev.selectedValues
                                : [...allValues];
                            const displayedValueSet = new Set(displayedOptions.map((o) => o.value));
                            let nextSelected: string[];
                            if (allDisplayedChecked) {
                                nextSelected = prevSelected.filter((v) => !displayedValueSet.has(v));
                            } else {
                                const merged = new Set(prevSelected);
                                for (const v of displayedValueSet) merged.add(v);
                                nextSelected = Array.from(merged);
                            }
                            const coversAll =
                                allValues.length > 0 && allValues.every((v) => nextSelected.includes(v));
                            return {
                                query: prev.query || '',
                                selectedValues: coversAll ? null : nextSelected,
                            };
                        });
                    };

                    const handleToggleOptionValue = (val: string) => {
                        applyColumnFilterRule(openFilterCol, (prev) => {
                            const baseSelected = Array.isArray(prev.selectedValues)
                                ? prev.selectedValues
                                : [...allValues];
                            const exists = baseSelected.includes(val);
                            const nextSelected = exists
                                ? baseSelected.filter((v) => v !== val)
                                : [...baseSelected, val];
                            const coversAll =
                                allValues.length > 0 && allValues.every((v) => nextSelected.includes(v));
                            return {
                                query: prev.query || '',
                                selectedValues: coversAll ? null : nextSelected,
                            };
                        });
                    };

                    const groupMeta = getSuicideColumnFilterGroupMeta(openFilterCol);
                    const searchPlaceholder =
                        groupMeta.kind === 'year-month'
                            ? '연-월(예: 2026-03) 또는 날짜 검색...'
                            : groupMeta.kind === 'age-band'
                              ? '연령대(예: 30대) 또는 나이 검색...'
                              : `${colDef.label} 검색어로 거르기...`;

                    return (
                        <div
                            ref={filterPopoverRef}
                            role="dialog"
                            aria-label={`${colDef.label} 열 필터`}
                            data-testid={`header-filter-popover-${openFilterCol}`}
                            style={{
                                position: 'fixed',
                                top: filterPopoverPos.top,
                                left: filterPopoverPos.left,
                                width: 264,
                            }}
                            className="z-[70] bg-white border-2 border-[#182230] rounded-xl shadow-2xl overflow-hidden text-xs text-[#182230]"
                        >
                            <div className="flex items-center justify-between px-3 py-2.5 bg-[#182230] text-white">
                                <div className="flex items-center gap-1.5 font-bold truncate">
                                    <Filter size={12} className="text-[#A6F4C5] shrink-0" />
                                    <span className="truncate">
                                        {colDef.label} 필터
                                    </span>
                                    {groupMeta.grouped && (
                                        <span
                                            data-testid={`header-filter-group-badge-${openFilterCol}`}
                                            className="px-1.5 py-0.5 rounded bg-[#1D5C4B] text-[10px] font-bold text-[#A6F4C5] shrink-0"
                                        >
                                            {groupMeta.badge}
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    {isColFiltered && (
                                        <button
                                            type="button"
                                            data-testid="header-filter-clear-col-btn"
                                            onClick={() => handleClearColumnFilter(openFilterCol)}
                                            className="px-1.5 py-0.5 rounded bg-[#1D5C4B] hover:bg-[#16493B] text-[11px] font-semibold text-white"
                                        >
                                            이 열 해제
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        aria-label="필터 창 닫기"
                                        onClick={() => setOpenFilterCol(null)}
                                        className="p-0.5 rounded hover:bg-white/15 text-white"
                                    >
                                        <X size={14} />
                                    </button>
                                </div>
                            </div>

                            <div className="p-2.5 border-b border-[#E5E9F0] bg-[#F7F8FA]">
                                <div className="relative">
                                    <Search
                                        size={13}
                                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#667085]"
                                    />
                                    <input
                                        ref={filterSearchInputRef}
                                        type="text"
                                        data-testid="header-filter-search-input"
                                        value={queryText}
                                        onChange={(e) => handleQueryChange(e.target.value)}
                                        placeholder={searchPlaceholder}
                                        className="w-full pl-8 pr-7 py-1.5 rounded-md border border-[#C8D0DC] bg-white text-xs text-[#182230] placeholder:text-[#8A94A6] focus:outline-none focus:border-[#1D5C4B]"
                                    />
                                    {queryText && (
                                        <button
                                            type="button"
                                            aria-label="검색어 지우기"
                                            onClick={() => handleQueryChange('')}
                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[#667085] hover:text-[#182230]"
                                        >
                                            <X size={12} />
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="px-2.5 py-1.5 border-b border-[#E5E9F0] flex items-center justify-between bg-white">
                                <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-[#182230] select-none">
                                    <input
                                        type="checkbox"
                                        data-testid="header-filter-select-all"
                                        checked={allDisplayedChecked}
                                        ref={(el) => {
                                            if (el) {
                                                el.indeterminate = !allDisplayedChecked && someDisplayedChecked;
                                            }
                                        }}
                                        onChange={handleToggleSelectAllDisplayed}
                                        className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B]"
                                    />
                                    <span>(전체 선택)</span>
                                </label>
                                <span className="text-[11px] text-[#5A6577]" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    항목 {displayedOptions.length}개
                                </span>
                            </div>

                            <div
                                data-testid="header-filter-option-list"
                                className="max-h-52 overflow-y-auto divide-y divide-[#F1F3F6] bg-white"
                            >
                                {displayedOptions.length === 0 ? (
                                    <div className="py-6 px-3 text-center text-[#667085]">
                                        일치하는 항목이 없습니다.
                                    </div>
                                ) : (
                                    displayedOptions.map((opt) => {
                                        const checked = isValueChecked(opt.value);
                                        return (
                                            <label
                                                key={opt.value === '' ? '__EMPTY__' : opt.value}
                                                data-testid={`header-filter-opt-${opt.value === '' ? 'empty' : opt.value}`}
                                                className={`flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer select-none transition-colors ${
                                                    checked ? 'bg-white hover:bg-[#F7F8FA]' : 'bg-[#FAFBFD] text-[#667085] hover:bg-[#F1F3F6]'
                                                }`}
                                            >
                                                <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={() => handleToggleOptionValue(opt.value)}
                                                        className="w-3.5 h-3.5 rounded border-[#C8D0DC] text-[#1D5C4B] focus:ring-[#1D5C4B] shrink-0"
                                                    />
                                                    <span
                                                        className={`truncate ${
                                                            opt.value === '' ? 'italic text-[#667085]' : 'font-medium'
                                                        }`}
                                                    >
                                                        {opt.label}
                                                    </span>
                                                </span>
                                                <span
                                                    className="px-1.5 py-0.5 rounded bg-[#F1F3F6] text-[10px] font-semibold text-[#5A6577] shrink-0"
                                                    style={{ fontVariantNumeric: 'tabular-nums' }}
                                                >
                                                    {opt.count}
                                                </span>
                                            </label>
                                        );
                                    })
                                )}
                            </div>

                            <div className="px-3 py-2 bg-[#F7F8FA] border-t border-[#E5E9F0] flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold text-[#5A6577]" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    표시 {visibleRows.length} / {records.length}건
                                </span>
                                <div className="flex items-center gap-1.5">
                                    {activeFilterCols.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={handleClearAllColumnFilters}
                                            className="px-2 py-1 rounded border border-[#C8D0DC] bg-white hover:bg-[#FDF0EE] text-[11px] font-semibold text-[#B42318]"
                                        >
                                            전체 해제
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        data-testid="header-filter-close-btn"
                                        onClick={() => setOpenFilterCol(null)}
                                        className="px-2.5 py-1 rounded bg-[#1D5C4B] hover:bg-[#16493B] text-[11px] font-bold text-white"
                                    >
                                        확인
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

            {conflict && (
                <div
                    role="dialog"
                    aria-modal="true"
                    data-testid="excel-conflict-dialog"
                    className="fixed inset-0 z-50 bg-[#182230]/50 flex items-center justify-center p-4"
                >
                    <div className="bg-white border border-[#C8D0DC] rounded-xl shadow-2xl max-w-md w-full p-5 space-y-4">
                        <div className="flex items-start gap-3">
                            <div className="p-2 rounded-lg bg-[#FDF0EE] text-[#B42318] shrink-0">
                                <AlertTriangle size={20} />
                            </div>
                            <div>
                                <h3 className="text-base font-bold text-[#182230]">
                                    다른 직원이 먼저 수정한 행입니다
                                </h3>
                                <p className="text-xs text-[#5A6577] mt-1">
                                    기존 내용을 덮어쓰지 않고 저장을 멈췄습니다. ({conflict.rowCode} ·{' '}
                                    {conflict.columnLabel})
                                </p>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3 text-xs">
                            <div className="p-3 rounded-lg bg-[#F7F8FA] border border-[#C8D0DC]">
                                <div className="font-semibold text-[#5A6577] mb-1">서버 최신값</div>
                                <div className="font-bold text-[#182230] break-all">
                                    {getExcelCellDisplayValue(
                                        conflict.latestRecord,
                                        conflict.columnKey,
                                        0,
                                        anonymizeDestroyed,
                                    ) || '(비어 있음)'}
                                </div>
                            </div>
                            <div className="p-3 rounded-lg bg-[#E7F4EE] border border-[#B7DEC9]">
                                <div className="font-semibold text-[#14533E] mb-1">내 입력값</div>
                                <div className="font-bold text-[#182230] break-all">
                                    {conflict.myInput || '(비어 있음)'}
                                </div>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={handleAcceptLatestOnConflict}
                                className="px-3.5 py-2 rounded-lg border border-[#C8D0DC] bg-white hover:bg-[#F7F8FA] text-xs font-bold text-[#182230]"
                            >
                                최신값으로 새로고침
                            </button>
                            <button
                                type="button"
                                onClick={handleRetryMineOnTopOfLatest}
                                className="px-3.5 py-2 rounded-lg bg-[#1D5C4B] hover:bg-[#16493B] text-xs font-bold text-white"
                            >
                                최신값 확인 후 내 값으로 반영
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default SuicideExcelGrid;
