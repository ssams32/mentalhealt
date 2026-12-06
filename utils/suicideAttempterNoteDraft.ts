import type { ReferralNote } from '../types';

export type NoteSyncStatus = 'idle' | 'saving' | 'synced';

export function buildNextSuicideAttempterNotes(params: {
    existingNotes?: ReferralNote[];
    draftNoteId: string;
    content: string;
    author: string;
    now: string;
}): { shouldSave: boolean; updatedNotes: ReferralNote[] } {
    const existing = Array.isArray(params.existingNotes) ? params.existingNotes : [];
    const trimmed = String(params.content ?? '').trim();

    if (!trimmed || !params.draftNoteId) {
        return { shouldSave: false, updatedNotes: existing };
    }

    const draftIdx = existing.findIndex(n => n && n.id === params.draftNoteId);
    if (draftIdx >= 0) {
        const updatedNotes = existing.map((note, idx) =>
            idx === draftIdx
                ? { ...note, content: trimmed, createdAt: params.now }
                : note
        );
        return { shouldSave: true, updatedNotes };
    }

    const newNote: ReferralNote = {
        id: params.draftNoteId,
        content: trimmed,
        createdAt: params.now,
        author: params.author,
    };
    return { shouldSave: true, updatedNotes: [...existing, newNote] };
}

export function resolveNoteSyncStatus(params: {
    draftContent?: string;
    isTyping?: boolean;
    isSaving?: boolean;
    lastSyncedContent?: string;
}): NoteSyncStatus {
    if (params.isTyping || params.isSaving) {
        return 'saving';
    }
    const trimmed = String(params.draftContent ?? '').trim();
    if (trimmed.length > 0 && params.lastSyncedContent === trimmed) {
        return 'synced';
    }
    return 'idle';
}
