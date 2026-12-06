import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(REPO_ROOT, 'utils/ispComplianceMetrics.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-metrics-'));
const tmpFile = path.join(tmpDir, 'ispComplianceMetrics.mjs');
fs.writeFileSync(tmpFile, outputText);
const { computeIspComplianceSummary, buildMonthlyAchievementsFromYearly } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

describe('ISP compliance real metrics without dummy constants (C-09)', () => {
    it('returns 데이터 없음 when no real ISP or member performance data exists and contains no dummy constants in ISPAnalysisTab.tsx', () => {
        const empty = computeIspComplianceSummary({
            ispPlans: [],
            memberPerformance: [],
            referenceDate: '2026-09-30',
        });
        assert.equal(empty.hasData, false);
        assert.equal(empty.denominator, null);
        assert.equal(empty.numerator, null);
        assert.equal(empty.rate, '데이터 없음');

        const tabSource = fs.readFileSync(path.join(REPO_ROOT, 'components/caseAnalysis/tabs/ISPAnalysisTab.tsx'), 'utf8');
        assert.equal(tabSource.includes('95.8%'), false);
        assert.equal(tabSource.includes('denominator: 120'), false);
        assert.equal(tabSource.includes("totalScore: '7.0'"), false);
    });

    it('computes denominator, numerator, and compliance rate from real ispPlans, memberPerformance, and deregisteredRegNos', () => {
        const summary = computeIspComplianceSummary({
            ispPlans: [
                { registrationNo: '2026-0001', memberName: '홍길동', establishedDate: '2026-06-01', registrant: '김담당', managementCategory: '집중관리' },
                { registrationNo: '2026-0002', memberName: '김테스트', establishedDate: '2026-01-01', registrant: '김담당', managementCategory: '유지관리' },
                { registrationNo: '2026-0004', memberName: '박퇴록', establishedDate: '2026-08-01', registrant: '김담당', managementCategory: '유지관리' },
            ],
            memberPerformance: [
                { registrationNo: '2026-0001', memberName: '홍길동', counselorName: '김담당' },
                { registrationNo: '2026-0002', memberName: '김테스트', counselorName: '김담당' },
                { registrationNo: '2026-0003', memberName: '이미수립', counselorName: '김담당' },
            ],
            deregisteredRegNos: ['2026-0004'],
            referenceDate: '2026-09-30',
        });

        assert.equal(summary.hasData, true);
        assert.equal(summary.denominator, 3);
        assert.equal(summary.numerator, 1);
        assert.equal(summary.nonCompliant, 2);
        assert.equal(summary.rate, '33.3%');
    });

    it('maps yearly ISP achievement API records to monthly achievement rows', () => {
        const rows = buildMonthlyAchievementsFromYearly(
            [
                {
                    memberEvaluationKey: 'reg:20260001',
                    memberName: '홍길동',
                    registrationNo: '2026-0001',
                    ispMatched: true,
                    monthly: [
                        { month: 9, targetCount: 4, actualCount: 4, managementTypeSummary: '집중 30일' },
                    ],
                },
            ],
            9,
            { ispPlans: [{ registrationNo: '2026-0001', memberName: '홍길동', managementCategory: '집중관리' }] },
        );
        assert.equal(rows.length, 1);
        assert.equal(rows[0].targetSessions, 4);
        assert.equal(rows[0].actualSessions, 4);
        assert.equal(rows[0].achievementRate, 100);
        assert.equal(rows[0].status, 'success');
    });
});
