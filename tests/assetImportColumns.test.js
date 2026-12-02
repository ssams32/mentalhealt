import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/assetImportColumns.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'asset-import-')), 'assetImportColumns.mjs');
fs.writeFileSync(tmpFile, outputText);
const { IMPORT_FIELDS, findHeaderRow, guessColumns, rowsFromGrid } = await import(pathToFileURL(tmpFile).href);

const LEDGER = [
    ['2026년 비품 관리대장'],
    [],
    ['연번', '물품명', '규격', '수량', '취득일자', '취득금액', '설치장소', '비 고'],
    [1, '노트북', 'LG 그램 15', 1, new Date(2025, 2, 2), 1250000, '1층 사무실', '교육용'],
    [2, '회의용 의자', '', 3, '2024.05.10', '45,000', '상담실', ''],
    ['', '', '', '', '', '', '', ''],
    [3, '냉장고', '', '', '', '', '', ''],
];

describe('reading the columns of an institution ledger', () => {
    it('finds the title row below a banner', () => {
        assert.equal(findHeaderRow(LEDGER), 2);
        assert.equal(findHeaderRow([['품명', '자산번호'], ['의자', 'A-1']]), 0);
    });

    it('guesses which column holds which field from the titles', () => {
        const columns = guessColumns(LEDGER[2]);
        assert.deepEqual(
            { name: columns.name, modelName: columns.modelName, quantity: columns.quantity, acquisitionDate: columns.acquisitionDate, acquisitionCost: columns.acquisitionCost, roomName: columns.roomName, notes: columns.notes },
            { name: 1, modelName: 2, quantity: 3, acquisitionDate: 4, acquisitionCost: 5, roomName: 6, notes: 7 },
        );
        assert.equal(columns.assetNumber, null);
        assert.equal(columns.categoryName, null);
    });

    it('tells the first person in charge from the second by the column titles', () => {
        const columns = guessColumns(['비품번호', '비품명', '관리책임자(정)', '관리책임자(부)', '사용위치', '취득일자']);
        assert.deepEqual(
            [columns.assetNumber, columns.name, columns.custodianName, columns.deputyCustodianName, columns.roomName, columns.acquisitionDate],
            [0, 1, 2, 3, 4, 5],
        );
        const single = guessColumns(['품명', '관리책임자']);
        assert.deepEqual([single.custodianName, single.deputyCustodianName], [1, null]);
    });

    it('offers every field once, with the name as the only required one', () => {
        assert.deepEqual(IMPORT_FIELDS.filter(f => f.required).map(f => f.key), ['name']);
        assert.equal(new Set(IMPORT_FIELDS.map(f => f.key)).size, IMPORT_FIELDS.length);
    });
});

describe('turning ledger rows into assets', () => {
    const rows = rowsFromGrid(LEDGER, 2, guessColumns(LEDGER[2]));

    it('makes one asset per item, repeating a row as many times as its quantity', () => {
        assert.deepEqual(rows.map(r => r.name), ['노트북', '회의용 의자', '회의용 의자', '회의용 의자', '냉장고']);
    });

    it('writes dates and amounts as text the server can read', () => {
        assert.deepEqual([rows[0].acquisitionDate, rows[0].acquisitionCost, rows[0].roomName, rows[0].modelName, rows[0].notes], ['2025-03-02', '1250000', '1층 사무실', 'LG 그램 15', '교육용']);
        assert.deepEqual([rows[1].acquisitionDate, rows[1].acquisitionCost], ['2024.05.10', '45,000']);
    });

    it('gives each copy of a numbered row its own number', () => {
        const grid = [['자산번호', '품명', '수량'], ['의자-01', '의자', 2], ['책상-01', '책상', 1]];
        assert.deepEqual(rowsFromGrid(grid, 0, guessColumns(grid[0])).map(r => r.assetNumber), ['의자-01-1', '의자-01-2', '책상-01']);
    });

    it('skips blank lines and columns nobody matched', () => {
        assert.equal(rows.length, 5);
        assert.equal('quantity' in rows[0], false);
        const onlyName = rowsFromGrid(LEDGER, 2, { ...guessColumns(LEDGER[2]), notes: null, quantity: null });
        assert.deepEqual([onlyName.length, 'notes' in onlyName[0]], [3, false]);
    });
});
