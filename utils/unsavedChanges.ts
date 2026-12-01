let unsavedReason: string | null = null;

const warnBeforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = '';
};

/** Marks (or clears, with null) work that would be lost if the user leaves the current screen. */
export function setUnsavedChanges(reason: string | null) {
    if (reason && !unsavedReason) window.addEventListener('beforeunload', warnBeforeUnload);
    if (!reason && unsavedReason) window.removeEventListener('beforeunload', warnBeforeUnload);
    unsavedReason = reason;
}

/** Returns true when it is fine to leave: nothing unsaved, or the user agreed to discard it. */
export function confirmLeaveWithUnsavedChanges(): boolean {
    if (!unsavedReason) return true;
    if (!window.confirm(`${unsavedReason}\n이동하면 사라집니다. 이동할까요?`)) return false;
    setUnsavedChanges(null);
    return true;
}
