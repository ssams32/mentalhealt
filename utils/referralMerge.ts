import type { Referral, ReferralNote } from '../types';

const IGNORED_FIELDS = new Set(['version', 'updatedAt', 'lastModifiedBy', 'latestNote', 'latestNoteDate']);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const mergeNotes = (
    base: ReferralNote[] = [],
    mine: ReferralNote[] = [],
    theirs: ReferralNote[] = []
): { mergedNotes: ReferralNote[]; conflict: boolean } => {
    for (const orig of base) {
        const myNote = mine.find(n => n.id === orig.id) ?? null;
        const theirNote = theirs.find(n => n.id === orig.id) ?? null;
        const changedByMe = !same(myNote, orig);
        const changedByThem = !same(theirNote, orig);
        if (changedByMe && changedByThem && !same(myNote, theirNote)) {
            return { mergedNotes: [], conflict: true };
        }
    }

    const inBase = (id: string) => base.some(n => n.id === id);
    for (const myAdded of mine) {
        if (!inBase(myAdded.id)) {
            const theirSameId = theirs.find(t => t.id === myAdded.id);
            if (theirSameId && !same(myAdded, theirSameId)) {
                return { mergedNotes: [], conflict: true };
            }
        }
    }

    const addedByMe = mine.filter(n => !inBase(n.id) && !theirs.some(t => t.id === n.id));
    const removedByMe = new Set(
        base
            .filter(orig => !mine.some(m => m.id === orig.id) && same(theirs.find(t => t.id === orig.id) ?? null, orig))
            .map(n => n.id)
    );
    const kept = theirs
        .filter(n => !removedByMe.has(n.id))
        .map(t => {
            const editedByMe = mine.find(m => m.id === t.id);
            const original = base.find(b => b.id === t.id);
            return editedByMe && original && !same(editedByMe, original) ? editedByMe : t;
        });

    return { mergedNotes: [...addedByMe, ...kept], conflict: false };
};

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
    const notesOutcome = mergeNotes(base.notes, mine.notes, theirs.notes);
    if (notesOutcome.conflict) {
        conflicts.push('notes');
    }
    if (conflicts.length) return { conflicts };
    merged.notes = notesOutcome.mergedNotes;
    merged.version = theirs.version;
    return { merged: merged as unknown as Referral, conflicts };
}
