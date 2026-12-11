export interface BudgetTreeNode {
    id: string;
    name: string;
    amount: number;
    type: 'root' | 'hang' | 'mok' | 'semok' | 'detail';
    children?: BudgetTreeNode[];
}

export type DropPosition = 'before' | 'inside' | 'after';

export interface MoveResult<T extends BudgetTreeNode> {
    ok: boolean;
    tree: T[];
    message: string;
}

interface Located {
    node: BudgetTreeNode;
    siblings: BudgetTreeNode[];
    parent: BudgetTreeNode | null;
    level: number;
}

const GROUP_LEVEL = 1;
const PARENT_ITEM_LEVEL = 2;
const CHILD_ITEM_LEVEL = 3;
const LOOSE_GROUP_PREFIX = 'loose-';

function locate(tree: BudgetTreeNode[], id: string): Located | null {
    const search = (siblings: BudgetTreeNode[], parent: BudgetTreeNode | null, level: number): Located | null => {
        for (const node of siblings) {
            const isGroup = level === GROUP_LEVEL && node.type === 'hang';
            const nodeLevel = level === GROUP_LEVEL && !isGroup ? PARENT_ITEM_LEVEL : level;
            if (node.id === id) return { node, siblings, parent, level: nodeLevel };
            const found = search(node.children || [], node, nodeLevel + 1);
            if (found) return found;
        }
        return null;
    };
    return search(tree, null, 0);
}

function isDescendant(ancestor: BudgetTreeNode, id: string): boolean {
    return (ancestor.children || []).some(child => child.id === id || isDescendant(child, id));
}

/**
 * Drag-and-drop move for the 3-level budget tree (department > group > parent item > child item).
 * Never mutates `tree`; on rejection returns it unchanged with ok=false.
 * - Dropping on a group header (a `hang` node or `loose-<departmentId>`) always moves inside the group as a parent item.
 * - Dropping inside a parent item makes the source its child item; a source that has children is rejected.
 * - Dropping before/after an item makes the source its sibling at that item's level.
 * - A node cannot be moved into itself or its own descendants.
 */
export function moveNode<T extends BudgetTreeNode>(
    tree: T[],
    sourceId: string,
    targetId: string,
    position: DropPosition
): MoveResult<T> {
    const reject = (message: string): MoveResult<T> => ({ ok: false, tree, message });

    const next = JSON.parse(JSON.stringify(tree)) as BudgetTreeNode[];
    const containerId = targetId.startsWith(LOOSE_GROUP_PREFIX) ? targetId.slice(LOOSE_GROUP_PREFIX.length) : targetId;
    const source = locate(next, sourceId);
    const target = locate(next, containerId);

    if (!source || !target) return reject('옮길 항목이나 놓을 위치를 찾지 못했습니다.');
    if (source.level < PARENT_ITEM_LEVEL) return reject('부서와 그룹은 끌어서 옮길 수 없습니다.');
    if (sourceId === containerId || isDescendant(source.node, containerId)) {
        return reject('자신이나 자신의 하위 항목으로 이동할 수 없습니다.');
    }
    if (target.level > CHILD_ITEM_LEVEL) return reject('이 위치에는 놓을 수 없습니다.');

    const dropsIntoGroup = target.level <= GROUP_LEVEL;
    const dropsIntoParentItem = target.level === PARENT_ITEM_LEVEL && position === 'inside';
    const insertsInside = dropsIntoGroup || dropsIntoParentItem;
    const newLevel = dropsIntoGroup ? PARENT_ITEM_LEVEL : dropsIntoParentItem ? CHILD_ITEM_LEVEL : target.level;
    const moved = source.node;

    if (newLevel === CHILD_ITEM_LEVEL && (moved.children || []).length > 0) {
        return reject(`'${moved.name}'에 새끼 항목이 있어 다른 어미 항목 아래로 넣을 수 없습니다. 새끼 항목을 먼저 옮겨 주세요.`);
    }

    source.siblings.splice(source.siblings.indexOf(moved), 1);

    if (newLevel === PARENT_ITEM_LEVEL) moved.type = 'mok';
    else if (moved.type === 'mok') moved.type = 'semok';

    if (insertsInside) {
        target.node.children = [...(target.node.children || []), moved];
    } else {
        const targetIndex = target.siblings.indexOf(target.node);
        target.siblings.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, moved);
    }

    const newParentName = insertsInside
        ? (targetId.startsWith(LOOSE_GROUP_PREFIX) ? '미지정' : target.node.name)
        : (target.parent ? target.parent.name : '');
    const message = newLevel === source.level && !insertsInside
        ? `'${moved.name}' 항목의 순서를 바꿨습니다.`
        : newLevel === PARENT_ITEM_LEVEL
            ? `'${moved.name}' 항목이 '${newParentName}'의 어미 항목으로 이동되었습니다.`
            : `'${moved.name}' 항목이 어미 항목 '${newParentName}'의 새끼 항목으로 이동되었습니다.`;

    return { ok: true, tree: next as T[], message };
}

export function rollupAmount(ownAmount: number, childAmounts: number[]): number {
    if (childAmounts.length === 0) return ownAmount;
    return childAmounts.reduce((sum, amount) => sum + amount, 0);
}

export function balanceAndRatio(amount: number, execution: number): { balance: number; ratio: number } {
    return { balance: amount - execution, ratio: amount > 0 ? (execution / amount) * 100 : 0 };
}

/**
 * A node's own budget amount for the selected year (before any rollup of its children).
 * The hierarchy amount is the pre-year-split store, i.e. the legacy year's amount, so only the legacy year
 * falls back to it; any other year without a plan amount has a budget of 0.
 */
export function resolveOwnAmount(
    plan: { budgetAmount?: number } | undefined,
    hierarchyAmount: number,
    isLegacyYear: boolean
): number {
    if (plan?.budgetAmount) return plan.budgetAmount;
    return isLegacyYear ? hierarchyAmount : 0;
}

export function withZeroAmounts<T extends { amount?: number; children?: T[] }>(tree: T[]): T[] {
    return tree.map(node => ({
        ...node,
        amount: 0,
        ...(node.children ? { children: withZeroAmounts(node.children) } : {}),
    }));
}

export function findDepartmentOfNode<T extends BudgetTreeNode>(tree: T[], targetId: string): T | null {
    for (const root of tree) {
        if (root.id === targetId) return root;
        if (isDescendant(root, targetId)) return root;
    }
    return null;
}

export function collectSubtreeItemNames(node: BudgetTreeNode): string[] {
    const names: string[] = [];
    const walk = (curr: BudgetTreeNode) => {
        if (curr.type !== 'root' && curr.type !== 'hang' && curr.name) {
            names.push(curr.name);
        }
        (curr.children || []).forEach(walk);
    };
    walk(node);
    return names;
}

export interface SyncHierarchyOptions<P> {
    normalizeDept: (name?: string) => string;
    normalizeItem: (name?: string) => string;
    toBaseKey: (dept: string, item: string) => string;
    stripYear: (key: string) => string;
    getPlanYear: (plan: P, key?: string) => number;
    legacyYear: number;
    hiddenBaseKeys?: ReadonlySet<string>;
}

export function syncHierarchyTreeWithPlans<
    T extends BudgetTreeNode,
    P extends { department?: string; budgetItem?: string; budgetAmount?: number }
>(
    prevTree: T[],
    plans: Record<string, P>,
    opts: SyncHierarchyOptions<P>
): { tree: T[]; changed: boolean } {
    const next: BudgetTreeNode[] = Array.isArray(prevTree) ? JSON.parse(JSON.stringify(prevTree)) : [];
    let changed = false;

    const validBaseKeys = new Set(Object.keys(plans).map(opts.stripYear));

    const findItemInSubtree = (nodes: BudgetTreeNode[], normalizedItemName: string): BudgetTreeNode | null => {
        for (const node of nodes) {
            if (node.type !== 'hang' && node.type !== 'root' && opts.normalizeItem(node.name) === normalizedItemName) {
                return node;
            }
            if (node.children && node.children.length > 0) {
                const found = findItemInSubtree(node.children, normalizedItemName);
                if (found) return found;
            }
        }
        return null;
    };

    Object.entries(plans).forEach(([planKey, plan]) => {
        if (!plan || !plan.department || !plan.budgetItem) return;
        const dept = plan.department;
        const itemName = plan.budgetItem;
        const normalizedItemName = opts.normalizeItem(itemName);
        const targetDeptNorm = opts.normalizeDept(dept);

        let root = next.find(r => opts.normalizeDept(r.name) === targetDeptNorm);
        if (!root) {
            root = {
                id: `root-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
                name: dept,
                type: 'root',
                amount: 0,
                children: [],
            };
            next.push(root);
            changed = true;
        }

        if (!root.children) root.children = [];
        let existingItem = findItemInSubtree(root.children, normalizedItemName);
        if (!existingItem) {
            existingItem = {
                id: `mok-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
                name: itemName,
                type: 'mok',
                amount: opts.getPlanYear(plan, planKey) === opts.legacyYear ? (plan.budgetAmount || 0) : 0,
                children: [],
            };
            root.children.push(existingItem);
            changed = true;
        } else if (
            opts.getPlanYear(plan, planKey) === opts.legacyYear &&
            plan.budgetAmount &&
            (!existingItem.children || existingItem.children.length === 0) &&
            existingItem.amount !== plan.budgetAmount
        ) {
            existingItem.amount = plan.budgetAmount;
            changed = true;
        }
    });

    const pruneItems = (nodes: BudgetTreeNode[], rootName: string): BudgetTreeNode[] => {
        const result: BudgetTreeNode[] = [];
        for (const child of nodes) {
            const nextChildren = child.children ? pruneItems(child.children, rootName) : [];
            if (child.children && nextChildren.length !== child.children.length) {
                changed = true;
            }
            const updatedChild: BudgetTreeNode = child.children ? { ...child, children: nextChildren } : child;
            if (updatedChild.type === 'hang') {
                result.push(updatedChild);
                continue;
            }
            const baseKey = opts.toBaseKey(rootName, updatedChild.name);
            const hasPlans = validBaseKeys.has(baseKey);
            const hasDetails = nextChildren.length > 0;
            const shouldPruneLeaf = opts.hiddenBaseKeys
                ? !hasPlans && opts.hiddenBaseKeys.has(baseKey)
                : !hasPlans;
            if (!shouldPruneLeaf || hasDetails) {
                result.push(updatedChild);
            } else {
                changed = true;
            }
        }
        return result;
    };

    next.forEach(root => {
        if (root.children && Array.isArray(root.children)) {
            root.children = pruneItems(root.children, root.name);
        }
    });

    if (!changed) {
        return { tree: prevTree, changed: false };
    }

    const calculateSummary = (items: BudgetTreeNode[]): BudgetTreeNode[] => {
        return items.map(item => {
            if (item.children && item.children.length > 0) {
                const updatedChildren = calculateSummary(item.children);
                const totalAmount = updatedChildren.reduce((sum, child) => sum + (child.amount || 0), 0);
                return { ...item, children: updatedChildren, amount: totalAmount };
            }
            return item;
        });
    };

    return { tree: calculateSummary(next) as T[], changed: true };
}

export interface PlanKeyMigrationOptions<P> {
    normalizeDept: (name?: string) => string;
    normalizeItem: (name?: string) => string;
    toPlanKey: (year: number, dept: string, item: string) => string;
    getPlanYear: (plan: P, key?: string) => number;
}

export function migratePlansOnRename<
    P extends { department: string; budgetItem: string; category2?: string; year?: number }
>(
    plans: Record<string, P>,
    params: {
        oldDepartment: string;
        newDepartment: string;
        oldItemName?: string;
        newItemName?: string;
    },
    opts: PlanKeyMigrationOptions<P>
): { plans: Record<string, P>; changed: boolean; deletedKeys: string[]; updatedKeys: string[] } {
    const oldDeptNorm = opts.normalizeDept(params.oldDepartment);
    const oldItemNorm = params.oldItemName !== undefined ? opts.normalizeItem(params.oldItemName) : null;
    const nextPlans: Record<string, P> = {};
    const deletedKeys: string[] = [];
    const updatedKeys: string[] = [];
    let changed = false;

    for (const [key, plan] of Object.entries(plans || {})) {
        if (!plan) continue;
        const planDeptNorm = opts.normalizeDept(plan.department);
        const planItemNorm = opts.normalizeItem(plan.budgetItem);
        const deptMatches = planDeptNorm === oldDeptNorm;
        const itemMatches = oldItemNorm === null ? true : planItemNorm === oldItemNorm;

        if (!deptMatches || !itemMatches) {
            if (!nextPlans[key]) nextPlans[key] = plan;
            continue;
        }

        const year = opts.getPlanYear(plan, key);
        const targetDept = params.newDepartment || plan.department;
        const targetItem = params.newItemName !== undefined ? params.newItemName : plan.budgetItem;
        const newKey = opts.toPlanKey(year, targetDept, targetItem);
        if (!newKey) {
            nextPlans[key] = plan;
            continue;
        }

        const migratedPlan: P = {
            ...plan,
            department: targetDept,
            budgetItem: targetItem,
            ...(plan.category2 === plan.budgetItem ? { category2: targetItem } : {}),
            year,
        };

        if (newKey !== key || migratedPlan.department !== plan.department || migratedPlan.budgetItem !== plan.budgetItem) {
            changed = true;
            if (newKey !== key) deletedKeys.push(key);
            updatedKeys.push(newKey);
        }
        nextPlans[newKey] = migratedPlan;
    }

    return { plans: changed ? nextPlans : plans, changed, deletedKeys, updatedKeys };
}
