export interface ImportField {
    key: string;
    label: string;
    required?: boolean;
    titles: string[];
}

export const IMPORT_FIELDS: ImportField[] = [
    { key: 'name', label: '품명', required: true, titles: ['품명', '물품명', '비품명', '자산명', '품목', '명칭'] },
    { key: 'assetNumber', label: '자산번호', titles: ['자산번호', '관리번호', '물품번호', '비품번호', '품번'] },
    { key: 'quantity', label: '수량', titles: ['수량'] },
    { key: 'categoryName', label: '분류', titles: ['분류', '분류명', '종류', '구분', '분류코드'] },
    { key: 'roomName', label: '있는 곳(사무실)', titles: ['사무실', '위치', '설치장소', '보관장소', '사용장소', '비치장소', '장소'] },
    { key: 'acquisitionDate', label: '취득일', titles: ['취득일', '취득일자', '구입일', '구입일자', '구매일'] },
    { key: 'acquisitionCost', label: '취득가', titles: ['취득가', '취득금액', '취득가액', '구입가', '금액', '단가', '가격'] },
    { key: 'manufacturer', label: '제조사', titles: ['제조사', '제조회사', '브랜드'] },
    { key: 'modelName', label: '모델·규격', titles: ['모델명', '모델', '규격', '형식'] },
    { key: 'serialNumber', label: '시리얼번호', titles: ['시리얼번호', '시리얼', '제조번호'] },
    { key: 'operationalStatus', label: '상태', titles: ['상태', '운영상태', '사용상태'] },
    { key: 'custodianName', label: '관리책임자(정)', titles: ['관리책임자(정)', '책임자(정)', '정책임자', '관리책임자', '관리자', '책임자'] },
    { key: 'deputyCustodianName', label: '관리책임자(부)', titles: ['관리책임자(부)', '책임자(부)', '부책임자'] },
    { key: 'notes', label: '비고', titles: ['비고', '메모', '특이사항'] },
];

export type ColumnMapping = Record<string, number | null>;
export type ImportRow = Record<string, string>;

const HEADER_SEARCH_ROWS = 15;
const MAX_QUANTITY = 200;
const normalize = (value: unknown) => String(value ?? '').replace(/\s/g, '');

export function guessColumns(headers: unknown[]): ColumnMapping {
    const titles = headers.map(normalize);
    const taken = new Set<number>();
    const claim = (matches: (title: string, wanted: string) => boolean) => (field: ImportField) => {
        const index = titles.findIndex((title, i) => !taken.has(i) && title !== '' && field.titles.some(wanted => matches(title, wanted)));
        if (index !== -1) taken.add(index);
        return index === -1 ? null : index;
    };
    const exact = Object.fromEntries(IMPORT_FIELDS.map(field => [field.key, claim((title, wanted) => title === wanted)(field)]));
    return Object.fromEntries(IMPORT_FIELDS.map(field => [field.key, exact[field.key] ?? claim((title, wanted) => title.includes(wanted))(field)]));
}

/** Index of the title row: the first of the top rows in which the name column and one more field are recognised. */
export function findHeaderRow(grid: unknown[][]): number {
    const index = grid.slice(0, HEADER_SEARCH_ROWS).findIndex(row => {
        const columns = guessColumns(row || []);
        return columns.name !== null && Object.values(columns).filter(column => column !== null).length >= 2;
    });
    return index === -1 ? 0 : index;
}

const cellText = (value: unknown) => {
    if (value instanceof Date) {
        return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    }
    return String(value ?? '').trim();
};

/** Asset rows of a ledger sheet. A row with a quantity above one becomes that many assets. */
export function rowsFromGrid(grid: unknown[][], headerRow: number, mapping: ColumnMapping): ImportRow[] {
    const fields = IMPORT_FIELDS.filter(field => field.key !== 'quantity' && mapping[field.key] !== null && mapping[field.key] !== undefined);
    return grid.slice(headerRow + 1).flatMap(cells => {
        const row = Object.fromEntries(fields.map(field => [field.key, cellText((cells || [])[mapping[field.key] as number])]));
        if (Object.values(row).every(text => text === '')) return [];
        const quantityCell = mapping.quantity === null || mapping.quantity === undefined ? '' : cellText((cells || [])[mapping.quantity]);
        const quantity = Math.min(MAX_QUANTITY, Math.max(1, Math.floor(Number(quantityCell.replace(/[^\d.]/g, '')) || 1)));
        if (quantity === 1) return [row];
        return Array.from({ length: quantity }, (_, i) => (row.assetNumber ? { ...row, assetNumber: `${row.assetNumber}-${i + 1}` } : { ...row }));
    });
}
