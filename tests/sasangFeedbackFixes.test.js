import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as XLSX from 'xlsx';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SurveyImportRepository } from '../server/survey/surveyImportRepository.js';
import { SurveyReportGenerator } from '../server/survey/surveyReportGenerator.js';
import { SurveyReferralService } from '../server/survey/surveyReferralService.js';
import { parseDocument } from '../server/mail-intake/documentParser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

function transpileGraph(files, stubs = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasang-fixes-'));
    const nodeModulesLink = path.join(tmpDir, 'node_modules');
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), nodeModulesLink, 'dir');

    for (const [relStub, stubCode] of Object.entries(stubs)) {
        const dest = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, stubCode);
    }

    for (const relFile of files) {
        const srcPath = path.join(repoRoot, relFile);
        if (relFile.endsWith('.json')) {
            const dest = path.join(tmpDir, relFile);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(srcPath, dest);
            continue;
        }
        const rawSrc = fs.readFileSync(srcPath, 'utf8');
        const isTsx = relFile.endsWith('.tsx');
        const { outputText } = ts.transpileModule(rawSrc, {
            fileName: relFile,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: isTsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
            },
        });
        const rewritten = outputText.replace(
            /(from\s+['"])(\.[^'"]+)(['"])/g,
            (_, pre, spec, post) => {
                if (spec.endsWith('.mjs') || spec.endsWith('.js') || spec.endsWith('.json')) {
                    if (spec.endsWith('.json')) {
                        return `${pre}${spec}${post}`;
                    }
                    return `${pre}${spec}${post}`;
                }
                return `${pre}${spec}.mjs${post}`;
            }
        );
        const outRel = relFile.replace(/\.tsx?$/, '.mjs').replace(/\.js$/, '.mjs');
        const dest = path.join(tmpDir, outRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, rewritten);
    }

    return {
        tmpDir,
        importModule: async (relOut) => import(pathToFileURL(path.join(tmpDir, relOut)).href),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForSettings(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start on port ${port}`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
}

describe('A. Neutral default org settings and SetupWizard empty regions', () => {
    it('contains no Icheon strings in orgConfig defaults, constants, or sanitized empty settings', async () => {
        const graph = transpileGraph(
            ['constants.ts', 'shared/referralDomain.js', 'services/orgConfig.ts'],
            {
                'types.mjs': 'export {};',
            }
        );
        try {
            const constantsMod = await graph.importModule('constants.mjs');
            const orgConfigMod = await graph.importModule('services/orgConfig.mjs');

            assert.equal('ICHEON_REGIONS' in constantsMod, false);

            const serializedDefaults = JSON.stringify({
                defaults: orgConfigMod.DEFAULT_SETTINGS,
                paths: orgConfigMod.DEFAULT_REFERRAL_PATHS,
                cfg: orgConfigMod.getOrgConfig(),
                sanitizedMinimal: orgConfigMod.sanitizeOrgSettings({ setupCompleted: false }),
                sanitizedTeamsOnly: orgConfigMod.sanitizeOrgSettings({
                    teams: [{ name: '증진팀', code: 'JJ' }],
                }),
            });

            assert.equal(serializedDefaults.includes('이천'), false);
            assert.equal(serializedDefaults.includes('이천시'), false);
            assert.equal(orgConfigMod.getOrgName(), '');
            assert.equal(orgConfigMod.getOrgShortName(), '');
            assert.deepEqual(orgConfigMod.getRegions(), []);
            assert.equal(orgConfigMod.getReferralPaths().includes('이천시청'), false);
        } finally {
            graph.cleanup();
        }
    });

    it('starts SetupWizard with empty orgName and empty regions on step 2, and renders empty centerName titles cleanly', async () => {
        const koreanRegionsJson = fs.readFileSync(
            path.join(repoRoot, 'components/setup/koreanRegions.json'),
            'utf8'
        );
        const graph = transpileGraph(
            [
                'constants.ts',
                'shared/referralDomain.js',
                'services/orgConfig.ts',
                'utils/caseMeetingReport.ts',
                'utils/performanceReport.ts',
                'components/reports/ReportCharts.tsx',
                'components/setup/SetupWizard.tsx',
                'components/reports/CaseMeetingDocument.tsx',
                'components/auth/LoginScreen.tsx',
            ],
            {
                'types.mjs': 'export {};',
                'services/apiClient.mjs': 'export const apiClient = { completeSetup: async () => ({ success: true }), login: async () => ({}) };',
                'components/setup/koreanRegions.json.mjs': `export default ${koreanRegionsJson};`,
            }
        );

        const setupPath = path.join(graph.tmpDir, 'components/setup/SetupWizard.mjs');
        fs.writeFileSync(
            setupPath,
            fs.readFileSync(setupPath, 'utf8').replace('./koreanRegions.json', './koreanRegions.json.mjs')
        );

        try {
            const {
                default: SetupWizard,
                createInitialSetupDraft,
                canAdvanceSetupStep,
            } = await graph.importModule('components/setup/SetupWizard.mjs');
            const { default: CaseMeetingDocument } = await graph.importModule('components/reports/CaseMeetingDocument.mjs');
            const { default: LoginScreen } = await graph.importModule('components/auth/LoginScreen.mjs');
            const { buildCaseMeetingReport, emptyCaseManagementNumbers } = await graph.importModule('utils/caseMeetingReport.mjs');

            const initialDraft = createInitialSetupDraft();
            assert.equal(initialDraft.orgName, '');
            assert.equal(initialDraft.orgShortName, '');
            assert.equal(initialDraft.region, '');
            assert.equal(initialDraft.regionsText, '');
            assert.equal(JSON.stringify(initialDraft).includes('이천'), false);
            assert.equal(canAdvanceSetupStep(0, initialDraft), false);
            assert.equal(canAdvanceSetupStep(0, { ...initialDraft, orgName: '사상구정신건강복지센터' }), true);
            assert.equal(canAdvanceSetupStep(2, { ...initialDraft, orgName: '사상구정신건강복지센터' }), false);
            assert.equal(canAdvanceSetupStep(2, { ...initialDraft, orgName: '사상구정신건강복지센터', regionsText: '\n   \n' }), false);
            assert.equal(canAdvanceSetupStep(2, { ...initialDraft, orgName: '사상구정신건강복지센터', regionsText: '감전동\n괘법동' }), true);

            const step0Html = renderToStaticMarkup(React.createElement(SetupWizard, { onComplete: () => {} }));
            assert.equal(step0Html.includes('이천'), false);
            assert.match(step0Html, /<button[^>]*disabled=""[^>]*>다음<\/button>/);

            const loginHtml = renderToStaticMarkup(React.createElement(LoginScreen, { onLogin: () => {} }));
            assert.equal(loginHtml.includes('이천'), false);
            assert.match(loginHtml, /<h1[^>]*>의뢰관리 대장<\/h1>/);

            const computed = buildCaseMeetingReport({
                referrals: [],
                suicideAttempters: [],
                registrations: [],
                excelEmergencies: [],
                month: '2026-11',
                grouping: { teams: [], subTeams: [], subTeamParent: '', subTeamReports: {} },
            });
            const emptyInput = {
                overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                caseManagement: {
                    adult: emptyCaseManagementNumbers(),
                    youth: emptyCaseManagementNumbers(),
                    suicide: emptyCaseManagementNumbers(),
                },
                emergencyRefNos: [],
                emergencyExcluded: [],
                emergencyNotes: {},
            };

            const blankCenterDocHtml = renderToStaticMarkup(
                React.createElement(CaseMeetingDocument, {
                    centerName: '',
                    computed,
                    input: emptyInput,
                    photos: [],
                    editable: false,
                    onInput: () => {},
                    onPhoto: () => {},
                })
            );
            assert.equal(blankCenterDocHtml.includes('이천'), false);
            assert.equal(blankCenterDocHtml.includes('2026년 11월 사례회의 결과보고'), true);
            assert.equal(blankCenterDocHtml.includes('및 자살예방센터'), false);

            const sasangDocHtml = renderToStaticMarkup(
                React.createElement(CaseMeetingDocument, {
                    centerName: '사상구정신건강복지센터',
                    computed,
                    input: emptyInput,
                    photos: [],
                    editable: false,
                    onInput: () => {},
                    onPhoto: () => {},
                })
            );
            assert.equal(sasangDocHtml.includes('2026년 11월 사상구정신건강복지센터'), true);
            assert.equal(sasangDocHtml.includes('및 자살예방센터 사례회의 결과보고'), true);
        } finally {
            graph.cleanup();
        }
    });

    it('seeds neutral Settings.json on fresh server boot while preserving existing Icheon Settings.json untouched', async () => {
        const freshPort = await getFreePort();
        const freshDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-center-data-'));
        const freshChild = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(freshPort),
                DATA_DIR: freshDataDir,
                ATTACHMENTS_DIR: path.join(freshDataDir, 'attachments'),
                PRIVATE_AUDIO_DIR: path.join(freshDataDir, 'private-audio'),
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForSettings(freshPort);
            const res = await fetch(`http://127.0.0.1:${freshPort}/api/settings`);
            assert.equal(res.status, 200);
            const publicSettings = await res.json();
            assert.deepEqual(publicSettings, {
                setupCompleted: false,
                orgName: '',
                orgShortName: '',
            });

            const seededRaw = fs.readFileSync(path.join(freshDataDir, 'Settings.json'), 'utf8');
            assert.equal(seededRaw.includes('이천'), false);
            assert.equal(seededRaw.includes('이천시'), false);
            const seeded = JSON.parse(seededRaw);
            assert.equal(seeded.orgName, '');
            assert.equal(seeded.orgShortName, '');
            assert.equal(seeded.region, '');
            assert.deepEqual(seeded.regions, []);
            assert.equal(seeded.referralPaths.includes('이천시청'), false);
        } finally {
            await stopChild(freshChild);
            fs.rmSync(freshDataDir, { recursive: true, force: true });
        }

        const existingPort = await getFreePort();
        const existingDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'existing-icheon-data-'));
        const existingIcheonSettings = {
            orgName: '이천시정신건강복지센터',
            orgShortName: '이천센터',
            region: '이천',
            setupCompleted: true,
            teams: [{ name: '증진팀', code: 'JJ' }],
            subTeams: [],
            subTeamParent: '',
            regions: ['창전동', '부발읍'],
            referralPaths: ['가족', '이천시청', '기타'],
            budgetDocType: 'proposal',
        };
        fs.writeFileSync(
            path.join(existingDataDir, 'Settings.json'),
            JSON.stringify(existingIcheonSettings, null, 2)
        );

        const existingChild = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(existingPort),
                DATA_DIR: existingDataDir,
                ATTACHMENTS_DIR: path.join(existingDataDir, 'attachments'),
                PRIVATE_AUDIO_DIR: path.join(existingDataDir, 'private-audio'),
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForSettings(existingPort);
            const res = await fetch(`http://127.0.0.1:${existingPort}/api/settings`);
            assert.equal(res.status, 200);
            const pub = await res.json();
            assert.equal(pub.setupCompleted, true);
            assert.equal(pub.orgName, '이천시정신건강복지센터');
            assert.equal(pub.orgShortName, '이천센터');

            const onDisk = JSON.parse(fs.readFileSync(path.join(existingDataDir, 'Settings.json'), 'utf8'));
            assert.equal(onDisk.orgName, '이천시정신건강복지센터');
            assert.deepEqual(onDisk.regions, ['창전동', '부발읍']);
            assert.equal(onDisk.referralPaths.includes('이천시청'), true);
        } finally {
            await stopChild(existingChild);
            fs.rmSync(existingDataDir, { recursive: true, force: true });
        }
    });
});

describe('B. ReportsPage print summary and tab-aware Excel export', () => {
    it('blocks blank Excel downloads with notice and exports suicide attempters on suicide tab', async () => {
        const graph = transpileGraph(['utils/reportsExport.ts', 'utils/excelSanitize.ts'], {
            'types.mjs': 'export {};',
        });
        try {
            const { resolveReportsBulkExport, EMPTY_EXPORT_NOTICE } = await graph.importModule('utils/reportsExport.mjs');
            const { sanitizeExcelRows } = await graph.importModule('utils/excelSanitize.mjs');

            const emptyGeneral = resolveReportsBulkExport({
                activeTab: 'all',
                selectedTeam: '전체',
                branchTeam: '',
                filteredReferrals: [],
                filteredSaReferrals: [{ uid: '2026-01', name: '가짜시도자1' }],
            });
            assert.deepEqual(emptyGeneral, { kind: 'empty', message: EMPTY_EXPORT_NOTICE });

            const emptySuicide = resolveReportsBulkExport({
                activeTab: 'suicide',
                selectedTeam: '전체',
                branchTeam: '',
                filteredReferrals: [{ refNo: 'JJ-26-001', name: '가짜의뢰1' }],
                filteredSaReferrals: [],
            });
            assert.deepEqual(emptySuicide, { kind: 'empty', message: EMPTY_EXPORT_NOTICE });

            const fakeSaRows = [
                { uid: '2026-01', name: '가짜시도자1', receiptDate: '2026-11-10', processingStatus: '서비스동의' },
                { uid: '2026-02', name: '가짜시도자2', receiptDate: '2026-11-18', processingStatus: '처리중' },
            ];
            const suicideExport = resolveReportsBulkExport({
                activeTab: 'suicide',
                selectedTeam: '전체',
                branchTeam: '',
                filteredReferrals: [],
                filteredSaReferrals: fakeSaRows,
            });
            assert.equal(suicideExport.kind, 'download');
            assert.equal(suicideExport.fileName, '자살시도자데이터');
            assert.deepEqual(suicideExport.rows, fakeSaRows);

            const ws = XLSX.utils.json_to_sheet(sanitizeExcelRows(suicideExport.rows));
            const roundTrip = XLSX.utils.sheet_to_json(ws);
            assert.equal(roundTrip.length, 2);
            assert.equal(roundTrip[0].uid, '2026-01');
            assert.equal(roundTrip[1].name, '가짜시도자2');

            const fakeRefRows = [
                { refNo: 'JJ-26-001', name: '가짜의뢰1', team: '증진팀', requestDate: '2026-11-01' },
            ];
            const teamExport = resolveReportsBulkExport({
                activeTab: 'team',
                selectedTeam: '증진팀',
                branchTeam: '',
                filteredReferrals: fakeRefRows,
                filteredSaReferrals: fakeSaRows,
            });
            assert.equal(teamExport.kind, 'download');
            assert.equal(teamExport.fileName, '전체데이터');
            assert.deepEqual(teamExport.rows, fakeRefRows);
        } finally {
            graph.cleanup();
        }
    });

    it('renders ReportsPrintSummary with period, total count, closure rate, and all distribution tables', async () => {
        const graph = transpileGraph([
            'utils/reportsExport.ts',
            'components/reports/ReportsPrintSummary.tsx',
        ]);
        try {
            const { buildReportsPrintSummary } = await graph.importModule('utils/reportsExport.mjs');
            const { default: ReportsPrintSummary } = await graph.importModule(
                'components/reports/ReportsPrintSummary.mjs'
            );

            const summary = buildReportsPrintSummary({
                centerName: '사상구정신건강복지센터',
                activeTab: 'all',
                selectedTeam: '전체',
                branchTeam: '',
                startDate: '2026-11-01',
                endDate: '2026-11-30',
                printedDate: '2026-12-07',
                totalReferrals: 7,
                closedReferrals: 3,
                suicideReferralsCount: 2,
                pathData: [
                    { name: '보건소', value: 4 },
                    { name: '경찰서', value: 3 },
                ],
                teamData: [
                    { name: '증진팀', value: 5 },
                    { name: '회복팀', value: 2 },
                ],
                criData: [
                    { name: 'B', value: 2 },
                    { name: 'C', value: 5 },
                ],
                diagnosisData: [
                    { name: '우울증', value: 4 },
                    { name: '불안장애', value: 3 },
                    { name: '치매', value: 0 },
                ],
                regionData: [
                    { name: '감전동', value: 4 },
                    { name: '괘법동', value: 3 },
                ],
                ageData: [
                    { name: '10대 미만', value: 0 },
                    { name: '30대', value: 4 },
                    { name: '40대', value: 3 },
                ],
                genderData: [
                    { name: '여성', value: 4 },
                    { name: '남성', value: 3 },
                ],
                actionResultData: [
                    { name: '지속상담', value: 4 },
                    { name: '종결', value: 3 },
                ],
                suicideStats: null,
            });

            const html = renderToStaticMarkup(React.createElement(ReportsPrintSummary, { summary }));
            assert.equal(html.includes('사상구정신건강복지센터 통계 및 보고서 요약'), true);
            assert.equal(html.includes('기간: 2026-11-01 ~ 2026-11-30'), true);
            assert.equal(html.includes('7건'), true);
            assert.equal(html.includes('43%'), true);
            for (const sectionTitle of [
                '의뢰경로별 분포',
                '팀별 분포',
                '위기등급별 분포',
                '진단명별 분포',
                '지역별 분포',
                '연령대별 분포',
                '성별 분포',
                '조치결과별 분포',
            ]) {
                assert.equal(html.includes(sectionTitle), true, `missing print table: ${sectionTitle}`);
            }
            assert.equal(html.includes('감전동'), true);
            assert.equal(html.includes('우울증'), true);
            assert.equal(html.includes('치매'), false);
        } finally {
            graph.cleanup();
        }
    });
});

describe('C. Survey import region fallback and survey PDF report institution name', () => {
    it('uses org region or neutral fallback instead of Icheon when survey contact.region is missing', async () => {
        const makePayload = (subId, region) => ({
            submissionId: subId,
            submittedAt: '2026-11-20T10:00:00+09:00',
            requestType: 'CONSULTATION_REQUEST',
            consultationRequested: true,
            consultationRequestedAt: '2026-11-20T10:00:00+09:00',
            assessmentId: 'phq-9',
            assessmentVersion: '1.0',
            contact: {
                clientName: '김가짜설문',
                phone: '010-0000-0000',
                gender: '여성',
                birthDate: '1991-05-05',
                ...(region !== undefined ? { region } : {}),
                counselingRequestText: '가짜 상담 신청',
            },
            consentEvidence: {
                consentVersion: 'v1',
                personalInfoConsent: true,
                sensitiveInfoConsent: true,
                consentedAt: '2026-11-20T09:59:00+09:00',
                transmittedFieldSet: ['clientName', 'phone', 'totalScore'],
            },
            assessment: {
                totalScore: 11,
                severity: '중등도',
            },
        });

        const blankStore = {};
        let liveOrgRegion = '';
        const repo = new SurveyImportRepository({
            getData: (key, fallback = []) => blankStore[key] ?? fallback,
            persistData: async (key, val) => {
                blankStore[key] = val;
                return true;
            },
            getDefaultRegion: () => liveOrgRegion,
        });

        await repo.persistSurveyIntake({
            envelope: { submissionId: 'sub_fake_blank_region', schemaVersion: '1.0', keyVersion: 'v1' },
            payload: makePayload('sub_fake_blank_region', undefined),
            isSbqrQuarantined: false,
            actorId: 'test_actor',
        });

        assert.equal(blankStore.PendingReferrals.length, 1);
        assert.equal(blankStore.PendingReferrals[0].region, '미입력');
        assert.equal(blankStore.PendingReferrals[0].region.includes('이천'), false);

        liveOrgRegion = '사상구';
        await repo.persistSurveyIntake({
            envelope: { submissionId: 'sub_fake_org_region', schemaVersion: '1.0', keyVersion: 'v1' },
            payload: makePayload('sub_fake_org_region', ''),
            isSbqrQuarantined: false,
            actorId: 'test_actor',
        });

        assert.equal(blankStore.PendingReferrals.length, 2);
        assert.equal(blankStore.PendingReferrals[1].region, '사상구');

        await repo.persistSurveyIntake({
            envelope: { submissionId: 'sub_fake_contact_region', schemaVersion: '1.0', keyVersion: 'v1' },
            payload: makePayload('sub_fake_contact_region', '감전동'),
            isSbqrQuarantined: false,
            actorId: 'test_actor',
        });

        assert.equal(blankStore.PendingReferrals.length, 3);
        assert.equal(blankStore.PendingReferrals[2].region, '감전동');
    });

    it('omits Icheon institution defaults in survey report PDF when unconfigured and uses configured orgName when set', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-pdf-neutral-'));
        try {
            const fakePayload = {
                submissionId: 'sub_pdf_fake_001',
                submittedAt: '2026-11-20T10:00:00+09:00',
                assessmentId: 'phq-9',
                contact: {
                    clientName: '박가짜검진',
                    phone: '010-0000-1111',
                    gender: '남성',
                    birthDate: '1988-02-02',
                },
                consentEvidence: {
                    personalInfoConsent: true,
                    sensitiveInfoConsent: true,
                    consentedAt: '2026-11-20T09:59:00+09:00',
                },
                assessment: {
                    totalScore: 8,
                    severity: '경도',
                },
            };

            const emptyGenerator = new SurveyReportGenerator({
                getInstitutionName: () => '',
            });
            assert.equal(emptyGenerator.institutionName, '');
            assert.equal(emptyGenerator.centerEnglish, '');

            const emptyPdf = emptyGenerator.generateScreeningReportPdf({
                refNo: 'JJ-26-001',
                referralId: 'ref_fake_empty',
                payload: fakePayload,
                consentEvidence: fakePayload.consentEvidence,
                actorId: 'staff_fake',
            });
            const emptyPdfPath = path.join(tmpDir, 'empty-org.pdf');
            fs.writeFileSync(emptyPdfPath, emptyPdf.buffer);

            const parsedEmpty = await parseDocument(emptyPdfPath);
            assert.equal(parsedEmpty.error, undefined);
            assert.equal(parsedEmpty.pageCount, 4);
            assert.equal(parsedEmpty.markdown.includes('이천'), false);
            assert.equal(parsedEmpty.markdown.includes('Icheon'), false);
            assert.equal(parsedEmpty.markdown.includes('온라인 마음건강 선별검진 및 상담접수 결과지'), true);
            assert.equal(parsedEmpty.markdown.includes('발급기관: 미설정'), true);

            const store = {
                Settings: {
                    orgName: '사상구정신건강복지센터',
                    region: '사상구',
                },
            };
            const referralService = new SurveyReferralService({
                getData: (key, fallback = []) => store[key] ?? fallback,
                persistData: async (key, val) => {
                    store[key] = val;
                    return true;
                },
                attachmentsDir: path.join(tmpDir, 'attachments'),
                teamCodeOf: () => 'JJ',
                defaultTeam: () => '증진팀',
            });

            const reportOnly = await referralService.generateScreeningReportOnly({
                payload: fakePayload,
                internalSurveyId: 'surv_fake_sasang',
                submissionId: 'sub_pdf_fake_002',
                actorId: 'staff_fake',
            });

            const parsedSasang = await parseDocument(reportOnly.filePath);
            assert.equal(parsedSasang.error, undefined);
            assert.equal(parsedSasang.pageCount, 4);
            assert.equal(parsedSasang.markdown.includes('사상구정신건강복지센터'), true);
            assert.equal(parsedSasang.markdown.includes('발급기관: 사상구정신건강복지센터'), true);
            assert.equal(parsedSasang.markdown.includes('이천'), false);
            assert.equal(parsedSasang.markdown.includes('Icheon'), false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
