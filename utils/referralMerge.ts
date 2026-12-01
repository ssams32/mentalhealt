import type { Referral, ReferralNote } from '../types';

const IGNORED_FIELDS = new Set(['version', 'updatedAt', 'lastModifiedBy', 'latestNote', 'latestNoteDate']);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const mergeNotes = (base: ReferralNote[] = [], mine: ReferralNote[] = [], theirs: ReferralNote[] = []) => {
    const inBase = (id: string) => base.some(n => n.id === id);
    const addedByMe = mine.filter(n => !inBase(n.id) && !theirs.some(t => t.id === n.id));
    const removedByMe = new Set(base.filter(n => !mine.some(m => m.id === n.id)).map(n => n.id));
    const kept = theirs.filter(n => !removedByMe.has(n.id)).map(t => {
        const editedByMe = mine.find(m => m.id === t.id);
        const original = base.find(b => b.id === t.id);
        return editedByMe && original && !same(editedByMe, original) ? editedByMe : t;
    });
    return [...addedByMe, ...kept];
};

/**
 * Three-way merge after a version conflict. `base` is the copy this user started editing, `mine` is what they
 * tried to save, `theirs` is the latest server copy. Fields only this user changed are applied on top of
 * `theirs`; notes from both sides are combined. Returns the conflicting field names when both sides changed
 * the same field, in which case no merge is produced.
 */
export function mergeReferralEdits(base: Referral, mine: Referral, theirs: Referral): { merged?: Referral; conflicts: string[] } {
    const merged: Record<string, unknown> = { ...theirs };
    const conflicts: string[] = [];
    for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
        if (IGNORED_FIELDS.has(key) || key === 'notes') continue;
        const mineValue = (mine as any)[key];
        if (same(mineValue, (base as any)[key])) continue;
        if (!same((theirs as any)[key], (base as any)[key]) && !same((theirs as any)[key], mineValue)) {
            conflicts.push(key);
            continue;
        }
        merged[key] = mineValue;
    }
    if (conflicts.length) return { conflicts };
    merged.notes = mergeNotes(base.notes, mine.notes, theirs.notes);
    merged.version = theirs.version;
    return { merged: merged as unknown as Referral, conflicts };
}
