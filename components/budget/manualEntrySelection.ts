export interface SelectableManualEntryLike {
    id: string;
    amount: number | string;
    description?: string;
    isPlaceholder?: boolean;
}

export type ManualRowClickMode = 'row' | 'checkbox' | 'toggle' | 'range';

export interface ManualSelectionState {
    selectedIds: Set<string>;
    baseSelectedIds: Set<string>;
    anchorId: string | null;
}

export interface VisibleSelectionSummary {
    count: number;
    totalAmount: number;
    selectableVisibleCount: number;
    allVisibleSelected: boolean;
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
        nextSelected.add(selectableVisible[i].id);
    }

    return {
        selectedIds: nextSelected,
        baseSelectedIds: new Set(state.baseSelectedIds),
        anchorId: state.anchorId,
    };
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

export function computeVisibleSelectionSummary(
    selectedIds: ReadonlySet<string>,
    visibleEntries: SelectableManualEntryLike[]
): VisibleSelectionSummary {
    let count = 0;
    let totalAmount = 0;
    let selectableVisibleCount = 0;

    for (const entry of visibleEntries) {
        if (!isSelectableManualEntry(entry)) continue;
        selectableVisibleCount += 1;
        if (selectedIds.has(entry.id)) {
            count += 1;
            totalAmount += Number(entry.amount) || 0;
        }
    }

    return {
        count,
        totalAmount,
        selectableVisibleCount,
        allVisibleSelected: selectableVisibleCount > 0 && count === selectableVisibleCount,
    };
}
