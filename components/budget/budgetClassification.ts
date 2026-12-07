import type { BudgetTransaction } from '../../types';
import {
    getTransactionYear,
    normalizeBudgetItem,
    normalizeDepartmentName,
    toBudgetKey,
} from './budgetYear';

export interface BudgetMappingTarget {
    department: string;
    budgetItem: string;
    sourceLabel?: string;
}

export interface BudgetItemMappings {
    groupRules: Record<string, BudgetMappingTarget>;
    rowOverrides: Record<string, BudgetMappingTarget>;
}

export interface HierarchyNodeLike {
    id: string;
    name: string;
    originalName?: string;
    amount: number;
    type: 'root' | 'hang' | 'mok' | 'semok' | 'detail';
    children?: HierarchyNodeLike[];
}

export interface HierarchyBudgetCell {
    deptRootId: string;
    department: string;
    normalizedDept: string;
    groupName: string;
    itemId: string;
    budgetItem: string;
    normalizedItem: string;
    isLeaf: boolean;
}

export type ResolutionMatchSource = 'direct' | 'group-rule' | 'row-override';

export interface ResolvedTransactionInfo {
    rowKey: string;
    matched: boolean;
    source?: ResolutionMatchSource;
    cell?: HierarchyBudgetCell;
    bundleKey: string;
    bundleTitle: string;
}

export interface UnclassifiedBundleRow {
    rowKey: string;
    transaction: BudgetTransaction;
}

export interface UnclassifiedBundle {
    groupKey: string;
    fallbackKey: string;
    displayTitle: string;
    department: string;
    normalizedDept: string;
    projectName: string;
    budgetItem: string;
    normalizedItem: string;
    count: number;
    totalAmount: number;
    rows: UnclassifiedBundleRow[];
}

export interface QuarterlyAmounts {
    q1: number;
    q2: number;
    q3: number;
    q4: number;
}

export interface ResolutionClassificationResult {
    totalCount: number;
    matchedCount: number;
    unclassifiedCount: number;
    matchedAmount: number;
    unclassifiedAmount: number;
    unclassifiedQuarters: QuarterlyAmounts;
    matchedByItemId: Map<string, BudgetTransaction[]>;
    resolvedByTransaction: Map<BudgetTransaction, ResolvedTransactionInfo>;
    unclassifiedBundles: UnclassifiedBundle[];
    unclassifiedRows: UnclassifiedBundleRow[];
}

export const EMPTY_BUDGET_ITEM_MAPPINGS: BudgetItemMappings = {
    groupRules: {},
    rowOverrides: {},
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_MAPPING_ENTRIES = 5000;
const MAX_KEY_LENGTH = 300;
const MAX_LABEL_LENGTH = 200;

function sanitizeTargetMap(raw: unknown): Record<string, BudgetMappingTarget> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result: Record<string, BudgetMappingTarget> = Object.create(null);
    let count = 0;
    for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
        if (count >= MAX_MAPPING_ENTRIES) break;
        const key = String(rawKey || '').trim();
        if (!key || key.length > MAX_KEY_LENGTH || FORBIDDEN_KEYS.has(key)) continue;
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const candidate = value as Record<string, unknown>;
        const department = typeof candidate.department === 'string' ? candidate.department.trim() : '';
        const budgetItem = typeof candidate.budgetItem === 'string' ? candidate.budgetItem.trim() : '';
        if (!department || !budgetItem) continue;
        if (department.length > MAX_LABEL_LENGTH || budgetItem.length > MAX_LABEL_LENGTH) continue;
        const sourceLabel = typeof candidate.sourceLabel === 'string'
            ? candidate.sourceLabel.trim().slice(0, MAX_LABEL_LENGTH)
            : undefined;
        result[key] = sourceLabel ? { department, budgetItem, sourceLabel } : { department, budgetItem };
        count += 1;
    }
    return { ...result };
}

export function sanitizeBudgetItemMappings(raw: unknown): BudgetItemMappings {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { groupRules: {}, rowOverrides: {} };
    }
    const obj = raw as Record<string, unknown>;
    return {
        groupRules: sanitizeTargetMap(obj.groupRules),
        rowOverrides: sanitizeTargetMap(obj.rowOverrides),
    };
}

export function collectHierarchyCells(
    hierarchy: HierarchyNodeLike[] = [],
    configuredTeams: string[] = []
): HierarchyBudgetCell[] {
    const cells: HierarchyBudgetCell[] = [];
    const walkItems = (
        nodes: HierarchyNodeLike[],
        deptRoot: HierarchyNodeLike,
        normalizedDept: string,
        groupName: string
    ) => {
        for (const node of nodes) {
            if (!node) continue;
            if (node.type === 'hang') {
                walkItems(node.children || [], deptRoot, normalizedDept, node.name || '미지정');
                continue;
            }
            if (node.type === 'root') continue;
            const children = node.children || [];
            const normalizedItem = normalizeBudgetItem(node.name);
            if (normalizedItem) {
                cells.push({
                    deptRootId: deptRoot.id,
                    department: deptRoot.name,
                    normalizedDept,
                    groupName,
                    itemId: node.id,
                    budgetItem: node.name,
                    normalizedItem,
                    isLeaf: children.length === 0,
                });
            }
            if (children.length > 0) {
                walkItems(children, deptRoot, normalizedDept, groupName);
            }
        }
    };

    for (const root of Array.isArray(hierarchy) ? hierarchy : []) {
        if (!root) continue;
        const normalizedDept = normalizeDepartmentName(root.name, configuredTeams) || (root.name || '').trim();
        walkItems(root.children || [], root, normalizedDept, '미지정');
    }
    return cells;
}

export function findMatchingHierarchyCell(
    cells: HierarchyBudgetCell[],
    department: string | undefined,
    budgetItem: string | undefined,
    configuredTeams: string[] = []
): HierarchyBudgetCell | undefined {
    const normDept = normalizeDepartmentName(department, configuredTeams) || (department || '').trim();
    const normItem = normalizeBudgetItem(budgetItem);
    if (!normDept || !normItem) return undefined;
    const candidates = cells.filter(c => c.normalizedDept === normDept && c.normalizedItem === normItem);
    if (candidates.length === 0) return undefined;
    return candidates.find(c => c.isLeaf) || candidates[0];
}

export function buildBundleIdentity(t: BudgetTransaction, configuredTeams: string[] = []) {
    const rawDept = (t.department || '').trim() || '공통';
    const normalizedDept = normalizeDepartmentName(rawDept, configuredTeams) || '공통';
    const rawProject = (t.projectName || '').trim();
    const rawItem = (t.budgetItem || '').trim();
    const normalizedProject = normalizeBudgetItem(rawProject);
    const normalizedItem = normalizeBudgetItem(rawItem);
    const groupKey = `${normalizedDept}|${normalizedProject}|${normalizedItem}`;
    const fallbackKey = `${normalizedDept}||${normalizedItem}`;
    const displayTitle = rawProject && rawItem && normalizedProject !== normalizedItem
        ? `${rawProject} · ${rawItem}`
        : (rawItem || rawProject || '과목 미기재');

    return {
        groupKey,
        fallbackKey,
        displayTitle,
        department: rawDept,
        normalizedDept,
        projectName: rawProject,
        budgetItem: rawItem,
        normalizedItem,
    };
}

export function buildTransactionRowKeys(transactions: BudgetTransaction[]): Map<BudgetTransaction, string> {
    const seenCounts = new Map<string, number>();
    const result = new Map<BudgetTransaction, string>();
    for (const t of Array.isArray(transactions) ? transactions : []) {
        if (!t) continue;
        const year = getTransactionYear(t);
        const approvalNo = (t.approvalNo || '').trim();
        const normProj = normalizeBudgetItem(t.projectName);
        const normItem = normalizeBudgetItem(t.budgetItem);
        const amount = Number(t.amount) || 0;
        const desc = (t.description || '').trim();
        const base = `${year}|${approvalNo}|${normProj}|${normItem}|${amount}|${desc}`;
        const prevCount = seenCounts.get(base) || 0;
        seenCounts.set(base, prevCount + 1);
        result.set(t, prevCount === 0 ? base : `${base}#${prevCount}`);
    }
    return result;
}

export function sumQuarterlyAmounts(transactions: BudgetTransaction[]): QuarterlyAmounts {
    let q1 = 0;
    let q2 = 0;
    let q3 = 0;
    let q4 = 0;
    for (const t of transactions) {
        const amt = Number(t.amount) || 0;
        if (t.quarter === 1) q1 += amt;
        else if (t.quarter === 2) q2 += amt;
        else if (t.quarter === 3) q3 += amt;
        else if (t.quarter === 4) q4 += amt;
    }
    return { q1, q2, q3, q4 };
}

export function classifyResolutionTransactions(
    transactions: BudgetTransaction[],
    hierarchy: HierarchyNodeLike[],
    mappings: BudgetItemMappings = EMPTY_BUDGET_ITEM_MAPPINGS,
    configuredTeams: string[] = []
): ResolutionClassificationResult {
    const validTransactions = (Array.isArray(transactions) ? transactions : [])
        .filter(t => t && t.type !== '수기입력');
    const cells = collectHierarchyCells(hierarchy, configuredTeams);
    const rowKeys = buildTransactionRowKeys(validTransactions);
    const safeMappings = sanitizeBudgetItemMappings(mappings);

    const matchedByItemId = new Map<string, BudgetTransaction[]>();
    const resolvedByTransaction = new Map<BudgetTransaction, ResolvedTransactionInfo>();
    const bundleMap = new Map<string, UnclassifiedBundle>();
    const unclassifiedRows: UnclassifiedBundleRow[] = [];

    let matchedCount = 0;
    let matchedAmount = 0;
    let unclassifiedAmount = 0;

    for (const t of validTransactions) {
        const rowKey = rowKeys.get(t)!;
        const bundle = buildBundleIdentity(t, configuredTeams);
        const amount = Number(t.amount) || 0;

        let matchedCell: HierarchyBudgetCell | undefined;
        let source: ResolutionMatchSource | undefined;

        const rowOverride = safeMappings.rowOverrides[rowKey] || (t.id ? safeMappings.rowOverrides[t.id] : undefined);
        if (rowOverride) {
            matchedCell = findMatchingHierarchyCell(cells, rowOverride.department, rowOverride.budgetItem, configuredTeams);
            if (matchedCell) source = 'row-override';
        }

        if (!matchedCell) {
            matchedCell = findMatchingHierarchyCell(cells, t.department, t.budgetItem, configuredTeams);
            if (matchedCell) source = 'direct';
        }

        if (!matchedCell) {
            const groupRule = safeMappings.groupRules[bundle.groupKey] || safeMappings.groupRules[bundle.fallbackKey];
            if (groupRule) {
                matchedCell = findMatchingHierarchyCell(cells, groupRule.department, groupRule.budgetItem, configuredTeams);
                if (matchedCell) source = 'group-rule';
            }
        }

        if (matchedCell && source) {
            matchedCount += 1;
            matchedAmount += amount;
            const list = matchedByItemId.get(matchedCell.itemId);
            if (list) list.push(t);
            else matchedByItemId.set(matchedCell.itemId, [t]);
            resolvedByTransaction.set(t, {
                rowKey,
                matched: true,
                source,
                cell: matchedCell,
                bundleKey: bundle.groupKey,
                bundleTitle: bundle.displayTitle,
            });
            continue;
        }

        unclassifiedAmount += amount;
        const rowEntry: UnclassifiedBundleRow = { rowKey, transaction: t };
        unclassifiedRows.push(rowEntry);
        resolvedByTransaction.set(t, {
            rowKey,
            matched: false,
            bundleKey: bundle.groupKey,
            bundleTitle: bundle.displayTitle,
        });

        const existingBundle = bundleMap.get(bundle.groupKey);
        if (existingBundle) {
            existingBundle.count += 1;
            existingBundle.totalAmount += amount;
            existingBundle.rows.push(rowEntry);
        } else {
            bundleMap.set(bundle.groupKey, {
                ...bundle,
                count: 1,
                totalAmount: amount,
                rows: [rowEntry],
            });
        }
    }

    return {
        totalCount: validTransactions.length,
        matchedCount,
        unclassifiedCount: unclassifiedRows.length,
        matchedAmount,
        unclassifiedAmount,
        unclassifiedQuarters: sumQuarterlyAmounts(unclassifiedRows.map(r => r.transaction)),
        matchedByItemId,
        resolvedByTransaction,
        unclassifiedBundles: Array.from(bundleMap.values()),
        unclassifiedRows,
    };
}

export function filterUnclassifiedByDepartments(
    classification: ResolutionClassificationResult,
    departments: string[] | undefined,
    configuredTeams: string[] = []
): {
    bundles: UnclassifiedBundle[];
    count: number;
    amount: number;
    quarters: QuarterlyAmounts;
} {
    if (!departments || departments.length === 0) {
        return {
            bundles: classification.unclassifiedBundles,
            count: classification.unclassifiedCount,
            amount: classification.unclassifiedAmount,
            quarters: classification.unclassifiedQuarters,
        };
    }
    const allowedDepts = new Set(departments.map(d => normalizeDepartmentName(d, configuredTeams) || d.trim()));
    const bundles = classification.unclassifiedBundles.filter(b => allowedDepts.has(b.normalizedDept));
    const transactions = bundles.flatMap(b => b.rows.map(r => r.transaction));
    return {
        bundles,
        count: transactions.length,
        amount: transactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0),
        quarters: sumQuarterlyAmounts(transactions),
    };
}

export function applyBundleMapping(
    mappings: BudgetItemMappings,
    bundle: Pick<UnclassifiedBundle, 'groupKey' | 'displayTitle'>,
    target: { department: string; budgetItem: string }
): BudgetItemMappings {
    const clean = sanitizeBudgetItemMappings(mappings);
    return sanitizeBudgetItemMappings({
        ...clean,
        groupRules: {
            ...clean.groupRules,
            [bundle.groupKey]: {
                department: target.department.trim(),
                budgetItem: target.budgetItem.trim(),
                sourceLabel: bundle.displayTitle,
            },
        },
    });
}

export function applyRowOverride(
    mappings: BudgetItemMappings,
    rowKey: string,
    target: { department: string; budgetItem: string },
    sourceLabel?: string
): BudgetItemMappings {
    const clean = sanitizeBudgetItemMappings(mappings);
    return sanitizeBudgetItemMappings({
        ...clean,
        rowOverrides: {
            ...clean.rowOverrides,
            [rowKey]: {
                department: target.department.trim(),
                budgetItem: target.budgetItem.trim(),
                ...(sourceLabel ? { sourceLabel } : {}),
            },
        },
    });
}

export function removeGroupRule(mappings: BudgetItemMappings, groupKey: string): BudgetItemMappings {
    const clean = sanitizeBudgetItemMappings(mappings);
    const nextGroupRules = { ...clean.groupRules };
    delete nextGroupRules[groupKey];
    return { ...clean, groupRules: nextGroupRules };
}

export function removeRowOverride(mappings: BudgetItemMappings, rowKey: string): BudgetItemMappings {
    const clean = sanitizeBudgetItemMappings(mappings);
    const nextRowOverrides = { ...clean.rowOverrides };
    delete nextRowOverrides[rowKey];
    return { ...clean, rowOverrides: nextRowOverrides };
}

export function appendNewBudgetItemToHierarchy<
    TNode extends HierarchyNodeLike,
    TPlan extends {
        department: string;
        budgetItem: string;
        categoryGroup?: string;
        source: string;
        category1: string;
        projectName: string;
        category2: string;
        budgetAmount: number;
        manualEntries: any[];
        order?: number;
        year?: number;
    }
>(params: {
    hierarchy: TNode[];
    plans: Record<string, TPlan>;
    year: number;
    department: string;
    itemName: string;
    configuredTeams?: string[];
    makeId?: (prefix: string) => string;
}): {
    tree: TNode[];
    plans: Record<string, TPlan>;
    departmentName: string;
    itemName: string;
    planKey: string;
    createdNewNode: boolean;
} {
    const {
        hierarchy,
        plans,
        year,
        department,
        itemName,
        configuredTeams = [],
        makeId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    } = params;

    const trimmedDept = (department || '').trim() || '공통';
    const trimmedItem = (itemName || '').trim();
    const normDept = normalizeDepartmentName(trimmedDept, configuredTeams) || trimmedDept;
    const normItem = normalizeBudgetItem(trimmedItem);

    const nextTree: HierarchyNodeLike[] = JSON.parse(JSON.stringify(Array.isArray(hierarchy) ? hierarchy : []));
    let root = nextTree.find(r => (normalizeDepartmentName(r.name, configuredTeams) || r.name.trim()) === normDept);
    let createdNewNode = false;

    if (!root) {
        root = {
            id: makeId('root'),
            name: trimmedDept,
            type: 'root',
            amount: 0,
            children: [],
        };
        nextTree.push(root);
        createdNewNode = true;
    }

    if (!root.children) root.children = [];

    const existingCells = collectHierarchyCells([root], configuredTeams);
    const existingItem = existingCells.find(c => c.normalizedItem === normItem);
    const finalItemName = existingItem ? existingItem.budgetItem : trimmedItem;

    if (!existingItem && trimmedItem) {
        root.children.push({
            id: makeId('mok'),
            name: trimmedItem,
            originalName: trimmedItem,
            type: 'mok',
            amount: 0,
            children: [],
        });
        createdNewNode = true;
    }

    const planKey = toBudgetKey(year, root.name, finalItemName);
    const nextPlans: Record<string, TPlan> = { ...plans };
    if (planKey && !nextPlans[planKey]) {
        nextPlans[planKey] = {
            department: root.name,
            budgetItem: finalItemName,
            categoryGroup: '미지정',
            source: '',
            category1: '',
            projectName: '',
            category2: finalItemName,
            budgetAmount: 0,
            manualEntries: [],
            order: Object.keys(nextPlans).length,
            year,
        } as TPlan;
    }

    return {
        tree: nextTree as TNode[],
        plans: nextPlans,
        departmentName: root.name,
        itemName: finalItemName,
        planKey,
        createdNewNode,
    };
}

export function computeBudgetSummaryTotals(
    groupRows: Array<{ level?: number; amount?: number; execution?: number; pumiSum?: number }>,
    unclassifiedAmount: number = 0
): {
    totalBudget: number;
    matchedSpent: number;
    unclassifiedSpent: number;
    totalSpent: number;
    totalDrafts: number;
    balance: number;
    ratio: number;
} {
    let totalBudget = 0;
    let matchedSpent = 0;
    let totalDrafts = 0;

    for (const row of groupRows) {
        if (row.level === 0) {
            totalBudget += row.amount || 0;
            matchedSpent += row.execution || 0;
            totalDrafts += row.pumiSum || 0;
        }
    }

    const unclassifiedSpent = Number(unclassifiedAmount) || 0;
    const totalSpent = matchedSpent + unclassifiedSpent;
    const balance = totalBudget - totalSpent;
    const ratio = totalBudget > 0 ? (totalSpent / totalBudget) * 100 : 0;

    return {
        totalBudget,
        matchedSpent,
        unclassifiedSpent,
        totalSpent,
        totalDrafts: totalDrafts + unclassifiedSpent,
        balance,
        ratio,
    };
}

export function formatResolutionUploadSummary(
    totalCount: number,
    matchedCount: number,
    unclassifiedCount: number
): string {
    if (unclassifiedCount > 0) {
        return `${totalCount}건 중 ${matchedCount}건은 과목에 잡혔고, ${unclassifiedCount}건은 미분류예요 (목록 보기)`;
    }
    return `${totalCount}건 중 ${matchedCount}건 모두 과목에 잡혔어요.`;
}
