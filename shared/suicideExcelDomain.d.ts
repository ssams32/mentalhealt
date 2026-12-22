import type { Referral, SuicideAttempterReferral } from '../types';
import type {
    SuicideAbsenceStatusResult,
    SuicideAbsenceTrackingState,
    SuicideAccessCandidate,
    SuicideAccessScope,
} from './suicideAccess';

export {
    SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    canReverseDestroyedSuicideStatus,
    computeSuicideAbsenceStatus,
    formatSuicideDisposalProof,
    normalizeSuicideDisposalProofMethods,
    resolveSuicideDisplayCode,
} from './suicideAccess';
export type { SuicideAbsenceStatusResult, SuicideAbsenceTrackingState };

export const SUICIDE_EXCEL_AGENCIES: string[];
export const SUICIDE_EXCEL_GENDERS: string[];
export const SUICIDE_EXCEL_TARGETS: string[];
export const SUICIDE_EXCEL_PROCESSES: string[];
export const SUICIDE_EXCEL_DISPOSAL_REASONS: string[];
export const SUICIDE_EXCEL_INTERVENTIONS: string[];
export const SUICIDE_EXCEL_REGISTRATIONS: string[];
export const SUICIDE_EXCEL_DEFAULT_REGIONS: string[];
export const SUICIDE_MASKED_NAME_LABEL: string;

export interface SuicideExcelAgeBand {
    key: string;
    label: string;
    min: number;
    max: number;
}
export const SUICIDE_EXCEL_AGE_BANDS: SuicideExcelAgeBand[];
export const SUICIDE_UNKNOWN_AGE_BAND: { key: 'unknown'; label: '미상' };
export const SUICIDE_AGE_FILTER_LABELS: string[];
export const SUICIDE_YEAR_MONTH_FILTER_COLUMNS: SuicideExcelColumnKey[];

export type SuicideExcelColumnKey =
    | 'rowNumber'
    | 'code'
    | 'requestAgency'
    | 'requesterInfo'
    | 'privacyAcquisitionDate'
    | 'receiptDate'
    | 'month'
    | 'pic'
    | 'name'
    | 'gender'
    | 'birthDate'
    | 'age'
    | 'infoTarget'
    | 'processingStatus'
    | 'disposalReason'
    | 'interventionStatus'
    | 'registrationStatus'
    | 'region'
    | 'assignee'
    | 'absenceIntervention'
    | 'disposalProof'
    | 'remarks';

export interface SuicideExcelColumnDef {
    key: SuicideExcelColumnKey;
    excelCol: string;
    label: string;
    subLabel?: string;
    reportExcluded?: boolean;
    widthCh: number;
    px: number;
    kind: 'readonly' | 'text' | 'select' | 'multiselect' | 'date' | 'date_text' | 'number';
    options?: string[];
    stickyLeft?: number;
    pii?: boolean;
    placeholder?: string;
}

export const SUICIDE_EXCEL_COLUMNS: SuicideExcelColumnDef[];
export const SUICIDE_OFFICIAL_EXCEL_COLUMNS: SuicideExcelColumnDef[];
export const SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY: string;
export const SUICIDE_DEFAULT_HIDDEN_COLUMNS: SuicideExcelColumnKey[];
export const SUICIDE_LOCKED_VISIBLE_COLUMNS: SuicideExcelColumnKey[];

export function normalizeSuicideHiddenColumns(rawHidden?: unknown): SuicideExcelColumnKey[];
export function parseStoredSuicideHiddenColumns(rawJson?: string | null): SuicideExcelColumnKey[];
export function resolveVisibleSuicideColumns(
    hiddenColumns?: readonly SuicideExcelColumnKey[] | null,
): SuicideExcelColumnDef[];

export function getTodayKstDateString(now?: Date): string;
export function parseStrictBirthDateYMD(rawValue: unknown): {
    year: number;
    month: number;
    day: number;
    formatted: string;
} | null;
export function deriveMonthFromDate(dateText: unknown): number | null;
export function deriveYearFromDate(dateText: unknown): string;
export function deriveYearMonthFromDate(dateText: unknown): string;
export function deriveSuicideAgeBandFromNumber(ageNum: number | null | undefined): { key: string; label: string };
export function classifySuicideAgeBand(
    record: Record<string, any> | null | undefined,
    anonymizeDestroyed?: boolean,
    referenceDate?: string,
): { key: string; label: string };
export function isLegacyPicNameRecord(rawPic: unknown): boolean;
export function migrateLegacySuicidePicFields<T extends Record<string, any> | null | undefined>(record: T): T;
export function validateAndFormatExcelDateInput(
    rawValue: unknown,
    options?: { fieldLabel?: string; disallowFutureDate?: string },
): { formatted?: string; error?: string };
export function normalizeExcelDateInput(rawValue: unknown): string;
export function deriveAgeFromBirthDate(birthDateText: unknown, referenceDate?: string | number | Date): number | null;

export function toExcelGenderDisplay(rawGender: unknown): string;
export function fromExcelGenderInput(input: unknown): string;
export function toExcelInfoTargetDisplay(rawTarget: unknown): string;
export function fromExcelInfoTargetInput(input: unknown): string;
export function toExcelInterventionDisplay(rawIntervention: unknown): string;
export function fromExcelInterventionInput(input: unknown): string;
export function toExcelProcessingDisplay(rawStatus: unknown): string;
export function buildRegionOptionList(configuredRegions?: readonly string[] | null): string[];

export function getExcelCellDisplayValue(
    record: Record<string, any> | null | undefined,
    columnKey: SuicideExcelColumnKey,
    rowIndex?: number,
    anonymizeDestroyed?: boolean,
    referenceDate?: string,
): string;

export function isCellEditable(
    record: Record<string, any> | null | undefined,
    columnKey: SuicideExcelColumnKey,
    anonymizeDestroyed?: boolean,
    options?: { isAdmin?: boolean },
): boolean;

export function parseExcelCellInputToPatch(
    record: Record<string, any> | null | undefined,
    columnKey: SuicideExcelColumnKey,
    rawInput: unknown,
    options?: {
        anonymizeDestroyed?: boolean;
        isAdmin?: boolean;
        referenceDate?: string;
        referenceYear?: number;
        eligibleAssignees?: ReadonlyArray<string | { name?: string }>;
    },
): { error: string } | Partial<SuicideAttempterReferral> | null;

export function parseTsvClipboard(clipboardText: string): string[][];

export function buildMultiCellPastePatches(input: {
    records: ReadonlyArray<Record<string, any>>;
    startRowIndex: number;
    startColumnIndex: number;
    matrix: string[][];
    columns?: readonly SuicideExcelColumnDef[];
    anonymizeDestroyed?: boolean;
    isAdmin?: boolean;
    eligibleAssignees?: ReadonlyArray<string | { name?: string }>;
    referenceDate?: string;
}): {
    rowPatches: Array<{ uid: string; rowIndex: number; patch: Record<string, any> }>;
    newRows: Array<Record<string, any>>;
    errors: string[];
};

export const SUICIDE_EMPTY_FILTER_LABEL: string;

export interface SuicideColumnFilterRule {
    query?: string;
    selectedValues?: string[] | null;
}

export type SuicideColumnFilterMap = Partial<Record<SuicideExcelColumnKey, SuicideColumnFilterRule>>;

export interface SuicideFilteredRecordEntry<T = Record<string, any>> {
    record: T;
    baseIndex: number;
}

export interface SuicideColumnFilterOption {
    value: string;
    label: string;
    count: number;
}

export function getSuicideColumnFilterGroupMeta(columnKey: SuicideExcelColumnKey): {
    grouped: boolean;
    kind: 'year-month' | 'age-band' | 'absence-status' | 'exact';
    badge: string;
};
export function getSuicideColumnFilterValue(
    record: Record<string, any> | null | undefined,
    columnKey: SuicideExcelColumnKey,
    rowIndex?: number,
    anonymizeDestroyed?: boolean,
    referenceDate?: string,
): string;
export function isSuicideColumnFilterActive(rule: SuicideColumnFilterRule | null | undefined): boolean;
export function getActiveSuicideFilterColumns(columnFilters?: SuicideColumnFilterMap | null): SuicideExcelColumnKey[];
export function filterSuicideExcelRecords<T extends Record<string, any> = SuicideAttempterReferral>(
    records: ReadonlyArray<T> | null | undefined,
    columnFilters?: SuicideColumnFilterMap | null,
    anonymizeDestroyed?: boolean,
    referenceDate?: string,
): Array<SuicideFilteredRecordEntry<T>>;
export function collectSuicideColumnFilterOptions(
    records: ReadonlyArray<Record<string, any>> | null | undefined,
    columnKey: SuicideExcelColumnKey,
    columnFilters?: SuicideColumnFilterMap | null,
    anonymizeDestroyed?: boolean,
    referenceDate?: string,
): SuicideColumnFilterOption[];

export type SuicideGridEscapeAction = 'close-filter' | 'exit-fullscreen' | 'none';

export function resolveSuicideGridEscapeAction(state?: {
    hasOpenFilter?: boolean;
    isEditingCell?: boolean;
    hasConflict?: boolean;
    hasBlockingModal?: boolean;
    isFullscreen?: boolean;
}): SuicideGridEscapeAction;

export interface SuicideConsentSummary {
    total: number;
    consented: number;
    processing: number;
    destroyed: number;
    rate: number;
}

export function computeConsentSummary(
    records: ReadonlyArray<Record<string, any>> | null | undefined,
    year?: string | number,
): SuicideConsentSummary;

export function resolveAvailableSuicideYears(
    records: ReadonlyArray<Record<string, any>> | null | undefined,
    fallbackYear?: string,
): string[];

export interface SuicideMonthlyStatRow {
    label: string;
    month: number | null;
    total: number;
    agency: { total: number; police: number; fire: number; policeFire: number; other: number };
    gender: { total: number; male: number; female: number; unknown: number };
    target: { total: number; self: number; family: number; bereaved: number; unknown: number };
    age: {
        total: number;
        underTen: number;
        tens: number;
        twenties: number;
        thirties: number;
        forties: number;
        fifties: number;
        sixties: number;
        seventies: number;
        eightiesOver: number;
        unknown: number;
    };
    process: { total: number; destroyed: number; consented: number; processing: number };
    intervention: { total: number; general: number; crisis: number; other: number };
    registration: { registered: number; unregistered: number; other: number };
    disposal: { total: number; reject: number; request: number; contactError: number; absence: number; other: number };
    regions: Record<string, number>;
    regionTotal: number;
    consentRate: number;
    assignees: Record<string, number>;
    assigneeTotal: number;
}

export interface SuicideMonthlyStatsResult {
    year: string;
    regionColumns: string[];
    assigneeColumns: string[];
    months: SuicideMonthlyStatRow[];
    total: SuicideMonthlyStatRow;
}

export function computeSuicideMonthlyStats(options?: {
    records?: ReadonlyArray<Record<string, any>>;
    year?: string | number;
    regions?: readonly string[];
    users?: readonly SuicideAccessCandidate[];
    suicideAccessScope?: SuicideAccessScope | unknown;
    anonymizeDestroyed?: boolean;
    referenceDate?: string;
}): SuicideMonthlyStatsResult;

export function formatSuicideNotesForExcel(
    record: Record<string, any> | null | undefined,
    anonymizeDestroyed?: boolean,
): string;

export function buildReferralTransferPrefillFromSuicide(
    sa: Record<string, any> | null | undefined,
    options?: {
        anonymizeDestroyed?: boolean;
        today?: string;
        authorName?: string;
        defaultTeam?: string;
        noteId?: string;
    },
): Partial<Omit<Referral, 'refNo' | 'clientId'>> | null;
