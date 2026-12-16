import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { User, BudgetTransaction, BudgetFilter, BudgetPreset } from '../../types';
import {
    Upload, Download, Calculator, Filter, Save, RotateCcw, RotateCw,
    Search, X, Edit2, Check, ChevronDown, ChevronRight, Plus, Trash2, ArrowUpDown, ArrowUp, ArrowDown,
    CreditCard, PieChart, TrendingUp, DollarSign, Settings
} from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { getOrgShortName, getTeams, getSubTeamParent, getBudgetDocType } from '../../services/orgConfig';
import type { BudgetDocType } from '../../services/orgConfig';
import { getBudgetDocLabels, isResolutionDocType, resolveItemExecution } from './budgetDocType';
import { safeLocalStorage } from '../../utils/safeLocalStorage';
import { todayKST } from '../../utils/date';
import sampleBudgetHierarchy from './sampleBudgetHierarchy.json';
import {
    createProposalMatchIndex,
    matchManualEntriesWithIndex,
    buildManualEntryFromProposal,
    isProposalEntered,
} from './proposalMatch';
import type { ProposalMatchResult } from './proposalMatch';
import {
    isSelectableManualEntry,
    createEmptyManualSelection,
    applyManualRowSelection,
    beginManualDragSelection,
    applyManualDragSelection,
    toggleSelectAllVisibleManualEntries,
    removeIdFromManualSelection,
    removeIdsFromManualSelection,
    indexVisibleSelectableEntries,
    computeIndexedSelectionSummary,
} from './manualEntrySelection';
import type { ManualSelectionState, ManualDragSelectionSession } from './manualEntrySelection';
import {
    buildProposalCandidatesFromSorted,
    extractSortedProposals,
    filterProposalImportCandidates,
    getImportedProposalApprovalNo,
    importProposalsIntoManualEntries,
    undoImportedManualEntries,
} from './manualProposalImport';
import type { ProposalImportCandidate } from './manualProposalImport';
import {
    moveNode,
    rollupAmount,
    balanceAndRatio,
    resolveOwnAmount,
    withZeroAmounts,
    findDepartmentOfNode,
    collectSubtreeItemNames,
    syncHierarchyTreeWithPlans,
    migratePlansOnRename,
} from './budgetTree';
import type { DropPosition } from './budgetTree';
import { resolveReconcileResult } from './reconcile';
import type { ReconcilePlan } from './reconcile';
import BudgetReconcileTab from './BudgetReconcileTab';
import ResolutionUnclassifiedPanel from './ResolutionUnclassifiedPanel';
import {
    EMPTY_BUDGET_ITEM_MAPPINGS,
    sanitizeBudgetItemMappings,
    collectHierarchyCells,
    classifyResolutionTransactions,
    filterUnclassifiedByDepartments,
    applyBundleMapping,
    applyRowOverride,
    removeGroupRule,
    removeRowOverride,
    appendNewBudgetItemToHierarchy,
    computeBudgetSummaryTotals,
    formatResolutionUploadSummary,
} from './budgetClassification';
import type { BudgetItemMappings, UnclassifiedBundle } from './budgetClassification';
import {
    parseAmount,
    firstFilledEntry,
    pasteIntoGrid,
    buildBudgetUploadSampleRows,
    parseBudgetUploadRows
} from './budgetImport';
import type { GridField } from './budgetImport';
import {
    computeUnloadedTransactionCount,
    computeUnloadedTransactionYears,
    createBudgetYearCache,
    summarizeTransactionCountsByYear,
    uploadTransactionsWithServerMerge,
} from './budgetYearLoad';
import type { BudgetYearCacheController } from './budgetYearLoad';
import {
    buildClearYearConfirmMessage,
    clearYearTransactionsWorkflow,
    countManualEntriesForYear,
    countTotalBudgetRecords,
    deleteTransactionWorkflow,
    updateTransactionWorkflow,
    deriveTransactionDateFields,
} from './budgetTransactions';
import type { BudgetTransactionEditDraft } from './budgetTransactions';
import {
    normalizeBudgetItem,
    normalizeDepartmentName,
    buildBudgetTeams,
    inferDepartmentFromText,
    toBudgetKey,
    toBudgetKeyNoYear,
    parseBudgetKey,
    stripYearFromKey,
    getTransactionYear,
    getPlanYear,
    availableYears,
    resolveInitialYear,
    encodeStoredYear,
    decodeStoredYear,
    copyPlansToYear,
    migrateBudgetPlansMap,
    normalizeHiddenItemKeys,
    isBudgetItemHidden,
    setBudgetItemHidden,
    findLatestYearWithPlans,
    countPlansForYear,
    resolvePlanKey,
    resolveTransactionDocType,
    LEGACY_PLAN_YEAR
} from './budgetYear';

import * as XLSX from 'xlsx';

interface BudgetPageProps {
    currentUser: User;
    showToast: (msg: string) => void;
}

const INITIAL_FILTER: BudgetFilter = {};

export interface BudgetItem {
    id: string;
    name: string;
    originalName?: string; // Track initial name
    amount: number;
    type: 'root' | 'hang' | 'mok' | 'semok' | 'detail';
    children?: BudgetItem[];
    execution?: number;
    key?: string;
    isFolder?: boolean;
}

export interface ManualEntry {
    id: string;
    date: string;
    writer: string;
    amount: number;
    description: string;
    isPlaceholder?: boolean;
    approvalNo?: string;
    sourceApprovalNo?: string;
    sourceProposalId?: string;
}

interface BudgetPlan {
    department: string;
    budgetItem: string;
    categoryGroup?: string;
    source: string;
    category1: string;
    projectName: string;
    category2: string;
    budgetAmount: number;
    manualEntries: ManualEntry[];
    order?: number;
    year?: number;
    version?: number;
}

// 예산 연도·키 정규화 로직은 components/budget/budgetYear.ts에 있다.

const getBudgetItemEmoji = (name: string, customMap: Record<string, string> = {}) => {
    const n = name.toLowerCase().replace(/\s+/g, '');

    // Check custom map first
    if (customMap[name] || customMap[normalizeBudgetItem(name)]) {
        return customMap[name] || customMap[normalizeBudgetItem(name)];
    }

    // 1. 인건비 & 수당 (Personnel & Allowances)
    if (n.includes('급여') || n.includes('봉급') || n.includes('월급')) return '💰';
    if (n.includes('상여') || n.includes('보너스') || n.includes('성과')) return '💸';
    if (n.includes('수당') || n.includes('직책') || n.includes('가족')) return '💵';
    if (n.includes('퇴직') || n.includes('연금')) return '🏦';
    if (n.includes('일용') || n.includes('임시') || n.includes('아르바이트') || n.includes('알바')) return '👷';
    if (n.includes('강사') || n.includes('강의') || n.includes('자문')) return '👨‍🏫';
    if (n.includes('회의비') || n.includes('거마비')) return '🤝';
    if (n.includes('사회보험') || n.includes('4대보험') || n.includes('국민연금') || n.includes('건강보험')) return '🛡️';

    // 2. 운영비 & 사무 (Operations & Office)
    if (n.includes('사무용품') || n.includes('문구') || n.includes('필기')) return '✏️';
    if (n.includes('소모품') || n.includes('잡화')) return '📎';
    if (n.includes('인쇄') || n.includes('복사') || n.includes('제본') || n.includes('프린트')) return '🖨️';
    if (n.includes('도서') || n.includes('서적') || n.includes('구입') || n.includes('책')) return '📚';
    if (n.includes('신문') || n.includes('구독') || n.includes('잡지')) return '📰';
    if (n.includes('우편') || n.includes('택배') || n.includes('등기') || n.includes('발송')) return '📮';
    if (n.includes('통신') || n.includes('전화') || n.includes('인터넷') || n.includes('요금')) return '📞';
    if (n.includes('수수료') || n.includes('용역') || n.includes('대행')) return '🧾';
    if (n.includes('공공요금') || n.includes('전기') || n.includes('수도') || n.includes('가스')) return '⚡';
    if (n.includes('임차') || n.includes('월세') || n.includes('대관')) return '🏠';
    if (n.includes('관리비') || n.includes('청소') || n.includes('방역')) return '🧹';
    if (n.includes('시설') || n.includes('수선') || n.includes('보수') || n.includes('유지')) return '🛠️';
    if (n.includes('차량') || n.includes('유류') || n.includes('주유') || n.includes('휘발유')) return '⛽';
    if (n.includes('보험') || n.includes('자동차보험')) return '🚗';

    // 3. 식비 & 접대 (Food & Hospitality)
    if (n.includes('식비') || n.includes('급식') || n.includes('중식') || n.includes('석식')) return '🍚';
    if (n.includes('간식') || n.includes('다과') || n.includes('음료') || n.includes('커피')) return '☕';
    if (n.includes('회식') || n.includes('접대') || n.includes('오찬') || n.includes('만찬')) return '🍽️';
    if (n.includes('특근') || n.includes('야근') || n.includes('매식')) return '🌙';
    if (n.includes('생수') || n.includes('정수기')) return '💧';

    // 4. 행사 & 홍보 (Events & PR)
    if (n.includes('행사') || n.includes('이벤트') || n.includes('축제') || n.includes('워크숍')) return '🎉';
    if (n.includes('홍보') || n.includes('광고') || n.includes('현수막') || n.includes('배너')) return '📢';
    if (n.includes('기념품') || n.includes('판촉') || n.includes('선물')) return '🎁';
    if (n.includes('사진') || n.includes('촬영') || n.includes('영상')) return '📸';
    if (n.includes('홈페이지') || n.includes('웹사이트') || n.includes('서버')) return '🌐';
    if (n.includes('디자인') || n.includes('제작')) return '🎨';

    // 5. 교육 & 훈련 (Education & Training)
    if (n.includes('교육') || n.includes('연수') || n.includes('훈련') || n.includes('학습')) return '🎓';
    if (n.includes('등록금') || n.includes('수강료')) return '🎫';
    if (n.includes('학회') || n.includes('세미나') || n.includes('포럼')) return '🏛️';

    // 6. 여비 & 출장 (Travel)
    if (n.includes('여비') || n.includes('출장') || n.includes('교통비')) return '🚆';
    if (n.includes('숙박') || n.includes('호텔') || n.includes('콘도')) return '🏨';
    if (n.includes('항공') || n.includes('비행기')) return '✈️';
    if (n.includes('택시') || n.includes('버스')) return '🚕';

    // 7. 자산 & 물품 (Assets & Goods)
    if (n.includes('자산') || n.includes('취득') || n.includes('구입')) return '💎';
    if (n.includes('비품') || n.includes('가구') || n.includes('책상') || n.includes('의자')) return '🪑';
    if (n.includes('전산') || n.includes('컴퓨터') || n.includes('노트북') || n.includes('pc')) return '💻';
    if (n.includes('소프트웨어') || n.includes('프로그램') || n.includes('라이선스')) return '💿';
    if (n.includes('에어컨') || n.includes('냉장고') || n.includes('가전')) return '❄️';

    // 8. 복리후생 & 지원 (Welfare & Support)
    if (n.includes('복리') || n.includes('후생') || n.includes('복지')) return '🍀';
    if (n.includes('피복') || n.includes('유니폼') || n.includes('작업복')) return '👕';
    if (n.includes('건강검진') || n.includes('의료')) return '🏥';
    if (n.includes('경조사') || n.includes('화환') || n.includes('부조')) return '💐';
    if (n.includes('지원금') || n.includes('보조금') || n.includes('구호')) return '🤝';
    if (n.includes('장학')) return '📜';

    // 9. 기타 (Others)
    if (n.includes('예비비')) return '🚨';
    if (n.includes('반환') || n.includes('환불')) return '↩️';
    if (n.includes('이자') || n.includes('상환')) return '📉';
    if (n.includes('세금') || n.includes('공과금')) return '🏛️';
    if (n.includes('잡비') || n.includes('기타')) return '📦';

    // Default mappings based on first character or random-ish logic for variety if no keyword matches
    // This ensures "500 varieties" feel even for unmapped items
    const firstChar = n.charAt(0);
    if (firstChar >= '가' && firstChar <= '나') return '🍏';
    if (firstChar >= '다' && firstChar <= '라') return '🍊';
    if (firstChar >= '마' && firstChar <= '바') return '🍇';
    if (firstChar >= '사' && firstChar <= '아') return '🍓';
    if (firstChar >= '자' && firstChar <= '차') return '🍒';
    if (firstChar >= '카' && firstChar <= '타') return '🍑';
    if (firstChar >= '파' && firstChar <= '하') return '🍍';

    return '📂';
};

// --- HYUNDAI CARD STYLE COMPONENTS ---

const HCard = ({ children, className = '', ...props }: { children: React.ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) => (
    <div className={`bg-white rounded-xl shadow-sm border border-gray-100 ${className}`} {...props}>
        {children}
    </div>
);

const HButton = ({ onClick, children, variant = 'primary', className = '', title = '', disabled = false, type = 'button' }: any) => {
    const baseStyle = "px-4 py-2 rounded-lg font-bold text-sm transition-all duration-200 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed";
    const variants = {
        primary: "bg-black text-white hover:bg-gray-800 shadow-md hover:shadow-lg",
        secondary: "bg-gray-100 text-gray-700 hover:bg-gray-200",
        outline: "border-2 border-gray-200 text-gray-600 hover:border-black hover:text-black",
        ghost: "text-gray-500 hover:text-black hover:bg-gray-50",
        danger: "bg-red-50 text-red-600 hover:bg-red-100"
    };
    return (
        <button type={type} disabled={disabled} onClick={onClick} className={`${baseStyle} ${variants[variant as keyof typeof variants]} ${className}`} title={title}>
            {children}
        </button>
    );
};

const HInput = (props: any) => (
    <input
        {...props}
        className={`w-full px-3 py-2 bg-gray-50 border-b-2 border-gray-200 focus:border-black outline-none transition-colors font-medium text-gray-800 placeholder-gray-400 ${props.className || ''}`}
    />
);

const HBadge = ({ children, color = 'gray' }: { children: React.ReactNode; color?: string }) => {
    const colors: any = {
        gray: 'bg-gray-100 text-gray-600',
        blue: 'bg-blue-50 text-blue-600',
        red: 'bg-red-50 text-red-600',
        green: 'bg-green-50 text-green-600',
        black: 'bg-black text-white'
    };
    return (
        <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider ${colors[color] || colors.gray}`}>
            {children}
        </span>
    );
};

// [v5.5 FIX] IME-safe Group Name Input to prevent "Zombie Text"
const BudgetGroupNameInput = ({ initialValue, onSave, placeholder = '미지정' }: { initialValue: string, onSave: (val: string) => void, placeholder?: string }) => {
    const [localValue, setLocalValue] = useState(initialValue || '');
    const isComposing = useRef(false);

    useEffect(() => {
        setLocalValue(initialValue || '');
    }, [initialValue]);

    const commitIfChanged = (nextVal: string) => {
        if (nextVal !== (initialValue || '')) {
            onSave(nextVal);
        }
    };

    const handleBlur = () => {
        if (!isComposing.current) {
            commitIfChanged(localValue);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !isComposing.current) {
            commitIfChanged(localValue);
            (e.target as HTMLInputElement).blur();
        }
    };

    return (
        <input
            type="text"
            className="bg-white border border-gray-300 rounded px-1 py-0.5 text-xs flex-1"
            value={localValue}
            placeholder={placeholder}
            onCompositionStart={() => { isComposing.current = true; }}
            onCompositionEnd={(e) => { 
                isComposing.current = false;
                const finalValue = (e.target as HTMLInputElement).value;
                setLocalValue(finalValue);
            }}
            onChange={(e) => setLocalValue(e.target.value)}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
        />
    );

};

const BudgetAmountInput = ({ value, onCommit, disabled, title }: { value: number, onCommit: (val: number) => void, disabled: boolean, title: string }) => {
    const [localValue, setLocalValue] = useState(String(value));

    useEffect(() => {
        setLocalValue(String(value));
    }, [value]);

    const commit = () => {
        const parsed = parseAmount(localValue);
        setLocalValue(String(parsed));
        if (parsed !== value) onCommit(parsed);
    };

    return (
        <input
            type="text"
            inputMode="numeric"
            disabled={disabled}
            title={title}
            className={`border border-gray-300 rounded px-1 py-0.5 text-right text-xs w-24 ${disabled ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-white'}`}
            value={localValue}
            onChange={(e) => setLocalValue(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
        />
    );
};

// -------------------------------------


function renderCrosscheckCell(match: ProposalMatchResult) {
    if (match.status === 'skipped') {
        return <span className="text-gray-300 px-1 text-center block font-mono">-</span>;
    }
    const badgeClass =
        match.status === 'matched'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : match.status === 'other-item' || match.status === 'duplicate'
                ? 'bg-orange-50 text-orange-700 border-orange-200'
                : match.status === 'date-only' || match.status === 'amount-only'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200';
    return (
        <div className="flex items-center gap-1.5 min-w-0 max-w-[208px]">
            <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 ${badgeClass}`}>
                {match.badgeText}
            </span>
            {match.detailText && (
                <span className="text-[11px] text-gray-600 truncate font-medium" title={match.detailText}>
                    {match.detailText}
                </span>
            )}
        </div>
    );
}

const proposalCandidateKey = (p: BudgetTransaction) => String(p?.id || p?.approvalNo || '');
const EMPTY_BUDGET_TRANSACTIONS: BudgetTransaction[] = [];
const EMPTY_MANUAL_ENTRIES: ManualEntry[] = [];
const EMPTY_MATCH_RESULT: ProposalMatchResult = {
    status: 'skipped',
    badgeText: '-',
    detailText: '',
    matchedCount: 0,
};

function sanitizeManualEntry(raw: Partial<ManualEntry> | null | undefined, fallbackIndex: number, fallbackWriter: string): ManualEntry {
    const rawId = raw?.id != null ? String(raw.id) : '';
    return {
        ...raw,
        id: rawId || `manual_fallback_${fallbackIndex}`,
        date: raw?.date != null ? String(raw.date) : '',
        writer: raw?.writer != null ? String(raw.writer) : fallbackWriter,
        amount: Number(raw?.amount) || 0,
        description: raw?.description != null ? String(raw.description) : '',
        isPlaceholder: Boolean(raw?.isPlaceholder),
        approvalNo: raw?.approvalNo != null ? String(raw.approvalNo) : undefined,
        sourceApprovalNo: raw?.sourceApprovalNo != null ? String(raw.sourceApprovalNo) : undefined,
        sourceProposalId: raw?.sourceProposalId != null ? String(raw.sourceProposalId) : undefined,
    };
}

interface ManualEntryTableRowProps {
    entry: ManualEntry;
    resolutionMatch: ProposalMatchResult;
    selectable: boolean;
    isSelected: boolean;
    onFieldChange: (id: string, field: keyof ManualEntry, value: string | number) => void;
    onCellFocus: (id: string, field: keyof ManualEntry) => void;
    onDelete: (id: string) => void;
    onRowMouseDown: (e: React.MouseEvent<HTMLTableRowElement>, entry: ManualEntry) => void;
    onRowMouseEnter: (entry: ManualEntry) => void;
    onRowClick: (e: React.MouseEvent<HTMLTableRowElement>, entry: ManualEntry) => void;
    onCheckboxMouseDown: (e: React.MouseEvent<HTMLElement>, entry: ManualEntry) => void;
    onCheckboxClick: (e: React.MouseEvent<HTMLElement>, entry: ManualEntry) => void;
}

const ManualEntryTableRow = React.memo(function ManualEntryTableRow({
    entry,
    resolutionMatch,
    selectable,
    isSelected,
    onFieldChange,
    onCellFocus,
    onDelete,
    onRowMouseDown,
    onRowMouseEnter,
    onRowClick,
    onCheckboxMouseDown,
    onCheckboxClick,
}: ManualEntryTableRowProps) {
    const importedApprovalNo = getImportedProposalApprovalNo(entry);

    return (
        <tr
            data-testid={`manual-entry-row-${entry.id}`}
            data-manual-entry-id={entry.id}
            data-selected={isSelected ? 'true' : 'false'}
            onMouseDown={(e) => onRowMouseDown(e, entry)}
            onMouseEnter={() => onRowMouseEnter(entry)}
            onClick={(e) => onRowClick(e, entry)}
            className={`transition-colors group ${
                isSelected
                    ? 'bg-blue-50/90 hover:bg-blue-100/80 shadow-[inset_3px_0_0_#2563eb]'
                    : entry.isPlaceholder
                        ? 'bg-gray-50/30'
                        : 'hover:bg-blue-50/40 cursor-pointer'
            }`}
        >
            <td
                data-row-checkbox="true"
                onMouseDown={(e) => onCheckboxMouseDown(e, entry)}
                onClick={(e) => onCheckboxClick(e, entry)}
                className={`p-1.5 border-r border-gray-200 col-select text-center align-middle select-none ${selectable ? 'cursor-pointer' : ''}`}
            >
                {selectable ? (
                    <button
                        type="button"
                        role="checkbox"
                        aria-label="행 선택"
                        aria-checked={isSelected}
                        data-row-checkbox="true"
                        data-testid={`select-manual-entry-${entry.id}`}
                        onMouseDown={(e) => onCheckboxMouseDown(e, entry)}
                        onClick={(e) => onCheckboxClick(e, entry)}
                        className={`w-4 h-4 mx-auto rounded border flex items-center justify-center transition-colors ${
                            isSelected
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : 'bg-white border-gray-300 hover:border-blue-500'
                        }`}
                    >
                        {isSelected && <Check size={11} strokeWidth={3} />}
                    </button>
                ) : (
                    <span className="text-gray-200 font-mono text-[10px] select-none">-</span>
                )}
            </td>
            <td className="p-0 border-r border-gray-200 col-date">
                <input
                    type="date"
                    value={entry.date}
                    onChange={(e) => onFieldChange(entry.id, 'date', e.target.value)}
                    onFocus={() => onCellFocus(entry.id, 'date')}
                    className="w-full px-2 py-2 bg-transparent outline-none focus:bg-white focus:ring-1 focus:ring-blue-400 border-none font-mono font-medium text-gray-700"
                />
            </td>
            <td className="p-0 border-r border-gray-200 col-writer">
                <input
                    type="text"
                    value={entry.writer}
                    onChange={(e) => onFieldChange(entry.id, 'writer', e.target.value)}
                    onFocus={() => onCellFocus(entry.id, 'writer')}
                    className="w-full px-2 py-2 bg-transparent outline-none focus:bg-white focus:ring-1 focus:ring-blue-400 border-none text-center font-bold text-gray-600"
                />
            </td>
            <td className="p-0 border-r border-gray-200 col-amount bg-gray-50/10">
                <input
                    type="text"
                    value={(Number(entry.amount) || 0) === 0 ? '' : (Number(entry.amount) || 0).toLocaleString()}
                    onChange={(e) => onFieldChange(entry.id, 'amount', parseAmount(e.target.value))}
                    onFocus={() => onCellFocus(entry.id, 'amount')}
                    placeholder="0"
                    className="w-full px-2 py-2 bg-transparent outline-none focus:bg-white focus:ring-1 focus:ring-blue-400 border-none text-right font-mono tabular-nums font-bold text-black"
                />
            </td>
            <td className="p-0 border-r border-gray-200 col-desc">
                <div className="flex items-center gap-2 pr-2">
                    <input
                        type="text"
                        value={entry.description}
                        onChange={(e) => onFieldChange(entry.id, 'description', e.target.value)}
                        onFocus={() => onCellFocus(entry.id, 'description')}
                        placeholder="내역을 입력하세요..."
                        className="flex-1 min-w-0 px-2.5 py-2 bg-transparent outline-none focus:bg-white focus:ring-1 focus:ring-blue-400 border-none font-medium text-gray-800"
                    />
                    {importedApprovalNo && (
                        <span
                            data-testid={`imported-proposal-chip-${entry.id}`}
                            data-approval-no={importedApprovalNo}
                            title={`품의 ${importedApprovalNo}에서 가져옴`}
                            className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold font-mono whitespace-nowrap shrink-0"
                        >
                            품의 {importedApprovalNo}에서 가져옴
                        </span>
                    )}
                </div>
            </td>
            <td
                data-testid={`resolution-crosscheck-${entry.id}`}
                className="px-2 py-1.5 border-r border-gray-200 col-crosscheck align-middle"
            >
                {renderCrosscheckCell(resolutionMatch)}
            </td>
            <td className="p-1 col-action text-center align-middle">
                {!entry.isPlaceholder && (
                    <button
                        type="button"
                        data-testid={`delete-manual-entry-${entry.id}`}
                        onClick={() => onDelete(entry.id)}
                        className="p-1 text-gray-300 hover:text-red-500 transition-all transform hover:scale-125 rounded-md hover:bg-red-50"
                        title="삭제"
                    >
                        <Trash2 size={14} />
                    </button>
                )}
            </td>
        </tr>
    );
});

const PROPOSAL_VIRTUALIZE_THRESHOLD = 200;
const PROPOSAL_ROW_HEIGHT = 64;
const PROPOSAL_VIEWPORT_FALLBACK_HEIGHT = 560;
const PROPOSAL_OVERSCAN = 10;

const MANUAL_VIRTUALIZE_THRESHOLD = 250;
const MANUAL_ROW_HEIGHT = 38;
const MANUAL_VIEWPORT_FALLBACK_HEIGHT = 640;
const MANUAL_OVERSCAN = 15;

interface ProposalImportItemRowProps {
    proposal: BudgetTransaction;
    alreadyImported: boolean;
    isChecked: boolean;
    fixedHeight: boolean;
    onToggleCandidate: (proposal: BudgetTransaction, alreadyImported: boolean) => void;
}

const ProposalImportItemRow = React.memo(function ProposalImportItemRow({
    proposal,
    alreadyImported,
    isChecked,
    fixedHeight,
    onToggleCandidate,
}: ProposalImportItemRowProps) {
    const itemTestKey = String(proposal.approvalNo || proposal.id || '');
    const rawDate = proposal.date != null ? String(proposal.date) : '';
    const rawDept = proposal.department != null ? String(proposal.department) : '';
    const rawApprovalNo = proposal.approvalNo != null ? String(proposal.approvalNo) : '';
    const rawBudgetItem = proposal.budgetItem != null ? String(proposal.budgetItem) : '';
    const rawDescription = proposal.description != null ? String(proposal.description) : '';

    return (
        <div
            data-testid={`proposal-import-item-${itemTestKey}`}
            data-proposal-id={proposal.id}
            data-already-imported={alreadyImported ? 'true' : 'false'}
            onClick={() => onToggleCandidate(proposal, alreadyImported)}
            className={`px-3.5 py-2.5 flex items-start gap-2.5 transition-colors ${
                fixedHeight ? 'h-[64px] border-b border-slate-100 overflow-hidden' : ''
            } ${
                alreadyImported
                    ? 'bg-slate-50/90 opacity-65 cursor-not-allowed'
                    : isChecked
                        ? 'bg-indigo-50/70 hover:bg-indigo-50 cursor-pointer'
                        : 'bg-white hover:bg-slate-50 cursor-pointer'
            }`}
        >
            <button
                type="button"
                role="checkbox"
                aria-label={`${rawApprovalNo || rawDescription} 선택`}
                aria-checked={isChecked}
                disabled={alreadyImported}
                onClick={(e) => {
                    e.stopPropagation();
                    onToggleCandidate(proposal, alreadyImported);
                }}
                className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                    alreadyImported
                        ? 'bg-slate-100 border-slate-200 text-slate-300 cursor-not-allowed'
                        : isChecked
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'bg-white border-slate-300 hover:border-indigo-500'
                }`}
            >
                {isChecked && <Check size={11} strokeWidth={3} />}
            </button>

            <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                    <div className={`flex items-center gap-1.5 min-w-0 ${fixedHeight ? 'flex-nowrap overflow-hidden' : 'flex-wrap'}`}>
                        <span className="text-[11px] font-mono font-bold text-slate-500 shrink-0">
                            {rawDate || '-'}
                        </span>
                        {rawDept && (
                            <span
                                data-testid={`proposal-import-dept-${itemTestKey}`}
                                className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-100 text-[10px] font-bold text-indigo-700 whitespace-nowrap shrink-0"
                            >
                                {rawDept}
                            </span>
                        )}
                        {rawApprovalNo && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-mono font-bold text-slate-800 whitespace-nowrap shrink-0">
                                {rawApprovalNo}
                            </span>
                        )}
                        {rawBudgetItem && (
                            <span className="text-[10px] font-bold text-slate-400 truncate max-w-[110px]" title={rawBudgetItem}>
                                {rawBudgetItem}
                            </span>
                        )}
                    </div>
                    <span className="text-xs font-mono tabular-nums font-black text-slate-900 shrink-0">
                        {(Number(proposal.amount) || 0).toLocaleString()}원
                    </span>
                </div>

                <div className="mt-1 flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-700 truncate" title={rawDescription}>
                        {rawDescription || '(적요 없음)'}
                    </p>
                    {alreadyImported && (
                        <span
                            data-testid={`proposal-already-imported-${itemTestKey}`}
                            className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-200/90 text-slate-600 text-[10px] font-black whitespace-nowrap shrink-0"
                        >
                            이미 가져옴
                        </span>
                    )}
                </div>
            </div>
        </div>
    );
});

interface ProposalImportPanelProps {
    allCandidatesCount: number;
    availableCandidatesCount: number;
    visibleCandidates: ReadonlyArray<ProposalImportCandidate>;
    selectableVisibleCount: number;
    allVisibleImportSelected: boolean;
    selectedProposalIds: ReadonlySet<string>;
    selectedImportCount: number;
    selectedImportTotal: number;
    importSearchTerm: string;
    onClose: () => void;
    onSearchChange: (value: string) => void;
    onToggleAllVisible: () => void;
    onToggleCandidate: (proposal: BudgetTransaction, alreadyImported: boolean) => void;
    onConfirmImport: () => void;
}

const ProposalImportPanel = React.memo(function ProposalImportPanel({
    allCandidatesCount,
    availableCandidatesCount,
    visibleCandidates,
    selectableVisibleCount,
    allVisibleImportSelected,
    selectedProposalIds,
    selectedImportCount,
    selectedImportTotal,
    importSearchTerm,
    onClose,
    onSearchChange,
    onToggleAllVisible,
    onToggleCandidate,
    onConfirmImport,
}: ProposalImportPanelProps) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const [listScrollTop, setListScrollTop] = useState(0);
    const [listViewportHeight, setListViewportHeight] = useState(PROPOSAL_VIEWPORT_FALLBACK_HEIGHT);

    useEffect(() => {
        setListScrollTop(0);
        if (listRef.current) {
            listRef.current.scrollTop = 0;
            if (listRef.current.clientHeight > 0) {
                setListViewportHeight(listRef.current.clientHeight);
            }
        }
    }, [importSearchTerm]);

    useEffect(() => {
        if (listRef.current && listRef.current.clientHeight > 0) {
            setListViewportHeight(listRef.current.clientHeight);
        }
    }, []);

    const isVirtualized = visibleCandidates.length > PROPOSAL_VIRTUALIZE_THRESHOLD;
    const startIndex = isVirtualized
        ? Math.max(0, Math.floor(listScrollTop / PROPOSAL_ROW_HEIGHT) - PROPOSAL_OVERSCAN)
        : 0;
    const endIndex = isVirtualized
        ? Math.min(
            visibleCandidates.length,
            Math.ceil((listScrollTop + listViewportHeight) / PROPOSAL_ROW_HEIGHT) + PROPOSAL_OVERSCAN
        )
        : visibleCandidates.length;
    const renderedCandidates = isVirtualized
        ? visibleCandidates.slice(startIndex, endIndex)
        : visibleCandidates;
    const topSpacerHeight = isVirtualized ? startIndex * PROPOSAL_ROW_HEIGHT : 0;
    const bottomSpacerHeight = isVirtualized ? Math.max(0, (visibleCandidates.length - endIndex) * PROPOSAL_ROW_HEIGHT) : 0;

    return (
        <aside
            data-testid="proposal-import-panel"
            aria-label="품의에서 가져오기 목록"
            className="w-full xl:w-[440px] shrink-0 bg-white rounded-xl shadow-sm border border-indigo-200/80 flex flex-col overflow-hidden max-h-[340px] xl:max-h-none"
        >
            <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <h4 className="font-black text-sm tracking-tight">품의에서 가져오기</h4>
                        <span
                            data-testid="proposal-import-scope"
                            className="px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-bold text-slate-100 whitespace-nowrap"
                        >
                            전체 품의 {allCandidatesCount.toLocaleString()}건
                        </span>
                    </div>
                    <p className="text-[11px] text-slate-300 font-medium mt-0.5">
                        전체 품의 {allCandidatesCount.toLocaleString()}건 중 가져올 수 있는 품의 {availableCandidatesCount.toLocaleString()}건
                    </p>
                </div>
                <button
                    type="button"
                    data-testid="close-proposal-import"
                    aria-label="품의 가져오기 목록 닫기"
                    onClick={onClose}
                    className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                    <X size={18} />
                </button>
            </div>

            <div className="p-3 border-b border-slate-200 bg-slate-50/80 space-y-2 shrink-0">
                <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/10">
                    <Search size={14} className="text-slate-400 shrink-0" />
                    <input
                        type="text"
                        data-testid="proposal-import-search"
                        value={importSearchTerm}
                        onChange={(e) => onSearchChange(e.target.value)}
                        placeholder="품의번호·부서·세목·적요 검색..."
                        className="w-full bg-transparent text-xs font-bold text-slate-800 outline-none placeholder:font-medium placeholder:text-slate-400"
                    />
                    {importSearchTerm && (
                        <button
                            type="button"
                            onClick={() => onSearchChange('')}
                            className="text-slate-400 hover:text-slate-600"
                        >
                            <X size={13} />
                        </button>
                    )}
                </div>

                {visibleCandidates.length > 0 && (
                    <div className="flex items-center justify-between px-1 text-xs">
                        <button
                            type="button"
                            role="checkbox"
                            aria-checked={allVisibleImportSelected}
                            disabled={selectableVisibleCount === 0}
                            data-testid="select-all-import-proposals"
                            onClick={onToggleAllVisible}
                            className="inline-flex items-center gap-2 font-bold text-slate-700 hover:text-slate-950 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            <span
                                className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                                    allVisibleImportSelected
                                        ? 'bg-indigo-600 border-indigo-600 text-white'
                                        : 'bg-white border-slate-300'
                                }`}
                            >
                                {allVisibleImportSelected && <Check size={11} strokeWidth={3} />}
                            </span>
                            <span>선택 가능 전체 선택 ({selectableVisibleCount.toLocaleString()}건)</span>
                        </button>
                        <span className="text-[11px] font-mono font-bold text-slate-500">
                            표시 {visibleCandidates.length.toLocaleString()}건
                        </span>
                    </div>
                )}
            </div>

            <div
                ref={listRef}
                data-testid="proposal-import-list"
                onScroll={(e) => {
                    const el = e.currentTarget;
                    setListScrollTop(el.scrollTop);
                    if (el.clientHeight > 0 && el.clientHeight !== listViewportHeight) {
                        setListViewportHeight(el.clientHeight);
                    }
                }}
                className={`flex-1 overflow-y-auto custom-scrollbar ${isVirtualized ? '' : 'divide-y divide-slate-100'}`}
            >
                {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} aria-hidden="true" />}
                {renderedCandidates.map(({ proposal, alreadyImported }, idx) => {
                    const candidateKey = proposalCandidateKey(proposal);
                    const isChecked = !alreadyImported && selectedProposalIds.has(candidateKey);
                    return (
                        <ProposalImportItemRow
                            key={candidateKey || `proposal_row_${startIndex + idx}`}
                            proposal={proposal}
                            alreadyImported={alreadyImported}
                            isChecked={isChecked}
                            fixedHeight={isVirtualized}
                            onToggleCandidate={onToggleCandidate}
                        />
                    );
                })}
                {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />}

                {allCandidatesCount === 0 && (
                    <div className="p-8 text-center">
                        <p className="text-xs font-bold text-slate-500">등록된 품의 내역이 없습니다.</p>
                        <p className="text-[11px] text-slate-400 mt-1">상단 품의 업로드로 엑셀 파일을 먼저 올려 주세요.</p>
                    </div>
                )}

                {allCandidatesCount > 0 && visibleCandidates.length === 0 && (
                    <div className="p-8 text-center">
                        <p className="text-xs font-bold text-slate-500">검색어와 일치하는 품의가 없습니다.</p>
                    </div>
                )}
            </div>

            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
                <div className="text-xs font-bold text-slate-600 font-mono tabular-nums">
                    {selectedImportCount > 0
                        ? `선택 ${selectedImportCount.toLocaleString()}건 · ${selectedImportTotal.toLocaleString()}원`
                        : '가져올 품의를 선택하세요'}
                </div>
                <button
                    type="button"
                    data-testid="confirm-proposal-import"
                    disabled={selectedImportCount === 0}
                    onClick={onConfirmImport}
                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-xs font-black transition-colors whitespace-nowrap shadow-sm"
                >
                    선택 {selectedImportCount.toLocaleString()}건 가져오기
                </button>
            </div>
        </aside>
    );
});

export function ManualEntryModal({
    isOpen,
    onClose,
    title,
    entries,
    onSave,
    currentUser,
    transactions = EMPTY_BUDGET_TRANSACTIONS,
    proposalTransactions,
    resolutionTransactions,
    budgetItem,
    department,
    otherYearEntries = EMPTY_MANUAL_ENTRIES,
    configuredTeams: configuredTeamsProp,
    fallbackDocType = 'proposal',
    singleEntryMode = false,
    initialImportOpen = false,
}: {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    entries: ManualEntry[];
    onSave: (entries: ManualEntry[]) => Promise<void>;
    currentUser: User;
    transactions?: BudgetTransaction[];
    proposalTransactions?: BudgetTransaction[];
    resolutionTransactions?: BudgetTransaction[];
    budgetItem?: string;
    department?: string;
    year?: number;
    otherYearEntries?: ManualEntry[];
    configuredTeams?: string[];
    fallbackDocType?: BudgetDocType;
    singleEntryMode?: boolean;
    initialImportOpen?: boolean;
}) {
    const effectiveProposalTransactions = proposalTransactions ?? transactions;
    const effectiveResolutionTransactions = resolutionTransactions ?? EMPTY_BUDGET_TRANSACTIONS;
    const [localEntries, setLocalEntries] = useState<ManualEntry[]>(() => {
        if (!isOpen) return [];
        const safeInput = Array.isArray(entries) ? entries : [];
        const populated = safeInput
            .map((e, idx) => sanitizeManualEntry(e, idx, currentUser.name))
            .filter(e => !e.isPlaceholder || (e.amount !== 0 || e.description.trim() !== ''));
        const sorted = [...populated].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const placeholders = Array.from({ length: 5 }).map((_, i) => ({
            id: `empty_init_${i}`,
            date: todayKST(),
            writer: currentUser.name,
            amount: 0,
            description: '',
            isPlaceholder: true,
        }));
        return [...placeholders, ...sorted];
    });
    const [selectionState, setSelectionState] = useState<ManualSelectionState>(() => createEmptyManualSelection());
    const [isImportOpen, setIsImportOpen] = useState<boolean>(initialImportOpen);
    const importOpenedAtRef = useRef<number>(0);
    const [importSearchTerm, setImportSearchTerm] = useState('');
    const [selectedProposalIds, setSelectedProposalIds] = useState<Set<string>>(() => new Set());
    const [sessionImportedIds, setSessionImportedIds] = useState<Set<string>>(() => new Set());
    const [isSavingLocal, setIsSavingLocal] = useState(false);
    const [isAutoSaving, setIsAutoSaving] = useState(false);
    const [lastSaved, setLastSaved] = useState<Date | null>(null);
    const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null);
    const inFlightSaveRef = useRef<Promise<void> | null>(null);
    const isCancelledRef = useRef(false);
    const baselineSerializedRef = useRef<string>('[]');
    const latestEntriesRef = useRef(localEntries);
    useEffect(() => { latestEntriesRef.current = localEntries; }, [localEntries]);

    const serializeEntriesForDirtyCheck = (list: ManualEntry[]) =>
        JSON.stringify(
            list
                .filter(e => !e.isPlaceholder || (Number(e.amount) || 0) !== 0 || (e.description || '').trim() !== '')
                .map(e => ({
                    id: e.id,
                    date: e.date || '',
                    writer: e.writer || '',
                    amount: Number(e.amount) || 0,
                    description: (e.description || '').trim(),
                    approvalNo: e.approvalNo ?? '',
                    sourceApprovalNo: e.sourceApprovalNo ?? '',
                    sourceProposalId: e.sourceProposalId ?? '',
                }))
        );

    const [searchTerm, setSearchTerm] = useState('');
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const manualScrollRef = useRef<HTMLDivElement | null>(null);
    const [manualScrollTop, setManualScrollTop] = useState(0);
    const [manualViewportHeight, setManualViewportHeight] = useState(MANUAL_VIEWPORT_FALLBACK_HEIGHT);
    const focusedCellRef = useRef<{ id: string; field: keyof ManualEntry } | null>(null);

    useEffect(() => {
        setManualScrollTop(0);
        if (manualScrollRef.current) {
            manualScrollRef.current.scrollTop = 0;
        }
    }, [searchTerm, startDate, endDate]);

    const padEntries = useCallback((rawEntries: ManualEntry[]) => {
        const safeInput = Array.isArray(rawEntries) ? rawEntries : [];
        const populated = safeInput
            .map((e, idx) => sanitizeManualEntry(e, idx, currentUser.name))
            .filter(e => !e.isPlaceholder || (e.amount !== 0 || e.description.trim() !== ''));
        const sorted = [...populated].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const placeholders = Array.from({ length: 5 }).map((_, i) => ({
            id: `empty_${Date.now()}_${i}`,
            date: todayKST(),
            writer: currentUser.name,
            amount: 0,
            description: '',
            isPlaceholder: true
        }));
        return [...placeholders, ...sorted];
    }, [currentUser.name]);

    const handleChange = useCallback((id: string, field: keyof ManualEntry, value: string | number) => {
        setLocalEntries(prev => {
            const next = prev.map(e => e.id === id ? { ...e, [field]: value, isPlaceholder: false } : e);
            const emptyCount = next.filter(e => e.isPlaceholder && (Number(e.amount) || 0) === 0 && (e.description || '').trim() === '').length;
            if (emptyCount < 5) {
                const needed = 5 - emptyCount;
                const newOnes = Array.from({ length: needed }).map((_, i) => ({
                    id: `empty_${Date.now()}_${i}`,
                    date: todayKST(),
                    writer: currentUser.name,
                    amount: 0,
                    description: '',
                    isPlaceholder: true
                }));
                const padded = [...newOnes, ...next];
                latestEntriesRef.current = padded;
                return padded;
            }
            if (emptyCount > 5) {
                const result = [];
                let blanksRemoved = 0;
                const blanksToRemove = emptyCount - 5;
                for (let i = 0; i < next.length; i++) {
                    const item = next[i];
                    if (item.isPlaceholder && (Number(item.amount) || 0) === 0 && (item.description || '').trim() === '' && blanksRemoved < blanksToRemove) {
                        blanksRemoved++;
                        continue;
                    }
                    result.push(item);
                }
                latestEntriesRef.current = result;
                return result;
            }
            latestEntriesRef.current = next;
            return next;
        });
    }, [currentUser.name]);

    const handleCellFocus = useCallback((id: string, field: keyof ManualEntry) => {
        focusedCellRef.current = { id, field };
    }, []);

    const handlePaste = (e: React.ClipboardEvent) => {
        const text = e.clipboardData.getData('text');
        if (!text) return;

        const lines = text.split(/\r?\n/).filter(line => line.trim());
        if (lines.length === 0) return;

        const focusedCell = focusedCellRef.current;
        if (focusedCell) {
            const isSingleCell = lines.length === 1 && !lines[0].includes('\t');
            if (isSingleCell) {
                if (focusedCell.field === 'amount') {
                    e.preventDefault();
                    handleChange(focusedCell.id, 'amount', parseAmount(lines[0]));
                } else if (focusedCell.field === 'date') {
                    e.preventDefault();
                    handleChange(focusedCell.id, 'date', lines[0].trim());
                }
                return;
            }

            e.preventDefault();
            const pastedAt = Date.now();
            const updatedEntries = pasteIntoGrid(
                localEntries,
                focusedCell.id,
                focusedCell.field as GridField,
                lines,
                (lineIndex) => ({
                    id: `pasted_${pastedAt}_${lineIndex}`,
                    date: todayKST(),
                    writer: currentUser.name,
                    amount: 0,
                    description: ''
                })
            );
            const padded = padEntries(updatedEntries);
            latestEntriesRef.current = padded;
            setLocalEntries(padded);
            return;
        }

        const newEntries: ManualEntry[] = lines.map(line => {
            const parts = line.split('\t');
            return {
                id: (Date.now() + Math.random()).toString(),
                date: parts[0]?.trim() || todayKST(),
                writer: parts[1]?.trim() || currentUser.name,
                amount: parseAmount(parts[2]),
                description: parts[3]?.trim() || '',
                isPlaceholder: false
            };
        });

        if (newEntries.length > 0) {
            e.preventDefault();
            const existingData = localEntries.filter(ent => !ent.isPlaceholder || ((Number(ent.amount) || 0) !== 0 || (ent.description || '') !== ''));
            const merged = [...newEntries, ...existingData];
            const padded = padEntries(merged);
            latestEntriesRef.current = padded;
            setLocalEntries(padded);
        }
    };

    const initialLoadDone = useRef(false);

    useEffect(() => {
        if (isOpen && !initialLoadDone.current) {
            const padded = padEntries(entries);
            latestEntriesRef.current = padded;
            setLocalEntries(padded);
            setSelectionState(createEmptyManualSelection());
            setIsImportOpen(initialImportOpen);
            setImportSearchTerm('');
            setSelectedProposalIds(new Set());
            setSessionImportedIds(new Set());
            baselineSerializedRef.current = serializeEntriesForDirtyCheck(padded);
            isCancelledRef.current = false;
            setSearchTerm('');
            setStartDate('');
            setEndDate('');
            initialLoadDone.current = true;
        }
        if (!isOpen) {
            initialLoadDone.current = false;
            setLastSaved(null);
            setSelectionState(createEmptyManualSelection());
            setIsImportOpen(false);
            setImportSearchTerm('');
            setSelectedProposalIds(new Set());
            setSessionImportedIds(new Set());
        }
    }, [isOpen, entries, initialImportOpen, padEntries]);

    const handleAdd = () => {
        const newEntry: ManualEntry = {
            id: Date.now().toString(),
            date: todayKST(),
            writer: currentUser.name,
            amount: 0,
            description: '',
            isPlaceholder: false
        };
        setLocalEntries(prev => {
            const padded = padEntries([newEntry, ...prev]);
            latestEntriesRef.current = padded;
            return padded;
        });
    };

    const handleDelete = useCallback((id: string) => {
        if (!window.confirm('정말 삭제하시겠습니까?')) return;
        setLocalEntries(prev => {
            const next = prev.filter(e => e.id !== id);
            latestEntriesRef.current = next;
            return next;
        });
        setSelectionState(prev => removeIdFromManualSelection(prev, id));
        setSessionImportedIds(prev => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
    }, []);

    const performSave = async (silent = false) => {
        if (autoSaveTimerRef.current) {
            clearTimeout(autoSaveTimerRef.current);
            autoSaveTimerRef.current = null;
        }
        if (inFlightSaveRef.current) {
            if (silent) return;
            setIsSavingLocal(true);
            try {
                await inFlightSaveRef.current;
            } catch {}
            if (serializeEntriesForDirtyCheck(latestEntriesRef.current) === baselineSerializedRef.current) {
                setIsSavingLocal(false);
                setSessionImportedIds(new Set());
                onClose();
                return;
            }
        }
        if (!silent) setIsSavingLocal(true);
        else setIsAutoSaving(true);

        const saveTask = (async () => {
            const snapshot = latestEntriesRef.current;
            await onSave(snapshot);
            baselineSerializedRef.current = serializeEntriesForDirtyCheck(snapshot);
            setLastSaved(new Date());
        })();
        inFlightSaveRef.current = saveTask;

        try {
            await saveTask;
            if (!silent) {
                setSessionImportedIds(new Set());
                onClose();
            }
        } catch (error) {
            console.error('Save failed:', error);
            if (!silent) alert('저장에 실패했습니다. 다시 시도해 주세요.');
        } finally {
            if (inFlightSaveRef.current === saveTask) {
                inFlightSaveRef.current = null;
            }
            setIsSavingLocal(false);
            setIsAutoSaving(false);
        }
    };

    const handleSave = () => {
        if (singleEntryMode && !firstFilledEntry(localEntries)) {
            alert('금액 또는 적요를 입력해 주세요.');
            return;
        }
        return performSave(false);
    };

    const handleCancel = () => {
        isCancelledRef.current = true;
        if (autoSaveTimerRef.current) {
            clearTimeout(autoSaveTimerRef.current);
            autoSaveTimerRef.current = null;
        }
        onClose();
    };

    const handleCloseWithSave = async () => {
        if (autoSaveTimerRef.current && !isCancelledRef.current) {
            await performSave(true);
        }
        onClose();
    };

    useEffect(() => {
        if (singleEntryMode) return;
        if (!isOpen || localEntries.length === 0) return;

        const isDirty = serializeEntriesForDirtyCheck(localEntries) !== baselineSerializedRef.current;
        if (!isDirty) {
            if (autoSaveTimerRef.current) {
                clearTimeout(autoSaveTimerRef.current);
                autoSaveTimerRef.current = null;
            }
            return;
        }

        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);

        autoSaveTimerRef.current = setTimeout(() => {
            performSave(true);
        }, 2000);

        return () => {
            if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
        };
    }, [localEntries, isOpen]);

    useEffect(() => {
        return () => {
            if (autoSaveTimerRef.current && !isCancelledRef.current) {
                clearTimeout(autoSaveTimerRef.current);
                autoSaveTimerRef.current = null;
                onSave(latestEntriesRef.current);
            }
        };
    }, []);

    const filteredEntries = useMemo(() => {
        return localEntries
            .filter(entry => {
                const descText = entry.description || '';
                const dateText = entry.date || '';
                const numAmt = Number(entry.amount) || 0;
                if (entry.isPlaceholder && !searchTerm && !startDate && !endDate) return true;
                if (entry.isPlaceholder && (searchTerm || startDate || endDate)) {
                    const hasData = (numAmt !== 0 || descText !== '');
                    if (!hasData) return false;
                }

                if (startDate && dateText < startDate) return false;
                if (endDate && dateText > endDate) return false;

                if (searchTerm) {
                    const term = searchTerm.toLowerCase();
                    const writer = (entry.writer || '').toLowerCase();
                    const desc = descText.toLowerCase();
                    const sourceNo = (entry.sourceApprovalNo || '').toLowerCase();
                    return writer.includes(term) || desc.includes(term) || sourceNo.includes(term);
                }
                return true;
            })
            .sort((a, b) => {
                const aIsBlank = Boolean(a.isPlaceholder && !(a.description || '') && (Number(a.amount) || 0) === 0);
                const bIsBlank = Boolean(b.isPlaceholder && !(b.description || '') && (Number(b.amount) || 0) === 0);

                if (aIsBlank && !bIsBlank) return -1;
                if (!aIsBlank && bIsBlank) return 1;

                return (b.date || '').localeCompare(a.date || '');
            });
    }, [localEntries, startDate, endDate, searchTerm]);

    const configuredTeams = configuredTeamsProp ?? getTeams();

    const allExistingImportRefs = useMemo(
        () => [...localEntries, ...(Array.isArray(otherYearEntries) ? otherYearEntries.filter(Boolean) : [])],
        [localEntries, otherYearEntries]
    );

    const sortedProposalPool = useMemo(
        () => extractSortedProposals(effectiveProposalTransactions, fallbackDocType),
        [effectiveProposalTransactions, fallbackDocType]
    );

    const allProposalCandidates = useMemo(
        () => buildProposalCandidatesFromSorted(sortedProposalPool, allExistingImportRefs),
        [sortedProposalPool, allExistingImportRefs]
    );

    const visibleProposalCandidates = useMemo(
        () => filterProposalImportCandidates(allProposalCandidates, importSearchTerm, configuredTeams),
        [allProposalCandidates, importSearchTerm, configuredTeams]
    );

    const availableProposalCandidates = useMemo(
        () => allProposalCandidates.filter(c => !c.alreadyImported),
        [allProposalCandidates]
    );

    const selectableVisibleCandidates = useMemo(
        () => visibleProposalCandidates.filter(c => !c.alreadyImported),
        [visibleProposalCandidates]
    );

    const selectedImportProposals = useMemo(
        () => availableProposalCandidates
            .filter(c => selectedProposalIds.has(proposalCandidateKey(c.proposal)))
            .map(c => c.proposal),
        [availableProposalCandidates, selectedProposalIds]
    );

    const selectedImportTotal = useMemo(
        () => selectedImportProposals.reduce((sum, p) => sum + (Number(p.amount) || 0), 0),
        [selectedImportProposals]
    );

    const allVisibleImportSelected =
        selectableVisibleCandidates.length > 0 &&
        selectableVisibleCandidates.every(c => selectedProposalIds.has(proposalCandidateKey(c.proposal)));

    const handleToggleProposalCandidate = useCallback((proposal: BudgetTransaction, alreadyImported: boolean) => {
        if (alreadyImported) return;
        const key = proposalCandidateKey(proposal);
        setSelectedProposalIds(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);

    const handleToggleAllVisibleProposals = useCallback(() => {
        if (selectableVisibleCandidates.length === 0) return;
        setSelectedProposalIds(prev => {
            const next = new Set(prev);
            if (allVisibleImportSelected) {
                for (const c of selectableVisibleCandidates) {
                    next.delete(proposalCandidateKey(c.proposal));
                }
            } else {
                for (const c of selectableVisibleCandidates) {
                    next.add(proposalCandidateKey(c.proposal));
                }
            }
            return next;
        });
    }, [selectableVisibleCandidates, allVisibleImportSelected]);

    const handleConfirmProposalImport = useCallback(() => {
        if (selectedImportProposals.length === 0) return;
        const result = importProposalsIntoManualEntries({
            currentEntries: localEntries,
            selectedProposals: selectedImportProposals,
            writerName: currentUser.name,
            otherEntries: otherYearEntries,
            candidatePool: sortedProposalPool,
        });
        if (result.addedEntries.length > 0) {
            const padded = padEntries(result.entries as ManualEntry[]);
            latestEntriesRef.current = padded;
            setLocalEntries(padded);
            setSessionImportedIds(prev => {
                const next = new Set(prev);
                for (const added of result.addedEntries) {
                    next.add(added.id);
                }
                return next;
            });
        }
        setSelectedProposalIds(new Set());
    }, [selectedImportProposals, localEntries, currentUser.name, otherYearEntries, sortedProposalPool, padEntries]);

    const undoableImportedIds = useMemo(() => {
        if (sessionImportedIds.size === 0) return new Set<string>();
        const activeIds = new Set<string>();
        for (const entry of localEntries) {
            if (sessionImportedIds.has(entry.id)) {
                activeIds.add(entry.id);
            }
        }
        return activeIds;
    }, [localEntries, sessionImportedIds]);

    const handleUndoProposalImport = useCallback(() => {
        if (undoableImportedIds.size === 0) return;
        const undone = undoImportedManualEntries(localEntries, undoableImportedIds);
        if (undone.removedIds.length === 0) return;
        const padded = padEntries(undone.entries);
        latestEntriesRef.current = padded;
        setLocalEntries(padded);
        setSelectionState(prev => removeIdsFromManualSelection(prev, undoableImportedIds));
        setSessionImportedIds(new Set());
    }, [localEntries, undoableImportedIds, padEntries]);

    const handleToggleImportPanel = useCallback(() => {
        setIsImportOpen(prev => {
            if (!prev) {
                importOpenedAtRef.current = Date.now();
                return true;
            }
            if (Date.now() - importOpenedAtRef.current < 400) {
                return true;
            }
            return false;
        });
    }, []);

    const handleCloseImportPanel = useCallback(() => {
        importOpenedAtRef.current = 0;
        setIsImportOpen(false);
    }, []);

    const resolutionMatchIndex = useMemo(
        () => createProposalMatchIndex(
            effectiveResolutionTransactions,
            budgetItem,
            department,
            configuredTeams
        ),
        [effectiveResolutionTransactions, budgetItem, department, configuredTeams]
    );

    const resolutionMatchByEntryId = useMemo(() => {
        const results = matchManualEntriesWithIndex(
            localEntries,
            resolutionMatchIndex,
            '결의 없음'
        );
        return new Map(localEntries.map((entry, i) => [entry.id, results[i]]));
    }, [localEntries, resolutionMatchIndex]);

    const totalAmount = useMemo(
        () => filteredEntries.reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
        [filteredEntries]
    );
    const visibleSelectableIndex = useMemo(
        () => indexVisibleSelectableEntries(filteredEntries),
        [filteredEntries]
    );
    const selectionSummary = useMemo(
        () => computeIndexedSelectionSummary(selectionState.selectedIds, visibleSelectableIndex),
        [selectionState.selectedIds, visibleSelectableIndex]
    );

    const filteredEntriesRef = useRef(filteredEntries);
    filteredEntriesRef.current = filteredEntries;
    const selectionStateRef = useRef(selectionState);
    selectionStateRef.current = selectionState;

    const dragSessionRef = useRef<{
        session: ManualDragSelectionSession;
        startY: number;
        isDragging: boolean;
    } | null>(null);
    const suppressClickAfterDragRef = useRef(false);

    const advanceDragToEntry = useCallback((targetId: string) => {
        const active = dragSessionRef.current;
        if (!active) return;
        const { state: nextState, session: nextSession, changed } = applyManualDragSelection(
            selectionStateRef.current,
            active.session,
            filteredEntriesRef.current,
            targetId
        );
        active.isDragging = true;
        active.session = nextSession;
        suppressClickAfterDragRef.current = true;
        if (changed) {
            selectionStateRef.current = nextState;
            setSelectionState(nextState);
        }
    }, []);

    useEffect(() => {
        if (!isOpen) {
            dragSessionRef.current = null;
            suppressClickAfterDragRef.current = false;
            return;
        }
        const handleWindowMouseMove = (ev: MouseEvent) => {
            const active = dragSessionRef.current;
            if (!active) return;
            if ((ev.buttons & 1) === 0) {
                const wasDragging = active.isDragging;
                dragSessionRef.current = null;
                if (wasDragging) {
                    setTimeout(() => { suppressClickAfterDragRef.current = false; }, 0);
                }
                return;
            }
            if (!active.isDragging && Math.abs(ev.clientY - active.startY) >= 4) {
                advanceDragToEntry(active.session.currentId);
            }
            if (typeof document.elementFromPoint === 'function') {
                const hovered = document.elementFromPoint(ev.clientX, ev.clientY);
                const rowEl = hovered?.closest?.('tr[data-manual-entry-id]') as HTMLElement | null;
                const rowId = rowEl?.getAttribute('data-manual-entry-id');
                if (rowId && (active.isDragging || rowId !== active.session.startId)) {
                    advanceDragToEntry(rowId);
                }
            }
        };
        const finishDrag = () => {
            const active = dragSessionRef.current;
            if (!active) return;
            const wasDragging = active.isDragging;
            dragSessionRef.current = null;
            if (wasDragging) {
                setTimeout(() => { suppressClickAfterDragRef.current = false; }, 0);
            }
        };
        window.addEventListener('mousemove', handleWindowMouseMove);
        window.addEventListener('mouseup', finishDrag);
        window.addEventListener('blur', finishDrag);
        return () => {
            window.removeEventListener('mousemove', handleWindowMouseMove);
            window.removeEventListener('mouseup', finishDrag);
            window.removeEventListener('blur', finishDrag);
        };
    }, [isOpen, advanceDragToEntry]);

    const startDragFromEntry = useCallback((entryId: string, clientY: number) => {
        const session = beginManualDragSelection(
            selectionStateRef.current,
            filteredEntriesRef.current,
            entryId
        );
        if (!session) return;
        suppressClickAfterDragRef.current = false;
        dragSessionRef.current = {
            session,
            startY: clientY,
            isDragging: false,
        };
    }, []);

    const handleRowMouseDown = useCallback((e: React.MouseEvent<HTMLTableRowElement>, entry: ManualEntry) => {
        if (!isSelectableManualEntry(entry)) return;
        const target = e.target as HTMLElement;
        const interactiveInput = target.closest('input, textarea, select') as HTMLElement | null;
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            if (interactiveInput && e.shiftKey && !e.ctrlKey && !e.metaKey && document.activeElement === interactiveInput) {
                return;
            }
            e.preventDefault();
            return;
        }
        if (e.button !== 0) return;
        if (interactiveInput) return;
        if (target.closest('button, a, [data-row-checkbox]')) return;
        e.preventDefault();
        startDragFromEntry(entry.id, e.clientY);
    }, [startDragFromEntry]);

    const handleCheckboxMouseDown = useCallback((e: React.MouseEvent<HTMLElement>, entry: ManualEntry) => {
        e.stopPropagation();
        if (!isSelectableManualEntry(entry)) return;
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
            e.preventDefault();
            return;
        }
        if (e.button !== 0) return;
        e.preventDefault();
        startDragFromEntry(entry.id, e.clientY);
    }, [startDragFromEntry]);

    const handleRowMouseEnter = useCallback((entry: ManualEntry) => {
        const active = dragSessionRef.current;
        if (!active) return;
        if (!active.isDragging && entry.id === active.session.startId) return;
        advanceDragToEntry(entry.id);
    }, [advanceDragToEntry]);

    const handleRowClick = useCallback((e: React.MouseEvent<HTMLTableRowElement>, entry: ManualEntry) => {
        if (suppressClickAfterDragRef.current) {
            suppressClickAfterDragRef.current = false;
            return;
        }
        if (!isSelectableManualEntry(entry)) return;
        const target = e.target as HTMLElement;
        if (target.closest('button, a, [data-row-checkbox]')) return;

        const isModifierClick = e.shiftKey || e.ctrlKey || e.metaKey;
        const interactiveInput = target.closest('input, textarea, select') as HTMLElement | null;
        if (interactiveInput) {
            if (!isModifierClick) return;
            if (e.shiftKey && !e.ctrlKey && !e.metaKey && document.activeElement === interactiveInput) return;
        }

        if (e.shiftKey) {
            window.getSelection()?.removeAllRanges();
            setSelectionState(prev => {
                const next = applyManualRowSelection(prev, filteredEntriesRef.current, entry.id, 'range');
                selectionStateRef.current = next;
                return next;
            });
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            setSelectionState(prev => {
                const next = applyManualRowSelection(prev, filteredEntriesRef.current, entry.id, 'toggle');
                selectionStateRef.current = next;
                return next;
            });
            return;
        }
        setSelectionState(prev => {
            const next = applyManualRowSelection(prev, filteredEntriesRef.current, entry.id, 'row');
            selectionStateRef.current = next;
            return next;
        });
    }, []);

    const handleCheckboxCellClick = useCallback((e: React.MouseEvent<HTMLElement>, entry: ManualEntry) => {
        e.stopPropagation();
        if (suppressClickAfterDragRef.current) {
            suppressClickAfterDragRef.current = false;
            return;
        }
        if (!isSelectableManualEntry(entry)) return;
        if (e.shiftKey) {
            window.getSelection()?.removeAllRanges();
            setSelectionState(prev => {
                const next = applyManualRowSelection(prev, filteredEntriesRef.current, entry.id, 'range');
                selectionStateRef.current = next;
                return next;
            });
            return;
        }
        setSelectionState(prev => {
            const next = applyManualRowSelection(prev, filteredEntriesRef.current, entry.id, 'checkbox');
            selectionStateRef.current = next;
            return next;
        });
    }, []);

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 font-sans p-3">
            <div className="bg-white rounded-2xl shadow-2xl budget-manual-modal-container flex flex-col overflow-hidden animate-scale-in w-full max-w-[1640px] h-[calc(100vh-28px)] max-h-[calc(100vh-28px)]">
                <div className="px-6 py-4 bg-black text-white flex justify-between items-center shrink-0">
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                        <h3 className="font-black text-2xl tracking-tight">{title}</h3>
                        <span className="text-gray-400 text-sm font-medium">지출 내역 수기 관리</span>
                        <span
                            data-testid="modal-doc-counts"
                            className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-white/10 text-gray-200"
                        >
                            품의 {effectiveProposalTransactions.length.toLocaleString()}건 · 결의 {effectiveResolutionTransactions.length.toLocaleString()}건
                        </span>
                    </div>
                    <button onClick={handleCloseWithSave} className="text-gray-400 hover:text-white transition-colors"><X size={24} /></button>
                </div>

                <div className="flex-1 flex flex-col overflow-hidden bg-slate-50">
                    <div className="px-5 pt-4 pb-2 shrink-0">
                        <div className="flex flex-wrap justify-between items-center gap-4 bg-white px-5 py-3.5 rounded-2xl shadow-sm border border-gray-100 mb-3">
                            <div className="flex flex-wrap items-center gap-5">
                                <div>
                                    <span className="text-xs font-bold text-gray-400 block mb-0.5">총 지출액 (현재 목록)</span>
                                    <div className="flex items-baseline gap-1.5">
                                        <span className="font-black text-3xl md:text-4xl font-mono tabular-nums text-gray-900 tracking-tighter transition-all duration-300">
                                            {totalAmount.toLocaleString()}
                                        </span>
                                        <span className="text-sm font-bold text-gray-500">KRW</span>
                                    </div>
                                </div>

                                {selectionSummary.count > 0 && (
                                    <div
                                        data-testid="manual-selection-summary"
                                        className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-950"
                                    >
                                        <span className="text-sm md:text-base font-black font-mono tabular-nums tracking-tight">
                                            선택 {selectionSummary.count.toLocaleString()}건 합계 {selectionSummary.totalAmount.toLocaleString()}원
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const empty = createEmptyManualSelection();
                                                selectionStateRef.current = empty;
                                                setSelectionState(empty);
                                            }}
                                            className="text-xs font-bold text-blue-700 hover:text-blue-950 px-2 py-0.5 rounded-md bg-white/80 hover:bg-white border border-blue-200 transition-colors"
                                        >
                                            선택 해제
                                        </button>
                                    </div>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                                {!singleEntryMode && undoableImportedIds.size > 0 && (
                                    <button
                                        type="button"
                                        data-testid="undo-proposal-import"
                                        onClick={handleUndoProposalImport}
                                        className="h-11 px-4 rounded-lg font-bold text-sm md:text-base transition-all duration-200 flex items-center justify-center gap-2 border bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100 hover:border-amber-400 shadow-sm"
                                    >
                                        <RotateCcw size={16} />
                                        <span>가져온 내역 취소</span>
                                        <span className="px-1.5 py-0.5 rounded-md text-xs font-mono tabular-nums bg-amber-200/80 text-amber-950">
                                            {undoableImportedIds.size.toLocaleString()}
                                        </span>
                                    </button>
                                )}
                                {!singleEntryMode && (
                                    <button
                                        type="button"
                                        data-testid="open-proposal-import"
                                        onClick={handleToggleImportPanel}
                                        className={`h-11 px-4 rounded-lg font-bold text-sm md:text-base transition-all duration-200 flex items-center justify-center gap-2 border ${
                                            isImportOpen
                                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-md hover:bg-indigo-700'
                                                : 'bg-white text-slate-800 border-slate-300 hover:border-slate-900 hover:bg-slate-50 shadow-sm'
                                        }`}
                                    >
                                        <Download size={17} />
                                        <span>품의에서 가져오기</span>
                                        <span
                                            className={`px-1.5 py-0.5 rounded-md text-xs font-mono tabular-nums ${
                                                isImportOpen
                                                    ? 'bg-white/20 text-white'
                                                    : 'bg-indigo-50 text-indigo-700'
                                            }`}
                                        >
                                            {availableProposalCandidates.length.toLocaleString()}
                                        </span>
                                    </button>
                                )}
                                <HButton onClick={handleAdd} variant="primary" className="h-11 px-5 text-sm md:text-base shadow-md hover:shadow-lg transform active:scale-95 transition-all">
                                    <Plus size={18} /> 항목 추가
                                </HButton>
                            </div>
                        </div>

                        <div className="flex flex-wrap gap-3 items-center bg-white p-2.5 rounded-xl border border-gray-200 shadow-sm">
                            <div className="flex items-center gap-2 bg-gray-50 px-3 py-1.5 rounded-lg border border-gray-200">
                                <span className="text-xs font-bold text-gray-500 whitespace-nowrap">기간</span>
                                <input
                                    type="date"
                                    value={startDate}
                                    onChange={e => setStartDate(e.target.value)}
                                    className="bg-transparent text-sm font-bold text-gray-700 outline-none w-32"
                                />
                                <span className="text-gray-400">~</span>
                                <input
                                    type="date"
                                    value={endDate}
                                    onChange={e => setEndDate(e.target.value)}
                                    className="bg-transparent text-sm font-bold text-gray-700 outline-none w-32"
                                />
                            </div>

                            <div className="flex-1 min-w-[220px] flex items-center gap-2 bg-gray-50 px-3 py-1.5 rounded-lg border border-gray-200 focus-within:ring-2 focus-within:ring-black/5 focus-within:border-black transition-all">
                                <Search size={16} className="text-gray-400" />
                                <input
                                    type="text"
                                    value={searchTerm}
                                    onChange={e => setSearchTerm(e.target.value)}
                                    placeholder="작성자·적요·품의번호 검색..."
                                    className="bg-transparent w-full text-sm font-bold text-gray-700 outline-none placeholder:font-medium placeholder:text-gray-400"
                                />
                                {searchTerm && (
                                    <button onClick={() => setSearchTerm('')} className="text-gray-400 hover:text-gray-600">
                                        <X size={14} />
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="px-5 pb-4 flex-1 flex flex-col xl:flex-row gap-4 overflow-hidden min-h-0">
                        <div className="flex-1 min-w-0 flex flex-col overflow-hidden min-h-0">
                            <div
                                ref={manualScrollRef}
                                onScroll={(e) => {
                                    const el = e.currentTarget;
                                    setManualScrollTop(el.scrollTop);
                                    if (el.clientHeight > 0 && el.clientHeight !== manualViewportHeight) {
                                        setManualViewportHeight(el.clientHeight);
                                    }
                                }}
                                className="bg-white rounded-xl shadow-sm border border-gray-200 manual-budget-table-scroll custom-scrollbar"
                            >
                                <table className="w-full text-[11px] md:text-xs text-left border-collapse relative" onPaste={handlePaste}>
                                    <thead className="bg-gray-100 text-gray-600 font-black border-b border-gray-200 sticky top-0 z-10 transition-colors">
                                        <tr>
                                            <th className="p-2 border-r border-gray-200 col-select text-center">
                                                <button
                                                    type="button"
                                                    role="checkbox"
                                                    aria-label="현재 목록 전체 선택"
                                                    aria-checked={selectionSummary.allVisibleSelected}
                                                    disabled={selectionSummary.selectableVisibleCount === 0}
                                                    data-testid="select-all-manual-entries"
                                                    onClick={() => setSelectionState(prev => {
                                                        const next = toggleSelectAllVisibleManualEntries(prev, filteredEntriesRef.current);
                                                        selectionStateRef.current = next;
                                                        return next;
                                                    })}
                                                    className={`w-4 h-4 mx-auto rounded border flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                                                        selectionSummary.allVisibleSelected
                                                            ? 'bg-blue-600 border-blue-600 text-white'
                                                            : 'bg-white border-gray-300 hover:border-blue-500'
                                                    }`}
                                                >
                                                    {selectionSummary.allVisibleSelected && <Check size={11} strokeWidth={3} />}
                                                </button>
                                            </th>
                                            <th className="p-2 border-r border-gray-200 col-date">날짜</th>
                                            <th className="p-2 border-r border-gray-200 col-writer text-center">작성자</th>
                                            <th className="p-2 border-r border-gray-200 col-amount text-right">금액</th>
                                            <th className="p-2 border-r border-gray-200 col-desc">적요</th>
                                            <th data-testid="th-resolution-crosscheck" className="p-2 border-r border-gray-200 col-crosscheck">지출결의 대조</th>
                                            <th className="p-2 col-action text-center">
                                                <Trash2 size={12} className="mx-auto opacity-20" />
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {(() => {
                                            const isManualVirtualized = filteredEntries.length > MANUAL_VIRTUALIZE_THRESHOLD;
                                            const mStart = isManualVirtualized
                                                ? Math.max(0, Math.floor(manualScrollTop / MANUAL_ROW_HEIGHT) - MANUAL_OVERSCAN)
                                                : 0;
                                            const mEnd = isManualVirtualized
                                                ? Math.min(
                                                    filteredEntries.length,
                                                    Math.ceil((manualScrollTop + manualViewportHeight) / MANUAL_ROW_HEIGHT) + MANUAL_OVERSCAN
                                                )
                                                : filteredEntries.length;
                                            const visibleSlice = isManualVirtualized
                                                ? filteredEntries.slice(mStart, mEnd)
                                                : filteredEntries;
                                            const mTopHeight = isManualVirtualized ? mStart * MANUAL_ROW_HEIGHT : 0;
                                            const mBottomHeight = isManualVirtualized
                                                ? Math.max(0, (filteredEntries.length - mEnd) * MANUAL_ROW_HEIGHT)
                                                : 0;

                                            return (
                                                <>
                                                    {mTopHeight > 0 && (
                                                        <tr aria-hidden="true">
                                                            <td colSpan={7} style={{ height: mTopHeight, padding: 0, border: 'none' }} />
                                                        </tr>
                                                    )}
                                                    {visibleSlice.map(entry => {
                                                        const resolutionMatch = resolutionMatchByEntryId.get(entry.id) || EMPTY_MATCH_RESULT;
                                                        const selectable = visibleSelectableIndex.amountById.has(entry.id);
                                                        const isSelected = selectable && selectionState.selectedIds.has(entry.id);

                                                        return (
                                                            <ManualEntryTableRow
                                                                key={entry.id}
                                                                entry={entry}
                                                                resolutionMatch={resolutionMatch}
                                                                selectable={selectable}
                                                                isSelected={isSelected}
                                                                onFieldChange={handleChange}
                                                                onCellFocus={handleCellFocus}
                                                                onDelete={handleDelete}
                                                                onRowMouseDown={handleRowMouseDown}
                                                                onRowMouseEnter={handleRowMouseEnter}
                                                                onRowClick={handleRowClick}
                                                                onCheckboxMouseDown={handleCheckboxMouseDown}
                                                                onCheckboxClick={handleCheckboxCellClick}
                                                            />
                                                        );
                                                    })}
                                                    {mBottomHeight > 0 && (
                                                        <tr aria-hidden="true">
                                                            <td colSpan={7} style={{ height: mBottomHeight, padding: 0, border: 'none' }} />
                                                        </tr>
                                                    )}
                                                </>
                                            );
                                        })()}
                                        {filteredEntries.length === 0 && (
                                            <tr>
                                                <td colSpan={7} className="p-12 text-center text-gray-300 bg-white">
                                                    <div className="flex flex-col items-center justify-center gap-3">
                                                        <Search size={32} className="opacity-10" />
                                                        <p className="font-bold text-gray-400 text-sm">일치하는 내역이 없습니다.</p>
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        {!singleEntryMode && isImportOpen && (
                            <ProposalImportPanel
                                allCandidatesCount={allProposalCandidates.length}
                                availableCandidatesCount={availableProposalCandidates.length}
                                visibleCandidates={visibleProposalCandidates}
                                selectableVisibleCount={selectableVisibleCandidates.length}
                                allVisibleImportSelected={allVisibleImportSelected}
                                selectedProposalIds={selectedProposalIds}
                                selectedImportCount={selectedImportProposals.length}
                                selectedImportTotal={selectedImportTotal}
                                importSearchTerm={importSearchTerm}
                                onClose={handleCloseImportPanel}
                                onSearchChange={setImportSearchTerm}
                                onToggleAllVisible={handleToggleAllVisibleProposals}
                                onToggleCandidate={handleToggleProposalCandidate}
                                onConfirmImport={handleConfirmProposalImport}
                            />
                        )}
                    </div>
                </div>

                <div className="px-6 py-3.5 border-t border-gray-100 bg-white flex items-center justify-between z-20 shrink-0 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]">
                    <div className="flex items-center gap-2 text-[11px] font-bold">
                        {isAutoSaving ? (
                            <div className="flex items-center gap-1.5 text-blue-500 animate-pulse">
                                <div className="w-1.5 h-1.5 bg-blue-500 rounded-full" />
                                <span>자동 저장 중...</span>
                            </div>
                        ) : lastSaved ? (
                            <div className="text-gray-400 flex items-center gap-1.5">
                                <Check size={12} className="text-green-500" />
                                <span>마지막 저장: {lastSaved.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                            </div>
                        ) : null}
                    </div>

                    <div className="flex gap-3">
                        <HButton onClick={handleCancel} variant="ghost" className="font-bold text-gray-500" disabled={isSavingLocal}>취소</HButton>
                        <HButton onClick={handleSave} variant="primary" className="bg-black hover:bg-gray-800 shadow-lg px-8" disabled={isSavingLocal || isAutoSaving}>
                            {isSavingLocal ? (
                                <>
                                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                    저장 중...
                                </>
                            ) : "변경사항 저장"}
                        </HButton>
                    </div>
                </div>
            </div>
        </div>
    );
}

export function BudgetPage({ currentUser, showToast }: BudgetPageProps) {
    const [transactions, setTransactions] = useState<BudgetTransaction[]>([]);
    const [loadedYears, setLoadedYears] = useState<Set<number>>(() => new Set());
    const [serverTransactionCounts, setServerTransactionCounts] = useState<Record<string, number>>({});
    const [isLoadingData, setIsLoadingData] = useState(false);
    const [isLoadingPlans, setIsLoadingPlans] = useState(() => apiClient.isAvailable());
    const [isLoadingHierarchy, setIsLoadingHierarchy] = useState(() => apiClient.isAvailable());
    const [filter, setFilter] = useState<BudgetFilter>(INITIAL_FILTER);
    const [presets, setPresets] = useState<BudgetPreset[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [isFilterOpen, setIsFilterOpen] = useState(true);
    const [budgetItemSearch, setBudgetItemSearch] = useState('');

    const [budgetPlans, setBudgetPlans] = useState<Record<string, BudgetPlan>>({});
    const budgetPlansRef = useRef(budgetPlans);
    useEffect(() => { budgetPlansRef.current = budgetPlans; }, [budgetPlans]);
    const [isSaving, setIsSaving] = useState(false);
    // 1클릭 수기 입력 중인 품의 id (저장 중 이중 클릭 방지용)
    const [oneClickSavingId, setOneClickSavingId] = useState<string | null>(null);
    const [editingCell, setEditingCell] = useState<{ id: string, field: keyof BudgetPlan } | null>(null);
    const [editValue, setEditValue] = useState('');

    const [modalState, setModalState] = useState<{ isOpen: boolean; department: string; budgetItem: string; seedAmount: number } | null>(null);
    const [uploadDate, setUploadDate] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<'status' | 'history' | 'reconcile'>('status');
    const [selectedYear, setSelectedYear] = useState<number>(() =>
        resolveInitialYear(decodeStoredYear(safeLocalStorage.getItem('budget_selected_year'))));
    const [treeReadyYear, setTreeReadyYear] = useState<number | null>(null);
    const [historySearch, setHistorySearch] = useState('');
    const [sortConfig, setSortConfig] = useState<{ key: keyof BudgetTransaction | null; direction: 'asc' | 'desc' }>({ key: null, direction: 'asc' });
    const [draggedItem, setDraggedItem] = useState<{ id: string, department: string, budgetItem: string, order: number } | null>(null);
    const [dragOverId, setDragOverId] = useState<string | null>(null);
    const [draggedHierarchyId, setDraggedHierarchyId] = useState<string | null>(null);
    const [dragOverHierarchyId, setDragOverHierarchyId] = useState<string | null>(null);
    const [dragPosition, setDragPosition] = useState<'before' | 'inside' | 'after' | null>(null);
    const [isSidebarDragOver, setIsSidebarDragOver] = useState(false);
    const [hiddenItems, setHiddenItems] = useState<string[]>([]);
    const [itemSelectionModal, setItemSelectionModal] = useState<{ isOpen: boolean; department: string } | null>(null);
    const [customEmojis, setCustomEmojis] = useState<Record<string, string>>({});
    const customEmojisRef = useRef(customEmojis);
    useEffect(() => { customEmojisRef.current = customEmojis; }, [customEmojis]);
    const [customGroupNames, setCustomGroupNames] = useState<Record<string, string>>({});
    const customGroupNamesRef = useRef(customGroupNames);
    useEffect(() => { customGroupNamesRef.current = customGroupNames; }, [customGroupNames]);
    const [emojiModal, setEmojiModal] = useState<{ isOpen: boolean; item: string; currentEmoji: string } | null>(null);
    const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
    const [transactionModalOpen, setTransactionModalOpen] = useState(false);
    const [isClearingTransactions, setIsClearingTransactions] = useState(false);
    const [mutatingTransactionId, setMutatingTransactionId] = useState<string | null>(null);
    const [editingTransaction, setEditingTransaction] = useState<{
        id: string;
        approvalNo: string;
        draft: BudgetTransactionEditDraft;
    } | null>(null);
    const [editAmountText, setEditAmountText] = useState('');

    const [hierarchyData, setHierarchyData] = useState<BudgetItem[]>([]);
    const hierarchyDataRef = useRef<BudgetItem[]>(hierarchyData);
    useEffect(() => { hierarchyDataRef.current = hierarchyData; }, [hierarchyData]);
    const [itemMappings, setItemMappings] = useState<BudgetItemMappings>(EMPTY_BUDGET_ITEM_MAPPINGS);
    const itemMappingsRef = useRef<BudgetItemMappings>(EMPTY_BUDGET_ITEM_MAPPINGS);
    useEffect(() => { itemMappingsRef.current = itemMappings; }, [itemMappings]);
    const [isUnclassifiedOpen, setIsUnclassifiedOpen] = useState(true);
    const [zeroBudgetHint, setZeroBudgetHint] = useState<string | null>(null);
    const unclassifiedPanelRef = useRef<HTMLDivElement | null>(null);
    const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);
    const [isHierarchyEditMode, setIsHierarchyEditMode] = useState(false);
    const canEditBudget = currentUser.role === 'admin' || currentUser.role === 'manager' || Boolean(currentUser.budgetEditor);
    const configuredTeams = getTeams();
    const budgetTeams = buildBudgetTeams(configuredTeams, getSubTeamParent());
    const budgetDocType = getBudgetDocType();
    const isResolution = isResolutionDocType(budgetDocType);
    const docLabels = getBudgetDocLabels(budgetDocType);

    useEffect(() => {
        if (isResolution && activeTab === 'reconcile') {
            setActiveTab('status');
        }
    }, [isResolution, activeTab]);
    type HierarchyEditSnapshot = {
        action: string;
        data: BudgetItem[];
        plans: Record<string, BudgetPlan>;
        customGroupNames: Record<string, string>;
        customEmojis: Record<string, string>;
        timestamp: number;
    };
    const [undoStack, setUndoStack] = useState<HierarchyEditSnapshot[]>([]);
    const [redoStack, setRedoStack] = useState<HierarchyEditSnapshot[]>([]);
    const hierarchyEditBaselineRef = useRef<{
        data: BudgetItem[];
        plans: Record<string, BudgetPlan>;
        customGroupNames: Record<string, string>;
        customEmojis: Record<string, string>;
    } | null>(null);

    const captureCurrentEditSnapshot = (action: string): HierarchyEditSnapshot => ({
        action,
        data: JSON.parse(JSON.stringify(hierarchyDataRef.current)),
        plans: JSON.parse(JSON.stringify(budgetPlansRef.current)),
        customGroupNames: JSON.parse(JSON.stringify(customGroupNamesRef.current)),
        customEmojis: JSON.parse(JSON.stringify(customEmojisRef.current)),
        timestamp: Date.now(),
    });

    const restoreEditSnapshot = (snap: {
        data: BudgetItem[];
        plans: Record<string, BudgetPlan>;
        customGroupNames: Record<string, string>;
        customEmojis: Record<string, string>;
    }) => {
        const nextHierarchy = JSON.parse(JSON.stringify(snap.data));
        const nextPlans = JSON.parse(JSON.stringify(snap.plans));
        const nextGroupNames = JSON.parse(JSON.stringify(snap.customGroupNames));
        const nextEmojis = JSON.parse(JSON.stringify(snap.customEmojis));
        hierarchyDataRef.current = nextHierarchy;
        setHierarchyData(nextHierarchy);
        budgetPlansRef.current = nextPlans;
        setBudgetPlans(nextPlans);
        customGroupNamesRef.current = nextGroupNames;
        setCustomGroupNames(nextGroupNames);
        customEmojisRef.current = nextEmojis;
        setCustomEmojis(nextEmojis);
    };

    const enterHierarchyEditMode = () => {
        hierarchyEditBaselineRef.current = {
            data: JSON.parse(JSON.stringify(hierarchyDataRef.current)),
            plans: JSON.parse(JSON.stringify(budgetPlansRef.current)),
            customGroupNames: JSON.parse(JSON.stringify(customGroupNamesRef.current)),
            customEmojis: JSON.parse(JSON.stringify(customEmojisRef.current)),
        };
        setUndoStack([]);
        setRedoStack([]);
        setIsHierarchyEditMode(true);
    };

    const handleCancelHierarchyEdit = () => {
        if (hierarchyEditBaselineRef.current) {
            restoreEditSnapshot(hierarchyEditBaselineRef.current);
            hierarchyEditBaselineRef.current = null;
        }
        setUndoStack([]);
        setRedoStack([]);
        setIsHierarchyEditMode(false);
    };

    // Global Cursor Management
    useEffect(() => {
        if (draggedHierarchyId || draggedItem) {
            document.body.classList.add('dragging-active');
        } else {
            document.body.classList.remove('dragging-active');
        }
        return () => {
            document.body.classList.remove('dragging-active');
        };
    }, [draggedHierarchyId, draggedItem]);



    const mountedRef = useRef(true);
    const selectedYearRef = useRef(selectedYear);
    selectedYearRef.current = selectedYear;
    const loadedYearsRef = useRef(loadedYears);
    loadedYearsRef.current = loadedYears;
    const serverTransactionCountsRef = useRef(serverTransactionCounts);
    serverTransactionCountsRef.current = serverTransactionCounts;
    const unloadedTransactionCount = useMemo(
        () => computeUnloadedTransactionCount(serverTransactionCounts, loadedYears),
        [serverTransactionCounts, loadedYears],
    );
    const unloadedServerYears = useMemo(
        () => computeUnloadedTransactionYears(Object.keys(serverTransactionCounts).map(Number), loadedYears),
        [serverTransactionCounts, loadedYears],
    );

    const withRetry = async <T,>(fn: () => Promise<T>, name: string, retries = 3): Promise<T | null> => {
        let attempt = 0;
        while (attempt < retries) {
            try {
                return await fn();
            } catch {
                attempt++;
                if (attempt >= retries) {
                    console.warn(`[BudgetPage] ${name} 로드 최종 실패 (시도: ${attempt})`);
                    return null;
                }
                const delay = Math.pow(2, attempt) * 1000;
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
        return null;
    };

    const [extraProposalsByYear, setExtraProposalsByYear] = useState<Map<number, BudgetTransaction[]>>(() => new Map());
    const extraProposalInFlightRef = useRef<Set<number>>(new Set());
    const localStorageTxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const scheduleTransactionsLocalStorageSync = useCallback((nextTransactions: BudgetTransaction[], nextLoadedYears: Set<number>) => {
        if (localStorageTxTimerRef.current) {
            clearTimeout(localStorageTxTimerRef.current);
        }
        localStorageTxTimerRef.current = setTimeout(() => {
            localStorageTxTimerRef.current = null;
            if (nextTransactions.length > 0) {
                safeLocalStorage.setItem('budget_transactions', JSON.stringify(nextTransactions));
            } else if (computeUnloadedTransactionCount(serverTransactionCountsRef.current, nextLoadedYears) === 0) {
                safeLocalStorage.removeItem('budget_transactions');
            }
        }, 250);
    }, []);

    const yearCacheRef = useRef<BudgetYearCacheController | null>(null);
    if (!yearCacheRef.current) {
        yearCacheRef.current = createBudgetYearCache({
            fetchYearTransactions: (year) => withRetry(() => apiClient.getBudgetTransactions(year), `Transactions(${year})`),
            onCacheChange: (nextTransactions, nextLoadedYears) => {
                if (!mountedRef.current) return;
                loadedYearsRef.current = nextLoadedYears;
                setLoadedYears(nextLoadedYears);
                setTransactions(nextTransactions);
                scheduleTransactionsLocalStorageSync(nextTransactions, nextLoadedYears);
            },
        });
    }

    const backgroundRequestsRef = useRef<{
        years: Promise<{ years: number[]; countsByYear?: Record<string, number> } | null>;
        metadata: Promise<any>;
        plans: Promise<Record<string, any> | null>;
        mappings: Promise<any>;
    } | null>(null);
    const hierarchyRequestsRef = useRef<Map<number, Promise<{ year: number; tree: any[]; sourceYear: number }>>>(new Map());

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (localStorageTxTimerRef.current) {
                clearTimeout(localStorageTxTimerRef.current);
                localStorageTxTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        let active = true;

        const hydratePlansFallback = () => {
            const savedP = safeLocalStorage.getItem('budget_plans');
            if (!savedP) return;
            try {
                const { map: normalized } = migrateBudgetPlansMap<BudgetPlan>(JSON.parse(savedP));
                setBudgetPlans(normalized);
                budgetPlansRef.current = normalized;
            } catch (e) {
                console.warn('[BudgetPage] 저장된 계획 파싱 실패:', e);
            }
        };

        const hydrateMappingsFallback = () => {
            const savedM = safeLocalStorage.getItem('budget_item_mappings');
            if (!savedM) return;
            try {
                const cleanMappings = sanitizeBudgetItemMappings(JSON.parse(savedM));
                setItemMappings(cleanMappings);
                itemMappingsRef.current = cleanMappings;
            } catch {}
        };

        if (!apiClient.isAvailable()) {
            const saved = safeLocalStorage.getItem('budget_transactions');
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (Array.isArray(parsed)) {
                        yearCacheRef.current?.replaceWithAllServerTransactions(parsed);
                    }
                } catch {}
            }
            hydratePlansFallback();
            hydrateMappingsFallback();
            setIsLoadingPlans(false);
            setIsLoadingData(false);
            return () => { active = false; };
        }

        if (!backgroundRequestsRef.current) {
            backgroundRequestsRef.current = {
                years: withRetry(() => apiClient.getBudgetTransactionYears(), 'TransactionYears'),
                metadata: withRetry(() => apiClient.getBudgetMetadata(), 'Metadata'),
                plans: withRetry(() => apiClient.getBudgetPlans(), 'Plans'),
                mappings: withRetry(() => apiClient.getBudgetItemMappings(), 'ItemMappings'),
            };
        }
        const requests = backgroundRequestsRef.current;

        requests.years.then((yearSummary) => {
            if (!active) return;
            if (yearSummary && Array.isArray(yearSummary.years)) {
                const nextCounts: Record<string, number> = {};
                if (yearSummary.countsByYear && typeof yearSummary.countsByYear === 'object') {
                    for (const [k, v] of Object.entries(yearSummary.countsByYear)) {
                        nextCounts[k] = Number(v) || 0;
                    }
                } else {
                    for (const y of yearSummary.years) {
                        nextCounts[String(y)] = nextCounts[String(y)] || 1;
                    }
                }
                setServerTransactionCounts(nextCounts);
            }
        });

        requests.metadata.then((metadata) => {
            if (!active || !metadata) return;
            if (metadata.uploadDate) {
                setUploadDate(`${metadata.uploadDate} (업로더: ${metadata.uploader || '미상'})`);
            } else {
                setUploadDate(null);
            }
            if (metadata.customEmojis) {
                try { setCustomEmojis(JSON.parse(metadata.customEmojis)); } catch {}
            }
            if (metadata.customGroupNames) {
                try { setCustomGroupNames(JSON.parse(metadata.customGroupNames)); } catch {}
            }
        });

        requests.plans.then((loadedPlans) => {
            if (!active) return;
            if (loadedPlans && typeof loadedPlans === 'object') {
                const { map: normalized, changed } = migrateBudgetPlansMap(loadedPlans);
                setBudgetPlans(normalized);
                budgetPlansRef.current = normalized;
                safeLocalStorage.setItem('budget_plans', JSON.stringify(normalized));
                if (changed && apiClient.isAvailable()) {
                    apiClient.saveBudgetPlans(normalized).catch(e => console.warn('[BudgetPage] 이전된 계획 저장 실패:', e));
                }
            } else {
                hydratePlansFallback();
            }
            setIsLoadingPlans(false);
        });

        requests.mappings.then((loadedMappings) => {
            if (!active) return;
            if (loadedMappings && typeof loadedMappings === 'object') {
                const cleanMappings = sanitizeBudgetItemMappings(loadedMappings);
                setItemMappings(cleanMappings);
                itemMappingsRef.current = cleanMappings;
                safeLocalStorage.setItem('budget_item_mappings', JSON.stringify(cleanMappings));
            } else {
                hydrateMappingsFallback();
            }
        });

        return () => { active = false; };
    }, []);

    useEffect(() => {
        let active = true;
        if (!apiClient.isAvailable()) {
            setIsLoadingData(false);
            return () => { active = false; };
        }
        const cache = yearCacheRef.current;
        if (!cache) return () => { active = false; };

        if (cache.isYearLoaded(selectedYear)) {
            setIsLoadingData(false);
            return () => { active = false; };
        }

        setIsLoadingData(true);
        cache.loadYear(selectedYear).then((res) => {
            if (!active) return;
            if (!res.ok) {
                const saved = safeLocalStorage.getItem('budget_transactions');
                if (saved) {
                    try {
                        const parsed = JSON.parse(saved);
                        if (Array.isArray(parsed)) {
                            const yearFallback = parsed.filter((t: BudgetTransaction) => getTransactionYear(t) === selectedYear);
                            cache.replaceLocalTransactions([
                                ...cache.getTransactions().filter(t => getTransactionYear(t) !== selectedYear),
                                ...yearFallback,
                            ]);
                        }
                    } catch {}
                }
            }
            if (selectedYearRef.current === selectedYear) {
                setIsLoadingData(false);
            }
        });

        return () => { active = false; };
    }, [selectedYear]);

    useEffect(() => {
        let active = true;
        setTreeReadyYear(null);
        setHierarchyData([]);
        setUndoStack([]);
        const legacyFallback = () => {
            const savedH = safeLocalStorage.getItem('budget_hierarchy_backup');
            return savedH ? JSON.parse(savedH) : (sampleBudgetHierarchy as any);
        };
        if (!apiClient.isAvailable()) {
            setHierarchyData(selectedYear === LEGACY_PLAN_YEAR ? legacyFallback() : []);
            setIsLoadingHierarchy(false);
            return;
        }
        setIsLoadingHierarchy(true);
        let req = hierarchyRequestsRef.current.get(selectedYear);
        if (!req) {
            req = apiClient.getBudgetHierarchy(selectedYear).finally(() => {
                hierarchyRequestsRef.current.delete(selectedYear);
            });
            hierarchyRequestsRef.current.set(selectedYear, req);
        }
        req.then(res => {
            if (!active) return;
            const tree = Array.isArray(res?.tree) ? res.tree : [];
            setHierarchyData(tree.length > 0 || selectedYear !== LEGACY_PLAN_YEAR ? tree : legacyFallback());
            setTreeReadyYear(selectedYear);
            setIsLoadingHierarchy(false);
        }).catch(err => {
            console.error('[BudgetPage] 예산 구조 불러오기 실패:', err);
            if (active) {
                setIsLoadingHierarchy(false);
                showToast('예산 구조를 불러오지 못했습니다. 새로고침해 주세요.');
            }
        });
        return () => { active = false; };
    }, [selectedYear]);

    const handleYearChange = (year: number) => {
        if (isHierarchyEditMode) {
            handleCancelHierarchyEdit();
        }
        setSelectedYear(year);
        safeLocalStorage.setItem('budget_selected_year', encodeStoredYear(year));
    };

    const allBudgetItems = useMemo(() => {
        const items = new Set<string>();
        transactions.forEach(t => {
            if (t.budgetItem) items.add(normalizeBudgetItem(t.budgetItem));
        });
        (Object.values(budgetPlans) as BudgetPlan[]).forEach(p => {
            if (p.budgetItem) items.add(normalizeBudgetItem(p.budgetItem));
        });
        hierarchyData.forEach(root => {
            collectSubtreeItemNames(root).forEach(name => {
                const normalized = normalizeBudgetItem(name);
                if (normalized) items.add(normalized);
            });
        });
        hiddenItems.forEach(hiddenKey => {
            const { budgetItem } = parseBudgetKey(hiddenKey);
            const normalized = normalizeBudgetItem(budgetItem);
            if (normalized) items.add(normalized);
        });
        if (items.size === 0) {
            ['여비', '수용비', '운영비', '사업비'].forEach(i => items.add(i));
        }
        return Array.from(items).filter(Boolean).sort();
    }, [transactions, budgetPlans, hierarchyData, hiddenItems]);

    // Load presets
    useEffect(() => {
        const savedPresets = safeLocalStorage.getItem('budget_presets');
        if (savedPresets) {
            try {
                setPresets(JSON.parse(savedPresets));
            } catch (e) {
                console.error('Failed to load presets', e);
            }
        }
    }, []);

    // Load hidden items
    useEffect(() => {
        const savedHidden = safeLocalStorage.getItem('budget_hidden_items');
        if (savedHidden) {
            try {
                const parsed = JSON.parse(savedHidden);
                const normalized = normalizeHiddenItemKeys(parsed);
                setHiddenItems(normalized);
                safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(normalized));
            } catch (e) {
                console.error('Failed to load hidden items', e);
            }
        }
    }, []);




    const hasHierarchyItemInDepartment = useCallback((departmentName: string, itemName: string) => {
        const targetDept = normalizeDepartmentName(departmentName, configuredTeams);
        const targetItem = normalizeBudgetItem(itemName);
        if (!targetDept || !targetItem) return false;
        const root = hierarchyData.find(r => normalizeDepartmentName(r.name, configuredTeams) === targetDept);
        if (!root) return false;
        return collectSubtreeItemNames(root).some(name => normalizeBudgetItem(name) === targetItem);
    }, [hierarchyData, configuredTeams]);

    const syncHierarchyWithPlans = useCallback((
        plans: Record<string, BudgetPlan>,
        hiddenBaseKeys?: ReadonlySet<string>,
        persistToServer = false
    ) => {
        if (!plans) return;

        setHierarchyData(prev => {
            const { tree, changed } = syncHierarchyTreeWithPlans(prev, plans, {
                normalizeDept: (name) => normalizeDepartmentName(name, configuredTeams),
                normalizeItem: normalizeBudgetItem,
                toBaseKey: toBudgetKeyNoYear,
                stripYear: stripYearFromKey,
                getPlanYear,
                legacyYear: LEGACY_PLAN_YEAR,
                hiddenBaseKeys,
            });
            if (changed) {
                hierarchyDataRef.current = tree;
                if (persistToServer || !isHierarchyEditMode) {
                    safeLocalStorage.setItem('budget_hierarchy', JSON.stringify(tree));
                    if (selectedYear === LEGACY_PLAN_YEAR) {
                        safeLocalStorage.setItem('budget_hierarchy_backup', JSON.stringify(tree));
                    }
                }
                if (persistToServer && apiClient.isAvailable() && treeReadyYear === selectedYear) {
                    apiClient.saveBudgetHierarchy(tree, selectedYear).catch(err => {
                        console.error('Failed to persist synced budget hierarchy', err);
                    });
                }
                return tree;
            }
            return prev;
        });
    }, [configuredTeams, selectedYear, treeReadyYear, isHierarchyEditMode]);

    useEffect(() => {
        if (isHierarchyEditMode) return;
        if (isLoadingPlans || isLoadingHierarchy) return;
        if (apiClient.isAvailable() && treeReadyYear !== selectedYear) return;

        const yearPlansEntries = Object.entries(budgetPlans).filter(
            ([key, plan]) => plan && getPlanYear(plan, key) === selectedYear
        );
        if (yearPlansEntries.length === 0) return;

        const activeBaseKeys = new Set(
            yearPlansEntries
                .map(([, plan]) => toBudgetKeyNoYear(plan.department, plan.budgetItem))
                .filter(Boolean)
        );
        setHiddenItems(prevHidden => {
            const normalized = normalizeHiddenItemKeys(prevHidden);
            const cleaned = normalized.filter(k => !activeBaseKeys.has(k));
            if (cleaned.length === normalized.length) return prevHidden;
            safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(cleaned));
            return cleaned;
        });

        syncHierarchyWithPlans(Object.fromEntries(yearPlansEntries), new Set(), true);
    }, [isHierarchyEditMode, budgetPlans, selectedYear, isLoadingPlans, isLoadingHierarchy, treeReadyYear, syncHierarchyWithPlans]);

    const handleSaveHierarchy = async () => {
        setIsSaving(true);
        try {
            const committedHierarchy = hierarchyDataRef.current;
            const committedPlans = budgetPlansRef.current;
            const committedGroupNames = customGroupNamesRef.current;
            const committedEmojis = customEmojisRef.current;
            const baselinePlans = hierarchyEditBaselineRef.current?.plans;
            const plansChanged = baselinePlans !== undefined
                && JSON.stringify(committedPlans) !== JSON.stringify(baselinePlans);

            if (apiClient.isAvailable()) {
                const retrySave = async (fn: () => Promise<any>, retries = 3) => {
                    let attempt = 0;
                    while (attempt < retries) {
                        try {
                            return await fn();
                        } catch (e: any) {
                            if (e?.status >= 400 && e?.status < 500 && e?.status !== 408) {
                                throw e;
                            }
                            attempt++;
                            if (attempt >= retries) throw e;
                            await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
                        }
                    }
                };

                if (treeReadyYear !== selectedYear) {
                    throw new Error(`${selectedYear}년 예산 구조를 아직 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.`);
                }
                if (plansChanged) {
                    await retrySave(() => apiClient.saveBudgetPlans(committedPlans));
                }
                await retrySave(() => apiClient.saveBudgetHierarchy(committedHierarchy, selectedYear));
                await retrySave(() => apiClient.saveBudgetMetadata({
                    uploadDate: uploadDate?.split(' (')[0] || new Date().toLocaleString('ko-KR'),
                    uploader: currentUser.name,
                    recordCount: countTotalBudgetRecords(transactions, committedPlans, unloadedTransactionCount),
                    customEmojis: JSON.stringify(committedEmojis),
                    customGroupNames: JSON.stringify(committedGroupNames)
                }));
            }

            safeLocalStorage.setItem('budget_plans', JSON.stringify(committedPlans));
            safeLocalStorage.setItem('budget_hierarchy', JSON.stringify(committedHierarchy));
            if (selectedYear === LEGACY_PLAN_YEAR) {
                safeLocalStorage.setItem('budget_hierarchy_backup', JSON.stringify(committedHierarchy));
            }
            hierarchyEditBaselineRef.current = null;
            setUndoStack([]);
            setRedoStack([]);
            setIsHierarchyEditMode(false);
            showToast('예산 구조가 성공적으로 저장되었습니다.');
        } catch (e: any) {
            if (e?.status === 409 && apiClient.isAvailable()) {
                const latestPlans = await apiClient.getBudgetPlans().catch(() => null);
                if (latestPlans) {
                    const { map: normalized } = migrateBudgetPlansMap<BudgetPlan>(latestPlans);
                    budgetPlansRef.current = normalized;
                    setBudgetPlans(normalized);
                    safeLocalStorage.setItem('budget_plans', JSON.stringify(normalized));
                }
                showToast('다른 직원이 먼저 예산을 수정했습니다. 최신 데이터를 불러왔으니 확인 후 다시 저장해 주세요.');
            } else {
                console.error('Failed to save hierarchy after retries', e);
                showToast(`저장 실패: ${e.message || '서버 연결 상태를 확인해주세요.'}`);
            }
        } finally {
            setIsSaving(false);
        }
    };

    const expandedYearRef = useRef<number | null>(null);
    useEffect(() => {
        if (expandedYearRef.current !== selectedYear && hierarchyData.length > 0) {
            expandedYearRef.current = selectedYear;
            const allIds: string[] = [];
            const collectIds = (items: BudgetItem[]) => {
                items.forEach(item => {
                    if (item.children && item.children.length > 0) {
                        allIds.push(item.id);
                        collectIds(item.children);
                    }
                });
            };
            collectIds(hierarchyData);
            setExpandedRowKeys(allIds);
        }
    }, [hierarchyData, selectedYear]);

    const saveBudgetPlan = async (
        year: number,
        department: string,
        budgetItem: string,
        field: keyof BudgetPlan,
        value: any,
        seedAmount: number = 0,
        options?: { suppressToast?: boolean; skipDelay?: boolean },
    ) => {
        setIsSaving(true);
        const retryLimit = 3;
        let attempt = 0;
        
        try {
            const key = resolvePlanKey(budgetPlansRef.current, year, department, budgetItem);
            const currentPlan = budgetPlansRef.current[key] || {
                department,
                budgetItem,
                categoryGroup: '미지정',
                source: '',
                category1: '',
                projectName: '',
                category2: budgetItem,
                budgetAmount: seedAmount,
                manualEntries: [],
                order: 0,
                year
            };

            const expectedVersion = currentPlan.version;
            const newPlan = { ...currentPlan, year, [field]: value };

            setBudgetPlans(prev => {
                const updated = { ...prev, [key]: newPlan };
                safeLocalStorage.setItem('budget_plans', JSON.stringify(updated));
                budgetPlansRef.current = updated;
                return updated;
            });

            const saveToServer = async () => {
                if (!apiClient.isAvailable()) return;

                while (attempt < retryLimit) {
                    try {
                        const res = await apiClient.patchBudgetPlan(key, newPlan, expectedVersion);
                        if (res?.plan) {
                            setBudgetPlans(prev => {
                                const updated = { ...prev, [key]: res.plan };
                                safeLocalStorage.setItem('budget_plans', JSON.stringify(updated));
                                budgetPlansRef.current = updated;
                                return updated;
                            });
                        }
                        return;
                    } catch (e: any) {
                        if (e?.status === 409) {
                            const refreshed = await apiClient.getBudgetPlans().catch(() => null);
                            if (refreshed) {
                                const { map: normalized } = migrateBudgetPlansMap<BudgetPlan>(refreshed);
                                setBudgetPlans(normalized);
                                safeLocalStorage.setItem('budget_plans', JSON.stringify(normalized));
                                budgetPlansRef.current = normalized;
                                e.refreshedPlans = normalized;
                            }
                            throw e;
                        }
                        attempt++;
                        if (attempt >= retryLimit) throw e;
                        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
                    }
                }
            };

            await saveToServer();
            if (!options?.skipDelay) {
                await new Promise(resolve => setTimeout(resolve, 800));
            }
        } catch (e: any) {
            console.error('Failed to save budget plans after retries', e);
            if (!options?.suppressToast) {
                if (e?.status === 409) {
                    showToast('다른 직원이 먼저 수정한 예산 계획입니다. 최신 데이터로 새로고침했습니다.');
                } else {
                    showToast('서버 저장 실패: 인터넷 연결을 확인해주세요. (로컬에는 저장됨)');
                }
            }
            throw e;
        } finally {
            setIsSaving(false);
        }
    };

    const handleEmojiClick = (e: React.MouseEvent, item: string) => {
        if (!canEditBudget) return;
        e.stopPropagation();
        const current = getBudgetItemEmoji(item, customEmojis);
        setEmojiModal({ isOpen: true, item, currentEmoji: current });
    };

    const handleEmojiSave = (newItem: string, newEmoji: string) => {
        if (isHierarchyEditMode) {
            const snap = captureCurrentEditSnapshot('Update Emoji');
            setUndoStack(prev => [snap, ...prev].slice(0, 20));
            setRedoStack([]);
        }
        const newEmojis = { ...customEmojisRef.current, [newItem]: newEmoji };
        customEmojisRef.current = newEmojis;
        setCustomEmojis(newEmojis);
        setEmojiModal(null);

        if (!isHierarchyEditMode && apiClient.isAvailable()) {
            apiClient.saveBudgetMetadata({
                uploadDate: uploadDate?.split(' (')[0] || new Date().toLocaleString('ko-KR'),
                uploader: currentUser.name,
                recordCount: countTotalBudgetRecords(transactions, budgetPlansRef.current, unloadedTransactionCount),
                customEmojis: JSON.stringify(newEmojis),
                customGroupNames: JSON.stringify(customGroupNamesRef.current)
            }).catch(err => console.error('Failed to save emoji metadata', err));
        }
    };

    const handleSaveSelectedItems = () => {
        if (!filter.budgetItem || filter.budgetItem.length === 0) {
            showToast('선택된 예산과목이 없습니다.');
            return;
        }

        const targetDepts = filter.department && filter.department.length > 0 ? filter.department : budgetTeams;
        const newPlans = { ...budgetPlans };
        let count = 0;
        let newHiddenItems = normalizeHiddenItemKeys(hiddenItems);

        targetDepts.forEach(dept => {
            filter.budgetItem?.forEach(item => {
                const normItem = normalizeBudgetItem(item);
                const key = toBudgetKey(selectedYear, dept, normItem);

                newHiddenItems = setBudgetItemHidden(newHiddenItems, dept, normItem, false);

                if (!newPlans[key]) {
                    newPlans[key] = {
                        department: dept,
                        budgetItem: normItem,
                        categoryGroup: '미지정',
                        source: '',
                        category1: '',
                        projectName: '',
                        category2: normItem,
                        budgetAmount: 0,
                        manualEntries: [],
                        order: 0,
                        year: selectedYear
                    };
                    count++;
                }
            });
        });

        if (count > 0 || newHiddenItems.length !== hiddenItems.length) {
            setBudgetPlans(newPlans);
            setHiddenItems(newHiddenItems);
            safeLocalStorage.setItem('budget_plans', JSON.stringify(newPlans));
            safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(newHiddenItems));
            showToast(`${count}개의 예산과목이 저장/복구되었습니다.`);
        } else {
            showToast('이미 저장된 예산과목들입니다.');
        }
    };

    const handleCellClick = (id: string, field: keyof BudgetPlan, currentValue: any, department: string, budgetItem: string) => {
        setEditingCell({ id, field });
        setEditValue(String(currentValue || ''));
    };

    const handleCellSave = (department: string, budgetItem: string) => {
        if (!editingCell) return;

        let value: string | number = editValue;
        if (editingCell.field === 'budgetAmount') {
            value = Number(editValue.replace(/,/g, ''));
            if (isNaN(value)) value = 0;
        }

        if (editingCell.field === 'department') {
            const newDept = String(value).trim();
            if (newDept && newDept !== department) {
                // Migrate to new department key (선택 연도 안에서만 이동)
                const oldKey = toBudgetKey(selectedYear, department, budgetItem);
                const newKey = toBudgetKey(selectedYear, newDept, budgetItem);

                const oldPlan = budgetPlans[oldKey];
                if (oldPlan) {
                    const newPlans = { ...budgetPlans };

                    // Create new plan with new department
                    newPlans[newKey] = {
                        ...oldPlan,
                        department: newDept
                    };

                    // Remove old plan
                    delete newPlans[oldKey];

                    setBudgetPlans(newPlans);
                    safeLocalStorage.setItem('budget_plans', JSON.stringify(newPlans));
                }
            }
        } else {
            saveBudgetPlan(selectedYear, department, budgetItem, editingCell.field, value);
        }
        setEditingCell(null);
    };

    const handleAddHierarchyGroup = () => {
        const deptName = filter.department?.[0] || '공통';
        const snap = captureCurrentEditSnapshot('Add Group');
        const next = JSON.parse(JSON.stringify(hierarchyDataRef.current));
        let root = next.find((r: any) => normalizeDepartmentName(r.name, configuredTeams) === normalizeDepartmentName(deptName, configuredTeams));

        if (!root) {
            root = {
                id: `root-${Date.now()}`,
                name: deptName,
                type: 'root',
                amount: 0,
                children: []
            };
            next.push(root);
        }

        const newGroup: BudgetItem = {
            id: `hang-${Date.now()}`,
            name: '새 그룹 항목',
            amount: 0,
            type: 'hang',
            children: []
        };

        if (!root.children) root.children = [];
        root.children.push(newGroup);

        hierarchyDataRef.current = next;
        setHierarchyData(next);
        setUndoStack(prevStack => [snap, ...prevStack].slice(0, 20));
        setRedoStack([]);
    };

    const handleAddHierarchyRow = (parentId: string, type: 'hang' | 'mok' | 'semok' | 'detail') => {
        if (type === 'detail') {
            showToast('예산 항목은 최대 3단계(부서 > 항/어미 > 새끼)까지만 추가할 수 있습니다.');
            return;
        }
        const snap = captureCurrentEditSnapshot('Add Row');
        const next = JSON.parse(JSON.stringify(hierarchyDataRef.current));
        const newItem: BudgetItem = {
            id: `${type}-${Date.now()}`,
            name: type === 'hang' ? '새 항' : type === 'mok' ? '새 목' : '새 세목',
            amount: 0,
            type,
            children: []
        };

        const addToParent = (items: BudgetItem[]): boolean => {
            for (let i = 0; i < items.length; i++) {
                if (items[i].id === parentId) {
                    if (items[i].type === 'semok' || items[i].type === 'detail') return false;
                    if (!items[i].children) items[i].children = [];
                    items[i].children!.push(newItem);
                    return true;
                }
                if (items[i].children && addToParent(items[i].children!)) return true;
            }
            return false;
        };

        let added = false;
        if (parentId === 'root') {
            newItem.type = 'root';
            next.push(newItem);
            added = true;
        } else {
            added = addToParent(next);
        }
        if (!added) return;

        hierarchyDataRef.current = next;
        setHierarchyData(next);
        setUndoStack(prevStack => [snap, ...prevStack].slice(0, 20));
        setRedoStack([]);
    };

    const findHierarchyNode = (items: BudgetItem[], targetId: string): BudgetItem | null => {
        for (const item of items) {
            if (item.id === targetId) return item;
            if (item.children) {
                const found = findHierarchyNode(item.children, targetId);
                if (found) return found;
            }
        }
        return null;
    };

    const handleUpdateHierarchyItem = (id: string, field: keyof BudgetItem, value: any) => {
        if (id.startsWith('loose-')) {
            if (field === 'name') {
                const deptId = id.replace('loose-', '');
                if (customGroupNamesRef.current[deptId] === value) return;
                if (isHierarchyEditMode) {
                    const snap = captureCurrentEditSnapshot('Rename Loose Group');
                    setUndoStack(prev => [snap, ...prev].slice(0, 20));
                    setRedoStack([]);
                }
                const nextGroupNames = { ...customGroupNamesRef.current, [deptId]: value };
                customGroupNamesRef.current = nextGroupNames;
                setCustomGroupNames(nextGroupNames);

                if (!isHierarchyEditMode && apiClient.isAvailable()) {
                    apiClient.saveBudgetMetadata({
                        uploadDate: uploadDate?.split(' (')[0] || new Date().toLocaleString('ko-KR'),
                        uploader: currentUser.name,
                        recordCount: countTotalBudgetRecords(transactions, budgetPlansRef.current, unloadedTransactionCount),
                        customEmojis: JSON.stringify(customEmojisRef.current),
                        customGroupNames: JSON.stringify(nextGroupNames)
                    }).catch(err => console.error('Failed to save custom group name', err));
                }
            }
            return;
        }

        const currentTree = hierarchyDataRef.current;
        const targetNode = findHierarchyNode(currentTree, id);
        if (!targetNode) return;

        if (field === 'name') {
            const newName = String(value || '').trim();
            if (!newName || newName === targetNode.name) return;

            const snap = captureCurrentEditSnapshot('Rename Item');
            const deptRoot = findDepartmentOfNode(currentTree, id);
            if (deptRoot) {
                const isRootRename = targetNode.type === 'root';
                const isItemRename = targetNode.type !== 'root' && targetNode.type !== 'hang';
                if (isRootRename || isItemRename) {
                    const migration = migratePlansOnRename<BudgetPlan>(
                        budgetPlansRef.current,
                        isRootRename
                            ? { oldDepartment: deptRoot.name, newDepartment: newName }
                            : {
                                oldDepartment: deptRoot.name,
                                newDepartment: deptRoot.name,
                                oldItemName: targetNode.originalName || targetNode.name,
                                newItemName: newName,
                            },
                        {
                            normalizeDept: (n) => normalizeDepartmentName(n, configuredTeams),
                            normalizeItem: normalizeBudgetItem,
                            toPlanKey: toBudgetKey,
                            getPlanYear,
                        }
                    );
                    if (migration.changed) {
                        budgetPlansRef.current = migration.plans;
                        setBudgetPlans(migration.plans);
                        if (!isHierarchyEditMode) {
                            safeLocalStorage.setItem('budget_plans', JSON.stringify(migration.plans));
                            if (apiClient.isAvailable()) {
                                apiClient.saveBudgetPlans(migration.plans).catch(err => console.error('Failed to migrate renamed budget plans', err));
                            }
                        }
                    }
                }
            }

            const next = JSON.parse(JSON.stringify(currentTree));
            const updateNameInItems = (items: BudgetItem[]): boolean => {
                for (let i = 0; i < items.length; i++) {
                    if (items[i].id === id) {
                        items[i].name = newName;
                        items[i].originalName = newName;
                        return true;
                    }
                    if (items[i].children && updateNameInItems(items[i].children!)) return true;
                }
                return false;
            };
            updateNameInItems(next);
            hierarchyDataRef.current = next;
            setHierarchyData(next);
            setUndoStack(prevStack => [snap, ...prevStack].slice(0, 20));
            setRedoStack([]);
            return;
        }

        if ((targetNode as any)[field] === value) return;
        const snap = isHierarchyEditMode ? captureCurrentEditSnapshot(`Update ${String(field)}`) : null;
        const next = JSON.parse(JSON.stringify(currentTree));
        const updateInItems = (items: BudgetItem[]): boolean => {
            for (let i = 0; i < items.length; i++) {
                if (items[i].id === id) {
                    (items[i] as any)[field] = value;
                    return true;
                }
                if (items[i].children && updateInItems(items[i].children!)) return true;
            }
            return false;
        };
        updateInItems(next);
        hierarchyDataRef.current = next;
        setHierarchyData(next);
        if (snap) {
            setUndoStack(prevStack => [snap, ...prevStack].slice(0, 20));
            setRedoStack([]);
        }
    };

    const handleDeleteHierarchyItem = (id: string) => {
        if (!window.confirm('정말 삭제하시겠습니까? 관련 하위 항목도 모두 삭제됩니다.')) return;
        const snap = captureCurrentEditSnapshot('Delete Item');
        const next = JSON.parse(JSON.stringify(hierarchyDataRef.current));
        const deleteFromItems = (items: BudgetItem[]): boolean => {
            for (let i = 0; i < items.length; i++) {
                if (items[i].id === id) {
                    items.splice(i, 1);
                    return true;
                }
                if (items[i].children && deleteFromItems(items[i].children!)) return true;
            }
            return false;
        };
        if (!deleteFromItems(next)) return;
        hierarchyDataRef.current = next;
        setHierarchyData(next);
        setUndoStack(prevStack => [snap, ...prevStack].slice(0, 20));
        setRedoStack([]);
    };

    const handleUndo = () => {
        if (undoStack.length === 0) return;
        const [last, ...rest] = undoStack;
        const currentSnap = captureCurrentEditSnapshot(last.action);
        setRedoStack(prev => [currentSnap, ...prev]);
        restoreEditSnapshot(last);
        setUndoStack(rest);
    };

    const handleRedo = () => {
        if (redoStack.length === 0) return;
        const [last, ...rest] = redoStack;
        const currentSnap = captureCurrentEditSnapshot(last.action);
        setUndoStack(prev => [currentSnap, ...prev]);
        restoreEditSnapshot(last);
        setRedoStack(rest);
    };
    const handleHierarchyDragStart = (e: React.DragEvent, id: string) => {
        if (!isHierarchyEditMode) return;
        e.dataTransfer.setData('text/plain', id);
        setDraggedHierarchyId(id);
        e.dataTransfer.effectAllowed = 'move';
    };

    
    const handleHierarchyDragOver = (e: React.DragEvent, id: string, isGroupHeader: boolean) => {
        e.preventDefault();
        if (draggedHierarchyId && draggedHierarchyId !== id) {
            if (isGroupHeader) {
                setDragPosition('inside');
                setDragOverHierarchyId(id);
                return;
            }
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const y = e.clientY - rect.top;
            const threshold = rect.height / 4;

            if (y < threshold) {
                setDragPosition('before');
            } else if (y > rect.height - threshold) {
                setDragPosition('after');
            } else {
                setDragPosition('inside');
            }
            
            setDragOverHierarchyId(id);
        }
    };

    const handleHierarchyDrop = (e: React.DragEvent, targetId: string) => {
        e.preventDefault();
        const position: DropPosition = dragPosition || 'inside';
        setDragOverHierarchyId(null);
        setDragPosition(null);
        setDraggedHierarchyId(null);

        const sourceId = e.dataTransfer.getData('text/plain');
        if (!sourceId || sourceId === targetId) return;

        const currentTree = hierarchyDataRef.current;
        const oldDeptRoot = findDepartmentOfNode(currentTree, sourceId);
        const movedSubtreeBefore = findHierarchyNode(currentTree, sourceId);
        const result = moveNode(currentTree, sourceId, targetId, position);
        showToast(result.message);
        if (!result.ok) return;

        const snap = captureCurrentEditSnapshot('Move Item');
        const newDeptRoot = findDepartmentOfNode(result.tree, sourceId);
        if (
            oldDeptRoot &&
            newDeptRoot &&
            movedSubtreeBefore &&
            normalizeDepartmentName(oldDeptRoot.name, configuredTeams) !== normalizeDepartmentName(newDeptRoot.name, configuredTeams)
        ) {
            const itemNames = collectSubtreeItemNames(movedSubtreeBefore);
            let workingPlans = budgetPlansRef.current;
            let anyPlanChanged = false;
            for (const itemName of itemNames) {
                const migration = migratePlansOnRename<BudgetPlan>(
                    workingPlans,
                    {
                        oldDepartment: oldDeptRoot.name,
                        newDepartment: newDeptRoot.name,
                        oldItemName: itemName,
                        newItemName: itemName,
                    },
                    {
                        normalizeDept: (n) => normalizeDepartmentName(n, configuredTeams),
                        normalizeItem: normalizeBudgetItem,
                        toPlanKey: toBudgetKey,
                        getPlanYear,
                    }
                );
                if (migration.changed) {
                    workingPlans = migration.plans;
                    anyPlanChanged = true;
                }
            }
            if (anyPlanChanged) {
                budgetPlansRef.current = workingPlans;
                setBudgetPlans(workingPlans);
            }
        }

        hierarchyDataRef.current = result.tree;
        setHierarchyData(result.tree);
        setUndoStack(ps => [snap, ...ps].slice(0, 20));
        setRedoStack([]);
    };

    const handleAmountCommit = (row: { id: string, dept: string, originalName: string, hasPlan: boolean }, amount: number) => {
        const isLegacyYear = selectedYear === LEGACY_PLAN_YEAR;
        if (isHierarchyEditMode) {
            const snap = captureCurrentEditSnapshot('Edit Amount');
            if (isLegacyYear) {
                const nextTree = JSON.parse(JSON.stringify(hierarchyDataRef.current));
                const updateAmt = (items: BudgetItem[]): boolean => {
                    for (let i = 0; i < items.length; i++) {
                        if (items[i].id === row.id) {
                            items[i].amount = amount;
                            return true;
                        }
                        if (items[i].children && updateAmt(items[i].children!)) return true;
                    }
                    return false;
                };
                updateAmt(nextTree);
                hierarchyDataRef.current = nextTree;
                setHierarchyData(nextTree);
            }
            if (row.hasPlan || !isLegacyYear) {
                const key = resolvePlanKey(budgetPlansRef.current, selectedYear, row.dept, row.originalName);
                const currentPlan = budgetPlansRef.current[key] || {
                    department: row.dept,
                    budgetItem: row.originalName,
                    categoryGroup: '미지정',
                    source: '',
                    category1: '',
                    projectName: '',
                    category2: row.originalName,
                    budgetAmount: 0,
                    manualEntries: [],
                    order: 0,
                    year: selectedYear,
                };
                const nextPlans = {
                    ...budgetPlansRef.current,
                    [key]: { ...currentPlan, year: selectedYear, budgetAmount: amount },
                };
                budgetPlansRef.current = nextPlans;
                setBudgetPlans(nextPlans);
            }
            setUndoStack(ps => [snap, ...ps].slice(0, 20));
            setRedoStack([]);
            return;
        }
        if (isLegacyYear) handleUpdateHierarchyItem(row.id, 'amount', amount);
        if (row.hasPlan || !isLegacyYear) {
            saveBudgetPlan(selectedYear, row.dept, row.originalName, 'budgetAmount', amount).catch(() => {});
        }
    };


    const handleDragStart = (e: React.DragEvent, item: { id: string, department: string, budgetItem: string, order: number }) => {
        setDraggedItem(item);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.id);

        // Add a class to body for global styling during drag if needed
        document.body.classList.add('dragging-active');
    };

    const handleDragOver = (e: React.DragEvent, id: string) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dragOverId !== id) setDragOverId(id);
    };

    const handleDragEnd = () => {
        setDraggedItem(null);
        setDragOverId(null);
        document.body.classList.remove('dragging-active');
    };

    const handleDrop = async (e: React.DragEvent, target: { id: string, department: string, budgetItem: string, order: number }) => {
        e.preventDefault();
        if (!draggedItem || draggedItem.id === target.id) return;

        // Clone current plans
        const newPlans = { ...budgetPlans };

        // Helper to ensure plan exists
        const ensurePlan = (item: { id: string, department: string, budgetItem: string, order: number }) => {
            const key = item.id;
            if (!newPlans[key]) {
                newPlans[key] = {
                    department: item.department,
                    budgetItem: normalizeBudgetItem(item.budgetItem), // Ensure normalized
                    categoryGroup: '미지정',
                    source: '',
                    category1: '',
                    projectName: '',
                    category2: item.budgetItem,
                    budgetAmount: 0,
                    manualEntries: [],
                    order: item.order
                };
            }
            return newPlans[key];
        };

        const sourcePlan = ensurePlan(draggedItem);
        const targetPlan = ensurePlan(target);

        // Reordering Strategy:
        // 1. Get current list from tableData (which effectively represents the current visible order)
        // 2. Remove source item
        // 3. Insert source item at target index
        // 4. Re-assign 'order' to all items based on new index

        const currentList = [...tableData];
        const sourceIndex = currentList.findIndex(item => item.id === draggedItem.id);
        const targetIndex = currentList.findIndex(item => item.id === target.id);

        if (sourceIndex === -1 || targetIndex === -1) return;

        // Remove source
        const [movedItem] = currentList.splice(sourceIndex, 1);

        // Insert at target
        currentList.splice(targetIndex, 0, movedItem);

        // Update orders for ALL items in the list
        currentList.forEach((item, index) => {
            const planKey = item.id;
            if (!newPlans[planKey]) {
                // If plan doesn't exist (should involve ensurePlan logic, but for safety)
                newPlans[planKey] = {
                    department: item.department,
                    budgetItem: normalizeBudgetItem(item.budgetItem),
                    categoryGroup: item.categoryGroup || '미지정',
                    source: item.source || '',
                    category1: item.category1 || '',
                    projectName: item.projectName || '',
                    category2: item.category2 || '',
                    budgetAmount: item.budgetAmount || 0,
                    manualEntries: item.manualEntries || [],
                    order: index
                };
            } else {
                newPlans[planKey] = {
                    ...newPlans[planKey],
                    order: index
                };
            }
        });

        setBudgetPlans(newPlans);
        safeLocalStorage.setItem('budget_plans', JSON.stringify(newPlans));

        // Save to server
        if (apiClient.isAvailable()) {
            try {
                await apiClient.saveBudgetPlans(newPlans);
            } catch (e) {
                console.error('Failed to save budget order to server', e);
            }
        }

        setDraggedItem(null);
        setDragOverId(null);
        document.body.classList.remove('dragging-active');
    };

    const handleSidebarDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setIsSidebarDragOver(true);
    };

    const handleSidebarDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        setIsSidebarDragOver(false);
    };

    const handleSidebarDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsSidebarDragOver(false);

        // draggedItem is now an object, we use draggedItem.id
        if (!draggedItem) return;
        const itemId = draggedItem.id;

        // itemId is formatted as "Department_BudgetItem"
        // We need to find the corresponding plan and remove it.
        // Note: row.id in tableData is constructed as `${plan.department}_${plan.budgetItem}` or similar unique key.
        // Let's verify how row.id is constructed.
        // Looking at tableData mapping: id: `${department}_${budgetItem}`

        const newPlans = { ...budgetPlans };
        const parsedDropped = parseBudgetKey(itemId);
        const newHiddenItems = setBudgetItemHidden(hiddenItems, parsedDropped.department, parsedDropped.budgetItem, true);
        if (newHiddenItems.length !== hiddenItems.length) {
            setHiddenItems(newHiddenItems);
            safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(newHiddenItems));
        }

        if (newPlans[itemId]) {
            delete newPlans[itemId];
            setBudgetPlans(newPlans);
            safeLocalStorage.setItem('budget_plans', JSON.stringify(newPlans));
            showToast('예산과목이 삭제되었습니다.');
        }

        setDraggedItem(null);
    };

    const handleManualEntrySave = async (entries: ManualEntry[]) => {
        if (!modalState) return;
        const cleanEntries = entries.filter(e => !e.isPlaceholder || ((Number(e.amount) || 0) !== 0 || (e.description || '').trim() !== ''));
        await saveBudgetPlan(
            selectedYear,
            modalState.department,
            modalState.budgetItem,
            'manualEntries',
            cleanEntries,
            modalState.seedAmount,
            { skipDelay: true }
        );
    };

    const sameCellProposalKey = (t: BudgetTransaction) =>
        `${toBudgetKey(getTransactionYear(t), t.department, t.budgetItem)}|${t.date}|${t.amount}`;

    const proposalsBySameCell = useMemo(() => {
        const map = new Map<string, BudgetTransaction[]>();
        for (const t of transactions) {
            if (!t || t.type === '수기입력' || resolveTransactionDocType(t, budgetDocType) !== 'proposal') continue;
            const key = sameCellProposalKey(t);
            const bucket = map.get(key);
            if (bucket) bucket.push(t);
            else map.set(key, [t]);
        }
        return map;
    }, [transactions, budgetDocType]);

    const isEnteredInPlan = (t: BudgetTransaction, plan: BudgetPlan) =>
        isProposalEntered(t, plan.manualEntries || [], proposalsBySameCell.get(sameCellProposalKey(t)) || []);

    const getOneClickEntryState = (t: BudgetTransaction): 'ready' | 'entered' | 'no-plan' => {
        const key = resolvePlanKey(budgetPlans, getTransactionYear(t), t.department, t.budgetItem);
        const plan = key ? budgetPlans[key] : undefined;
        if (!plan) return 'no-plan';
        return isEnteredInPlan(t, plan) ? 'entered' : 'ready';
    };

    const handleOneClickManualEntry = async (t: BudgetTransaction) => {
        const entryYear = getTransactionYear(t);
        const key = resolvePlanKey(budgetPlans, entryYear, t.department, t.budgetItem);
        if (!key) return;
        const plan = budgetPlans[key];
        if (!plan) return;
        if (isEnteredInPlan(t, plan)) return;
        const prevEntries = plan.manualEntries || [];
        const newEntry = buildManualEntryFromProposal(t);
        setOneClickSavingId(t.id);
        try {
            await saveBudgetPlan(entryYear, t.department, t.budgetItem, 'manualEntries', [...prevEntries, newEntry]);
            showToast('수기 내역에 입력했습니다.');
        } catch (e) {
            const rollbackPlan = { ...plan, manualEntries: prevEntries };
            setBudgetPlans(prev => {
                const updated = { ...prev, [key]: rollbackPlan };
                safeLocalStorage.setItem('budget_plans', JSON.stringify(updated));
                budgetPlansRef.current = updated;
                return updated;
            });
            showToast('수기 입력 저장에 실패했습니다. 다시 시도해주세요.');
        } finally {
            setOneClickSavingId(null);
        }
    };

    const renderOneClickEntryButton = (t: BudgetTransaction, fullWidth = false) => {
        const state = getOneClickEntryState(t);
        const saving = oneClickSavingId === t.id;
        if (state === 'entered') {
            return (
                <span className={`inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 ${fullWidth ? 'w-full' : ''}`}>
                    입력됨
                </span>
            );
        }
        if (state === 'no-plan') {
            return (
                <button
                    type="button"
                    disabled
                    title="해당 과목의 수기 내역이 없습니다"
                    className={`px-2.5 py-1.5 rounded-lg bg-gray-100 text-gray-400 text-xs font-bold cursor-not-allowed ${fullWidth ? 'w-full' : ''}`}
                >
                    수기 입력
                </button>
            );
        }
        return (
            <button
                type="button"
                disabled={saving}
                onClick={() => handleOneClickManualEntry(t)}
                className={`px-2.5 py-1.5 rounded-lg bg-black text-white text-xs font-bold hover:bg-gray-800 transition-colors disabled:opacity-50 ${fullWidth ? 'w-full' : ''}`}
            >
                {saving ? '입력 중...' : '수기 입력'}
            </button>
        );
    };

    const handleFileUpload = async (
        e: React.ChangeEvent<HTMLInputElement>,
        uploadDocType: BudgetDocType = budgetDocType
    ) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsLoading(true);
        try {
            const data = await file.arrayBuffer();
            const workbook = XLSX.read(data);
            const sheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            const jsonData = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as unknown[][];
            const parsed = parseBudgetUploadRows(
                jsonData,
                uploadDocType,
                (projectName, budgetItem) => inferDepartmentFromText(projectName, budgetItem, configuredTeams)
            );

            if (!('transactions' in parsed)) {
                if (parsed.reason === 'no_data') {
                    showToast('데이터가 없습니다.');
                } else {
                    showToast(`업로드를 멈췄습니다. 필수 열(${parsed.missingColumns.join(', ')})을 찾지 못했습니다. 기존 데이터는 그대로입니다.`);
                }
                return;
            }

            const newTransactions = parsed.transactions;
            const uploadLabels = getBudgetDocLabels(uploadDocType);

            if (newTransactions.length === 0) {
                showToast(uploadLabels.emptyUploadToast);
                return;
            }

            const nowLabel = new Date().toLocaleString('ko-KR');
            const uploadResult = await uploadTransactionsWithServerMerge<BudgetPlan>({
                localTransactions: transactions,
                incomingTransactions: newTransactions,
                plans: budgetPlansRef.current,
                uploadDocType,
                fallbackDocType: budgetDocType,
                prevUploadDate: uploadDate,
                nowLabel,
                uploaderName: currentUser.name,
                customEmojis,
                customGroupNames,
                applyLocal: (nextTransactions, nextUploadDate) => {
                    if (apiClient.isAvailable()) {
                        const nextCounts = summarizeTransactionCountsByYear(nextTransactions);
                        serverTransactionCountsRef.current = nextCounts;
                        setServerTransactionCounts(nextCounts);
                        applyLocalTransactions(nextTransactions, nextUploadDate, {
                            allServerYears: Object.keys(serverTransactionCountsRef.current).map(Number),
                        });
                    } else {
                        applyLocalTransactions(nextTransactions, nextUploadDate, {
                            markYears: Array.from(new Set(newTransactions.map(getTransactionYear))),
                        });
                    }
                },
                api: apiClient.isAvailable()
                    ? {
                        fetchAllTransactions: () => apiClient.getBudgetTransactions(),
                        saveTransactions: (txs) => apiClient.saveBudgetTransactions(txs),
                        saveMetadata: (meta) => apiClient.saveBudgetMetadata(meta),
                    }
                    : null,
            });

            if (!uploadResult.ok) {
                showToast(uploadResult.message || '업로드 저장에 실패했습니다.');
                return;
            }

            const { replacedYears, keptCount } = uploadResult;

            if (isResolution && uploadDocType === 'resolution') {
                const targetYearTx = newTransactions.filter(t => getTransactionYear(t) === selectedYear);
                const summarySource = targetYearTx.length > 0 ? targetYearTx : newTransactions;
                const uploadClassification = classifyResolutionTransactions(
                    summarySource,
                    hierarchyData,
                    itemMappingsRef.current,
                    configuredTeams
                );
                if (uploadClassification.unclassifiedCount > 0) {
                    setIsUnclassifiedOpen(true);
                }
                showToast(
                    formatResolutionUploadSummary(
                        uploadClassification.totalCount,
                        uploadClassification.matchedCount,
                        uploadClassification.unclassifiedCount
                    )
                );
            } else {
                const docName = uploadDocType === 'resolution' ? '지출결의' : '품의';
                showToast(`${docName} ${newTransactions.length}건을 불러왔습니다 (${replacedYears.join(', ')}년 교체, 기존 ${keptCount}건 유지).`);
            }

        } catch (error) {
            console.error('Excel parsing error:', error);
            showToast('파일을 읽는 중 오류가 발생했습니다.');
        } finally {
            setIsLoading(false);
            e.target.value = '';
        }
    };

    const handleSort = (key: keyof BudgetTransaction) => {
        let direction: 'asc' | 'desc' = 'asc';
        if (sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        setSortConfig({ key, direction });
    };

    const yearOptions = useMemo(
        () => availableYears(transactions, budgetPlans, unloadedServerYears),
        [transactions, budgetPlans, unloadedServerYears],
    );
    const prevYearTxCacheRef = useRef<{ year: number; list: BudgetTransaction[] }>({
        year: selectedYear,
        list: EMPTY_BUDGET_TRANSACTIONS,
    });
    const yearTransactions = useMemo(() => {
        const nextList = transactions.filter(t => getTransactionYear(t) === selectedYear);
        const prev = prevYearTxCacheRef.current;
        if (
            prev.year === selectedYear &&
            prev.list.length === nextList.length &&
            nextList.every((item, idx) => item === prev.list[idx])
        ) {
            return prev.list;
        }
        prevYearTxCacheRef.current = { year: selectedYear, list: nextList };
        return nextList;
    }, [transactions, selectedYear]);

    const allProposalTransactions = useMemo(() => {
        const loadedProposals = transactions.filter(
            t => t && t.type !== '수기입력' && resolveTransactionDocType(t, budgetDocType) === 'proposal'
        );
        if (extraProposalsByYear.size === 0) return loadedProposals;
        const unloadedProposals: BudgetTransaction[] = [];
        for (const [yr, list] of extraProposalsByYear.entries()) {
            if (!loadedYears.has(yr) && Array.isArray(list) && list.length > 0) {
                unloadedProposals.push(...list);
            }
        }
        return unloadedProposals.length > 0 ? [...loadedProposals, ...unloadedProposals] : loadedProposals;
    }, [transactions, budgetDocType, extraProposalsByYear, loadedYears]);

    const yearProposalTransactions = useMemo(
        () => yearTransactions.filter(t => t && t.type !== '수기입력' && resolveTransactionDocType(t, budgetDocType) === 'proposal'),
        [yearTransactions, budgetDocType]
    );

    const activeModalPlanKey = useMemo(
        () => (modalState ? resolvePlanKey(budgetPlans, selectedYear, modalState.department, modalState.budgetItem) : ''),
        [budgetPlans, selectedYear, modalState]
    );
    const otherModalPlanEntries = useMemo(() => {
        if (!modalState) return EMPTY_MANUAL_ENTRIES;
        return Object.entries(budgetPlans)
            .filter(([key]) => key !== activeModalPlanKey)
            .flatMap(([, plan]) => plan.manualEntries || []);
    }, [budgetPlans, activeModalPlanKey, modalState]);

    useEffect(() => {
        if (!modalState?.isOpen || !apiClient.isAvailable()) return;
        const missingYears = unloadedServerYears.filter(
            y => !extraProposalsByYear.has(y) && !extraProposalInFlightRef.current.has(y)
        );
        if (missingYears.length === 0) return;

        for (const y of missingYears) {
            extraProposalInFlightRef.current.add(y);
        }

        Promise.all(
            missingYears.map(async (y) => {
                const fetched = await withRetry(
                    () => apiClient.getBudgetTransactions(y, { docType: 'proposal', fallbackDocType: budgetDocType }),
                    `Proposals(${y})`
                );
                return [y, Array.isArray(fetched) ? fetched : null] as const;
            })
        ).then((pairs) => {
            for (const y of missingYears) {
                extraProposalInFlightRef.current.delete(y);
            }
            if (!mountedRef.current) return;
            const validPairs = pairs.filter((entry): entry is readonly [number, BudgetTransaction[]] => Array.isArray(entry[1]));
            if (validPairs.length === 0) return;
            setExtraProposalsByYear(prev => {
                const next = new Map(prev);
                for (const [y, list] of validPairs) {
                    next.set(y, list.filter(t => t && t.type !== '수기입력' && resolveTransactionDocType(t, budgetDocType) === 'proposal'));
                }
                return next;
            });
        });
    }, [modalState?.isOpen, unloadedServerYears, extraProposalsByYear, budgetDocType]);

    const yearResolutionTransactions = useMemo(
        () => yearTransactions.filter(t => t && t.type !== '수기입력' && resolveTransactionDocType(t, budgetDocType) === 'resolution'),
        [yearTransactions, budgetDocType]
    );
    const yearHistoryTransactions = useMemo(
        () => yearTransactions.filter(t => t && (t.type === '수기입력' || resolveTransactionDocType(t, budgetDocType) === budgetDocType)),
        [yearTransactions, budgetDocType]
    );
    const selectedYearPlans = useMemo(() => (Object.values(budgetPlans) as BudgetPlan[]).filter(p => getPlanYear(p) === selectedYear), [budgetPlans, selectedYear]);
    const yearManualEntryCount = useMemo(() => countManualEntriesForYear(budgetPlans, selectedYear), [budgetPlans, selectedYear]);
    const reconcileResult = useMemo(
        () => resolveReconcileResult(budgetDocType, selectedYear, yearProposalTransactions, selectedYearPlans, configuredTeams),
        [budgetDocType, selectedYear, yearProposalTransactions, selectedYearPlans, configuredTeams]
    );
    const reconcileIssueCount = isResolution
        ? 0
        : reconcileResult.proposals.filter(r => r.status !== 'matched').length + reconcileResult.unlinkedSpendings.length;

    const hierarchyCells = useMemo(
        () => collectHierarchyCells(hierarchyData, configuredTeams),
        [hierarchyData, configuredTeams]
    );

    const yearClassification = useMemo(
        () => isResolution
            ? classifyResolutionTransactions(yearResolutionTransactions, hierarchyData, itemMappings, configuredTeams)
            : null,
        [isResolution, yearResolutionTransactions, hierarchyData, itemMappings, configuredTeams]
    );

    const visibleUnclassified = useMemo(
        () => yearClassification
            ? filterUnclassifiedByDepartments(yearClassification, filter.department, configuredTeams)
            : { bundles: [], count: 0, amount: 0, quarters: { q1: 0, q2: 0, q3: 0, q4: 0 } },
        [yearClassification, filter.department, configuredTeams]
    );

    const persistItemMappings = async (nextMappings: BudgetItemMappings) => {
        setItemMappings(nextMappings);
        itemMappingsRef.current = nextMappings;
        safeLocalStorage.setItem('budget_item_mappings', JSON.stringify(nextMappings));
        if (apiClient.isAvailable()) {
            await apiClient.saveBudgetItemMappings(nextMappings);
        }
    };

    const handleFocusUnclassified = () => {
        if (activeTab !== 'status') setActiveTab('status');
        if (yearClassification && visibleUnclassified.count < yearClassification.unclassifiedCount) {
            setFilter(prev => ({ ...prev, department: undefined }));
        }
        setIsUnclassifiedOpen(true);
        setTimeout(() => {
            unclassifiedPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
    };

    const handleAssignBundle = async (bundle: UnclassifiedBundle, target: { department: string; budgetItem: string }) => {
        const nextMappings = applyBundleMapping(itemMappingsRef.current, bundle, target);
        try {
            await persistItemMappings(nextMappings);
            showToast(`'${bundle.displayTitle}' ${bundle.count}건을 [${target.department}] ${target.budgetItem}에 연결했습니다.`);
        } catch {
            showToast('과목 연결을 서버에 저장하지 못했습니다. 다시 시도해 주세요.');
        }
    };

    const handleAssignRow = async (rowKey: string, t: BudgetTransaction, target: { department: string; budgetItem: string }) => {
        const label = `${t.approvalNo || t.date || '행'} (${t.amount.toLocaleString()}원)`;
        const nextMappings = applyRowOverride(itemMappingsRef.current, rowKey, target, label);
        try {
            await persistItemMappings(nextMappings);
            showToast(`${label}을 [${target.department}] ${target.budgetItem}에 연결했습니다.`);
        } catch {
            showToast('행 연결을 서버에 저장하지 못했습니다. 다시 시도해 주세요.');
        }
    };

    const createBudgetItemAndPersist = async (department: string, itemName: string) => {
        const created = appendNewBudgetItemToHierarchy<BudgetItem, BudgetPlan>({
            hierarchy: hierarchyData,
            plans: budgetPlansRef.current,
            year: selectedYear,
            department,
            itemName,
            configuredTeams,
        });
        setHierarchyData(created.tree);
        setBudgetPlans(created.plans);
        budgetPlansRef.current = created.plans;
        safeLocalStorage.setItem('budget_plans', JSON.stringify(created.plans));
        safeLocalStorage.setItem('budget_hierarchy', JSON.stringify(created.tree));
        if (selectedYear === LEGACY_PLAN_YEAR) {
            safeLocalStorage.setItem('budget_hierarchy_backup', JSON.stringify(created.tree));
        }
        if (apiClient.isAvailable()) {
            await Promise.all([
                apiClient.saveBudgetHierarchy(created.tree, selectedYear),
                apiClient.saveBudgetPlans(created.plans),
            ]);
            setTreeReadyYear(selectedYear);
        }
        setZeroBudgetHint(
            `'[${created.departmentName}] ${created.itemName}' 과목을 예산 금액 0원으로 만들었습니다. 예산 금액은 나중에 부서 선택 후 톱니바퀴(예산 과목 설정)나 계층 편집 모드에서 채워 주세요.`
        );
        return created;
    };

    const handleCreateItemForBundle = async (bundle: UnclassifiedBundle, department: string, itemName: string) => {
        try {
            const created = await createBudgetItemAndPersist(department, itemName);
            const nextMappings = applyBundleMapping(itemMappingsRef.current, bundle, {
                department: created.departmentName,
                budgetItem: created.itemName,
            });
            await persistItemMappings(nextMappings);
            showToast(`'[${created.departmentName}] ${created.itemName}' 과목을 만들고 ${bundle.count}건을 연결했습니다 (예산액 0원).`);
        } catch {
            showToast('새 과목 생성·연결 중 오류가 발생했습니다.');
        }
    };

    const handleCreateItemForRow = async (rowKey: string, t: BudgetTransaction, department: string, itemName: string) => {
        try {
            const created = await createBudgetItemAndPersist(department, itemName);
            const label = `${t.approvalNo || t.date || '행'} (${t.amount.toLocaleString()}원)`;
            const nextMappings = applyRowOverride(
                itemMappingsRef.current,
                rowKey,
                { department: created.departmentName, budgetItem: created.itemName },
                label
            );
            await persistItemMappings(nextMappings);
            showToast(`'[${created.departmentName}] ${created.itemName}' 과목을 만들고 해당 행을 연결했습니다 (예산액 0원).`);
        } catch {
            showToast('새 과목 생성·연결 중 오류가 발생했습니다.');
        }
    };

    const handleRemoveGroupRule = async (groupKey: string) => {
        const nextMappings = removeGroupRule(itemMappingsRef.current, groupKey);
        try {
            await persistItemMappings(nextMappings);
            showToast('과목 연결 규칙을 해제했습니다.');
        } catch {
            showToast('연결 규칙 해제 저장에 실패했습니다.');
        }
    };

    const handleRemoveRowOverride = async (rowKey: string) => {
        const nextMappings = removeRowOverride(itemMappingsRef.current, rowKey);
        try {
            await persistItemMappings(nextMappings);
            showToast('개별 행 연결을 해제했습니다.');
        } catch {
            showToast('개별 행 연결 해제 저장에 실패했습니다.');
        }
    };

    const handleLinkSpending = async (plan: ReconcilePlan, entryId: string, approvalNo: string) => {
        const entries = (plan.manualEntries || []).map(e => e.id === entryId ? { ...e, approvalNo } : e);
        try {
            await saveBudgetPlan(getPlanYear(plan), plan.department, plan.budgetItem, 'manualEntries', entries);
            showToast(approvalNo ? `품의 ${approvalNo}에 연결했습니다.` : '품의 연결을 해제했습니다.');
        } catch {
            return;
        }
    };
    const copySourceYear = useMemo(() => findLatestYearWithPlans(budgetPlans, selectedYear), [budgetPlans, selectedYear]);
    const hasSelectedYearPlans = selectedYearPlans.length > 0;
    const hasSelectedYearContent = hasSelectedYearPlans || hierarchyData.length > 0 || (isResolution && yearTransactions.length > 0);

    // 선택 연도에 계획이 없을 때 이전 해 과목 구조를 복사한다 (금액 0, 수기 빈 배열, 이월 없음)
    const handleCopyPlansToYear = async () => {
        if (copySourceYear == null) return;
        const sourceCount = countPlansForYear(budgetPlans, copySourceYear);
        if (!window.confirm(`${copySourceYear}년 과목 구조 ${sourceCount}개를 ${selectedYear}년으로 복사합니다. 금액은 0원으로 시작합니다.`)) return;
        const copied = copyPlansToYear(budgetPlans, copySourceYear, selectedYear);
        const newPlans = { ...budgetPlans, ...copied };
        setBudgetPlans(newPlans);
        safeLocalStorage.setItem('budget_plans', JSON.stringify(newPlans));
        if (apiClient.isAvailable()) {
            try {
                const source = await apiClient.getBudgetHierarchy(copySourceYear);
                const tree = withZeroAmounts(Array.isArray(source?.tree) ? source.tree : []);
                await apiClient.saveBudgetPlans(newPlans);
                await apiClient.saveBudgetHierarchy(tree, selectedYear);
                setHierarchyData(tree);
                setTreeReadyYear(selectedYear);
            } catch (e) {
                console.warn('[BudgetPage] 복사본 서버 저장 실패:', e);
                showToast('복사본을 서버에 저장하지 못했습니다. 다시 시도해 주세요.');
                return;
            }
        }
        showToast(`${selectedYear}년 과목 구조 ${Object.keys(copied).length}개를 복사했습니다.`);
    };

    const filteredData = useMemo(() => {
        if (activeTab !== 'history') return EMPTY_BUDGET_TRANSACTIONS;

        let data = yearHistoryTransactions.filter(t => {
            const resolved = isResolution && yearClassification ? yearClassification.resolvedByTransaction.get(t) : undefined;
            const effectiveDepartment = resolved?.cell?.department || t.department;
            const effectiveBudgetItem = resolved?.cell?.budgetItem || t.budgetItem;
            if (
                filter.department?.length &&
                !filter.department.some(dept => normalizeDepartmentName(dept, configuredTeams) === normalizeDepartmentName(effectiveDepartment, configuredTeams))
            ) {
                return false;
            }
            if (filter.startDate && (t.date || '') < filter.startDate) return false;
            if (filter.endDate && (t.date || '') > filter.endDate) return false;
            if (filter.budgetItem?.length && !filter.budgetItem.includes(normalizeBudgetItem(effectiveBudgetItem))) return false;

            if (historySearch) {
                const searchLower = historySearch.toLowerCase();
                return (
                    String(t.description ?? '').toLowerCase().includes(searchLower) ||
                    String(t.budgetItem ?? '').toLowerCase().includes(searchLower) ||
                    String(t.projectName ?? '').toLowerCase().includes(searchLower) ||
                    String(effectiveBudgetItem ?? '').toLowerCase().includes(searchLower) ||
                    String(t.writer ?? '').toLowerCase().includes(searchLower) ||
                    String(t.approvalNo ?? '').toLowerCase().includes(searchLower)
                );
            }
            return true;
        });

        if (!sortConfig.key) {
            data = [...data].sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
        }

        if (sortConfig.key) {
            data = [...data].sort((a, b) => {
                const aValue = (a as any)[sortConfig.key!];
                const bValue = (b as any)[sortConfig.key!];
                if (aValue < bValue) return sortConfig.direction === 'asc' ? -1 : 1;
                if (aValue > bValue) return sortConfig.direction === 'asc' ? 1 : -1;
                return 0;
            });
        }

        return data;
    }, [activeTab, yearHistoryTransactions, filter, historySearch, sortConfig, isResolution, yearClassification, configuredTeams]);

    const tableData = useMemo(() => {
        const filteredHierarchy = filter.department && filter.department.length > 0
            ? hierarchyData.filter(root =>
                filter.department!.some(team => normalizeDepartmentName(root.name, configuredTeams) === normalizeDepartmentName(team, configuredTeams))
            )
            : hierarchyData;

        const proposalSumsByCell = new Map<string, { total: number; q1: number; q2: number; q3: number; q4: number }>();
        if (!(isResolution && yearClassification)) {
            for (const t of yearProposalTransactions) {
                const normItem = normalizeBudgetItem(t.budgetItem);
                const normDept = normalizeDepartmentName(t.department, configuredTeams);
                const cellKey = `${normDept}\u0000${normItem}`;
                const amt = Number(t.amount) || 0;
                let sums = proposalSumsByCell.get(cellKey);
                if (!sums) {
                    sums = { total: 0, q1: 0, q2: 0, q3: 0, q4: 0 };
                    proposalSumsByCell.set(cellKey, sums);
                }
                sums.total += amt;
                if (t.quarter === 1) sums.q1 += amt;
                else if (t.quarter === 2) sums.q2 += amt;
                else if (t.quarter === 3) sums.q3 += amt;
                else if (t.quarter === 4) sums.q4 += amt;
            }
        }

        const flatList: any[] = [];

        const processItem = (item: BudgetItem, dept: string, hang: string, level: number): any => {
            const normName = normalizeBudgetItem(item.name);
            const normalizedDept = normalizeDepartmentName(dept, configuredTeams);

            const originalItemName = item.originalName || item.name;
            const planKey = resolvePlanKey(budgetPlans, selectedYear, dept, originalItemName);
            const plan = budgetPlans[planKey];
            const manualEntries = Array.isArray(plan?.manualEntries) ? plan.manualEntries : [];
            const ownAmount = resolveOwnAmount(plan, item.amount || 0, selectedYear === LEGACY_PLAN_YEAR);

            const manualExec = manualEntries.reduce((sum, e) => sum + (Number(e?.amount) || 0), 0);

            let pumiExec = 0;
            let pumiQ1 = 0;
            let pumiQ2 = 0;
            let pumiQ3 = 0;
            let pumiQ4 = 0;

            if (isResolution && yearClassification) {
                const itemTransactions = yearClassification.matchedByItemId.get(item.id) || [];
                for (const t of itemTransactions) {
                    const amt = Number(t.amount) || 0;
                    pumiExec += amt;
                    if (t.quarter === 1) pumiQ1 += amt;
                    else if (t.quarter === 2) pumiQ2 += amt;
                    else if (t.quarter === 3) pumiQ3 += amt;
                    else if (t.quarter === 4) pumiQ4 += amt;
                }
            } else {
                const sums = proposalSumsByCell.get(`${normalizedDept}\u0000${normName}`);
                if (sums) {
                    pumiExec = sums.total;
                    pumiQ1 = sums.q1;
                    pumiQ2 = sums.q2;
                    pumiQ3 = sums.q3;
                    pumiQ4 = sums.q4;
                }
            }

            let execution = resolveItemExecution(budgetDocType, manualExec, pumiExec);
            let q1 = pumiQ1;
            let q2 = pumiQ2;
            let q3 = pumiQ3;
            let q4 = pumiQ4;
            let pumiSum = pumiExec;

            let processedChildren;
            if (item.children && item.children.length > 0) {
                processedChildren = item.children.map((c: BudgetItem) => processItem(c, dept, hang, level + 1));
                execution += processedChildren.reduce((sum: number, c: any) => sum + (c.execution || 0), 0);
                pumiSum += processedChildren.reduce((sum: number, c: any) => sum + (c.pumiSum || 0), 0);
                q1 += processedChildren.reduce((sum: number, c: any) => sum + (c.q1 || 0), 0);
                q2 += processedChildren.reduce((sum: number, c: any) => sum + (c.q2 || 0), 0);
                q3 += processedChildren.reduce((sum: number, c: any) => sum + (c.q3 || 0), 0);
                q4 += processedChildren.reduce((sum: number, c: any) => sum + (c.q4 || 0), 0);
            }

            const childAmounts: number[] = (processedChildren || []).map((c: any) => c.amount);
            const rolledAmount = rollupAmount(ownAmount, childAmounts);
            const isAmountDerivedFromChildren = childAmounts.length > 0;

            return {
                ...item,
                amount: rolledAmount,
                ownAmount,
                hasPlan: !!plan,
                isAmountDerivedFromChildren,
                key: item.id,
                level,
                dept,
                hang,
                originalName: item.originalName || item.name,
                execution,
                pumiSum,
                q1, q2, q3, q4,
                children: processedChildren,
                manualTotal: manualExec,
                ...balanceAndRatio(rolledAmount, execution)
            };
        };

        const summarizeGroup = (items: any[]) => {
            const sumOf = (field: string) => items.reduce((sum: number, item: any) => sum + (item[field] || 0), 0);
            const amount = sumOf('amount');
            const execution = sumOf('execution');
            return {
                amount,
                execution,
                pumiSum: sumOf('pumiSum'),
                q1: sumOf('q1'), q2: sumOf('q2'), q3: sumOf('q3'), q4: sumOf('q4'),
                ...balanceAndRatio(amount, execution)
            };
        };

        const hiddenBaseKeySet = new Set(normalizeHiddenItemKeys(hiddenItems));
        const isLeafHidden = (item: BudgetItem, deptName: string) => {
            if (item.children && item.children.length > 0) return false;
            const originalItemName = item.originalName || item.name;
            const planKey = resolvePlanKey(budgetPlans, selectedYear, deptName, originalItemName);
            if (planKey && budgetPlans[planKey]) return false;
            const baseKey = toBudgetKeyNoYear(deptName, originalItemName);
            return Boolean(baseKey && hiddenBaseKeySet.has(baseKey));
        };

        filteredHierarchy.forEach(deptNode => {
            const groups = (deptNode.children || []).filter(c => c.type === 'hang');

            groups.forEach(group => {
                const groupItems = (group.children || []).filter(
                    c => c.type !== 'hang' && c.type !== 'root' && !isLeafHidden(c, deptNode.name)
                );
                const processedItems = groupItems.map(item => processItem(item, deptNode.name, group.name, 1));

                flatList.push({
                    id: group.id,
                    key: `group-${group.id}`,
                    type: 'group-header',
                    name: group.name,
                    dept: deptNode.name,
                    itemCount: groupItems.length,
                    ...summarizeGroup(processedItems),
                    level: 0
                });

                const flatten = (items: any[]) => {
                    items.forEach(item => {
                        flatList.push(item);
                        if (expandedRowKeys.includes(item.id) && item.children && item.children.length > 0) {
                            flatten(item.children);
                        }
                    });
                };
                flatten(processedItems);
            });

            const looseMoks = (deptNode.children || []).filter(
                c => c.type !== 'hang' && c.type !== 'root' && !isLeafHidden(c, deptNode.name)
            );
            const processedLoose = looseMoks.map(item => processItem(item, deptNode.name, '미지정', 1));

            if (looseMoks.length > 0 || (groups.length === 0 && looseMoks.length === 0)) {
                flatList.push({
                    id: `loose-${deptNode.id}`,
                    key: `loose-${deptNode.id}`,
                    type: 'group-header',
                    name: customGroupNames[deptNode.id] ?? '미지정',
                    dept: deptNode.name,
                    itemCount: looseMoks.length,
                    ...summarizeGroup(processedLoose),
                    isLoose: true,
                    parentId: deptNode.id,
                    level: 0
                });

                const flatten = (items: any[]) => {
                    items.forEach(item => {
                        flatList.push(item);
                        if (expandedRowKeys.includes(item.id) && item.children && item.children.length > 0) {
                            flatten(item.children);
                        }
                    });
                };
                flatten(processedLoose);
            }
        });

        return flatList;
    }, [hierarchyData, yearProposalTransactions, filter.department, budgetPlans, hiddenItems, expandedRowKeys, customGroupNames, selectedYear, budgetDocType, isResolution, yearClassification, configuredTeams]);

    // Selection Logic
    const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.checked) {
            setSelectedItems(new Set(tableData.map(row => row.id)));
        } else {
            setSelectedItems(new Set());
        }
    };

    const handleSelectItem = (id: string) => {
        const newSelected = new Set(selectedItems);
        if (newSelected.has(id)) {
            newSelected.delete(id);
        } else {
            newSelected.add(id);
        }
        setSelectedItems(newSelected);
    };

    const selectedSummary = useMemo(() => {
        if (selectedItems.size === 0) return { totalBudget: 0, totalSpent: 0, totalDrafts: 0, balance: 0, ratio: 0 };

        let totalBudget = 0;
        let totalSpent = 0;
        let totalDrafts = 0;

        tableData.forEach(row => {
            if (selectedItems.has(row.id)) {
                totalBudget += (row.amount || 0);
                totalSpent += (row.execution || 0);
                totalDrafts += (row.pumiSum || 0);
            }
        });

        const balance = totalBudget - totalSpent;
        const ratio = totalBudget > 0 ? (totalSpent / totalBudget) * 100 : 0;

        return { totalBudget, totalSpent, totalDrafts, balance, ratio };
    }, [selectedItems, tableData]);

    const totalSummary = useMemo(
        () => computeBudgetSummaryTotals(tableData, isResolution ? visibleUnclassified.amount : 0),
        [tableData, isResolution, visibleUnclassified.amount]
    );


    const applyLocalTransactions = (
        nextTransactions: BudgetTransaction[],
        nextUploadDate: string | null,
        cacheSync?: { allServerYears?: Iterable<number>; markYears?: Iterable<number> },
    ) => {
        setUploadDate(nextUploadDate);
        extraProposalInFlightRef.current.clear();
        if (extraProposalsByYear.size > 0) {
            setExtraProposalsByYear(new Map());
        }
        if (yearCacheRef.current) {
            if (cacheSync?.allServerYears) {
                yearCacheRef.current.replaceWithAllServerTransactions(nextTransactions, cacheSync.allServerYears);
            } else {
                yearCacheRef.current.replaceLocalTransactions(nextTransactions, cacheSync?.markYears);
            }
            return;
        }
        setTransactions(nextTransactions);
        scheduleTransactionsLocalStorageSync(nextTransactions, loadedYearsRef.current);
    };

    const applyLocalPlans = (nextPlans: Record<string, BudgetPlan>) => {
        setBudgetPlans(nextPlans);
        budgetPlansRef.current = nextPlans;
        safeLocalStorage.setItem('budget_plans', JSON.stringify(nextPlans));
    };

    const canMutateTransaction = (t: BudgetTransaction) => canEditBudget || t.type === '수기입력';

    const handleClearYearTransactions = async () => {
        if (isClearingTransactions || (yearTransactions.length === 0 && yearManualEntryCount === 0)) return;
        const confirmMessage = buildClearYearConfirmMessage(
            selectedYear,
            yearTransactions.length,
            yearManualEntryCount,
            docLabels.docShortName,
        );
        if (!window.confirm(confirmMessage)) {
            return;
        }
        setIsClearingTransactions(true);
        try {
            const result = await clearYearTransactionsWorkflow<BudgetPlan>({
                transactions,
                plans: budgetPlansRef.current,
                selectedYear,
                uploadDate,
                uploaderName: currentUser.name,
                customEmojis,
                customGroupNames,
                unloadedTransactionCount,
                applyLocal: applyLocalTransactions,
                applyLocalPlans,
                api: apiClient.isAvailable()
                    ? {
                        fetchAllTransactions: () => apiClient.getBudgetTransactions(),
                        saveTransactions: (txs) => apiClient.saveBudgetTransactions(txs),
                        patchPlan: (key, plan, expectedVersion) => apiClient.patchBudgetPlan(key, plan, expectedVersion),
                        saveMetadata: (meta) => apiClient.saveBudgetMetadata(meta),
                    }
                    : null,
            });
            if (result.ok) {
                if (apiClient.isAvailable()) {
                    const prevKnownYears = [...Object.keys(serverTransactionCountsRef.current).map(Number), selectedYear];
                    const nextCounts = summarizeTransactionCountsByYear(result.transactions);
                    serverTransactionCountsRef.current = nextCounts;
                    setServerTransactionCounts(nextCounts);
                    yearCacheRef.current?.replaceWithAllServerTransactions(result.transactions, prevKnownYears);
                } else {
                    yearCacheRef.current?.replaceLocalTransactions(result.transactions, [selectedYear]);
                }
                setZeroBudgetHint(null);
            }
            showToast(result.message);
        } finally {
            setIsClearingTransactions(false);
        }
    };

    const handleDeleteTransaction = async (t: BudgetTransaction) => {
        if (!canMutateTransaction(t) || mutatingTransactionId === t.id || isClearingTransactions) return;
        const summaryLabel = `${t.description || t.approvalNo || '항목'} (${t.amount.toLocaleString()}원)`;
        if (!window.confirm(`선택한 내역 '${summaryLabel}'을(를) 삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`)) {
            return;
        }
        setMutatingTransactionId(t.id);
        try {
            const result = await deleteTransactionWorkflow<BudgetPlan>({
                transactions,
                plans: budgetPlansRef.current,
                unloadedTransactionCount,
                targetId: t.id,
                uploadDate,
                customEmojis,
                customGroupNames,
                applyLocal: applyLocalTransactions,
                api: apiClient.isAvailable()
                    ? {
                        deleteTransaction: (id) => apiClient.deleteBudgetTransaction(id),
                        saveMetadata: canEditBudget ? (meta) => apiClient.saveBudgetMetadata(meta) : undefined,
                    }
                    : null,
            });
            showToast(result.message);
        } finally {
            setMutatingTransactionId(null);
        }
    };

    const openEditTransactionModal = (t: BudgetTransaction) => {
        if (!canMutateTransaction(t)) return;
        setEditingTransaction({
            id: t.id,
            approvalNo: t.approvalNo || '',
            draft: {
                date: t.date || '',
                writer: t.writer || '',
                department: t.department || '공통',
                budgetItem: t.budgetItem || '',
                description: t.description || '',
                vendor: t.vendor || '',
                amount: t.amount,
            },
        });
        setEditAmountText(String(t.amount));
    };

    const handleSaveTransactionEdit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingTransaction || mutatingTransactionId === editingTransaction.id) return;
        const parsedAmount = parseAmount(editAmountText);
        const draft: BudgetTransactionEditDraft = {
            ...editingTransaction.draft,
            amount: parsedAmount,
        };
        setMutatingTransactionId(editingTransaction.id);
        try {
            const result = await updateTransactionWorkflow({
                transactions,
                targetId: editingTransaction.id,
                draft,
                uploadDate,
                applyLocal: applyLocalTransactions,
                api: apiClient.isAvailable()
                    ? {
                        updateTransaction: (id, changes, expectedVersion) =>
                            apiClient.updateBudgetTransaction(id, changes, expectedVersion),
                    }
                    : null,
            });
            showToast(result.message);
            if (result.ok) {
                setEditingTransaction(null);
            }
        } finally {
            setMutatingTransactionId(null);
        }
    };

    const filteredTotalAmount = useMemo(() => {
        return filteredData.reduce((sum, t) => sum + t.amount, 0);
    }, [filteredData]);

    const handleManualTransactionSave = async (entries: ManualEntry[]) => {
        const entry = firstFilledEntry(entries);
        if (!entry) return;
        const dateFields = deriveTransactionDateFields(entry.date, { year: selectedYear });
        const nowTs = Date.now();
        const newTransaction: BudgetTransaction = {
            id: `manual_${nowTs}`,
            approvalNo: `MANUAL-${nowTs}`,
            type: '수기입력',
            description: entry.description,
            amount: Number(entry.amount),
            balance: 0,
            resolutionLink: '',
            projectCode: '',
            projectName: '',
            fundingSource: '',
            budgetItem: '',
            approvalStatus: '완료',
            writer: entry.writer,
            date: dateFields.date,
            year: dateFields.year,
            month: dateFields.month,
            quarter: dateFields.quarter,
            vendor: '',
            department: '공통'
        };

        const prevTransactions = transactions;
        const optimisticTransactions = [newTransaction, ...transactions];
        applyLocalTransactions(optimisticTransactions, uploadDate);

        if (apiClient.isAvailable()) {
            try {
                const res = await apiClient.createBudgetTransaction(newTransaction);
                if (res?.data) {
                    applyLocalTransactions([res.data, ...prevTransactions], uploadDate);
                }
            } catch (error) {
                applyLocalTransactions(prevTransactions, uploadDate);
                throw error;
            }
        }
        showToast('지출 내역이 추가되었습니다.');
        setTransactionModalOpen(false);
    };

    const savePreset = () => {
        const name = prompt('프리셋 이름을 입력하세요:');
        if (!name) return;
        const newPreset: BudgetPreset = {
            id: `preset_${Date.now()}`,
            name,
            description: '',
            filter: { ...filter },
            creator: currentUser.name,
            createdAt: new Date().toISOString(),
            scope: 'all'
        };
        const updatedPresets = [...presets, newPreset];
        setPresets(updatedPresets);
        safeLocalStorage.setItem('budget_presets', JSON.stringify(updatedPresets));
        showToast('프리셋이 저장되었습니다.');
    };

    const loadPreset = (preset: BudgetPreset) => {
        setFilter(preset.filter);
        showToast(`'${preset.name}' 필터가 적용되었습니다.`);
    };

    return (
        <div className="flex-1 h-full flex flex-col bg-[#f5f5f7] font-sans text-gray-900 overflow-hidden min-h-0">
            {/* Header */}
            <div className="bg-white/80 backdrop-blur-md border-b border-gray-200 p-[21px] shrink-0 z-10">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-4 md:mb-6 gap-4">
                    <div className="flex items-center gap-4">
                        <div className="w-12 h-12 bg-black text-white rounded-xl flex items-center justify-center shadow-lg shrink-0">
                            <Calculator size={24} strokeWidth={2.5} />
                        </div>
                        <div>
                            <h1 className="text-2xl md:text-3xl font-black tracking-tighter text-black leading-none">
                                예산관리
                            </h1>
                            <p className="text-[10px] md:text-xs font-bold text-gray-400 tracking-widest mt-1 uppercase">
                                {getOrgShortName().trim() ? `${getOrgShortName().trim()} Management` : 'Budget Management'}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 w-full md:w-auto justify-end">
                        <div className="flex flex-col items-end gap-1 mr-1">
                            <span
                                data-testid="budget-doc-counts"
                                className="px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-slate-800 text-xs font-bold font-mono tabular-nums whitespace-nowrap"
                            >
                                품의 {yearProposalTransactions.length.toLocaleString()}건 · 결의 {yearResolutionTransactions.length.toLocaleString()}건
                            </span>
                            {isLoadingData ? (
                                <span className="flex items-center gap-1 text-blue-600 text-xs font-bold">
                                    <span className="w-1.5 h-1.5 bg-blue-600 rounded-full animate-pulse"></span>
                                    Loading...
                                </span>
                            ) : (
                                uploadDate && (
                                    <span className="text-[10px] md:text-[11px] font-bold text-gray-500 text-right">
                                        Last Update: <span className="text-black">{uploadDate}</span>
                                    </span>
                                )
                            )}
                        </div>

                        {canEditBudget && (yearTransactions.length > 0 || yearManualEntryCount > 0) && (
                            <button
                                type="button"
                                data-testid="budget-clear-button"
                                disabled={isClearingTransactions || isLoading || isLoadingData}
                                onClick={handleClearYearTransactions}
                                title={`${selectedYear}년 예산 내역 초기화`}
                                className="px-3 py-2 md:px-3.5 md:py-2.5 bg-red-50 text-red-600 text-[10px] md:text-xs font-bold rounded-lg hover:bg-red-100 transition-all flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                            >
                                <Trash2 size={15} />
                                <span>{isClearingTransactions ? '초기화 중...' : 'CLEAR'}</span>
                            </button>
                        )}

                        {canEditBudget && (
                            <button
                                type="button"
                                onClick={() => {
                                    const rows = buildBudgetUploadSampleRows(selectedYear, budgetDocType);
                                    const worksheet = XLSX.utils.aoa_to_sheet(rows);
                                    worksheet['!cols'] = [
                                        { wch: 16 }, { wch: 10 }, { wch: 28 }, { wch: 12 }, { wch: 12 },
                                        { wch: 10 }, { wch: 10 }, { wch: 22 }, { wch: 10 }, { wch: 16 },
                                        { wch: 8 }, { wch: 10 }, { wch: 10 },
                                    ];
                                    const workbook = XLSX.utils.book_new();
                                    XLSX.utils.book_append_sheet(workbook, worksheet, docLabels.sampleSheetName);
                                    XLSX.writeFile(workbook, docLabels.sampleFileName);
                                    showToast(docLabels.sampleDownloadToast);
                                }}
                                className="px-3 py-2 md:px-3.5 md:py-2.5 bg-white border border-gray-200 text-gray-700 font-bold text-xs rounded-lg hover:bg-gray-50 transition-all flex items-center gap-1.5 whitespace-nowrap"
                                title={docLabels.sampleButtonTitle}
                            >
                                <Download size={15} />
                                <span>샘플 양식</span>
                            </button>
                        )}

                        {canEditBudget && (
                            <>
                                <label
                                    data-testid="upload-proposal-button"
                                    className="group relative overflow-hidden rounded-lg bg-black px-3.5 py-2 md:px-4 md:py-2.5 text-white font-bold text-xs transition-all hover:bg-gray-800 hover:shadow-md cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                                >
                                    <Upload size={15} />
                                    <span>품의 업로드</span>
                                    <input
                                        type="file"
                                        data-testid="upload-proposal-input"
                                        accept=".xlsx, .xls"
                                        onChange={(e) => handleFileUpload(e, 'proposal')}
                                        className="hidden"
                                        disabled={isLoading || isLoadingData}
                                    />
                                </label>
                                <label
                                    data-testid="upload-resolution-button"
                                    className="group relative overflow-hidden rounded-lg bg-slate-800 px-3.5 py-2 md:px-4 md:py-2.5 text-white font-bold text-xs transition-all hover:bg-slate-700 hover:shadow-md cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                                >
                                    <Upload size={15} />
                                    <span>지출결의 업로드</span>
                                    <input
                                        type="file"
                                        data-testid="upload-resolution-input"
                                        accept=".xlsx, .xls"
                                        onChange={(e) => handleFileUpload(e, 'resolution')}
                                        className="hidden"
                                        disabled={isLoading || isLoadingData}
                                    />
                                </label>
                            </>
                        )}
                    </div>
                </div>

                <div className="flex flex-col md:flex-row md:flex-wrap justify-between items-start md:items-end gap-3">
                    <div className="flex bg-gray-100 p-1 rounded-xl w-full md:w-auto shrink-0" role="group" aria-label="연도 선택">
                        {yearOptions.map(y => (
                            <button
                                key={y}
                                onClick={() => handleYearChange(y)}
                                className={`flex-1 md:flex-none px-[13px] py-[8px] text-[13px] font-bold rounded-lg transition-all duration-300 ${y === selectedYear ? 'bg-white text-black shadow-md scale-100 md:scale-105' : 'text-gray-500 hover:text-gray-900'}`}
                            >
                                {y}년
                            </button>
                        ))}
                    </div>
                    <div className="flex bg-gray-100 p-1 rounded-xl w-full md:w-auto shrink-0 max-w-full overflow-x-auto no-scrollbar">
                        <button
                            onClick={() => setActiveTab('status')}
                            className={`flex-1 md:flex-none px-[13px] py-[8px] text-[13px] font-bold rounded-lg transition-all duration-300 ${activeTab === 'status' ? 'bg-white text-black shadow-md scale-100 md:scale-105' : 'text-gray-500 hover:text-gray-900'}`}
                        >
                            예산 현황
                        </button>
                        <button
                            onClick={() => {
                                setActiveTab('history');
                                // Clear sub-item filter to show all history by default
                                if (filter.budgetItem?.length) {
                                    setFilter(prev => ({ ...prev, budgetItem: [] }));
                                }
                            }}
                            className={`flex-1 md:flex-none px-[13px] py-[8px] text-[13px] font-bold rounded-lg transition-all duration-300 ${activeTab === 'history' ? 'bg-white text-black shadow-md scale-100 md:scale-105' : 'text-gray-500 hover:text-gray-900'}`}
                        >
                            {docLabels.historyTab} <span className="ml-1 opacity-50 text-[10px]">({yearHistoryTransactions.length.toLocaleString()})</span>
                        </button>
                        {!isResolution && (
                            <button
                                onClick={() => setActiveTab('reconcile')}
                                className={`flex-1 md:flex-none px-[13px] py-[8px] text-[13px] font-bold rounded-lg transition-all duration-300 ${activeTab === 'reconcile' ? 'bg-white text-black shadow-md scale-100 md:scale-105' : 'text-gray-500 hover:text-gray-900'}`}
                            >
                                품의 검수 {reconcileIssueCount > 0 && <span className="ml-1 px-1.5 rounded-full bg-rose-500 text-white text-[10px]">{reconcileIssueCount.toLocaleString()}</span>}
                            </button>
                        )}
                    </div>

                    <div className="flex items-center gap-2 w-full md:w-auto min-w-0 overflow-x-auto pb-1 md:pb-0 no-scrollbar">
                        <div className="flex gap-1">
                            <button
                                onClick={() => setFilter({ ...filter, department: undefined })}
                                className={`px-[13px] py-[8px] rounded-lg text-[13px] font-bold uppercase tracking-wider transition-all whitespace-nowrap ${!filter.department || filter.department.length === 0 ? 'bg-black text-white' : 'bg-white text-gray-500 hover:bg-gray-100'}`}
                            >
                                ALL
                            </button>
                            {budgetTeams.map(team => (
                                <button
                                    key={team}
                                    onClick={() => setFilter({ ...filter, department: [team] })}
                                    className={`px-[13px] py-[8px] rounded-lg text-[13px] font-bold uppercase tracking-wider transition-all whitespace-nowrap ${filter.department?.includes(team) && filter.department.length === 1 ? 'bg-black text-white' : 'bg-white text-gray-500 hover:bg-gray-100'}`}
                                >
                                    {team}
                                </button>
                            ))}
                            <div className="flex items-center gap-2 bg-white px-3 py-1.5 md:py-2 rounded-lg border border-gray-200">
                                <span className="text-[10px] md:text-xs font-bold text-gray-500 whitespace-nowrap">기간 필터</span>
                                <input
                                    type="date"
                                    value={filter.startDate || ''}
                                    onChange={e => setFilter({ ...filter, startDate: e.target.value })}
                                    className="bg-transparent text-[10px] md:text-xs font-bold text-gray-700 outline-none w-24 md:w-auto"
                                />
                                <span className="text-gray-400">~</span>
                                <input
                                    type="date"
                                    value={filter.endDate || ''}
                                    onChange={e => setFilter({ ...filter, endDate: e.target.value })}
                                    className="bg-transparent text-[10px] md:text-xs font-bold text-gray-700 outline-none w-24 md:w-auto"
                                />
                            </div>

                            {/* Settings Button - Only visible when a specific department is selected AND in Status tab */}
                            {activeTab === 'status' && filter.department && filter.department.length === 1 && (
                                <button
                                    onClick={() => setItemSelectionModal({ isOpen: true, department: filter.department![0] })}
                                    className="p-2 md:p-2.5 rounded-lg bg-white text-gray-400 hover:text-black transition-all hover:bg-gray-50 border border-gray-200"
                                    title="예산 과목 설정"
                                >
                                    <Settings size={18} className="md:w-5 md:h-5" />
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div >

                {/* Content */}
                <div className="flex-1 flex overflow-hidden p-[21px] gap-[21px] relative">
                    {!isResolution && activeTab === 'reconcile' &&
                        <BudgetReconcileTab
                            year={selectedYear}
                            result={reconcileResult}
                            departments={filter.department}
                            savingProposalId={oneClickSavingId}
                            onEnterProposal={handleOneClickManualEntry}
                            onLinkSpending={handleLinkSpending}
                        />
                    }
                    {activeTab === 'status' &&
                        <div className="flex-1 flex flex-col gap-4 overflow-hidden min-h-0">
                            {/* Hierarchy Control Bar */}
                            <div className="bg-white rounded-[24px] p-[21px] shadow-sm border border-gray-100 flex items-center justify-between z-20">
                                <div className="flex items-center gap-3">
                                    {!canEditBudget && (
                                        <span className="text-xs font-bold text-gray-500">{docLabels.readOnlyNotice}</span>
                                    )}
                                    <div className={`${canEditBudget ? 'flex' : 'hidden'} items-center gap-2 bg-gray-50 px-3 py-1.5 rounded-lg border border-gray-200`}>
                                        <div className={`w-2 h-2 rounded-full ${isHierarchyEditMode ? 'bg-green-500 animate-pulse' : 'bg-gray-300'}`} />
                                        <span className="text-xs font-bold text-gray-600">계층 편집 모드</span>
                                        <button
                                            data-testid="toggle-hierarchy-edit-mode"
                                            onClick={() => (isHierarchyEditMode ? handleCancelHierarchyEdit() : enterHierarchyEditMode())}
                                            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none ${isHierarchyEditMode ? 'bg-black' : 'bg-gray-200'}`}
                                        >
                                            <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${isHierarchyEditMode ? 'translate-x-5' : 'translate-x-0.5'}`} />
                                        </button>
                                    </div>

                                    {isHierarchyEditMode && (
                                        <>
                                            <div className="h-6 w-[1px] bg-gray-200 mx-1" />
                                            <HButton variant="ghost" onClick={handleUndo} disabled={undoStack.length === 0} title="되돌리기 (Ctrl+Z)">
                                                <RotateCcw size={14} />
                                            </HButton>
                                            <HButton variant="ghost" onClick={handleRedo} disabled={redoStack.length === 0} title="다시실행 (Ctrl+Y)">
                                                <RotateCw size={14} />
                                            </HButton>
                                            <HButton variant="primary" onClick={handleSaveHierarchy} className="ml-2">
                                                <Save size={14} /> 저장
                                            </HButton>
                                            <HButton variant="secondary" onClick={handleCancelHierarchyEdit}>
                                                취소
                                            </HButton>
                                            <div className="h-6 w-[1px] bg-gray-200 mx-1" />
                                            <HButton 
                                                variant="ghost" 
                                                onClick={() => {
                                                    if (isHierarchyEditMode) {
                                                        const snap = captureCurrentEditSnapshot('Select Budget Items');
                                                        setUndoStack(prev => [snap, ...prev].slice(0, 20));
                                                        setRedoStack([]);
                                                    }
                                                    setItemSelectionModal({ 
                                                        isOpen: true, 
                                                        department: filter.department?.[0] || '공통' 
                                                    });
                                                }} 
                                                title={docLabels.importFromHistoryTitle}
                                            >
                                                <Settings size={14} />
                                            </HButton>
                                            <div className="h-6 w-[1px] bg-gray-200 mx-1" />
                                            <HButton variant="secondary" onClick={handleAddHierarchyGroup} className="bg-blue-50 text-blue-600 hover:bg-blue-100 border-blue-100">
                                                <Plus size={14} className="mr-1" /> 그룹 추가
                                            </HButton>
                                        </>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
                                    <HButton variant="secondary" onClick={() => {
                                        const allIds: string[] = [];
                                        const collectIds = (items: BudgetItem[]) => {
                                            items.forEach(item => {
                                                if (item.children && item.children.length > 0) {
                                                    allIds.push(item.id);
                                                    collectIds(item.children);
                                                }
                                            });
                                        };
                                        collectIds(hierarchyData);
                                        setExpandedRowKeys(allIds);
                                    }}>
                                        전체 펼치기
                                    </HButton>
                                    <HButton variant="ghost" onClick={() => setExpandedRowKeys([])}>
                                        전체 접기
                                    </HButton>
                                </div>
                            </div>

                            {!hasSelectedYearContent && !isLoadingData && !isLoadingHierarchy && !isLoadingPlans ? (
                                <div className="bg-white rounded-[24px] p-[21px] shadow-sm border border-gray-100 flex flex-col items-center justify-center text-center gap-3 py-16">
                                    <Calculator size={40} className="text-gray-300" />
                                    <p className="text-lg font-black text-gray-800">{selectedYear}년 예산이 아직 없습니다.</p>
                                    <p className="text-sm font-bold text-gray-500">
                                        {copySourceYear != null
                                            ? `${copySourceYear}년 과목 구조를 복사해서 ${selectedYear}년을 시작할 수 있습니다. 금액은 0원부터 시작합니다.`
                                            : docLabels.emptyYearHint}
                                    </p>
                                    {copySourceYear != null && canEditBudget && (
                                        <button
                                            onClick={handleCopyPlansToYear}
                                            className="mt-2 px-6 py-2.5 bg-black text-white text-sm font-bold rounded-xl hover:bg-gray-800 transition-all shadow-lg active:scale-95"
                                        >
                                            {copySourceYear}년 과목 구조 복사하기
                                        </button>
                                    )}
                                </div>
                            ) : (
                            <>
                            {!hasSelectedYearPlans && copySourceYear != null && canEditBudget && (
                                <div className="bg-white rounded-2xl px-5 py-3 shadow-sm border border-gray-100 flex items-center justify-between gap-3 shrink-0">
                                    <span className="text-xs font-bold text-gray-600">
                                        {copySourceYear}년 과목 구조를 복사해서 {selectedYear}년 예산을 시작할 수 있습니다.
                                    </span>
                                    <button
                                        type="button"
                                        onClick={handleCopyPlansToYear}
                                        className="px-4 py-1.5 bg-black text-white text-xs font-bold rounded-lg hover:bg-gray-800"
                                    >
                                        {copySourceYear}년 과목 구조 복사하기
                                    </button>
                                </div>
                            )}

                            {isResolution && yearClassification && (
                                <ResolutionUnclassifiedPanel
                                    year={selectedYear}
                                    totalCount={yearClassification.totalCount}
                                    matchedCount={yearClassification.matchedCount}
                                    unclassifiedCount={yearClassification.unclassifiedCount}
                                    unclassifiedAmount={yearClassification.unclassifiedAmount}
                                    bundles={visibleUnclassified.bundles}
                                    cells={hierarchyCells}
                                    budgetTeams={budgetTeams}
                                    mappings={itemMappings}
                                    canEditBudget={canEditBudget}
                                    isOpen={isUnclassifiedOpen}
                                    onToggleOpen={() => setIsUnclassifiedOpen(prev => !prev)}
                                    onViewUnclassified={handleFocusUnclassified}
                                    onAssignBundle={handleAssignBundle}
                                    onCreateItemForBundle={handleCreateItemForBundle}
                                    onAssignRow={handleAssignRow}
                                    onCreateItemForRow={handleCreateItemForRow}
                                    onRemoveGroupRule={handleRemoveGroupRule}
                                    onRemoveRowOverride={handleRemoveRowOverride}
                                    onEditTransaction={canEditBudget ? openEditTransactionModal : undefined}
                                    onDeleteTransaction={canEditBudget ? handleDeleteTransaction : undefined}
                                    zeroBudgetHint={zeroBudgetHint}
                                    onDismissZeroBudgetHint={() => setZeroBudgetHint(null)}
                                    panelRef={unclassifiedPanelRef}
                                />
                            )}

                            <div className="bg-white rounded-[24px] p-[21px] shadow-sm border border-gray-100 flex-none z-10 hidden md:block">
                                <div className="flex items-center justify-between gap-4 mb-4 pb-4 border-b border-gray-100">
                                    <div className="flex items-center gap-4">
                                        <h2 className="text-lg font-black text-gray-800 flex items-center gap-2">
                                            <PieChart className="text-black" size={20} />
                                            {filter.department ? (filter.department.length === 1 ? filter.department[0] : '선택 부서') : '전체 예산'} 현황
                                        </h2>
                                        <span className="text-xs font-bold px-2 py-1 rounded-full bg-gray-100 text-gray-400">
                                            {tableData.length}개 항목 표시 중
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2 text-sm">
                                        <span className="text-gray-400 font-bold">잔액 합계:</span>
                                        <span className="font-mono font-bold text-blue-600 text-lg">
                                            {totalSummary.balance.toLocaleString()}
                                        </span>
                                        <span className="text-gray-300 mx-2">|</span>
                                        <span className="text-gray-400 font-bold">집행률:</span>
                                        <span className={`font-mono font-bold ${totalSummary.ratio > 90 ? 'text-red-500' : 'text-green-500'}`}>
                                            {totalSummary.ratio.toFixed(1)}%
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-4 gap-[13px]">
                                    <div className="bg-gray-50 flex flex-col p-[21px] rounded-xl">
                                        <span className="text-xs font-bold mb-1 text-gray-400">총 예산액</span>
                                        <span className="text-lg font-black font-mono tracking-tight">{totalSummary.totalBudget.toLocaleString()}</span>
                                    </div>
                                    <div className="bg-gray-50 flex flex-col p-[21px] rounded-xl">
                                        <span className="text-xs font-bold mb-1 text-gray-400">총 지출액</span>
                                        <span className="text-lg font-black font-mono tracking-tight text-red-500" data-testid="summary-total-spent">
                                            {totalSummary.totalSpent.toLocaleString()}
                                        </span>
                                        {isResolution && totalSummary.unclassifiedSpent > 0 && (
                                            <span className="text-[11px] font-bold text-amber-700 mt-0.5">
                                                미분류 지출 {totalSummary.unclassifiedSpent.toLocaleString()}원 포함
                                            </span>
                                        )}
                                    </div>
                                    <div className="bg-gray-50 flex flex-col p-[21px] rounded-xl">
                                        <span className="text-xs font-bold mb-1 text-gray-400">잔액</span>
                                        <span className="text-lg font-black font-mono tracking-tight text-blue-600">{totalSummary.balance.toLocaleString()}</span>
                                    </div>
                                    <div className="bg-gray-50 flex flex-col p-[21px] rounded-xl">
                                        <span className="text-xs font-bold mb-1 text-gray-400">집행률</span>
                                        <div className="flex items-end gap-2">
                                            <span className={`text-lg font-black font-mono tracking-tight ${totalSummary.ratio > 90 ? 'text-red-500' : 'text-green-500'}`}>
                                                {totalSummary.ratio.toFixed(1)}%
                                            </span>
                                            <div className="flex-1 h-2 bg-gray-200 rounded-full mb-1.5 overflow-hidden">
                                                <div
                                                    className={`h-full rounded-full ${totalSummary.ratio > 90 ? 'bg-red-500' : 'bg-green-500'}`}
                                                    style={{ width: `${Math.min(totalSummary.ratio, 100)}%` }}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Main Budget Table */}
                            <div className="flex-1 flex flex-col budget-management-wrapper custom-scrollbar min-h-0">
                                <HCard className="flex-1 flex flex-col border-none shadow-sm bg-white overflow-hidden mb-6">
                                    <div
                                        className="flex-1 min-h-0 overflow-x-auto custom-scrollbar pb-6"
                                        style={{ maxHeight: 'calc(100vh - 160px)', overflowY: 'auto' }}
                                    >
                                        <table className="w-full text-sm border-collapse min-w-[1000px]">
                                            <thead className="bg-gray-50 sticky top-0 z-10 shadow-sm">
                                                <tr>
                                                    <th className="px-4 py-3 text-left font-bold text-gray-500 whitespace-nowrap w-[clamp(280px,calc((100vh-32px)*0.382),560px)]" style={{ width: 'clamp(280px, calc((100vh - 32px) * 0.382), 560px)' }}>예산 항목</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-500 whitespace-nowrap w-[12%]">예산액</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-500 whitespace-nowrap w-[12%]">지출액</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-500 whitespace-nowrap w-[12%]">잔액</th>
                                                    <th className="px-4 py-3 text-center font-bold text-gray-500 whitespace-nowrap w-[8%]">집행률</th>
                                                    <th className="px-4 py-3 text-center font-bold text-gray-500 whitespace-nowrap w-[6%]">관리</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-400 text-xs w-[6%]">1Q</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-400 text-xs w-[6%]">2Q</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-400 text-xs w-[6%]">3Q</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-400 text-xs w-[6%]">4Q</th>
                                                    <th className="px-4 py-3 text-right font-bold text-gray-500 whitespace-nowrap w-[7%]">{docLabels.sumColumn}</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-100">
                                                {(isLoadingData || (isLoadingHierarchy && tableData.length === 0 && !(isResolution && visibleUnclassified.count > 0))) ? (
                                                    // Skeleton Loading State
                                                    Array.from({ length: 10 }).map((_, i) => (
                                                        <tr key={`skeleton-${i}`} className="animate-pulse">
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-100 rounded w-3/4" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full" /></td>
                                                            <td className="px-4 py-4 text-center"><div className="h-4 bg-gray-50 rounded w-8 mx-auto" /></td>
                                                            <td className="px-4 py-4 text-center"><div className="h-6 bg-gray-50 rounded w-6 mx-auto" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full opacity-50" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full opacity-50" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full opacity-50" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-50 rounded w-full opacity-50" /></td>
                                                            <td className="px-4 py-4"><div className="h-4 bg-gray-100 rounded w-full" /></td>
                                                        </tr>
                                                    ))
                                                ) : (tableData.length > 0 || (isResolution && visibleUnclassified.count > 0)) ? (
                                                    <>
                                                    {isResolution && visibleUnclassified.count > 0 && (
                                                        <tr
                                                            data-testid="unclassified-spending-row"
                                                            className="bg-amber-50/70 font-bold text-amber-950 border-l-4 border-l-amber-500"
                                                        >
                                                            <td className="px-4 py-3">
                                                                <div className="flex items-center justify-between gap-2">
                                                                    <div className="flex items-center gap-2 whitespace-nowrap">
                                                                        <span className="text-base shrink-0">⚠️</span>
                                                                        <span>미분류 지출</span>
                                                                        <span className="px-2 py-0.5 rounded-full bg-amber-200/70 text-amber-900 text-[11px] font-bold">
                                                                            {visibleUnclassified.count}건
                                                                        </span>
                                                                    </div>
                                                                    <button
                                                                        type="button"
                                                                        onClick={handleFocusUnclassified}
                                                                        className="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 whitespace-nowrap shrink-0"
                                                                    >
                                                                        과목 지정
                                                                    </button>
                                                                </div>
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400">-</td>
                                                            <td className="px-4 py-3 text-right font-mono font-bold text-red-600">
                                                                {visibleUnclassified.amount.toLocaleString()}
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400">-</td>
                                                            <td className="px-4 py-3 text-center">
                                                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                                                                    미분류
                                                                </span>
                                                            </td>
                                                            <td className="px-4 py-3 text-center font-mono text-gray-400">-</td>
                                                            <td className="px-4 py-3 text-right font-mono text-amber-800 text-xs">{visibleUnclassified.quarters.q1.toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-amber-800 text-xs">{visibleUnclassified.quarters.q2.toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-amber-800 text-xs">{visibleUnclassified.quarters.q3.toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-amber-800 text-xs">{visibleUnclassified.quarters.q4.toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono font-black text-amber-950 bg-amber-100/40">
                                                                {visibleUnclassified.amount.toLocaleString()}
                                                            </td>
                                                        </tr>
                                                    )}
                                                    {tableData.map((row) => {
                                                    const isGroup = row.type === 'group-header';
                                                    const hasChildren = row.children && row.children.length > 0;
                                                    const isExpanded = expandedRowKeys.includes(row.id);
                                                    
                                                    // Indentation and colors based on level
                                                    const levelColors = [
                                                        'bg-gray-50/80 font-black text-gray-900 border-l-4 border-l-black', // Level 0 (Group/Hang)
                                                        'bg-white font-bold text-gray-800 border-l-4 border-l-gray-300',    // Level 1 (Mok)
                                                        'bg-white/50 text-gray-600 border-l-4 border-l-gray-200',          // Level 2 (Semok)
                                                        'bg-white/30 text-gray-500 border-l-4 border-l-gray-100'           // Level 3 (Detail)
                                                    ];
                                                    
                                                    const paddingLeft = isGroup ? '1rem' : `${(row.level || 0) * 1.5 + 1}rem`;

                                                    return (
                                                        <tr 
                                                            key={row.key} 
                                                            draggable={isHierarchyEditMode && !isGroup} 
                                                            onDragStart={(e) => handleHierarchyDragStart(e, row.id)} 
                                                            onDragOver={(e) => handleHierarchyDragOver(e, row.id, isGroup)}
                                                            onDragLeave={() => { setDragOverHierarchyId(null); setDragPosition(null); }}
                                                            onDrop={(e) => handleHierarchyDrop(e, row.id)} 
                                                            className={`
                                                                 ${isGroup ? 'bg-gray-50/50' : 'hover:bg-blue-50/40 cursor-grab active:cursor-grabbing transition-colors'} 
                                                                 ${levelColors[row.level || 0] || ''} 
                                                                 ${draggedHierarchyId === row.id ? 'opacity-30 grayscale' : ''} 
                                                                 ${dragOverHierarchyId === row.id && dragPosition === 'inside' ? 'drag-indicator-inside' : ''}
                                                                 ${dragOverHierarchyId === row.id && dragPosition === 'before' ? 'drag-indicator-before' : ''}
                                                                 ${dragOverHierarchyId === row.id && dragPosition === 'after' ? 'drag-indicator-after' : ''}
                                                                 relative
                                                              `}
                                                        >
                                                            <td className="px-4 py-3" style={{ paddingLeft }}>
                                                                <div className="flex items-center gap-2">
                                                                    {hasChildren || isGroup ? (
                                                                        <button 
                                                                            onClick={() => {
                                                                                setExpandedRowKeys(prev => 
                                                                                    prev.includes(row.id) ? prev.filter(k => k !== row.id) : [...prev, row.id]
                                                                                );
                                                                            }}
                                                                            className="p-0.5 hover:bg-gray-200 rounded transition-colors"
                                                                        >
                                                                            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                                                        </button>
                                                                    ) : (
                                                                        <div className="w-5" />
                                                                    )}
                                                                    
                                                                    <div className="flex items-center gap-2 flex-1 min-w-0">
                                                                        <span 
                                                                            className={`text-base shrink-0 ${isHierarchyEditMode ? 'cursor-pointer hover:scale-125 transition-transform' : ''}`}
                                                                            onClick={(e) => isHierarchyEditMode && handleEmojiClick(e, row.name)}
                                                                        >
                                                                            {getBudgetItemEmoji(row.name, customEmojis)}
                                                                        </span>
                                                                        
                                                                        {isHierarchyEditMode ? (
                                                                            <div className="flex items-center gap-1 flex-1">
                                                                                <BudgetGroupNameInput 
                                                                                    initialValue={row.name}
                                                                                    onSave={(val) => handleUpdateHierarchyItem(row.id, 'name', val)}
                                                                                    placeholder={row.type === 'root' ? '부서명' : '항목명'}
                                                                                />

                                                                                {row.type !== 'semok' && row.type !== 'detail' && (
                                                                                    <button onClick={() => handleAddHierarchyRow(row.id, row.type === 'root' ? 'hang' : row.type === 'hang' ? 'mok' : 'semok')} className="p-1 text-green-600 hover:bg-green-50 rounded" title="하위 항목 추가">
                                                                                        <Plus size={14} />
                                                                                    </button>
                                                                                )}
                                                                                <button onClick={() => handleDeleteHierarchyItem(row.id)} className="p-1 text-red-600 hover:bg-red-50 rounded" title="삭제">
                                                                                    <Trash2 size={14} />
                                                                                </button>
                                                                            </div>
                                                                        ) : (
                                                                            <span className="truncate" title={row.name}>{row.name}</span>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono font-bold">
                                                                {!isGroup && isHierarchyEditMode ? (
                                                                    <BudgetAmountInput
                                                                        value={row.amount}
                                                                        disabled={row.isAmountDerivedFromChildren}
                                                                        title={row.isAmountDerivedFromChildren ? '새끼 항목 금액의 합계입니다. 새끼 항목에서 고쳐 주세요.' : `${selectedYear}년 예산액`}
                                                                        onCommit={(val) => handleAmountCommit(row, val)}
                                                                    />
                                                                ) : (
                                                                    (row.amount || 0).toLocaleString()
                                                                )}
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono font-bold text-red-600">
                                                                {(row.execution || 0).toLocaleString()}
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono font-bold text-blue-600">
                                                                {(row.balance || 0).toLocaleString()}
                                                            </td>
                                                            <td className="px-4 py-3 text-center">
                                                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${row.ratio > 90 ? 'bg-red-100 text-red-600' : 'bg-green-100 text-green-600'}`}>
                                                                    {(row.ratio || 0).toFixed(1)}%
                                                                </span>
                                                            </td>
                                                            <td className="px-4 py-3 text-center">
                                                                {!isGroup && !isHierarchyEditMode && (
                                                                    <button
                                                                        type="button"
                                                                        data-testid={`open-manual-modal-${row.dept}-${row.originalName}`}
                                                                        onClick={() => setModalState({ isOpen: true, department: row.dept, budgetItem: row.originalName, seedAmount: row.ownAmount })}
                                                                        className="p-1.5 rounded-md text-red-500 hover:bg-red-50 active:scale-95 transition-all shadow-sm border border-red-100 bg-white mx-auto flex items-center justify-center"
                                                                        title="지출 내역 수기 관리"
                                                                    >
                                                                        <Edit2 size={14} />
                                                                    </button>
                                                                )}
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400 text-xs">{(row.q1 || 0).toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400 text-xs">{(row.q2 || 0).toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400 text-xs">{(row.q3 || 0).toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono text-gray-400 text-xs">{(row.q4 || 0).toLocaleString()}</td>
                                                            <td className="px-4 py-3 text-right font-mono font-black text-gray-900 bg-gray-50/30">
                                                                {(row.pumiSum || 0).toLocaleString()}
                                                            </td>
                                                        </tr>
                                                    );
                                                    })}
                                                    </>
                                                ) : (
                                                    <tr>
                                                        <td colSpan={11} className="py-24 text-center">
                                                            <div className="flex flex-col items-center justify-center text-gray-400">
                                                                <Calculator size={48} className="mb-4 opacity-20" />
                                                                <p className="text-xl font-black text-gray-800">조회된 예산 항목이 없습니다.</p>
                                                                <p className="text-sm font-bold mt-2">상단의 부서 필터를 확인하거나 계층 편집 모드에서 항목을 추가해 주세요.</p>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </HCard>
                            </div>
                            </>
                            )}
                        </div>
                    }
                    {/* Global Saving Indicator Overlay */}
                    {isSaving && (
                        <div className="fixed top-20 right-8 z-[200] animate-bounce-in">
                            <div className="bg-black/90 backdrop-blur-md text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border border-white/10">
                                <div className="w-5 h-5 border-3 border-white/30 border-t-white rounded-full animate-spin" />
                                <span className="font-bold tracking-tight">서버에 안전하게 저장 중...</span>
                            </div>
                        </div>
                    )}

                    {activeTab === 'history' &&
                        <div className="flex-1 flex flex-col gap-4 overflow-hidden min-h-0">
                            {isResolution && yearClassification && yearClassification.totalCount > 0 && (
                                <div
                                    className={`rounded-2xl px-5 py-3 border flex flex-wrap items-center justify-between gap-3 shrink-0 ${
                                        yearClassification.unclassifiedCount > 0
                                            ? 'bg-amber-50 border-amber-200 text-amber-950'
                                            : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                    }`}
                                >
                                    <span className="text-sm font-bold">
                                        {yearClassification.unclassifiedCount > 0
                                            ? `${selectedYear}년 결의서 ${yearClassification.totalCount}건 중 ${yearClassification.matchedCount}건은 과목에 잡혔고, ${yearClassification.unclassifiedCount}건(${yearClassification.unclassifiedAmount.toLocaleString()}원)은 미분류예요`
                                            : `${selectedYear}년 결의서 ${yearClassification.totalCount}건 중 ${yearClassification.matchedCount}건 모두 과목에 잡혔어요.`}
                                    </span>
                                    {yearClassification.unclassifiedCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={handleFocusUnclassified}
                                            className="px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700"
                                        >
                                            목록 보기
                                        </button>
                                    )}
                                </div>
                            )}

                            <div className="bg-white rounded-[24px] p-[21px] shadow-sm border border-gray-100 shrink-0">
                                <div className="flex justify-between items-end">
                                    <div>
                                        <h2 className="text-sm font-bold text-gray-400 uppercase tracking-widest mb-1">💰 실시간 지출 요약</h2>
                                        <div className="flex items-baseline gap-2">
                                            <span className="text-3xl font-black text-gray-900 tracking-tighter">
                                                {filteredTotalAmount.toLocaleString()}
                                            </span>
                                            <span className="text-lg font-bold text-gray-500">KRW</span>
                                        </div>
                                    </div>
                                    <div className="text-right">
                                        <div className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">검색 조건</div>
                                        <div className="flex flex-col items-end gap-1">
                                            {historySearch ? (
                                                <span className="bg-black text-white px-2 py-1 rounded text-xs font-bold">
                                                    검색어: "{historySearch}"
                                                </span>
                                            ) : (
                                                <span className="text-gray-400 text-xs font-medium">전체 내역</span>
                                            )}
                                            {filter.department && (
                                                <span className="bg-gray-100 text-gray-600 px-2 py-1 rounded text-xs font-bold">
                                                    부서: {filter.department.join(', ')}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* 2. Action Bar & Table */}
                            <HCard className="flex-1 flex flex-col bg-transparent shadow-none md:bg-white md:shadow-md border-none min-h-0">
                                <div className="p-[21px] border-b border-gray-100 flex flex-col bg-gray-50 gap-3 md:flex-row md:items-center md:gap-0">
                                    <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3 flex-1 w-full md:w-auto">
                                        {/* Search Input - Full width on mobile */}
                                        <div className="relative w-full md:w-[clamp(280px,calc((100vh-32px)*0.382),560px)]" style={{ width: 'clamp(280px, calc((100vh - 32px) * 0.382), 560px)' }}>
                                            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                            <input
                                                type="text"
                                                value={historySearch}
                                                onChange={(e) => setHistorySearch(e.target.value)}
                                                className="w-full pl-10 pr-4 py-3 md:py-2 bg-white border border-gray-200 rounded-xl md:rounded-lg text-sm font-bold focus:ring-2 focus:ring-black outline-none transition-all shadow-sm"
                                                placeholder="적요, 작성자, 금액 검색..."
                                            />
                                        </div>

                                        {/* Mobile Control Row: Sort Buttons + Add Button */}
                                        <div className="flex justify-between items-center w-full md:w-auto md:ml-2">
                                            {/* Sort Buttons */}
                                            <div className="flex gap-1.5">
                                                <button onClick={() => handleSort('date')} className={`px-3 py-2 md:py-1.5 rounded-lg md:rounded text-xs font-bold transition-colors shadow-sm md:shadow-none border border-gray-100 md:border-transparent ${sortConfig.key === 'date' ? 'bg-black text-white' : 'bg-white text-gray-500 hover:bg-gray-200'}`}>
                                                    날짜순
                                                </button>
                                                <button onClick={() => handleSort('amount')} className={`px-3 py-2 md:py-1.5 rounded-lg md:rounded text-xs font-bold transition-colors shadow-sm md:shadow-none border border-gray-100 md:border-transparent ${sortConfig.key === 'amount' ? 'bg-black text-white' : 'bg-white text-gray-500 hover:bg-gray-200'}`}>
                                                    금액순
                                                </button>
                                            </div>

                                            {/* Mobile Add Button (Visible here only on mobile to sit on same row) */}
                                            {!isResolution && (
                                                <div className="md:hidden">
                                                    <HButton onClick={() => setTransactionModalOpen(true)} variant="primary" className="px-4 py-2 rounded-lg text-sm shadow-md">
                                                        <Plus size={16} /> 추가
                                                    </HButton>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Desktop Add Button (Hidden on Mobile) */}
                                    {!isResolution && (
                                        <div className="hidden md:flex w-full md:w-auto justify-end">
                                            <HButton onClick={() => setTransactionModalOpen(true)} variant="primary" className="w-full md:w-auto justify-center">
                                                <Plus size={16} /> 추가
                                            </HButton>
                                        </div>
                                    )}
                                </div>

                                <div className="hidden md:block flex-1 overflow-y-auto custom-scrollbar bg-white pb-40">
                                    {(() => {
                                        const showRowActions = canEditBudget || filteredData.some(t => canMutateTransaction(t));
                                        const historyColumns = [
                                            { key: 'date', label: '날짜', width: 'w-32', sortable: true },
                                            { key: 'writer', label: '작성자', width: 'w-24', sortable: true },
                                            { key: 'description', label: '적요 (내용)', width: 'w-auto', sortable: true },
                                            { key: 'amount', label: '금액', width: 'w-32 text-right', sortable: true },
                                            ...(!isResolution ? [{ key: 'manualEntry', label: '수기 입력', width: 'w-28 text-center', sortable: false }] : []),
                                            ...(showRowActions ? [{ key: 'rowActions', label: '관리', width: 'w-24 text-center', sortable: false }] : []),
                                        ];
                                        return (
                                    <table className="w-full text-xs text-left whitespace-nowrap border-collapse">
                                        <thead className="bg-gray-50 sticky top-0 z-10 border-b border-gray-200">
                                            <tr>
                                                {historyColumns.map(col => (
                                                        <th
                                                            key={col.key}
                                                            className={`px-4 py-3 font-bold text-gray-500 ${col.sortable ? 'cursor-pointer hover:bg-gray-100 transition-colors' : ''} ${col.width}`}
                                                            onClick={col.sortable ? () => handleSort(col.key as keyof BudgetTransaction) : undefined}
                                                        >
                                                            <div className={`flex items-center gap-1 ${col.key === 'amount' ? 'justify-end' : ''} ${col.key === 'manualEntry' || col.key === 'rowActions' ? 'justify-center' : ''}`}>
                                                                {col.label}
                                                                {col.sortable && sortConfig.key === col.key && (
                                                                    sortConfig.direction === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />
                                                                )}
                                                                {col.sortable && sortConfig.key !== col.key && <ArrowUpDown size={12} className="opacity-30" />}
                                                            </div>
                                                        </th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-100 bg-white">
                                                {filteredData.map((t) => (
                                                    <tr key={t.id} className="hover:bg-blue-50 transition-colors group">
                                                        <td className="px-4 py-3 font-mono text-gray-600 border-r border-transparent group-hover:border-blue-100">{t.date}</td>
                                                        <td className="px-4 py-3 font-bold text-gray-800 border-r border-transparent group-hover:border-blue-100">
                                                            <div className="flex items-center gap-2">
                                                                <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center text-[10px] font-black text-gray-500">
                                                                    {(t.writer || '?').charAt(0)}
                                                                </div>
                                                                {t.writer || '-'}
                                                            </div>
                                                        </td>
                                                        <td className="px-4 py-3 text-gray-900 border-r border-transparent group-hover:border-blue-100">
                                                            <span className="font-medium">{t.description}</span>
                                                            {isResolution && yearClassification ? (() => {
                                                                const resolved = yearClassification.resolvedByTransaction.get(t);
                                                                if (resolved?.matched && resolved.cell) {
                                                                    return (
                                                                        <span className="ml-2 text-[10px] bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded font-bold">
                                                                            [{resolved.cell.department}] {resolved.cell.budgetItem}
                                                                        </span>
                                                                    );
                                                                }
                                                                return (
                                                                    <span className="ml-2 text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-bold">
                                                                        미분류 · {resolved?.bundleTitle || t.budgetItem}
                                                                    </span>
                                                                );
                                                            })() : (
                                                                t.department !== '공통' && (
                                                                    <span className="ml-2 text-[10px] bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
                                                                        {t.department}
                                                                    </span>
                                                                )
                                                            )}
                                                        </td>
                                                        <td className="px-4 py-3 text-right font-mono font-bold text-black group-hover:text-blue-600">
                                                            {t.amount.toLocaleString()}
                                                        </td>
                                                        {!isResolution && (
                                                            <td className="px-4 py-3 text-center">
                                                                {renderOneClickEntryButton(t)}
                                                            </td>
                                                        )}
                                                        {showRowActions && (
                                                            <td className="px-4 py-3 text-center">
                                                                {canMutateTransaction(t) && (
                                                                    <div className="inline-flex items-center justify-center gap-1">
                                                                        <button
                                                                            type="button"
                                                                            data-testid={`edit-transaction-${t.id}`}
                                                                            disabled={mutatingTransactionId === t.id || isClearingTransactions}
                                                                            onClick={() => openEditTransactionModal(t)}
                                                                            className="p-1.5 rounded-lg text-gray-500 hover:text-black hover:bg-gray-100 transition-colors disabled:opacity-40"
                                                                            title="내역 수정"
                                                                            aria-label={`${t.approvalNo || t.description || '거래'} 수정`}
                                                                        >
                                                                            <Edit2 size={14} />
                                                                        </button>
                                                                        <button
                                                                            type="button"
                                                                            data-testid={`delete-transaction-${t.id}`}
                                                                            disabled={mutatingTransactionId === t.id || isClearingTransactions}
                                                                            onClick={() => handleDeleteTransaction(t)}
                                                                            className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-40"
                                                                            title="내역 삭제"
                                                                            aria-label={`${t.approvalNo || t.description || '거래'} 삭제`}
                                                                        >
                                                                            <Trash2 size={14} />
                                                                        </button>
                                                                    </div>
                                                                )}
                                                            </td>
                                                        )}
                                                    </tr>
                                                ))}
                                                {filteredData.length === 0 && (
                                                    <tr>
                                                        <td colSpan={historyColumns.length} className="p-12 text-center">
                                                            <div className="flex flex-col items-center justify-center text-gray-300">
                                                                <Search size={48} className="mb-4 opacity-50" />
                                                                <p className="text-lg font-bold">검색 결과가 없습니다.</p>
                                                                <p className="text-sm">다른 검색어로 시도해보세요.</p>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                        );
                                    })()}
                                    </div>

                                <div className="md:hidden flex-1 flex flex-col gap-3 pb-60 overflow-y-auto custom-scrollbar">
                                    {filteredData.map((t) => (
                                        <div key={t.id} className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex flex-col gap-3">
                                            <div className="flex justify-between items-start border-b border-gray-50 pb-2">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center text-xs font-black text-gray-500">
                                                        {(t.writer || '?').charAt(0)}
                                                    </div>
                                                    <div>
                                                        <p className="text-xs font-bold text-gray-900">{t.writer || '-'}</p>
                                                        <p className="text-[10px] text-gray-400 font-mono">{t.date}</p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                    {t.department !== '공통' && (
                                                        <span className="text-[10px] bg-blue-50 text-blue-600 px-2 py-1 rounded font-bold">
                                                            {t.department}
                                                        </span>
                                                    )}
                                                    {canMutateTransaction(t) && (
                                                        <>
                                                            <button
                                                                type="button"
                                                                disabled={mutatingTransactionId === t.id || isClearingTransactions}
                                                                onClick={() => openEditTransactionModal(t)}
                                                                className="p-1.5 rounded-lg text-gray-500 hover:text-black hover:bg-gray-100 disabled:opacity-40"
                                                                title="내역 수정"
                                                                aria-label={`${t.approvalNo || t.description || '거래'} 수정`}
                                                            >
                                                                <Edit2 size={14} />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                disabled={mutatingTransactionId === t.id || isClearingTransactions}
                                                                onClick={() => handleDeleteTransaction(t)}
                                                                className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40"
                                                                title="내역 삭제"
                                                                aria-label={`${t.approvalNo || t.description || '거래'} 삭제`}
                                                            >
                                                                <Trash2 size={14} />
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </div>
                                            <div>
                                                <span className="block text-[10px] text-gray-400 font-bold mb-0.5">적요 (내용)</span>
                                                <p className="text-sm font-medium text-gray-800 break-words leading-snug">{t.description}</p>
                                                {t.budgetItem && (
                                                    <div className="mt-2 text-xs">
                                                        <span className="text-[10px] text-gray-400 font-bold mr-1">세목:</span>
                                                        <span className="font-bold text-gray-700 bg-gray-50 px-1.5 py-0.5 rounded">{t.budgetItem}</span>
                                                    </div>
                                                )}
                                            </div>
                                            <div className="flex justify-between items-center bg-gray-50 p-3 rounded-lg mt-2">
                                                <span className="text-xs font-bold text-gray-500">집행금액</span>
                                                <span className="font-mono font-bold text-lg text-black">{t.amount.toLocaleString()}</span>
                                            </div>
                                            {!isResolution && (
                                                <div className="mt-1">
                                                    {renderOneClickEntryButton(t, true)}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                    {filteredData.length === 0 && (
                                        <div className="text-center py-10 text-gray-400">
                                            <p className="text-sm font-bold">내역이 없습니다.</p>
                                        </div>
                                    )}
                                </div>
                            </HCard>

                            {transactionModalOpen && (
                                <ManualEntryModal
                                    isOpen={transactionModalOpen}
                                    onClose={() => setTransactionModalOpen(false)}
                                    title="지출 내역 추가"
                                    entries={[{ id: 'new', date: todayKST(), writer: currentUser.name, amount: 0, description: '' }]}
                                    onSave={async (entries) => {
                                        await handleManualTransactionSave(entries);
                                    }}
                                    currentUser={currentUser}
                                    transactions={yearTransactions}
                                    proposalTransactions={yearProposalTransactions}
                                    resolutionTransactions={yearResolutionTransactions}
                                    singleEntryMode
                                />
                            )}
                        </div>

                    }

                    {
                        modalState && (
                            <ManualEntryModal
                                isOpen={modalState.isOpen}
                                onClose={() => setModalState(null)}
                                title={`${modalState.department} - ${modalState.budgetItem}`}
                                entries={budgetPlans[activeModalPlanKey]?.manualEntries || EMPTY_MANUAL_ENTRIES}
                                otherYearEntries={otherModalPlanEntries}
                                onSave={handleManualEntrySave}
                                currentUser={currentUser}
                                transactions={yearTransactions}
                                proposalTransactions={allProposalTransactions}
                                resolutionTransactions={yearResolutionTransactions}
                                budgetItem={modalState.budgetItem}
                                department={modalState.department}
                                year={selectedYear}
                                configuredTeams={configuredTeams}
                                fallbackDocType={budgetDocType}
                            />
                        )
                    }

                    {editingTransaction && (
                        <div
                            className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4 animate-fade-in"
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="edit-transaction-modal-title"
                            data-testid="edit-transaction-modal"
                        >
                            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
                                <div className="p-5 bg-black text-white flex justify-between items-center">
                                    <div>
                                        <h3 id="edit-transaction-modal-title" className="font-bold text-lg">
                                            {docLabels.docShortName} 내역 수정
                                        </h3>
                                        {editingTransaction.approvalNo && (
                                            <p className="text-xs text-gray-400 font-mono mt-0.5">{editingTransaction.approvalNo}</p>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setEditingTransaction(null)}
                                        disabled={mutatingTransactionId === editingTransaction.id}
                                        className="text-gray-400 hover:text-white transition-colors"
                                    >
                                        <X size={20} />
                                    </button>
                                </div>
                                <form onSubmit={handleSaveTransactionEdit} className="p-6 flex flex-col gap-4">
                                    <div className="grid grid-cols-2 gap-3">
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">날짜</span>
                                            <input
                                                type="date"
                                                value={editingTransaction.draft.date}
                                                onChange={(e) =>
                                                    setEditingTransaction((prev) =>
                                                        prev ? { ...prev, draft: { ...prev.draft, date: e.target.value } } : prev
                                                    )
                                                }
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-bold text-gray-800 focus:ring-2 focus:ring-black outline-none"
                                            />
                                        </label>
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">작성자</span>
                                            <input
                                                type="text"
                                                value={editingTransaction.draft.writer}
                                                onChange={(e) =>
                                                    setEditingTransaction((prev) =>
                                                        prev ? { ...prev, draft: { ...prev.draft, writer: e.target.value } } : prev
                                                    )
                                                }
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-bold text-gray-800 focus:ring-2 focus:ring-black outline-none"
                                            />
                                        </label>
                                    </div>
                                    <div className="grid grid-cols-2 gap-3">
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">부서</span>
                                            <select
                                                value={editingTransaction.draft.department}
                                                onChange={(e) =>
                                                    setEditingTransaction((prev) =>
                                                        prev ? { ...prev, draft: { ...prev.draft, department: e.target.value } } : prev
                                                    )
                                                }
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-bold text-gray-800 bg-white focus:ring-2 focus:ring-black outline-none"
                                            >
                                                {Array.from(new Set([...budgetTeams, editingTransaction.draft.department || '공통'])).map((team) => (
                                                    <option key={team} value={team}>{team}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">예산과목</span>
                                            <input
                                                type="text"
                                                value={editingTransaction.draft.budgetItem}
                                                onChange={(e) =>
                                                    setEditingTransaction((prev) =>
                                                        prev ? { ...prev, draft: { ...prev.draft, budgetItem: e.target.value } } : prev
                                                    )
                                                }
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-bold text-gray-800 focus:ring-2 focus:ring-black outline-none"
                                            />
                                        </label>
                                    </div>
                                    <label className="flex flex-col gap-1">
                                        <span className="text-xs font-bold text-gray-500">적요 (내용)</span>
                                        <input
                                            type="text"
                                            value={editingTransaction.draft.description}
                                            onChange={(e) =>
                                                setEditingTransaction((prev) =>
                                                    prev ? { ...prev, draft: { ...prev.draft, description: e.target.value } } : prev
                                                )
                                            }
                                            className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-black outline-none"
                                        />
                                    </label>
                                    <div className="grid grid-cols-2 gap-3">
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">거래처</span>
                                            <input
                                                type="text"
                                                value={editingTransaction.draft.vendor}
                                                onChange={(e) =>
                                                    setEditingTransaction((prev) =>
                                                        prev ? { ...prev, draft: { ...prev.draft, vendor: e.target.value } } : prev
                                                    )
                                                }
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-medium text-gray-800 focus:ring-2 focus:ring-black outline-none"
                                            />
                                        </label>
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs font-bold text-gray-500">금액 (원)</span>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                value={editAmountText}
                                                onChange={(e) => setEditAmountText(e.target.value)}
                                                className="px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono font-bold text-right text-gray-900 focus:ring-2 focus:ring-black outline-none"
                                            />
                                        </label>
                                    </div>
                                    <div className="flex justify-end gap-2 pt-2">
                                        <button
                                            type="button"
                                            onClick={() => setEditingTransaction(null)}
                                            disabled={mutatingTransactionId === editingTransaction.id}
                                            className="px-4 py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-bold hover:bg-gray-200 transition-colors disabled:opacity-50"
                                        >
                                            취소
                                        </button>
                                        <button
                                            type="submit"
                                            disabled={mutatingTransactionId === editingTransaction.id}
                                            className="px-6 py-2.5 rounded-xl bg-black text-white text-sm font-bold hover:bg-gray-800 transition-colors disabled:opacity-50"
                                        >
                                            {mutatingTransactionId === editingTransaction.id ? '저장 중...' : '저장'}
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    )}

                    {emojiModal && (
                        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] animate-fade-in">
                            <div className="bg-white rounded-2xl shadow-2xl w-96 overflow-hidden transform transition-all scale-100">
                                <div className="p-5 bg-black text-white flex justify-between items-center">
                                    <h3 className="font-bold text-lg">아이콘 변경</h3>
                                    <button type="button" onClick={() => setEmojiModal(null)} className="text-gray-400 hover:text-white transition-colors">
                                        <X size={20} />
                                    </button>
                                </div>
                                <div className="p-6">
                                    <p className="text-sm text-gray-500 mb-4 font-bold break-keep">
                                        '{emojiModal.item}'의 이모지를 선택하거나 직접 입력하세요.
                                    </p>
                                    <div className="grid grid-cols-6 gap-2 mb-4 max-h-48 overflow-y-auto p-1">
                                        {['📁', '💰', '💸', '💵', '🏦', '👷', '👨‍🏫', '🤝', '🛡️', '✏️', '📎', '🖨️', '📚', '📰', '📮', '📞', '🧾', '⚡', '🏠', '🧹', '🛠️', '⛽', '🚗', '🍚', '☕', '🍽️', '🌙', '💧', '🍓', '🍒', '📢', '🎓', '🚆', '🍏'].map(emoji => (
                                            <button
                                                type="button"
                                                key={emoji}
                                                onClick={() => handleEmojiSave(emojiModal.item, emoji)}
                                                className={`text-xl p-2 rounded-xl transition-all hover:bg-blue-50 hover:scale-110 active:scale-95 ${emojiModal.currentEmoji === emoji ? 'bg-blue-100 ring-2 ring-blue-500' : 'bg-gray-50'}`}
                                            >
                                                {emoji}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex gap-2">
                                        <input
                                            type="text"
                                            defaultValue={emojiModal.currentEmoji}
                                            className="flex-1 bg-gray-100 border-none rounded-lg px-4 py-3 text-2xl text-center focus:ring-2 focus:ring-black outline-none"
                                            id="emojiInput"
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                    const val = e.currentTarget.value.trim();
                                                    if (val) handleEmojiSave(emojiModal.item, val);
                                                }
                                            }}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const input = document.getElementById('emojiInput') as HTMLInputElement;
                                                if (input && input.value.trim()) {
                                                    handleEmojiSave(emojiModal.item, input.value.trim());
                                                }
                                            }}
                                            className="bg-black text-white rounded-lg px-6 py-3 font-bold hover:bg-gray-800 transition-colors whitespace-nowrap"
                                        >
                                            저장
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {
                        itemSelectionModal && (() => {
                            const finalizeItemSelection = (notifySaved: boolean) => {
                                const normalizedPlans = migrateBudgetPlansMap(budgetPlansRef.current).map;
                                const yearPlansEntries = Object.entries(normalizedPlans).filter(
                                    ([key, plan]) => plan && getPlanYear(plan, key) === selectedYear
                                );
                                const activeBaseKeys = new Set(
                                    yearPlansEntries
                                        .map(([, plan]) => toBudgetKeyNoYear(plan.department, plan.budgetItem))
                                        .filter(Boolean)
                                );
                                const normalizedHidden = normalizeHiddenItemKeys(hiddenItems).filter(
                                    k => !activeBaseKeys.has(k)
                                );

                                budgetPlansRef.current = normalizedPlans;
                                setBudgetPlans(normalizedPlans);
                                setHiddenItems(normalizedHidden);

                                syncHierarchyWithPlans(
                                    Object.fromEntries(yearPlansEntries),
                                    new Set(normalizedHidden),
                                    !isHierarchyEditMode
                                );

                                safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(normalizedHidden));
                                if (!isHierarchyEditMode) {
                                    safeLocalStorage.setItem('budget_plans', JSON.stringify(normalizedPlans));
                                    if (apiClient.isAvailable()) {
                                        apiClient.saveBudgetPlans(normalizedPlans).then(() => {
                                            if (notifySaved) showToast('저장되었습니다.');
                                        }).catch(console.error);
                                    } else if (notifySaved) {
                                        showToast('저장되었습니다 (로컬).');
                                    }
                                } else if (notifySaved) {
                                    showToast('편집 중인 과목 목록에 반영되었습니다. [저장]을 누르면 확정됩니다.');
                                }
                                setItemSelectionModal(null);
                            };

                            return (
                            <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                                <div className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
                                    <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                                        <div>
                                            <h3 className="text-lg font-black text-gray-900">예산 과목 설정</h3>
                                            <p className="text-xs text-gray-500 font-bold mt-1">
                                                <span className="text-blue-600">[{itemSelectionModal.department}]</span> 부서에서 사용할 예산 과목을 선택하세요.
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => finalizeItemSelection(false)}
                                            className="p-2 -mr-2 text-gray-400 hover:text-black hover:bg-gray-100 rounded-full transition-all"
                                        >
                                            <X size={20} />
                                        </button>
                                    </div>

                                    <div className="p-4 border-b border-gray-100 bg-white sticky top-0 z-10">
                                        <div className="relative">
                                            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                            <input
                                                type="text"
                                                placeholder="예산 과목 검색..."
                                                className="w-full pl-10 pr-4 py-2 bg-gray-50 border-none rounded-xl text-sm font-bold focus:ring-2 focus:ring-black/5"
                                                onChange={(e) => {
                                                    const query = e.target.value.toLowerCase();
                                                    const items = document.querySelectorAll('.budget-item-checkbox');
                                                    items.forEach((item: any) => {
                                                        const label = item.getAttribute('data-label').toLowerCase();
                                                        if (label.includes(query)) {
                                                            item.style.display = 'flex';
                                                        } else {
                                                            item.style.display = 'none';
                                                        }
                                                    });
                                                }}
                                            />
                                        </div>
                                    </div>

                                    <div className="flex-1 overflow-y-auto p-6 bg-gray-50/30">
                                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                            {allBudgetItems.map(item => {
                                                const resolvedKey = resolvePlanKey(budgetPlans, selectedYear, itemSelectionModal.department, item);
                                                const hasPlan = Boolean(resolvedKey && budgetPlans[resolvedKey]);
                                                const isHidden = isBudgetItemHidden(hiddenItems, itemSelectionModal.department, item);
                                                const isSelected = hasPlan || (!isHidden && hasHierarchyItemInDepartment(itemSelectionModal.department, item));

                                                return (
                                                    <label
                                                        key={item}
                                                        data-label={item}
                                                        className={`budget-item-checkbox flex items-center gap-3 p-3 rounded-xl border transition-all cursor-pointer select-none group ${isSelected ? 'bg-blue-50 border-blue-200 shadow-sm' : 'bg-white border-gray-100 hover:border-gray-300'}`}
                                                    >
                                                        <div className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${isSelected ? 'bg-blue-600 border-blue-600' : 'bg-white border-gray-300 group-hover:border-gray-400'}`}>
                                                            {isSelected && <Check size={12} className="text-white" />}
                                                        </div>
                                                        <input
                                                            type="checkbox"
                                                            className="hidden"
                                                            checked={isSelected}
                                                            onChange={(e) => {
                                                                const checked = e.target.checked;
                                                                const normalizedKey = toBudgetKey(selectedYear, itemSelectionModal.department, item);
                                                                if (!normalizedKey) return;
                                                                const { department: normalizedDepartment, budgetItem: normalizedItem } = parseBudgetKey(normalizedKey);

                                                                setBudgetPlans((prevPlans) => {
                                                                    const nextPlans = { ...prevPlans };
                                                                    Object.keys(nextPlans).forEach((planKey) => {
                                                                        const plan = nextPlans[planKey];
                                                                        if (!plan) return;
                                                                        if (toBudgetKey(getPlanYear(plan, planKey), plan.department, plan.budgetItem) === normalizedKey && planKey !== normalizedKey) {
                                                                            delete nextPlans[planKey];
                                                                        }
                                                                    });

                                                                    if (checked) {
                                                                        if (!nextPlans[normalizedKey]) {
                                                                            nextPlans[normalizedKey] = {
                                                                                department: normalizedDepartment,
                                                                                budgetItem: normalizedItem,
                                                                                source: '',
                                                                                category1: '',
                                                                                projectName: '',
                                                                                category2: normalizedItem,
                                                                                categoryGroup: '미지정',
                                                                                budgetAmount: 0,
                                                                                manualEntries: [],
                                                                                order: Object.keys(nextPlans).length,
                                                                                year: selectedYear
                                                                            };
                                                                        }
                                                                    } else {
                                                                        Object.keys(nextPlans).forEach((planKey) => {
                                                                            const plan = nextPlans[planKey];
                                                                            if (!plan) return;
                                                                            if (toBudgetKey(getPlanYear(plan, planKey), plan.department, plan.budgetItem) === normalizedKey) {
                                                                                delete nextPlans[planKey];
                                                                            }
                                                                        });
                                                                    }

                                                                    budgetPlansRef.current = nextPlans;
                                                                    if (!isHierarchyEditMode) {
                                                                        safeLocalStorage.setItem('budget_plans', JSON.stringify(nextPlans));
                                                                    }
                                                                    return nextPlans;
                                                                });

                                                                setHiddenItems((prevHiddenItems) => {
                                                                    const nextHiddenItems = setBudgetItemHidden(prevHiddenItems, itemSelectionModal.department, item, !checked);
                                                                    safeLocalStorage.setItem('budget_hidden_items', JSON.stringify(nextHiddenItems));
                                                                    return nextHiddenItems;
                                                                });
                                                            }}
                                                        />
                                                        <span className={`text-sm font-bold truncate ${isSelected ? 'text-blue-900' : 'text-gray-600'}`}>{item}</span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    <div className="p-5 border-t border-gray-100 bg-white flex justify-end gap-3 rounded-b-2xl">
                                        <button
                                            onClick={() => finalizeItemSelection(true)}
                                            className="px-6 py-2.5 bg-black text-white text-sm font-bold rounded-xl hover:bg-gray-800 transition-all shadow-lg hover:shadow-xl active:scale-95"
                                        >
                                            완료
                                        </button>
                                    </div>
                                </div>
                            </div>
                            );
                        })()
                    }

                    {/* Trash Drop Zone - Only visible when dragging */}
                    {
                        draggedItem && (
                            <div
                                className={`fixed bottom-8 left-1/2 -translate-x-1/2 z-50 transition-all duration-300 ${isSidebarDragOver ? 'scale-110' : 'scale-100'}`}
                                onDragOver={handleSidebarDragOver}
                                onDragLeave={handleSidebarDragLeave}
                                onDrop={handleSidebarDrop}
                            >
                                <div className={`flex flex-col items-center justify-center w-32 h-32 rounded-full shadow-2xl backdrop-blur-md border-4 transition-all ${isSidebarDragOver ? 'bg-red-500/90 border-red-500 text-white' : 'bg-white/80 border-gray-200 text-gray-400'}`}>
                                    <Trash2 size={40} className={isSidebarDragOver ? 'animate-bounce' : ''} />
                                    <span className="text-xs font-black mt-2 uppercase tracking-tight">Drop to Delete</span>
                                </div>
                            </div>
                        )
                    }

                </div >
        </div >
    );
}
