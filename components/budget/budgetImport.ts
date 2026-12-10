/**
 * Parses a money cell. Never returns NaN (unparseable -> 0).
 * A leading '-', '△', '▲' or surrounding parentheses mean negative: '(1,000)' -> -1000.
 */
export function parseAmount(value: unknown): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const text = String(value ?? '').trim();
    const isNegative = /^[-−△▲]/.test(text) || /^\(.*\)$/.test(text);
    const magnitude = parseFloat(text.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(magnitude)) return 0;
    return isNegative ? -magnitude : magnitude;
}

/** Date (YYYY-MM-DD) from the first 8 digits of an approval number, or '' when they are not a date. */
export function parseApprovalDate(approvalNo: string): string {
    const trimmed = approvalNo.trim();
    const match = trimmed.match(/^(\d{4})(\d{2})(\d{2})/) || trimmed.match(/^(\d{4})[-./](\d{2})[-./](\d{2})(?:\D|$)/);
    if (!match) return '';
    const [, year, month, day] = match;
    const isCalendarDate = Number(year) >= 1900 && Number(year) <= 2100
        && Number(month) >= 1 && Number(month) <= 12
        && Number(day) >= 1 && Number(day) <= 31;
    return isCalendarDate ? `${year}-${month}-${day}` : '';
}

export function resolveTransactionDocType(
    transaction: { sourceDocType?: unknown } | null | undefined,
    fallbackDocType: BudgetDocType = 'proposal'
): BudgetDocType {
    if (transaction?.sourceDocType === 'proposal' || transaction?.sourceDocType === 'resolution') {
        return transaction.sourceDocType;
    }
    return fallbackDocType === 'resolution' ? 'resolution' : 'proposal';
}

export function mergeTransactionsByYear<T extends { type: string; sourceDocType?: BudgetDocType }>(
    existing: T[],
    incoming: T[],
    getYear: (t: T) => number,
    uploadDocType?: BudgetDocType,
    fallbackDocType: BudgetDocType = 'proposal'
): { merged: T[]; replacedYears: number[]; keptCount: number } {
    const replacedYears = Array.from(new Set(incoming.map(getYear))).sort((a, b) => a - b);
    if (!uploadDocType) {
        const kept = existing.filter(t => t.type === '수기입력' || !replacedYears.includes(getYear(t)));
        return { merged: [...incoming, ...kept], replacedYears, keptCount: kept.length };
    }
    const kept = existing
        .filter(t => {
            if (t.type === '수기입력') return true;
            if (resolveTransactionDocType(t, fallbackDocType) !== uploadDocType) return true;
            return !replacedYears.includes(getYear(t));
        })
        .map(t => (t.type === '수기입력' || t.sourceDocType ? t : { ...t, sourceDocType: resolveTransactionDocType(t, fallbackDocType) }));
    const taggedIncoming = incoming.map(t => (t.sourceDocType === uploadDocType ? t : { ...t, sourceDocType: uploadDocType }));
    return { merged: [...taggedIncoming, ...kept], replacedYears, keptCount: kept.length };
}

export interface GridEntry {
    id: string;
    date: string;
    writer: string;
    amount: number;
    description: string;
    isPlaceholder?: boolean;
}

export function firstFilledEntry<T extends GridEntry>(entries: T[]): T | undefined {
    return entries.find(e => e.amount !== 0 || e.description.trim() !== '');
}

export type GridField = 'date' | 'writer' | 'amount' | 'description';
const GRID_FIELDS: GridField[] = ['date', 'writer', 'amount', 'description'];

/**
 * Pastes tab/newline separated rows into the grid without overwriting filled rows:
 * lines go into blank placeholder rows from the focused row onward, then into newly appended rows.
 * Returns a new array.
 */
export function pasteIntoGrid<T extends GridEntry>(
    entries: T[],
    focusedId: string,
    startField: GridField,
    lines: string[],
    makeBlankRow: (lineIndex: number) => T
): T[] {
    const result = [...entries];
    const focusedIndex = result.findIndex(e => e.id === focusedId);
    const blankRowIndexes = result
        .map((e, index) => ({ e, index }))
        .filter(({ e, index }) => index >= focusedIndex && e.isPlaceholder && e.amount === 0 && e.description.trim() === '')
        .map(({ index }) => index);

    lines.forEach((line, lineIndex) => {
        const rowIndex = lineIndex < blankRowIndexes.length ? blankRowIndexes[lineIndex] : result.length;
        const row = { ...(result[rowIndex] || makeBlankRow(lineIndex)), isPlaceholder: false };
        line.split('\t').forEach((cell, cellIndex) => {
            const field = GRID_FIELDS[GRID_FIELDS.indexOf(startField) + cellIndex];
            if (field === 'amount') row.amount = parseAmount(cell);
            else if (field) row[field] = cell.trim();
        });
        result[rowIndex] = row;
    });

    return result;
}

import type { BudgetTransaction } from '../../types';
import type { BudgetDocType } from '../../services/orgConfig';

export const BUDGET_UPLOAD_SAMPLE_HEADERS = [
    '품의번호',
    '품의유형',
    '적요',
    '품의금액',
    '품의잔액',
    '결의연계',
    '사업코드',
    '사업명',
    '자금원천',
    '예산과목',
    '승인',
    '작성자',
    '부서',
] as const;

export const RESOLUTION_UPLOAD_SAMPLE_HEADERS = [
    '번호',
    '결의번호',
    '결의유형',
    '사업코드',
    '사업명',
    '예산과목',
    '적요',
    '거래처',
    '자금원천',
    '수입금액',
    '지출금액',
    '작성자',
    '승인상태',
    '결의서상태',
    '연동구분',
    '(희망이음)전표번호',
] as const;

export function buildBudgetUploadSampleRows(
    year: number = new Date().getFullYear(),
    docType: BudgetDocType = 'proposal'
): (string | number)[][] {
    if (docType === 'resolution') {
        return [
            [...RESOLUTION_UPLOAD_SAMPLE_HEADERS],
            [1, `${year}0315-001`, '지출결의', 'P001', '정신건강증진사업', '사무관리비', '사무용품 구입', '(주)예시문구', '시비', 0, 150000, '홍길동', '승인완료', '결의완료', '연동', `${year}-0001`],
            [2, `${year}0402-002`, '지출결의', 'P002', '중증정신질환관리사업', '프로그램운영비', '프로그램 다과 구입', '예시마트', '도비', 0, 85000, '김담당', '승인완료', '결의완료', '연동', `${year}-0002`],
        ];
    }
    return [
        [...BUDGET_UPLOAD_SAMPLE_HEADERS],
        [`${year}0315-001`, '지출품의', '사무용품 구입 (예시문구)', 150000, 0, '결의완료', 'P001', '정신건강증진사업', '시비', '사무관리비', '완료', '홍길동', '증진'],
        [`${year}0402-002`, '지출품의', '프로그램 다과 구입 (예시마트)', 85000, 0, '결의완료', 'P002', '중증정신질환관리사업', '도비', '프로그램운영비', '완료', '김담당', '회복'],
    ];
}

export type BudgetUploadParseResult =
    | { ok: true; transactions: BudgetTransaction[] }
    | { ok: false; reason: 'no_data' }
    | { ok: false; reason: 'missing_columns'; missingColumns: string[] };

interface ColumnMapping {
    required: Record<string, string[]>;
    approvalNo: string[];
    type: string[];
    description: string[];
    vendor: string[];
    amount: string[];
    balance: string[];
    resolutionLink: string[];
    projectCode: string[];
    projectName: string[];
    fundingSource: string[];
    budgetItem: string[];
    approvalStatus: string[];
    writer: string[];
    department: string[];
    skipZeroAmount: boolean;
}

const COLUMN_MAPPINGS: Record<BudgetDocType, ColumnMapping> = {
    proposal: {
        required: {
            품의번호: ['품의번호'],
            품의금액: ['품의금액', '금액'],
            예산과목: ['예산과목'],
        },
        approvalNo: ['품의번호'],
        type: ['품의유형'],
        description: ['적요', '적요(거래처)'],
        vendor: ['거래처'],
        amount: ['품의금액', '금액'],
        balance: ['품의잔액', '잔액'],
        resolutionLink: ['결의연계'],
        projectCode: ['사업코드'],
        projectName: ['사업명'],
        fundingSource: ['자금원천'],
        budgetItem: ['예산과목'],
        approvalStatus: ['승인', '결재', '승인(결재)'],
        writer: ['작성자'],
        department: ['부서', '부서명'],
        skipZeroAmount: false,
    },
    resolution: {
        required: {
            결의번호: ['결의번호'],
            지출금액: ['지출금액'],
            예산과목: ['예산과목'],
        },
        approvalNo: ['결의번호'],
        type: ['결의유형'],
        description: ['적요', '적요(거래처)'],
        vendor: ['거래처'],
        amount: ['지출금액'],
        balance: ['품의잔액', '잔액'],
        resolutionLink: ['결의서상태', '결의연계'],
        projectCode: ['사업코드'],
        projectName: ['사업명'],
        fundingSource: ['자금원천'],
        budgetItem: ['예산과목'],
        approvalStatus: ['승인상태', '승인', '결재', '승인(결재)'],
        writer: ['작성자'],
        department: ['부서', '부서명'],
        skipZeroAmount: true,
    },
};

function extractVendorFromDescription(desc: string): string {
    let vendor = desc;
    const match = desc.match(/\(([^)]+)\)/);
    if (match) {
        vendor = match[1];
    } else {
        const split = desc.split('-');
        if (split.length > 1) vendor = split[0];
    }
    return vendor.replace('(주)', '').trim();
}

export function parseBudgetUploadRows(
    jsonData: unknown[][],
    docType: BudgetDocType = 'proposal',
    inferDepartment: (projectName: string, budgetItem: string) => string = () => ''
): BudgetUploadParseResult {
    if (jsonData.length < 2) {
        return { ok: false, reason: 'no_data' };
    }

    const headers = jsonData[0] || [];
    const headerMap: Record<string, number> = {};
    headers.forEach((h, i) => {
        if (typeof h === 'string') headerMap[h.trim()] = i;
    });

    const getColIndex = (keywords: string[]): number => {
        for (const k of keywords) {
            if (headerMap[k] !== undefined) return headerMap[k];
        }
        return -1;
    };

    const mapping = COLUMN_MAPPINGS[docType];
    const missingColumns = Object.entries(mapping.required)
        .filter(([, keywords]) => getColIndex(keywords) === -1)
        .map(([label]) => label);
    if (missingColumns.length > 0) {
        return { ok: false, reason: 'missing_columns', missingColumns };
    }

    const idx = {
        approvalNo: getColIndex(mapping.approvalNo),
        type: getColIndex(mapping.type),
        description: getColIndex(mapping.description),
        vendor: getColIndex(mapping.vendor),
        amount: getColIndex(mapping.amount),
        balance: getColIndex(mapping.balance),
        resolutionLink: getColIndex(mapping.resolutionLink),
        projectCode: getColIndex(mapping.projectCode),
        projectName: getColIndex(mapping.projectName),
        fundingSource: getColIndex(mapping.fundingSource),
        budgetItem: getColIndex(mapping.budgetItem),
        approvalStatus: getColIndex(mapping.approvalStatus),
        writer: getColIndex(mapping.writer),
        department: getColIndex(mapping.department),
    };

    const readCell = (row: unknown[], colIdx: number): string =>
        colIdx >= 0 ? String(row[colIdx] ?? '') : '';

    const transactions: BudgetTransaction[] = [];

    for (let i = 1; i < jsonData.length; i++) {
        const row = jsonData[i];
        if (!row || row.length === 0) continue;

        const approvalNo = readCell(row, idx.approvalNo).trim();
        if (!approvalNo) continue;

        const amount = parseAmount(idx.amount >= 0 ? row[idx.amount] : undefined);
        if (mapping.skipZeroAmount && amount === 0) continue;

        const dateStr = parseApprovalDate(approvalNo);
        const dateObj = dateStr ? new Date(dateStr) : new Date();
        const year = dateObj.getFullYear();
        const month = dateObj.getMonth() + 1;
        const quarter = Math.ceil(month / 3);

        const desc = readCell(row, idx.description);
        const explicitVendor = readCell(row, idx.vendor).trim();
        const vendor = explicitVendor || extractVendorFromDescription(desc);

        const projectName = readCell(row, idx.projectName);
        const budgetItem = readCell(row, idx.budgetItem);
        const dept = readCell(row, idx.department).trim() || inferDepartment(projectName, budgetItem);

        const safeApprovalId = approvalNo.replace(/[/%?#\\]/g, '_');
        transactions.push({
            id: `trans_${docType}_${safeApprovalId}_${i}`,
            approvalNo,
            type: readCell(row, idx.type),
            description: desc,
            amount,
            balance: parseAmount(idx.balance >= 0 ? row[idx.balance] : undefined),
            resolutionLink: readCell(row, idx.resolutionLink),
            projectCode: readCell(row, idx.projectCode),
            projectName,
            fundingSource: readCell(row, idx.fundingSource),
            budgetItem,
            approvalStatus: readCell(row, idx.approvalStatus),
            writer: readCell(row, idx.writer),
            date: dateStr,
            year,
            month,
            quarter,
            vendor,
            department: dept,
            sourceDocType: docType,
        });
    }

    return { ok: true, transactions };
}
