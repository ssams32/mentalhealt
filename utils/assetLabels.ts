export interface LabelSheet {
    id: string;
    name: string;
    columns: number;
    rows: number;
    widthMm: number;
    heightMm: number;
    gapXMm: number;
    gapYMm: number;
    form: boolean;
}

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;

export const LABEL_SHEETS: LabelSheet[] = [
    { id: 'a4-21', name: '21칸 (3×7, 63.5×38.1mm)', columns: 3, rows: 7, widthMm: 63.5, heightMm: 38.1, gapXMm: 2.5, gapYMm: 0, form: false },
    { id: 'a4-24', name: '24칸 (3×8, 64×34mm)', columns: 3, rows: 8, widthMm: 64, heightMm: 34, gapXMm: 2, gapYMm: 0, form: false },
    { id: 'a4-65', name: '65칸 (5×13, 38.1×21.2mm)', columns: 5, rows: 13, widthMm: 38.1, heightMm: 21.2, gapXMm: 2.5, gapYMm: 0, form: false },
    { id: 'a4-8-form', name: '8칸 양식 (2×4, 99.1×67.7mm) · 관리책임자·취득일자·재물조사일자 포함', columns: 2, rows: 4, widthMm: 99.1, heightMm: 67.7, gapXMm: 2.5, gapYMm: 0, form: true },
];

const roundMm = (value: number) => Math.round(value * 100) / 100;

/** Page margins that centre the label block on an A4 sheet, as label sheets are cut. */
export function sheetMargins(sheet: LabelSheet): { leftMm: number; topMm: number } {
    return {
        leftMm: roundMm((A4_WIDTH_MM - sheet.columns * sheet.widthMm - (sheet.columns - 1) * sheet.gapXMm) / 2),
        topMm: roundMm((A4_HEIGHT_MM - sheet.rows * sheet.heightMm - (sheet.rows - 1) * sheet.gapYMm) / 2),
    };
}

export function pagesOf<T>(items: T[], sheet: LabelSheet): T[][] {
    const perPage = sheet.columns * sheet.rows;
    return Array.from({ length: Math.ceil(items.length / perPage) }, (_, page) => items.slice(page * perPage, (page + 1) * perPage));
}

const NARROW_LETTER_EM = 0.55;

/** Font size at which one line of text fits the given width: the usual size, or smaller for a long text. */
export function fittedFontMm(text: string, widthMm: number, usualMm: number): number {
    const ems = Array.from(text).reduce((sum, letter) => sum + (letter.charCodeAt(0) < 0x2e80 ? NARROW_LETTER_EM : 1), 0);
    return ems * usualMm <= widthMm ? usualMm : roundMm(widthMm / ems - 0.005);
}

const QR_PARAM = 'qr';
const QR_TOKEN = /^[A-Za-z0-9_-]{16,32}$/;

/** The address a label's QR code holds: opening it shows that asset's check screen. */
export function qrLink(baseUrl: string, token: string): string {
    return `${baseUrl.trim().replace(/\/+$/, '')}/?${QR_PARAM}=${token}`;
}

export function qrTokenFromSearch(search: string): string | null {
    const token = new URLSearchParams(search).get(QR_PARAM) || '';
    return QR_TOKEN.test(token) ? token : null;
}
