import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadTsModule(relPath) {
    const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 };
    const src = fs.readFileSync(path.join(__dirname, relPath), 'utf8')
        .replace("from './budgetYear'", "from './budgetYear.mjs'");
    const { outputText } = ts.transpileModule(src, { compilerOptions });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-org-'));
    if (relPath.endsWith('proposalMatch.ts')) {
        const yearSrc = fs.readFileSync(path.join(__dirname, '../components/budget/budgetYear.ts'), 'utf8');
        fs.writeFileSync(path.join(tmpDir, 'budgetYear.mjs'), ts.transpileModule(yearSrc, { compilerOptions }).outputText);
    }
    const tmpFile = path.join(tmpDir, `${path.basename(relPath, '.ts')}.mjs`);
    fs.writeFileSync(tmpFile, outputText);
    const mod = await import(pathToFileURL(tmpFile).href);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return mod;
}

const budgetYear = await loadTsModule('../components/budget/budgetYear.ts');
const proposalMatch = await loadTsModule('../components/budget/proposalMatch.ts');
const budgetImport = await loadTsModule('../components/budget/budgetImport.ts');

describe('budget team chips from orgConfig', () => {
    const neutralTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년'];

    it('omits branch chips on a fresh install with no branch configured and keeps all configured teams in order', () => {
        assert.deepEqual(
            budgetYear.buildBudgetTeams(neutralTeams, ''),
            ['공통', '증진', '회복', '자살', '아동청소년']
        );
    });

    it('keeps 남부 when the centre has 남부분소 configured (Icheon-style config)', () => {
        const icheonTeams = ['증진팀', '회복지원팀', '자살예방센터', '아동청소년', '남부분소'];
        assert.deepEqual(
            budgetYear.buildBudgetTeams(icheonTeams, '남부분소'),
            ['공통', '증진', '회복', '자살', '아동청소년', '남부']
        );
    });

    it('uses only configured teams without hardcoded Icheon defaults (Sasang-style config)', () => {
        const sasangTeams = ['아동청소년팀', '동광재활팀', '기타'];
        assert.deepEqual(
            budgetYear.buildBudgetTeams(sasangTeams, ''),
            ['공통', '아동청소년', '동광재활', '기타']
        );
    });

    it('follows a renamed branch such as 북부분소 or 여주지소', () => {
        assert.deepEqual(
            budgetYear.buildBudgetTeams([...neutralTeams, '북부분소'], '북부분소'),
            ['공통', '증진', '회복', '자살', '아동청소년', '북부']
        );
        assert.deepEqual(
            budgetYear.buildBudgetTeams([...neutralTeams, '여주지소'], ''),
            ['공통', '증진', '회복', '자살', '아동청소년', '여주']
        );
    });

    it('normalizes uploaded departments against Sasang-style and Icheon-style configured teams', () => {
        const sasangTeams = ['아동청소년팀', '동광재활팀', '기타'];
        assert.equal(budgetYear.normalizeDepartmentName('아동청소년팀', sasangTeams), '아동청소년');
        assert.equal(budgetYear.normalizeDepartmentName('동광재활팀', sasangTeams), '동광재활');
        assert.equal(budgetYear.normalizeDepartmentName('기타', sasangTeams), '기타');
        const icheonTeams = ['증진팀', '회복지원팀', '자살예방센터', '아동청소년', '남부분소'];
        assert.equal(budgetYear.normalizeDepartmentName('회복지원팀', icheonTeams), '회복');
        assert.equal(budgetYear.normalizeDepartmentName('자살예방센터', icheonTeams), '자살');
    });
});

describe('department classification from orgConfig', () => {
    const neutralTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년'];
    const icheonTeams = [...neutralTeams, '남부분소'];
    const northTeams = [...neutralTeams, '북부분소'];

    it('normalizes branch names using configured teams without hardcoding 남부', () => {
        assert.equal(budgetYear.normalizeDepartmentName('남부분소', icheonTeams), '남부');
        assert.equal(budgetYear.normalizeDepartmentName('남부센터', icheonTeams), '남부');
        assert.equal(budgetYear.normalizeDepartmentName('북부분소', northTeams), '북부');
        assert.equal(budgetYear.normalizeDepartmentName('북부센터', northTeams), '북부');
        assert.equal(budgetYear.normalizeDepartmentName('남부분소'), '남부');
    });

    it('infers department from project/item text based on configured teams only', () => {
        assert.equal(budgetYear.inferDepartmentFromText('남부분소 운영', '차량비', icheonTeams), '남부');
        assert.equal(budgetYear.inferDepartmentFromText('북부분소 운영', '차량비', northTeams), '북부');
        assert.equal(budgetYear.inferDepartmentFromText('남부지역 행사', '운영비', neutralTeams), '공통');
        assert.equal(budgetYear.inferDepartmentFromText('남부지역 행사', '운영비', northTeams), '공통');
    });

    it('matches proposals across renamed branch names in proposalMatch', () => {
        const entry = { id: 'e1', date: '2026-03-15', amount: 50000, description: '차량 주유' };
        const tx = [
            { id: 't1', approvalNo: '20260315-001', date: '2026-03-15', amount: 50000, budgetItem: '차량비', department: '북부분소', description: '주유' },
        ];
        const result = proposalMatch.matchManualEntryToProposal(entry, tx, '차량비', '북부', undefined, northTeams);
        assert.equal(result.status, 'matched');
    });
});

describe('budget upload sample excel rows', () => {
    it('includes all required columns and valid sample data', () => {
        const rows = budgetImport.buildBudgetUploadSampleRows(2026);
        assert.ok(rows.length >= 2);
        const headers = rows[0];
        const approvalNoIdx = headers.indexOf('품의번호');
        const amountIdx = headers.indexOf('품의금액');
        const budgetItemIdx = headers.indexOf('예산과목');
        assert.notEqual(approvalNoIdx, -1);
        assert.notEqual(amountIdx, -1);
        assert.notEqual(budgetItemIdx, -1);

        for (let i = 1; i < rows.length; i++) {
            const row = rows[i];
            assert.match(budgetImport.parseApprovalDate(String(row[approvalNoIdx])), /^2026-\d{2}-\d{2}$/);
            assert.ok(budgetImport.parseAmount(row[amountIdx]) > 0);
            assert.ok(String(row[budgetItemIdx]).trim().length > 0);
            assert.equal(row.join(' ').includes('남부'), false);
        }
    });
});
