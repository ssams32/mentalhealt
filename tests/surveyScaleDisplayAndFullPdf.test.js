import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SurveyReportGenerator } from '../server/survey/surveyReportGenerator.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadSurveyScaleComponents() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-scale-ui-'));
    try {
        const displaySrc = fs.readFileSync(path.join(repoRoot, 'utils/surveyDisplay.ts'), 'utf8');
        const displayJs = ts.transpileModule(displaySrc, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        }).outputText;
        fs.mkdirSync(path.join(tmpDir, 'utils'), { recursive: true });
        fs.mkdirSync(path.join(tmpDir, 'components/survey'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'utils/surveyDisplay.js'), displayJs);

        const sectionSrc = fs
            .readFileSync(path.join(repoRoot, 'components/survey/SurveyScaleResultsSection.tsx'), 'utf8')
            .replace("../../utils/surveyDisplay", '../../utils/surveyDisplay.js');
        const sectionJs = ts.transpileModule(sectionSrc, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: ts.JsxEmit.React,
            },
        }).outputText.replace(
            "from 'lucide-react'",
            `from '${pathToFileURL(path.join(repoRoot, 'node_modules/lucide-react/dist/esm/lucide-react.js')).href}'`,
        ).replace(
            "from 'react'",
            `from '${pathToFileURL(path.join(repoRoot, 'node_modules/react/index.js')).href}'`,
        );

        const sectionPath = path.join(tmpDir, 'components/survey/SurveyScaleResultsSection.mjs');
        fs.writeFileSync(sectionPath, sectionJs);

        const displayMod = await import(pathToFileURL(path.join(tmpDir, 'utils/surveyDisplay.js')).href);
        const sectionMod = await import(pathToFileURL(sectionPath).href);
        return {
            ...displayMod,
            ...sectionMod,
            cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
        };
    } catch (err) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        throw err;
    }
}

const dummyTitleResolver = (scaleId) => ({
    name: `척도 (${String(scaleId || 'unknown').toUpperCase()})`,
    icon: () => null,
    color: 'text-slate-600',
    bg: 'bg-slate-50 border-slate-200',
});

describe('#07 survey scale judgment unifying component (SBQ-R standalone & BEPSI-K fields)', () => {
    it('renders standalone high-risk SBQ-R without severity as high-risk warning in both compact and expanded views, never "정상 검진 완료"', async () => {
        const loaded = await loadSurveyScaleComponents();
        try {
            const sbqrItem = {
                submissionId: 'sub_sbqr_fake_1',
                assessmentId: 'sbq-r',
                totalScore: 11,
                severity: null,
            };
            const detailAssessment = {
                assessmentId: 'sbq-r',
                totalScore: 11,
                riskFlag: true,
            };

            const compactHtml = renderToStaticMarkup(
                React.createElement(loaded.SurveyScaleResultsSection, {
                    item: sbqrItem,
                    detailAssessment,
                    variant: 'compact',
                    getAssessmentTitle: dummyTitleResolver,
                }),
            );
            const expandedHtml = renderToStaticMarkup(
                React.createElement(loaded.SurveyScaleResultsSection, {
                    item: sbqrItem,
                    detailAssessment,
                    variant: 'expanded',
                    getAssessmentTitle: dummyTitleResolver,
                }),
            );

            for (const html of [compactHtml, expandedHtml]) {
                assert.equal(html.includes('정상 검진 완료'), false);
                assert.equal(html.includes('추가 확인 권장'), true);
                assert.equal(html.includes('11'), true);
                assert.match(html, /border-rose-/);
            }
        } finally {
            loaded.cleanup();
        }
    });

    it('reads BEPSI-K averageScore and resultLabel accurately in composite survey expanded modal and never emits "정상 검진 완료" fallback', async () => {
        const loaded = await loadSurveyScaleComponents();
        try {
            const compositeItem = {
                submissionId: 'sub_comp_fake_1',
                assessmentId: 'icheon-screening-23',
                totalScore: null,
                severity: null,
            };
            const detailAssessment = {
                scaleScores: {
                    'phq-9': { totalScore: 5, severity: '경도' },
                    'gad-7': { totalScore: 4, severity: '정상' },
                    'isi-k': { totalScore: 6, severity: '정상' },
                    'bepsi-k': { responseSum: 13, averageScore: 2.6, resultLabel: '고스트레스군' },
                    'sbq-r': { totalScore: 9, riskFlag: true },
                },
            };

            const expandedHtml = renderToStaticMarkup(
                React.createElement(loaded.SurveyScaleResultsSection, {
                    item: compositeItem,
                    detailAssessment,
                    variant: 'expanded',
                    getAssessmentTitle: dummyTitleResolver,
                }),
            );

            assert.equal(expandedHtml.includes('2.60'), true);
            assert.equal(expandedHtml.includes('13점'), true);
            assert.equal(expandedHtml.includes('고스트레스군'), true);
            assert.equal(expandedHtml.includes('추가 확인 권장'), true);

            const uncategorizedHtml = renderToStaticMarkup(
                React.createElement(loaded.SurveyScaleResultsSection, {
                    item: { submissionId: 'sub_uncat_fake', assessmentId: 'phq-9', totalScore: 3, severity: null },
                    detailAssessment: { totalScore: 3 },
                    variant: 'expanded',
                    getAssessmentTitle: dummyTitleResolver,
                }),
            );
            assert.equal(uncategorizedHtml.includes('정상 검진 완료'), false);
            assert.equal(uncategorizedHtml.includes('점검 완료'), true);
        } finally {
            loaded.cleanup();
        }
    });
});

describe('#08 official screening report PDF full question rendering & CES-D summary status', () => {
    it('prints all PHQ-9 (Q1..Q9), CAPE-15 (Q1..Q15), and CES-D (Q1..Q20) items across automatic page breaks without truncation', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-pdf-full-'));
        try {
            const generator = new SurveyReportGenerator({
                institutionName: '가짜정신건강복지센터',
            });

            const phqResponses = Array.from({ length: 9 }, (_, i) => ({
                questionNumber: i + 1,
                questionLabel: i === 8 ? 'PHQ9_9번_자해자살생각검증문항' : `PHQ9_문항_${i + 1}_검증`,
                answerLabel: '며칠 동안',
                score: 1,
            }));
            const capeResponses = Array.from({ length: 15 }, (_, i) => ({
                questionNumber: i + 1,
                questionLabel: `CAPE15_문항_${i + 1}_검증`,
                frequency: 2,
                distress: 1,
            }));
            const cesdResponses = Array.from({ length: 20 }, (_, i) => ({
                questionNumber: i + 1,
                questionLabel: `CESD_문항_${i + 1}_검증`,
                answerLabel: '가끔',
                score: 1,
            }));

            const report = generator.generateScreeningReportPdf({
                refNo: 'FAKE-26-108',
                actorId: 'tester_fake',
                consentEvidence: { personalInfoConsent: true, sensitiveInfoConsent: true },
                payload: {
                    submissionId: 'sub_full_items_fake',
                    submittedAt: '2026-10-01T09:00:00+09:00',
                    contact: {
                        clientName: '이가짜검진',
                        phone: '010-0000-2222',
                        gender: '여성',
                        demographics: { age: 29 },
                    },
                    consentEvidence: { personalInfoConsent: true, sensitiveInfoConsent: true },
                    scaleScores: {
                        'phq-9': { totalScore: 9, severity: '경도', responses: phqResponses },
                        'gad-7': {
                            totalScore: 7,
                            severity: '경도',
                            responses: Array.from({ length: 7 }, (_, i) => ({
                                questionNumber: i + 1,
                                questionLabel: `GAD7_문항_${i + 1}`,
                                answerLabel: '며칠',
                                score: 1,
                            })),
                        },
                        'isi-k': {
                            totalScore: 7,
                            severity: '정상',
                            responses: Array.from({ length: 7 }, (_, i) => ({
                                questionNumber: i + 1,
                                questionLabel: `ISIK_문항_${i + 1}`,
                                answerLabel: '약간',
                                score: 1,
                            })),
                        },
                        'cape-15': { freqMean: 1.8, distressMean: 1.5, isAboveCutoff: true, responses: capeResponses },
                        'ces-d': { totalScore: 20, riskFlag: true, responses: cesdResponses },
                        'bepsi-k': {
                            responseSum: 12,
                            averageScore: 2.4,
                            resultLabel: '고스트레스군',
                            responses: Array.from({ length: 5 }, (_, i) => ({
                                questionNumber: i + 1,
                                questionLabel: `BEPSI_문항_${i + 1}`,
                                answerLabel: '자주',
                                score: 2,
                            })),
                        },
                        'sbq-r': {
                            totalScore: 8,
                            responses: Array.from({ length: 4 }, (_, i) => ({
                                questionNumber: i + 1,
                                questionLabel: `SBQR_문항_${i + 1}`,
                                answerLabel: '응답',
                                score: 2,
                            })),
                        },
                    },
                },
            });

            const pdfPath = path.join(tmpDir, 'full-report.pdf');
            fs.writeFileSync(pdfPath, report.buffer);
            const parsed = await parseDocument(pdfPath);
            assert.equal(parsed.error, undefined);
            assert.ok(parsed.pageCount >= 5);

            assert.equal(parsed.markdown.includes('PHQ9_문항_8_검증'), true);
            assert.equal(parsed.markdown.includes('PHQ9_9번_자해자살생각검증문항'), true);
            assert.equal(parsed.markdown.includes('CAPE15_문항_6_검증'), true);
            assert.equal(parsed.markdown.includes('CAPE15_문항_15_검증'), true);
            assert.equal(parsed.markdown.includes('CESD_문항_6_검증'), true);
            assert.equal(parsed.markdown.includes('CESD_문항_16_검증'), true);
            assert.equal(parsed.markdown.includes('CESD_문항_20_검증'), true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('prints uncomputed summary status instead of "선별 기준점 미만" for summary-mode CES-D', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-pdf-cesd-sum-'));
        try {
            const generator = new SurveyReportGenerator({
                institutionName: '가짜정신건강복지센터',
            });
            const report = generator.generateScreeningReportPdf({
                refNo: 'FAKE-26-109',
                actorId: 'tester_fake',
                consentEvidence: { personalInfoConsent: true, sensitiveInfoConsent: true },
                payload: {
                    submissionId: 'sub_cesd_summary_fake',
                    submittedAt: '2026-10-01T09:00:00+09:00',
                    contact: { clientName: '박가짜요약', phone: '010-0000-3333' },
                    consentEvidence: { personalInfoConsent: true, sensitiveInfoConsent: true },
                    scaleScores: {
                        'ces-d': {
                            totalScore: 0,
                            riskFlag: '총점 미산출 (요약형)',
                            responses: [],
                        },
                    },
                },
            });

            const pdfPath = path.join(tmpDir, 'cesd-summary.pdf');
            fs.writeFileSync(pdfPath, report.buffer);
            const parsed = await parseDocument(pdfPath);
            assert.equal(parsed.error, undefined);
            assert.equal(parsed.markdown.includes('판정: 총점 미산출 (요약형)'), true);
            assert.equal(parsed.markdown.includes('판정: 선별 기준점 미만'), false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
