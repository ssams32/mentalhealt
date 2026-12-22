import type { SuicideAccessCandidate, SuicideAccessScope } from './suicideAccess';
import type { SuicideExcelColumnKey } from './suicideExcelDomain';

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

export function buildSuicideSelectedColumnsExcelBuffer(options?: {
    records?: ReadonlyArray<Record<string, any>>;
    year?: string | number;
    hiddenColumns?: readonly SuicideExcelColumnKey[] | null;
    anonymizeDestroyed?: boolean;
    includeNotes?: boolean;
    referenceDate?: string;
}): Uint8Array;
