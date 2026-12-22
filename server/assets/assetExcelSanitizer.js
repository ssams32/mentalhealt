const DANGEROUS_FORMULA_PREFIX = /^[=+\-@\t\r]/;
const DANGEROUS_TRIMMED_FORMULA_PREFIX = /^[=+\-@]/;

export function containsFormulaInjectionRisk(value) {
    if (typeof value !== 'string' || value.length === 0) return false;
    return DANGEROUS_FORMULA_PREFIX.test(value) || DANGEROUS_TRIMMED_FORMULA_PREFIX.test(value.trimStart());
}

export function sanitizeExcelCell(value) {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (str.length === 0) return '';
    return containsFormulaInjectionRisk(str) ? `'${str}` : str;
}

export function sanitizeWorksheetStrings(worksheet) {
    if (!worksheet || typeof worksheet !== 'object') return worksheet;
    for (const [address, cell] of Object.entries(worksheet)) {
        if (address.startsWith('!') || !cell || typeof cell !== 'object') continue;
        delete cell.f;
        if (cell.t === 's' && typeof cell.v === 'string') {
            cell.v = sanitizeExcelCell(cell.v);
            cell.w = cell.v;
        }
    }
    return worksheet;
}

export function formatExportCell(value) {
    if (typeof value === 'number') return value;
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString();
    return sanitizeExcelCell(value);
}

export function csvEscape(value) {
    const text = value === null || value === undefined ? '' : String(value);
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
}
