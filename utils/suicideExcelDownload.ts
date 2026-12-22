import { saveAs } from 'file-saver';
import type { SuicideAttempterReferral, User } from '../types';
import type { SuicideAccessScope } from '../shared/suicideAccess';
import type { SuicideExcelColumnKey } from '../shared/suicideExcelDomain';
import {
    buildSuicideExcelBuffer,
    buildSuicideSelectedColumnsExcelBuffer,
} from '../shared/suicideExcelWorkbook';

export function downloadSuicideExcelWorkbook(options: {
    records: SuicideAttempterReferral[];
    year: string;
    regions?: string[];
    users?: Array<Pick<User, 'name' | 'team' | 'role' | 'status'>>;
    suicideAccessScope?: SuicideAccessScope;
    anonymizeDestroyed?: boolean;
    includeNotes?: boolean;
    fileName?: string;
}): void {
    const safeYear = String(options.year || '2026').trim() || '2026';
    const includeNotes = options.includeNotes === true;
    const bytes = buildSuicideExcelBuffer({
        records: options.records,
        year: safeYear,
        regions: options.regions,
        users: options.users,
        suicideAccessScope: options.suicideAccessScope,
        anonymizeDestroyed: options.anonymizeDestroyed ?? true,
        includeNotes,
    });
    const suffix = includeNotes ? '_메모비고포함' : '';
    const outName = options.fileName || `${safeYear}년_경찰소방_자살시도자_의뢰대장${suffix}.xlsx`;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    saveAs(blob, outName);
}

export function downloadSuicideSelectedColumnsExcel(options: {
    records: SuicideAttempterReferral[];
    year: string;
    hiddenColumns?: readonly SuicideExcelColumnKey[];
    anonymizeDestroyed?: boolean;
    includeNotes?: boolean;
    fileName?: string;
}): void {
    const safeYear = String(options.year || '2026').trim() || '2026';
    const includeNotes = options.includeNotes === true;
    const bytes = buildSuicideSelectedColumnsExcelBuffer({
        records: options.records,
        year: safeYear,
        hiddenColumns: options.hiddenColumns,
        anonymizeDestroyed: options.anonymizeDestroyed ?? true,
        includeNotes,
    });
    const suffix = includeNotes ? '_선택열_메모포함' : '_선택열';
    const outName = options.fileName || `${safeYear}년_자살시도자_의뢰대장${suffix}.xlsx`;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    saveAs(blob, outName);
}
