import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Edit2, Plus, Trash2 } from 'lucide-react';
import type { BudgetTransaction } from '../../types';
import type {
    BudgetItemMappings,
    HierarchyBudgetCell,
    UnclassifiedBundle,
} from './budgetClassification';

interface ResolutionUnclassifiedPanelProps {
    year: number;
    totalCount: number;
    matchedCount: number;
    unclassifiedCount: number;
    unclassifiedAmount: number;
    bundles: UnclassifiedBundle[];
    cells: HierarchyBudgetCell[];
    budgetTeams: string[];
    mappings: BudgetItemMappings;
    canEditBudget: boolean;
    isOpen: boolean;
    onToggleOpen: () => void;
    onViewUnclassified: () => void;
    onAssignBundle: (bundle: UnclassifiedBundle, target: { department: string; budgetItem: string }) => Promise<void>;
    onCreateItemForBundle: (bundle: UnclassifiedBundle, department: string, itemName: string) => Promise<void>;
    onAssignRow: (rowKey: string, transaction: BudgetTransaction, target: { department: string; budgetItem: string }) => Promise<void>;
    onCreateItemForRow: (rowKey: string, transaction: BudgetTransaction, department: string, itemName: string) => Promise<void>;
    onRemoveGroupRule: (groupKey: string) => Promise<void>;
    onRemoveRowOverride: (rowKey: string) => Promise<void>;
    onEditTransaction?: (transaction: BudgetTransaction) => void;
    onDeleteTransaction?: (transaction: BudgetTransaction) => Promise<void>;
    zeroBudgetHint: string | null;
    onDismissZeroBudgetHint: () => void;
    panelRef?: React.RefObject<HTMLDivElement | null>;
}

const CREATE_NEW_OPTION = '__CREATE_NEW__';

export default function ResolutionUnclassifiedPanel({
    year,
    totalCount,
    matchedCount,
    unclassifiedCount,
    unclassifiedAmount,
    bundles,
    cells,
    budgetTeams,
    mappings,
    canEditBudget,
    isOpen,
    onToggleOpen,
    onViewUnclassified,
    onAssignBundle,
    onCreateItemForBundle,
    onAssignRow,
    onCreateItemForRow,
    onRemoveGroupRule,
    onRemoveRowOverride,
    onEditTransaction,
    onDeleteTransaction,
    zeroBudgetHint,
    onDismissZeroBudgetHint,
    panelRef,
}: ResolutionUnclassifiedPanelProps) {
    const [bundleChoice, setBundleChoice] = useState<Record<string, string>>({});
    const [bundleNewDept, setBundleNewDept] = useState<Record<string, string>>({});
    const [bundleNewName, setBundleNewName] = useState<Record<string, string>>({});
    const [expandedBundles, setExpandedBundles] = useState<Record<string, boolean>>({});
    const [rowChoice, setRowChoice] = useState<Record<string, string>>({});
    const [rowNewDept, setRowNewDept] = useState<Record<string, string>>({});
    const [rowNewName, setRowNewName] = useState<Record<string, string>>({});
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [showSavedRules, setShowSavedRules] = useState(false);

    const groupRuleEntries = Object.entries(mappings.groupRules || {});
    const rowOverrideEntries = Object.entries(mappings.rowOverrides || {});
    const savedRuleCount = groupRuleEntries.length + rowOverrideEntries.length;

    if (totalCount === 0 && savedRuleCount === 0 && !zeroBudgetHint) {
        return null;
    }

    const findCellById = (val: string): HierarchyBudgetCell | undefined => {
        if (!val.startsWith('cell:')) return undefined;
        const id = val.slice(5);
        return cells.find(c => c.itemId === id);
    };

    const defaultDeptFor = (dept: string): string => {
        if (budgetTeams.includes(dept)) return dept;
        return budgetTeams[0] || '공통';
    };

    const runBusy = async (key: string, fn: () => Promise<void>) => {
        setBusyKey(key);
        try {
            await fn();
        } finally {
            setBusyKey(null);
        }
    };

    return (
        <div ref={panelRef} className="flex flex-col gap-3 shrink-0" data-testid="resolution-classification-section">
            {totalCount > 0 && (
                <div
                    data-testid="resolution-upload-summary"
                    className={`rounded-2xl px-5 py-3.5 border flex flex-wrap items-center justify-between gap-3 ${
                        unclassifiedCount > 0
                            ? 'bg-amber-50 border-amber-200 text-amber-950'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}
                >
                    <div className="flex items-center gap-2.5 text-sm font-bold">
                        {unclassifiedCount > 0 ? (
                            <AlertTriangle size={18} className="text-amber-600 shrink-0" />
                        ) : (
                            <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                        )}
                        <span>
                            {unclassifiedCount > 0
                                ? `${year}년 결의서 ${totalCount}건 중 ${matchedCount}건은 과목에 잡혔고, ${unclassifiedCount}건(${unclassifiedAmount.toLocaleString()}원)은 미분류예요`
                                : `${year}년 결의서 ${totalCount}건 중 ${matchedCount}건 모두 과목에 잡혔어요.`}
                        </span>
                    </div>

                    <div className="flex items-center gap-2">
                        {savedRuleCount > 0 && canEditBudget && (
                            <button
                                type="button"
                                onClick={() => setShowSavedRules(prev => !prev)}
                                className="px-3 py-1.5 rounded-lg bg-white/80 border border-gray-200 text-xs font-bold text-gray-700 hover:bg-white transition-colors"
                            >
                                기억된 연결 ({savedRuleCount})
                            </button>
                        )}
                        {unclassifiedCount > 0 && (
                            <button
                                type="button"
                                data-testid="resolution-view-unclassified"
                                onClick={onViewUnclassified}
                                className="px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 transition-colors"
                            >
                                목록 보기
                            </button>
                        )}
                    </div>
                </div>
            )}

            {zeroBudgetHint && (
                <div
                    data-testid="zero-budget-guidance"
                    className="rounded-xl px-4 py-3 bg-blue-50 border border-blue-200 text-blue-900 text-xs font-bold flex items-center justify-between gap-3"
                >
                    <span>{zeroBudgetHint}</span>
                    <button
                        type="button"
                        onClick={onDismissZeroBudgetHint}
                        className="text-blue-600 hover:text-blue-800 shrink-0 px-2 py-0.5 rounded"
                    >
                        닫기
                    </button>
                </div>
            )}

            {showSavedRules && savedRuleCount > 0 && canEditBudget && (
                <div className="rounded-2xl bg-white border border-gray-200 p-4 shadow-sm">
                    <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-black text-gray-800">기억된 과목 연결 규칙 ({savedRuleCount}개)</h4>
                        <button
                            type="button"
                            onClick={() => setShowSavedRules(false)}
                            className="text-xs font-bold text-gray-400 hover:text-gray-700"
                        >
                            닫기
                        </button>
                    </div>
                    <div className="max-h-40 overflow-y-auto divide-y divide-gray-100 text-xs">
                        {groupRuleEntries.map(([key, rule]) => (
                            <div key={`g-${key}`} className="py-2 flex items-center justify-between gap-2">
                                <span className="text-gray-700 font-medium">
                                    <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 font-bold mr-1.5">묶음</span>
                                    {rule.sourceLabel || key} → <strong className="text-gray-900">[{rule.department}] {rule.budgetItem}</strong>
                                </span>
                                <button
                                    type="button"
                                    disabled={busyKey === `del-g-${key}`}
                                    onClick={() => runBusy(`del-g-${key}`, () => onRemoveGroupRule(key))}
                                    className="text-rose-600 hover:text-rose-800 font-bold inline-flex items-center gap-1 shrink-0"
                                >
                                    <Trash2 size={12} /> 해제
                                </button>
                            </div>
                        ))}
                        {rowOverrideEntries.map(([key, rule]) => (
                            <div key={`r-${key}`} className="py-2 flex items-center justify-between gap-2">
                                <span className="text-gray-700 font-medium">
                                    <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-bold mr-1.5">개별 행</span>
                                    {rule.sourceLabel || key} → <strong className="text-gray-900">[{rule.department}] {rule.budgetItem}</strong>
                                </span>
                                <button
                                    type="button"
                                    disabled={busyKey === `del-r-${key}`}
                                    onClick={() => runBusy(`del-r-${key}`, () => onRemoveRowOverride(key))}
                                    className="text-rose-600 hover:text-rose-800 font-bold inline-flex items-center gap-1 shrink-0"
                                >
                                    <Trash2 size={12} /> 해제
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {bundles.length > 0 && (
                <div
                    data-testid="unclassified-bundles-panel"
                    className="rounded-2xl bg-white border border-amber-200 shadow-sm overflow-hidden"
                >
                    <div className="px-5 py-3.5 bg-amber-50/60 border-b border-amber-100 flex items-center justify-between gap-3">
                        <div>
                            <h3 className="text-sm font-black text-gray-900">
                                미분류 묶음 지정 ({bundles.length}개 묶음 · {bundles.reduce((s, b) => s + b.count, 0)}건 · {bundles.reduce((s, b) => s + b.totalAmount, 0).toLocaleString()}원)
                            </h3>
                            <p className="text-xs font-medium text-gray-500 mt-0.5">
                                묶음마다 한 번만 과목을 고르면 모든 행이 연결되고, 다음 업로드에서도 같은 과목 이름은 자동으로 잡힙니다.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={onToggleOpen}
                            className="px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 shrink-0"
                        >
                            {isOpen ? '접기' : '펼치기'}
                        </button>
                    </div>

                    {isOpen && (
                        <div className="max-h-[420px] overflow-y-auto divide-y divide-gray-100">
                            {bundles.map(bundle => {
                                const selected = bundleChoice[bundle.groupKey] ?? '';
                                const isExpanded = Boolean(expandedBundles[bundle.groupKey]);
                                const recommended = cells.filter(c => c.normalizedItem === bundle.normalizedItem);
                                const recommendedIds = new Set(recommended.map(c => c.itemId));
                                const otherCells = cells.filter(c => !recommendedIds.has(c.itemId));
                                const chosenCell = findCellById(selected);
                                const newDept = bundleNewDept[bundle.groupKey] ?? defaultDeptFor(bundle.normalizedDept);
                                const defaultNewItemName = bundle.budgetItem || bundle.projectName || '새 과목';
                                const newName = bundleNewName[bundle.groupKey] ?? defaultNewItemName;
                                const isBusy = busyKey === `bundle-${bundle.groupKey}`;

                                return (
                                    <div key={bundle.groupKey} className="p-4 bg-white" data-testid="unclassified-bundle-card">
                                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                <span className="px-2 py-0.5 rounded-md bg-gray-100 text-gray-600 text-xs font-bold shrink-0">
                                                    {bundle.department}
                                                </span>
                                                <span className="text-sm font-black text-gray-900 break-all">
                                                    {bundle.displayTitle}
                                                </span>
                                                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-bold font-mono shrink-0">
                                                    {bundle.count}건 · {bundle.totalAmount.toLocaleString()}원
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => setExpandedBundles(prev => ({ ...prev, [bundle.groupKey]: !isExpanded }))}
                                                    className="inline-flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-gray-900 ml-1"
                                                >
                                                    {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                                    행별 내역 ({bundle.count}건)
                                                </button>
                                            </div>

                                            {canEditBudget ? (
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <select
                                                        aria-label={`${bundle.displayTitle} 연결 과목 선택`}
                                                        value={selected}
                                                        onChange={e => setBundleChoice(prev => ({ ...prev, [bundle.groupKey]: e.target.value }))}
                                                        className="text-xs font-bold border border-gray-200 rounded-lg px-3 py-2 bg-white text-gray-800 min-w-[220px]"
                                                    >
                                                        <option value="">연결할 예산 과목 선택…</option>
                                                        {recommended.length > 0 && (
                                                            <optgroup label="같은 과목명 추천">
                                                                {recommended.map(c => (
                                                                    <option key={c.itemId} value={`cell:${c.itemId}`}>
                                                                        [{c.department}] {c.budgetItem}
                                                                    </option>
                                                                ))}
                                                            </optgroup>
                                                        )}
                                                        {otherCells.length > 0 && (
                                                            <optgroup label="기존 예산 과목">
                                                                {otherCells.map(c => (
                                                                    <option key={c.itemId} value={`cell:${c.itemId}`}>
                                                                        [{c.department}] {c.budgetItem}
                                                                    </option>
                                                                ))}
                                                            </optgroup>
                                                        )}
                                                        <optgroup label="새 과목 추가">
                                                            <option value={CREATE_NEW_OPTION}>+ 새 과목으로 만들기 (예산 0원)</option>
                                                        </optgroup>
                                                    </select>

                                                    {selected !== CREATE_NEW_OPTION && (
                                                        <button
                                                            type="button"
                                                            disabled={!chosenCell || isBusy}
                                                            onClick={() => {
                                                                if (!chosenCell) return;
                                                                runBusy(`bundle-${bundle.groupKey}`, () =>
                                                                    onAssignBundle(bundle, {
                                                                        department: chosenCell.department,
                                                                        budgetItem: chosenCell.budgetItem,
                                                                    })
                                                                );
                                                            }}
                                                            className="px-3.5 py-2 rounded-lg bg-black text-white text-xs font-bold hover:bg-gray-800 disabled:opacity-40 whitespace-nowrap"
                                                        >
                                                            {isBusy ? '연결 중…' : '묶음 지정'}
                                                        </button>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="text-xs font-bold text-gray-400">예산 담당자만 과목을 지정할 수 있습니다.</span>
                                            )}
                                        </div>

                                        {canEditBudget && selected === CREATE_NEW_OPTION && (
                                            <div className="mt-3 p-3 rounded-xl bg-gray-50 border border-gray-200 flex flex-col gap-2">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="text-xs font-bold text-gray-600">부서</span>
                                                    <select
                                                        aria-label={`${bundle.displayTitle} 새 과목 부서`}
                                                        value={newDept}
                                                        onChange={e => setBundleNewDept(prev => ({ ...prev, [bundle.groupKey]: e.target.value }))}
                                                        className="text-xs font-bold border border-gray-200 rounded-lg px-2.5 py-1.5 bg-white"
                                                    >
                                                        {budgetTeams.map(team => (
                                                            <option key={team} value={team}>{team}</option>
                                                        ))}
                                                    </select>
                                                    <span className="text-xs font-bold text-gray-600 ml-1">새 과목명</span>
                                                    <input
                                                        type="text"
                                                        aria-label={`${bundle.displayTitle} 새 과목 이름`}
                                                        value={newName}
                                                        onChange={e => setBundleNewName(prev => ({ ...prev, [bundle.groupKey]: e.target.value }))}
                                                        className="text-xs font-bold border border-gray-200 rounded-lg px-3 py-1.5 bg-white min-w-[180px]"
                                                    />
                                                    {bundle.projectName && bundle.budgetItem && bundle.projectName !== bundle.budgetItem && (
                                                        <div className="flex items-center gap-1">
                                                            <button
                                                                type="button"
                                                                onClick={() => setBundleNewName(prev => ({ ...prev, [bundle.groupKey]: bundle.budgetItem }))}
                                                                className="px-2 py-1 rounded bg-white border border-gray-200 text-[11px] font-bold text-gray-600 hover:text-black"
                                                            >
                                                                {bundle.budgetItem}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setBundleNewName(prev => ({ ...prev, [bundle.groupKey]: bundle.projectName }))}
                                                                className="px-2 py-1 rounded bg-white border border-gray-200 text-[11px] font-bold text-gray-600 hover:text-black"
                                                            >
                                                                {bundle.projectName}
                                                            </button>
                                                        </div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        disabled={!newName.trim() || isBusy}
                                                        onClick={() =>
                                                            runBusy(`bundle-${bundle.groupKey}`, () =>
                                                                onCreateItemForBundle(bundle, newDept, newName.trim())
                                                            )
                                                        }
                                                        className="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-40 inline-flex items-center gap-1"
                                                    >
                                                        <Plus size={13} /> {isBusy ? '생성 중…' : '새 과목 만들고 연결'}
                                                    </button>
                                                </div>
                                                <p className="text-[11px] font-bold text-blue-700">
                                                    예산 금액은 0원으로 먼저 들어가며, 금액은 나중에 부서 선택 후 톱니바퀴(예산 과목 설정)나 계층 편집 모드에서 채워 주세요.
                                                </p>
                                            </div>
                                        )}

                                        {isExpanded && (
                                            <div className="mt-3 rounded-xl border border-gray-100 overflow-x-auto max-h-60 overflow-y-auto">
                                                <table className="w-full text-xs border-collapse">
                                                    <thead className="bg-gray-50 text-gray-500 sticky top-0">
                                                        <tr>
                                                            <th className="px-3 py-2 text-left">결의번호</th>
                                                            <th className="px-3 py-2 text-left">날짜</th>
                                                            <th className="px-3 py-2 text-left">작성자</th>
                                                            <th className="px-3 py-2 text-left">적요 / 거래처</th>
                                                            <th className="px-3 py-2 text-right">금액</th>
                                                            {canEditBudget && <th className="px-3 py-2 text-right">행 단위 지정</th>}
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-gray-100 bg-white">
                                                        {bundle.rows.map(({ rowKey, transaction: t }) => {
                                                            const rSelected = rowChoice[rowKey] ?? '';
                                                            const rCell = findCellById(rSelected);
                                                            const rDept = rowNewDept[rowKey] ?? defaultDeptFor(bundle.normalizedDept);
                                                            const rName = rowNewName[rowKey] ?? defaultNewItemName;
                                                            const rBusy = busyKey === `row-${rowKey}`;

                                                            return (
                                                                <tr key={rowKey} className="hover:bg-gray-50/80">
                                                                    <td className="px-3 py-2 font-mono text-gray-600 whitespace-nowrap">{t.approvalNo}</td>
                                                                    <td className="px-3 py-2 font-mono text-gray-500 whitespace-nowrap">{t.date || '-'}</td>
                                                                    <td className="px-3 py-2 font-bold text-gray-700 whitespace-nowrap">{t.writer || '-'}</td>
                                                                    <td className="px-3 py-2 text-gray-800">
                                                                        {t.description}
                                                                        {t.vendor && <span className="ml-1.5 text-gray-400">({t.vendor})</span>}
                                                                    </td>
                                                                    <td className="px-3 py-2 text-right font-mono font-bold text-gray-900 whitespace-nowrap">
                                                                        {t.amount.toLocaleString()}원
                                                                    </td>
                                                                    {canEditBudget && (
                                                                        <td className="px-3 py-2 text-right whitespace-nowrap">
                                                                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                                                                <select
                                                                                    aria-label={`${t.approvalNo} 행 과목 선택`}
                                                                                    value={rSelected}
                                                                                    onChange={e => setRowChoice(prev => ({ ...prev, [rowKey]: e.target.value }))}
                                                                                    className="text-[11px] font-bold border border-gray-200 rounded-lg px-2 py-1 bg-white"
                                                                                >
                                                                                    <option value="">이 행만 따로 지정…</option>
                                                                                    {cells.map(c => (
                                                                                        <option key={c.itemId} value={`cell:${c.itemId}`}>
                                                                                            [{c.department}] {c.budgetItem}
                                                                                        </option>
                                                                                    ))}
                                                                                    <option value={CREATE_NEW_OPTION}>+ 새 과목으로 만들기</option>
                                                                                </select>
                                                                                {rSelected === CREATE_NEW_OPTION ? (
                                                                                    <>
                                                                                        <select
                                                                                            value={rDept}
                                                                                            onChange={e => setRowNewDept(prev => ({ ...prev, [rowKey]: e.target.value }))}
                                                                                            className="text-[11px] font-bold border border-gray-200 rounded-lg px-2 py-1 bg-white"
                                                                                        >
                                                                                            {budgetTeams.map(team => (
                                                                                                <option key={team} value={team}>{team}</option>
                                                                                            ))}
                                                                                        </select>
                                                                                        <input
                                                                                            type="text"
                                                                                            value={rName}
                                                                                            onChange={e => setRowNewName(prev => ({ ...prev, [rowKey]: e.target.value }))}
                                                                                            className="text-[11px] font-bold border border-gray-200 rounded-lg px-2 py-1 bg-white w-28"
                                                                                        />
                                                                                        <button
                                                                                            type="button"
                                                                                            disabled={!rName.trim() || rBusy}
                                                                                            onClick={() =>
                                                                                                runBusy(`row-${rowKey}`, () =>
                                                                                                    onCreateItemForRow(rowKey, t, rDept, rName.trim())
                                                                                                )
                                                                                            }
                                                                                            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-bold hover:bg-blue-700 disabled:opacity-40"
                                                                                        >
                                                                                            생성·지정
                                                                                        </button>
                                                                                    </>
                                                                                ) : (
                                                                                    <button
                                                                                        type="button"
                                                                                        disabled={!rCell || rBusy}
                                                                                        onClick={() => {
                                                                                            if (!rCell) return;
                                                                                            runBusy(`row-${rowKey}`, () =>
                                                                                                onAssignRow(rowKey, t, {
                                                                                                    department: rCell.department,
                                                                                                    budgetItem: rCell.budgetItem,
                                                                                                })
                                                                                            );
                                                                                        }}
                                                                                        className="px-2.5 py-1 rounded-lg bg-gray-900 text-white text-[11px] font-bold hover:bg-black disabled:opacity-40"
                                                                                    >
                                                                                        행 지정
                                                                                    </button>
                                                                                )}
                                                                                {onEditTransaction && (
                                                                                    <button
                                                                                        type="button"
                                                                                        disabled={rBusy}
                                                                                        onClick={() => onEditTransaction(t)}
                                                                                        className="p-1 rounded-lg text-gray-500 hover:text-black hover:bg-gray-100 disabled:opacity-40"
                                                                                        title="내역 수정"
                                                                                        aria-label={`${t.approvalNo || t.description || '거래'} 수정`}
                                                                                    >
                                                                                        <Edit2 size={13} />
                                                                                    </button>
                                                                                )}
                                                                                {onDeleteTransaction && (
                                                                                    <button
                                                                                        type="button"
                                                                                        disabled={rBusy}
                                                                                        onClick={() => runBusy(`row-${rowKey}`, () => onDeleteTransaction(t))}
                                                                                        className="p-1 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40"
                                                                                        title="내역 삭제"
                                                                                        aria-label={`${t.approvalNo || t.description || '거래'} 삭제`}
                                                                                    >
                                                                                        <Trash2 size={13} />
                                                                                    </button>
                                                                                )}
                                                                            </div>
                                                                        </td>
                                                                    )}
                                                                </tr>
                                                            );
                                                        })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
