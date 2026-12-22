import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/surveyDisplay.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-disp-'));
const tmpFile = path.join(tmpDir, 'surveyDisplay.mjs');
fs.writeFileSync(tmpFile, outputText);
const { formatBepsiKScoreDisplay, resolveSurveyReportStage3 } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

describe('BEPSI-K real score formatting & Stage 3 report status (C-08)', () => {
    it('shows 0점 / 0.00점 for zero score and "-" for missing score without hardcoded 14 / 2.80 fallbacks', () => {
        const zeroScore = formatBepsiKScoreDisplay({ totalScore: 0, meanScore: '0.00' }, null);
        assert.equal(zeroScore.totalLabel, '0점');
        assert.equal(zeroScore.meanLabel, '0.00점');

        const derivedZeroMean = formatBepsiKScoreDisplay({ totalScore: 0, meanScore: null }, null);
        assert.equal(derivedZeroMean.totalLabel, '0점');
        assert.equal(derivedZeroMean.meanLabel, '0.00점');

        const missing = formatBepsiKScoreDisplay({ totalScore: null, meanScore: undefined }, null);
        assert.equal(missing.totalLabel, '-');
        assert.equal(missing.meanLabel, '-');
        assert.equal(missing.meanValueOnly, '-');
    });

    it('branches Stage 3 timeline accurately for quarantined, failed, missing, and verified reports', () => {
        assert.equal(resolveSurveyReportStage3({ hasReport: false, isSbqrQuarantined: true }).state, 'quarantined');
        assert.equal(resolveSurveyReportStage3({ hasReport: false, internalStatus: 'IMPORT_FAILED' }).state, 'failed');
        assert.equal(resolveSurveyReportStage3({ hasReport: false }).state, 'pending');

        const ready = resolveSurveyReportStage3({ hasReport: true });
        assert.equal(ready.state, 'ready');
        assert.match(ready.subtitle, /SHA-256/);
    });
});
