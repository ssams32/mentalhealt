export interface SelectableManualEntryLike {
    id: string;
    amount: number | string;
    description?: string;
    isPlaceholder?: boolean;
}

export type ManualRowClickMode = 'row' | 'checkbox' | 'toggle' | 'range' | 'range-deselect';

export interface ManualSelectionState {
    selectedIds: Set<string>;
    baseSelectedIds: Set<string>;
    anchorId: string | null;
}

export interface ManualDragSelectionSession {
    startId: string;
    currentId: string;
    shouldSelect: boolean;
    initialSelectedIds: Set<string>;
    hasApplied: boolean;
}

export interface VisibleSelectionSummary {
    count: number;
    totalAmount: number;
    selectableVisibleCount: number;
    allVisibleSelected: boolean;
}

export interface VisibleSelectableIndex {
    amountById: Map<string, number>;
    selectableVisibleCount: number;
}

export function isSelectableManualEntry(entry: SelectableManualEntryLike | null | undefined): boolean {
    if (!entry || !entry.id) return false;
    const isPlaceholder = Boolean(entry.isPlaceholder);
    const amount = Number(entry.amount) || 0;
    const isDescriptionEmpty = !entry.description || entry.description.trim() === '';
    if (isPlaceholder && amount === 0 && isDescriptionEmpty) {
        return false;
    }
    return true;
}

export function createEmptyManualSelection(): ManualSelectionState {
    return {
        selectedIds: new Set<string>(),
        baseSelectedIds: new Set<string>(),
        anchorId: null,
    };
}

export function applyManualRowSelection(
    state: ManualSelectionState,
    visibleEntries: SelectableManualEntryLike[],
    clickedId: string,
    mode: ManualRowClickMode
): ManualSelectionState {
    const clickedEntry = visibleEntries.find(e => e.id === clickedId);
    if (!isSelectableManualEntry(clickedEntry)) {
        return state;
    }

    if (mode === 'row') {
        if (
            state.selectedIds.size === 1 &&
            state.selectedIds.has(clickedId) &&
            state.baseSelectedIds.size === 0 &&
            state.anchorId === clickedId
        ) {
            return state;
        }
        return {
            selectedIds: new Set([clickedId]),
            baseSelectedIds: new Set(),
            anchorId: clickedId,
        };
    }

    if (mode === 'checkbox' || mode === 'toggle') {
        const nextSelected = new Set(state.selectedIds);
        const willSelect = !nextSelected.has(clickedId);
        if (willSelect) {
            nextSelected.add(clickedId);
        } else {
            nextSelected.delete(clickedId);
        }
        const nextBase = new Set(nextSelected);
        if (willSelect) {
            nextBase.delete(clickedId);
        }
        return {
            selectedIds: nextSelected,
            baseSelectedIds: nextBase,
            anchorId: willSelect ? clickedId : (state.anchorId === clickedId ? null : state.anchorId),
        };
    }

    const selectableVisible = visibleEntries.filter(isSelectableManualEntry);
    const targetIndex = selectableVisible.findIndex(e => e.id === clickedId);
    if (targetIndex === -1) {
        return state;
    }

    const anchorIndex = state.anchorId
        ? selectableVisible.findIndex(e => e.id === state.anchorId)
        : -1;

    if (anchorIndex === -1) {
        const nextSelected = new Set(state.selectedIds);
        if (mode === 'range-deselect') {
            nextSelected.delete(clickedId);
            return {
                selectedIds: nextSelected,
                baseSelectedIds: new Set(nextSelected),
                anchorId: null,
            };
        }
        nextSelected.add(clickedId);
        return {
            selectedIds: nextSelected,
            baseSelectedIds: new Set(state.selectedIds),
            anchorId: clickedId,
        };
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    const nextSelected = new Set(state.baseSelectedIds);
    for (let i = start; i <= end; i += 1) {
        if (mode === 'range-deselect') {
            nextSelected.delete(selectableVisible[i].id);
        } else {
            nextSelected.add(selectableVisible[i].id);
        }
    }

    return {
        selectedIds: nextSelected,
        baseSelectedIds: new Set(state.baseSelectedIds),
        anchorId: state.anchorId,
    };
}

export function beginManualDragSelection(
    state: ManualSelectionState,
    visibleEntries: SelectableManualEntryLike[],
    startId: string
): ManualDragSelectionSession | null {
    const startEntry = visibleEntries.find(e => e.id === startId);
    if (!isSelectableManualEntry(startEntry)) {
        return null;
    }
    return {
        startId,
        currentId: startId,
        shouldSelect: !state.selectedIds.has(startId),
        initialSelectedIds: new Set(state.selectedIds),
        hasApplied: false,
    };
}

export function applyManualDragSelection(
    state: ManualSelectionState,
    session: ManualDragSelectionSession,
    visibleEntries: SelectableManualEntryLike[],
    targetId: string
): { state: ManualSelectionState; session: ManualDragSelectionSession; changed: boolean } {
    const targetEntry = visibleEntries.find(e => e.id === targetId);
    if (!isSelectableManualEntry(targetEntry)) {
        return { state, session, changed: false };
    }
    if (session.hasApplied && session.currentId === targetId) {
        return { state, session, changed: false };
    }

    const dragBaseState: ManualSelectionState = {
        selectedIds: session.initialSelectedIds,
        baseSelectedIds: session.initialSelectedIds,
        anchorId: session.startId,
    };
    const rangedState = applyManualRowSelection(
        dragBaseState,
        visibleEntries,
        targetId,
        session.shouldSelect ? 'range' : 'range-deselect'
    );
    const nextState: ManualSelectionState = session.shouldSelect
        ? rangedState
        : {
            selectedIds: rangedState.selectedIds,
            baseSelectedIds: new Set(rangedState.selectedIds),
            anchorId: state.anchorId && rangedState.selectedIds.has(state.anchorId) ? state.anchorId : null,
        };
    const nextSession: ManualDragSelectionSession = {
        ...session,
        currentId: targetId,
        hasApplied: true,
    };
    return { state: nextState, session: nextSession, changed: true };
}

export function toggleSelectAllVisibleManualEntries(
    state: ManualSelectionState,
    visibleEntries: SelectableManualEntryLike[]
): ManualSelectionState {
    const selectableVisible = visibleEntries.filter(isSelectableManualEntry);
    if (selectableVisible.length === 0) return state;
    const allSelected = selectableVisible.every(e => state.selectedIds.has(e.id));
    const nextSelected = new Set(state.selectedIds);
    if (allSelected) {
        for (const e of selectableVisible) {
            nextSelected.delete(e.id);
        }
    } else {
        for (const e of selectableVisible) {
            nextSelected.add(e.id);
        }
    }
    return {
        selectedIds: nextSelected,
        baseSelectedIds: new Set(nextSelected),
        anchorId: null,
    };
}

export function removeIdFromManualSelection(
    state: ManualSelectionState,
    removedId: string
): ManualSelectionState {
    if (!state.selectedIds.has(removedId) && !state.baseSelectedIds.has(removedId) && state.anchorId !== removedId) {
        return state;
    }
    const nextSelected = new Set(state.selectedIds);
    nextSelected.delete(removedId);
    const nextBase = new Set(state.baseSelectedIds);
    nextBase.delete(removedId);
    return {
        selectedIds: nextSelected,
        baseSelectedIds: nextBase,
        anchorId: state.anchorId === removedId ? null : state.anchorId,
    };
}

export function removeIdsFromManualSelection(
    state: ManualSelectionState,
    removedIds: ReadonlySet<string>
): ManualSelectionState {
    if (removedIds.size === 0) return state;
    let touched = state.anchorId !== null && removedIds.has(state.anchorId);
    if (!touched) {
        for (const id of removedIds) {
            if (state.selectedIds.has(id) || state.baseSelectedIds.has(id)) {
                touched = true;
                break;
            }
        }
    }
    if (!touched) return state;

    const nextSelected = new Set(state.selectedIds);
    const nextBase = new Set(state.baseSelectedIds);
    for (const id of removedIds) {
        nextSelected.delete(id);
        nextBase.delete(id);
    }
    return {
        selectedIds: nextSelected,
        baseSelectedIds: nextBase,
        anchorId: state.anchorId && removedIds.has(state.anchorId) ? null : state.anchorId,
    };
}

export function indexVisibleSelectableEntries(
    visibleEntries: ReadonlyArray<SelectableManualEntryLike>
): VisibleSelectableIndex {
    const amountById = new Map<string, number>();
    for (const entry of visibleEntries) {
        if (!isSelectableManualEntry(entry)) continue;
        amountById.set(entry.id, Number(entry.amount) || 0);
    }
    return {
        amountById,
        selectableVisibleCount: amountById.size,
    };
}

export function computeIndexedSelectionSummary(
    selectedIds: ReadonlySet<string>,
    index: VisibleSelectableIndex
): VisibleSelectionSummary {
    const { amountById, selectableVisibleCount } = index;
    let count = 0;
    let totalAmount = 0;

    if (selectedIds.size > 0 && selectableVisibleCount > 0) {
        if (selectedIds.size <= selectableVisibleCount) {
            for (const id of selectedIds) {
                const amount = amountById.get(id);
                if (amount !== undefined) {
                    count += 1;
                    totalAmount += amount;
                }
            }
        } else {
            for (const [id, amount] of amountById) {
                if (selectedIds.has(id)) {
                    count += 1;
                    totalAmount += amount;
                }
            }
        }
    }

    return {
        count,
        totalAmount,
        selectableVisibleCount,
        allVisibleSelected: selectableVisibleCount > 0 && count === selectableVisibleCount,
    };
}

export function computeVisibleSelectionSummary(
    selectedIds: ReadonlySet<string>,
    visibleEntries: SelectableManualEntryLike[]
): VisibleSelectionSummary {
    return computeIndexedSelectionSummary(selectedIds, indexVisibleSelectableEntries(visibleEntries));
}
