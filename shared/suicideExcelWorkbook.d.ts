import type { SuicideAccessCandidate, SuicideAccessScope } from './suicideAccess';

export function buildSuicideExcelSheetName(year?: string | number): string;

export function buildSuicideExcelBuffer(options?: {
    records?: ReadonlyArray<Record<string, any>>;
    year?: string | number;
    regions?: readonly string[];
    users?: readonly SuicideAccessCandidate[];
    suicideAccessScope?: SuicideAccessScope | unknown;
    anonymizeDestroyed?: boolean;
    includeNotes?: boolean;
    includeRequesterInfo?: boolean;
    referenceDate?: string;
}): Uint8Array;
