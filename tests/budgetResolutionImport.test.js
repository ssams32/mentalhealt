import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function loadTsModule(relPath) {
    const absPath = path.resolve(__dirname, relPath);
    const source = fs.readFileSync(absPath, 'utf8');
    const transpiled = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
        },
        fileName: absPath,
    }).outputText;
    const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled, 'utf8').toString('base64')}`;
    return import(dataUrl);
}

const budgetImport = await loadTsModule('../components/budget/budgetImport.ts');

const RESOLUTION_HEADERS = [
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
    '#NAME?',
    '연동구분',
    '(희망이음)전표번호',
];

describe('resolution form upload parsing', () => {
    it('maps resolution columns, extracts date from 결의번호, prioritizes 거래처, and ignores #NAME?', () => {
        const rows = [
            RESOLUTION_HEADERS,
            [1, '20260315-001', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '복사용지 구입 (적요괄호거래처)', '(주)예시문구', '시비', 0, '150,000', '홍길동', '승인완료', '결의완료', '', '연동', '2026-0001'],
            [2, '20251120-009', '지출결의', 'P002', '중증정신질환관리사업', '프로그램운영비', '다과 구입 (예시마트)', '', '도비', 0, 85000, '김담당', '결재중', '작성중', '', '미연동', ''],
        ];

        const result = budgetImport.parseBudgetUploadRows(rows, 'resolution', (p) => (p.includes('증진') ? '증진' : '회복'));
        assert.equal(result.ok, true);
        assert.equal(result.transactions.length, 2);

        const first = result.transactions[0];
        assert.equal(first.approvalNo, '20260315-001');
        assert.equal(first.type, '지출결의');
        assert.equal(first.amount, 150000);
        assert.equal(first.date, '2026-03-15');
        assert.equal(first.year, 2026);
        assert.equal(first.month, 3);
        assert.equal(first.quarter, 1);
        assert.equal(first.vendor, '(주)예시문구');
        assert.equal(first.approvalStatus, '승인완료');
        assert.equal(first.resolutionLink, '결의완료');
        assert.equal(first.projectCode, 'P001');
        assert.equal(first.projectName, '정신건강증진사업');
        assert.equal(first.fundingSource, '시비');
        assert.equal(first.budgetItem, '사무관리비');
        assert.equal(first.writer, '홍길동');
        assert.equal(first.department, '증진');

        const second = result.transactions[1];
        assert.equal(second.year, 2025);
        assert.equal(second.date, '2025-11-20');
        assert.equal(second.vendor, '예시마트');
        assert.equal(second.approvalStatus, '결재중');
        assert.equal(second.resolutionLink, '작성중');
    });

    it('skips income-only rows, zero/empty expenditure rows, and rows without 결의번호', () => {
        const rows = [
            [...RESOLUTION_HEADERS.slice(0, 14), null, ...RESOLUTION_HEADERS.slice(15)],
            [1, '20261003-008', '수입결의', 'P001', '정신건강증진사업', '사업수입', '보조금 입금', '시청', '시비', 5000000, 0, '홍길동', '승인완료', '결의완료', '', '연동', '2026-0008'],
            [2, '20261004-009', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '빈 지출', '예시문구', '시비', 0, '', '홍길동', '승인완료', '결의완료', '', '연동', ''],
            [3, '', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '번호 없음', '예시문구', '시비', 0, 10000, '홍길동', '승인완료', '결의완료', '', '연동', ''],
            [4, '20261005-010', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '정상 지출', '예시문구', '시비', 0, 50000, '홍길동', '승인완료', '결의완료', '', '연동', '2026-0010'],
        ];

        const result = budgetImport.parseBudgetUploadRows(rows, 'resolution');
        assert.equal(result.ok, true);
        assert.equal(result.transactions.length, 1);
        assert.equal(result.transactions[0].approvalNo, '20261005-010');
        assert.equal(result.transactions[0].amount, 50000);
    });

    it('falls back to today when 결의번호 has no YYYYMMDD prefix', () => {
        const rows = [
            RESOLUTION_HEADERS,
            [1, 'RES-001', '지출결의', 'P001', '정신건강증진사업', '사무관리비', '비날짜 번호', '예시문구', '시비', 0, 30000, '홍길동', '승인완료', '결의완료', '', '연동', ''],
        ];
        const result = budgetImport.parseBudgetUploadRows(rows, 'resolution');
        assert.equal(result.ok, true);
        assert.equal(result.transactions[0].date, '');
        assert.equal(result.transactions[0].year, new Date().getFullYear());
    });

    it('fails with missing resolution required columns when given proposal headers', () => {
        const proposalRows = budgetImport.buildBudgetUploadSampleRows(2026, 'proposal');
        const result = budgetImport.parseBudgetUploadRows(proposalRows, 'resolution');
        assert.equal(result.ok, false);
        assert.equal(result.reason, 'missing_columns');
        assert.deepEqual(result.missingColumns, ['결의번호', '지출금액']);
    });

    it('keeps proposal parsing behavior unchanged', () => {
        const proposalRows = budgetImport.buildBudgetUploadSampleRows(2026, 'proposal');
        const result = budgetImport.parseBudgetUploadRows(proposalRows, 'proposal');
        assert.equal(result.ok, true);
        assert.equal(result.transactions.length, 2);
        assert.equal(result.transactions[0].approvalNo, '20260315-001');
        assert.equal(result.transactions[0].amount, 150000);
        assert.equal(result.transactions[0].vendor, '예시문구');
    });

    it('generates resolution sample rows matching the actual resolution form columns and parses them', () => {
        const sampleRows = budgetImport.buildBudgetUploadSampleRows(2026, 'resolution');
        const headers = sampleRows[0];
        for (const col of ['번호', '결의번호', '결의유형', '사업코드', '사업명', '예산과목', '적요', '거래처', '자금원천', '수입금액', '지출금액', '작성자', '승인상태', '결의서상태', '연동구분', '(희망이음)전표번호']) {
            assert.notEqual(headers.indexOf(col), -1, `Missing sample header: ${col}`);
        }
        const parsed = budgetImport.parseBudgetUploadRows(sampleRows, 'resolution');
        assert.equal(parsed.ok, true);
        assert.equal(parsed.transactions.length, 2);
        assert.equal(parsed.transactions[0].date, '2026-03-15');
        assert.equal(parsed.transactions[1].date, '2026-04-02');
    });
});
