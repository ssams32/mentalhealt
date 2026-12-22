import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { hashPassword } from '../server/auth/passwordHash.js';
import { HomepageClient } from '../server/external-api/homepageClient.js';
import { validateItem } from '../server/external-api/payloadValidator.js';
import { createExternalApiEngine } from '../server/external-api/index.js';
import { SurveyReportGenerator } from '../server/survey/surveyReportGenerator.js';
import { extractScaleScore, SurveyExportService } from '../server/survey/surveyExportService.js';
import { extractReferral } from '../server/mail-intake/referralExtractor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

function compileTsGraph(entryRelPath, depRelPaths = []) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-f-ts-'));
    const fileSaverStubPath = path.join(tmpDir, 'fileSaverStub.mjs');
    fs.writeFileSync(fileSaverStubPath, 'export const saveAs = () => {};\n');

    const compileOne = (relPath) => {
        const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                moduleResolution: ts.ModuleResolutionKind.NodeNext,
            },
        });
        const outPath = path.join(tmpDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const rewritten = outputText
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, p) => `from '${p.endsWith('.mjs') ? p : `${p}.mjs`}'`)
            .replace(/from\s+['"]xlsx['"]/g, `from '${pathToFileURL(path.join(rootDir, 'node_modules/xlsx/xlsx.mjs')).href}'`)
            .replace(/from\s+['"]file-saver['"]/g, `from '${pathToFileURL(fileSaverStubPath).href}'`);
        fs.writeFileSync(outPath, rewritten);
        return outPath;
    };

    for (const dep of depRelPaths) compileOne(dep);
    const entryOut = compileOne(entryRelPath);
    return {
        entryHref: pathToFileURL(entryOut).href,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

describe('Bundle F: H-02 external API kind routing and integer age validation', () => {
    it('routes acknowledgeItem and reportItemFailed by explicit kind without REF_ prefix assumption', async () => {
        const receivedRequests = [];
        const srv = http.createServer((req, res) => {
            let body = '';
            req.on('data', (c) => { body += c.toString(); });
            req.on('end', () => {
                receivedRequests.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
            });
        });
        await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const baseUrl = `http://127.0.0.1:${srv.address().port}`;

        try {
            const client = new HomepageClient({
                baseUrl,
                apiKey: 'fake-key-h02',
                orgId: 'fake-org',
                mode: 'mock',
            });

            await client.acknowledgeItem('UUID-9988-7766', { requestId: 'req-1', kind: 'referral' });
            await client.acknowledgeItem('900123', { requestId: 'req-2', kind: 'assessment' });
            await client.reportItemFailed('REF-HYPHEN-001', { category: 'VALIDATION', reason: 'bad', kind: 'referral' });
            await client.reportItemFailed('ASSESS-001', { category: 'VALIDATION', reason: 'bad', kind: 'assessment' });

            assert.equal(receivedRequests[0].url, '/api/v1/referrals/UUID-9988-7766/ack');
            assert.equal(receivedRequests[1].url, '/api/v1/assessments/900123/ack');
            assert.equal(receivedRequests[2].url, '/api/v1/referrals/REF-HYPHEN-001/failed');
            assert.equal(receivedRequests[3].url, '/api/v1/assessments/ASSESS-001/failed');
        } finally {
            await new Promise((resolve) => srv.close(resolve));
        }
    });

    it('accepts finite integer ages (numeric and string) and quarantines non-integer or out-of-range ages', () => {
        const validNum = validateItem({
            externalId: 'EXT-AGE-1',
            receivedAt: '2026-06-01T00:00:00Z',
            name: '홍가짜',
            phone: '010-0000-0001',
            age: 42,
        }, 'referral');
        assert.equal(validNum.status, 'valid');
        assert.equal(validNum.normalized.age, '42');

        const validStr = validateItem({
            externalId: 'EXT-AGE-2',
            receivedAt: '2026-06-01T00:00:00Z',
            name: '홍가짜',
            phone: '010-0000-0002',
            age: ' 29 ',
        }, 'referral');
        assert.equal(validStr.status, 'valid');
        assert.equal(validStr.normalized.age, '29');

        for (const badAge of [30.5, -3, 200, '서른살', true]) {
            const bad = validateItem({
                externalId: 'EXT-AGE-BAD',
                receivedAt: '2026-06-01T00:00:00Z',
                name: '홍가짜',
                phone: '010-0000-0003',
                age: badAge,
            }, 'referral');
            assert.equal(bad.status, 'quarantined');
        }
    });
});

describe('Bundle F: H-03 4-page screening PDF pagination and CAPE-15 freqMean export', () => {
    it('generates a 4-page PDF buffer placing CAPE-15 & CES-D on page 3 and prioritizes freqMean in export', async () => {
        const gen = new SurveyReportGenerator();
        const pdfResult = gen.generateScreeningReportPdf({
            refNo: 'JJ-26-777',
            actorId: 'staff_fake',
            consentEvidence: { sensitiveInfoConsent: true },
            payload: {
                submissionId: 'sub-h03-fake',
                submittedAt: '2026-06-15T09:30:00Z',
                contact: { clientName: '김선별가짜', phone: '010-0000-1234', gender: '여성', birthDate: '1992-03-10' },
                scales: [
                    { id: 'phq-9', totalScore: 12, severity: '중등도', responses: [{ questionNumber: 1, score: 2 }] },
                    { id: 'gad-7', totalScore: 9, severity: '경도', responses: [{ questionNumber: 1, score: 1 }] },
                    { id: 'isi-k', totalScore: 15, severity: '중등도 불면', responses: [{ questionNumber: 1, score: 2 }] },
                    { id: 'cape-15', freqMean: 1.45, distressMean: 2.8, riskFlag: false, responses: [{ questionNumber: 1, freqScore: 2, distressScore: 3 }] },
                    { id: 'ces-d', totalScore: 18, riskFlag: true, responses: [{ questionNumber: 1, score: 2 }] },
                    { id: 'bepsi-k', meanScore: 2.0, responseSum: 10, responses: [{ questionNumber: 1, score: 2 }] },
                    { id: 'sbq-r', totalScore: 5, responses: [{ questionNumber: 1, score: 1 }] },
                ],
            },
        });

        assert.ok(Buffer.isBuffer(pdfResult.buffer));
        const latin1 = pdfResult.buffer.toString('latin1');
        assert.match(latin1, /\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+4\b/);

        const assessmentObj = {
            scales: [
                { id: 'cape-15', freqMean: 1.33, distressMean: 2.75 },
            ],
            scores: {
                'cape-15': { freqMean: 1.33, distressMean: 2.75 },
            },
        };
        assert.equal(extractScaleScore(assessmentObj, 'cape-15'), 1.33);

        const exportSvc = new SurveyExportService({
            surveyRepository: {
                getSurveySubmissions: () => [],
                getCampaigns: () => [],
            },
        });
        const exported = exportSvc.generateExcelBuffer(
            [
                {
                    submissionId: 'sub-exp-1',
                    assessmentId: 'icheon-screening-23',
                    status: 'imported',
                    submittedAt: '2026-06-15T09:30:00Z',
                    contact: { clientName: '김가짜', phone: '010-0000-0000' },
                    assessment: assessmentObj,
                },
                {
                    submissionId: 'sub-exp-2',
                    assessmentId: 'cape-15',
                    status: 'imported',
                    submittedAt: '2026-06-15T10:00:00Z',
                    contact: { clientName: '박가짜', phone: '010-0000-1111' },
                    assessment: {
                        scores: {
                            cape15: { freqMean: 1.33, distressMean: 2.75 },
                        },
                    },
                },
            ],
            { isIdentifiable: false }
        );
        const wb = XLSX.read(exported.buffer, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
        assert.equal(rows.length, 2);
        for (const row of rows) {
            const capeCell = Object.entries(row).find(([k]) => k.toUpperCase().includes('CAPE'));
            assert.ok(capeCell);
            assert.equal(Number(capeCell[1]), 1.33);
        }
    });
});

describe('Bundle F: H-11 DOM XSS-safe error handler and session storage cleanup', () => {
    it('renders error overlay via textContent without interpreting HTML tags and clears budget/MSE storage keys on logout', async () => {
        const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
        assert.ok(!indexHtml.includes('div.innerHTML = `<h1'));
        assert.ok(indexHtml.includes('h1.textContent ='));
        assert.ok(indexHtml.includes('pre.textContent ='));

        const scriptMatch = indexHtml.match(/<script>[\s\S]*?\(function\s*\(\)\s*\{([\s\S]*?)\}\)\(\);\s*<\/script>/);
        assert.ok(scriptMatch, 'global error handler inline script must exist');

        const createdNodes = [];
        const makeNode = (tag) => {
            const node = {
                tagName: tag.toUpperCase(),
                style: {},
                textContent: '',
                children: [],
                appendChild(child) {
                    this.children.push(child);
                    return child;
                },
            };
            Object.defineProperty(node, 'innerHTML', {
                set() {
                    throw new Error('innerHTML assignment is forbidden in global error overlay');
                },
                get() {
                    return '';
                },
            });
            createdNodes.push(node);
            return node;
        };

        const sandboxWindow = {
            onerror: null,
            onunhandledrejection: null,
            addEventListener: () => {},
        };
        const sandboxDoc = {
            body: makeNode('body'),
            createElement: makeNode,
        };
        vm.runInNewContext(`(function(){${scriptMatch[1]}})()`, {
            window: sandboxWindow,
            document: sandboxDoc,
        });

        const xssPayload = '<img src=x onerror=alert("xss")>';
        sandboxWindow.onerror(xssPayload, 'http://localhost/evil.js', 10, 5, new Error(xssPayload));
        assert.equal(sandboxDoc.body.children.length, 1);
        const overlay = sandboxDoc.body.children[0];
        assert.equal(overlay.children[0].tagName, 'H1');
        assert.ok(overlay.children[1].children[0].textContent.includes(xssPayload));

        const makeMockStorage = (seed) => {
            const map = new Map(Object.entries(seed));
            return {
                get length() { return map.size; },
                key(i) { return Array.from(map.keys())[i] ?? null; },
                getItem(k) { return map.has(k) ? map.get(k) : null; },
                setItem(k, v) { map.set(k, String(v)); },
                removeItem(k) { map.delete(k); },
                clear() { map.clear(); },
                keys() { return Array.from(map.keys()); },
            };
        };

        const origWindow = globalThis.window;
        const origLocal = globalThis.localStorage;
        const origSession = globalThis.sessionStorage;

        const mockLocal = makeMockStorage({
            referrals: '[]',
            budget_transactions: '[{"id":1}]',
            budget_plans: '{}',
            budget_hierarchy_backup: '[]',
            budget_presets: '[]',
            budget_custom_extra: '1',
            'mse.workspace.v1': '{"draft":"secret"}',
            'mse.fontsize': '16',
            unrelated_theme_pref: 'light',
        });
        const mockSession = makeMockStorage({
            currentUser: '{"id":"u1"}',
            seenPendingReferralIds: '["1"]',
            mse_temp_note: 'secret',
        });

        globalThis.localStorage = mockLocal;
        globalThis.sessionStorage = mockSession;
        globalThis.window = { localStorage: mockLocal, sessionStorage: mockSession };

        const compiledCleanup = compileTsGraph('utils/sessionCleanup.ts', ['utils/safeLocalStorage.ts']);
        try {
            const { clearBrowserStoredClientData } = await import(compiledCleanup.entryHref);
            clearBrowserStoredClientData();

            assert.deepEqual(mockLocal.keys(), ['unrelated_theme_pref']);
            assert.deepEqual(mockSession.keys(), []);
        } finally {
            compiledCleanup.cleanup();
            globalThis.window = origWindow;
            globalThis.localStorage = origLocal;
            globalThis.sessionStorage = origSession;
        }

        const appSrc = fs.readFileSync(path.join(rootDir, 'App.tsx'), 'utf8');
        assert.match(appSrc, /setSurveyPendingCount\(0\)/);
        assert.match(appSrc, /setVoicePendingCount\(0\)/);
    });
});

describe('Bundle F: H-06, H-17, H-18, H-20 client & analysis regression checks', () => {
    it('verifies H-06 DocumentAttachmentModal deleteFile(folder,fileId), download fallback, and note callback merge', () => {
        const modalSrc = fs.readFileSync(
            path.join(rootDir, 'components/common/document-modal/DocumentAttachmentModal.tsx'),
            'utf8'
        );
        assert.ok(!modalSrc.includes("runGAS('deleteFile'"));
        assert.ok(!modalSrc.includes("runGAS('saveNotes'"));
        assert.match(modalSrc, /apiClient\.deleteFile\(folder,\s*targetFileId\)/);
        assert.match(modalSrc, /const downloadSource = file\.content \|\| file\.url/);
        assert.match(modalSrc, /if \(onUpdateNotes\) \{\s*await onUpdateNotes\(mergedNotes\);/);
    });

    it('verifies H-17 ReportsPage POLICE_REGEX excludes generic civil servants, matches INFO_TARGET_OPTIONS, and unifies South branch filter', () => {
        const reportsSrc = fs.readFileSync(path.join(rootDir, 'components/reports/ReportsPage.tsx'), 'utf8');
        const regexLine = reportsSrc.match(/const POLICE_REGEX\s*=\s*(\/[^/]+\/);/);
        assert.ok(regexLine, 'POLICE_REGEX definition must exist');
        const policeRegex = new RegExp(regexLine[1].slice(1, -1));

        assert.equal(policeRegex.test('중앙지구대'), true);
        assert.equal(policeRegex.test('OO경찰서 여청수사팀'), true);
        assert.equal(policeRegex.test('시청 복지정책과 공무원'), false);
        assert.equal(policeRegex.test('행정복지센터 주무관 공무원'), false);

        assert.match(reportsSrc, /r\.infoTarget === '자살시도자 가족'/);
        assert.match(reportsSrc, /r\.infoTarget === '자살유족'/);
        assert.match(reportsSrc, /if \(activeTab === 'nambu'\) return periodSaReferrals\.filter\(r => isSouthSuicideAttempter\(r, userTeamMap, branchTeam\)\)/);
    });

    it('verifies H-18 excelAnalysisService separates homonyms by regNo, excludes absent rows, and CaseAnalysisSystem preserves message/other & filters ispPlans/briefingMembers', async () => {
        if (typeof globalThis.FileReader === 'undefined') {
            globalThis.FileReader = class FileReader {
                readAsArrayBuffer(blob) {
                    blob.arrayBuffer().then((buf) => {
                        this.result = buf;
                        if (typeof this.onload === 'function') this.onload({ target: { result: buf } });
                    });
                }
            };
        }

        const compiledExcel = compileTsGraph('services/excelAnalysisService.ts', [
            'types.ts',
            'utils/date.ts',
            'utils/excelSanitize.ts',
            'utils/briefingUtils.ts',
            'utils/sessionColumns.ts',
            'utils/crossFileDuplicates.ts',
            'utils/caseMeetingReport.ts',
        ]);

        try {
            const { analyzeAllFiles } = await import(compiledExcel.entryHref);
            const makeXlsx = (name, sheets) => {
                const wb = XLSX.utils.book_new();
                for (const [sn, aoa] of Object.entries(sheets)) {
                    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sn);
                }
                const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
                return new File([buf], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            };

            const oldHeader = ['No', '기관', '상담자', '일자', '', '등록번호', '성명', '성별', '나이', '응급개입', '상담유형', '상담일자2'];
            const individualFile = makeXlsx('1.개별상담.xlsx', {
                개별상담내역: [
                    oldHeader,
                    [1, '테스트센터', '김증진', '2026-06-05', '', '2026-0001', '홍동명가짜', '남', 30, 'N', '내소', '2026-06-05'],
                    [2, '테스트센터', '김증진', '2026-06-06', '', '2026-0002', '홍동명가짜', '남', 45, 'N', '방문', '2026-06-06'],
                    [3, '테스트센터', '김증진', '2026-06-07', '', '2026-0001', '홍동명가짜', '남', 30, 'N', '내소(부재)', '2026-06-07'],
                ],
            });
            const newHeader = [
                'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
                '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상',
                '상담형태', '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역',
                '욕구항목', '상담주제', '상담내용', '상담자',
            ];
            const makeResourceRow = (memberName, dateStr, typeVal, absentVal) => {
                const r = new Array(24).fill('');
                r[0] = 1;
                r[3] = memberName;
                r[8] = dateStr;
                r[14] = typeVal;
                r[15] = absentVal;
                r[23] = '김증진';
                return r;
            };
            const resourceFile = makeXlsx('2.자원조정.xlsx', {
                자원조정내역: [
                    newHeader,
                    makeResourceRow('박신양식가짜', '2026-06-08', '방문', 'N'),
                    makeResourceRow('박신양식가짜', '2026-06-09', '방문', 'Y'),
                ],
            });
            const generalFile = makeXlsx('3.일반상담.xlsx', { 접수상담대장: [['No', '기관', '구분', '상담일자']] });
            const ispHeader = [
                'No', '기관명', '회원등록번호', '이름', '성별', '나이',
                '수립일자', '등록자', '관리구분', '자살위험여부', '자살생각점수',
                '자살생각사유', '자살계획여부', '자살계획방법', '자살관련내용', 'ISP결과', '장단기목표수립',
            ];
            const ispFile = makeXlsx('5.ISP수립.xlsx', { ISP: [ispHeader] });

            const result = await analyzeAllFiles([
                individualFile,
                resourceFile,
                generalFile,
                ispFile,
            ]);

            const homonyms = result.memberPerformance.filter((m) => m.memberName === '홍동명가짜');
            assert.equal(homonyms.length, 2);
            const m1 = homonyms.find((m) => m.registrationNo === '20260001' || m.registrationNo === '2026-0001');
            const m2 = homonyms.find((m) => m.registrationNo === '20260002' || m.registrationNo === '2026-0002');
            assert.ok(m1 && m2);
            assert.equal(m1.detailedSessions.length, 1);
            assert.equal(m1.detailedSessions[0].year, 2026);
            assert.equal(m2.detailedSessions.length, 1);
            const newFmtMember = result.memberPerformance.find((m) => m.memberName === '박신양식가짜');
            assert.ok(newFmtMember);
            assert.equal(newFmtMember.detailedSessions.length, 1);
        } finally {
            compiledExcel.cleanup();
        }

        const caseSysSrc = fs.readFileSync(path.join(rootDir, 'components/caseAnalysis/CaseAnalysisSystem.tsx'), 'utf8');
        assert.match(caseSysSrc, /const newTypes = \{ inOffice: 0, visit: 0, online: 0, emergency: 0, phone: 0, message: 0, other: 0 \}/);
        assert.match(caseSysSrc, /ispPlans:\s*filteredIspPlans/);
        assert.match(caseSysSrc, /briefingMembers:\s*filteredBriefingMembers/);
    });

    it('verifies H-20 survey assign select placeholder option and persistent hidden helper iframes', () => {
        const surveySrc = fs.readFileSync(path.join(rootDir, 'components/survey/SurveyManagementPage.tsx'), 'utf8');
        const assignModalIdx = surveySrc.indexOf('value={selectedStaffId}');
        assert.ok(assignModalIdx > 0);
        const snippet = surveySrc.slice(assignModalIdx, assignModalIdx + 600);
        assert.match(snippet, /<option value="">담당 직원을 선택하세요<\/option>/);

        const appSrc = fs.readFileSync(path.join(rootDir, 'App.tsx'), 'utf8');
        assert.match(appSrc, /visitedTools\.genogram[\s\S]{0,300}?hidden=\{activePage !== 'genogram'\}/);
        assert.match(appSrc, /visitedTools\.mseAssistant[\s\S]{0,300}?hidden=\{activePage !== 'mseAssistant'\}/);
    });
});

describe('Bundle F: H-21 mail extractor label priority and external API config/sync/retry fixes', () => {
    it('prioritizes explicit client labels over top agency header labels in referralExtractor', () => {
        const docText = [
            '의뢰기관명: 가짜시청 복지과',
            '담당자 성명: 박공무가짜',
            '연락처: 031-555-1234',
            '--- 대상자 인적사항 ---',
            '대상자성명: 김내담가짜',
            '대상자연락처: 010-7777-8888',
            '성별: 여성',
            '연령: 34세',
            '주소: 경기도 가짜시 가짜로 10',
            '의뢰사유: 우울감 호소 및 상담 연계 요청',
        ].join('\n');

        const extracted = extractReferral({
            documents: [{ source: 'body', text: docText }],
            receivedAt: '2026-06-10T01:00:00Z',
        });

        assert.equal(extracted.fields.name, '김내담가짜');
        assert.equal(extracted.fields.phone, '010-7777-8888');
    });

    it('unifies EngineSettings via getData/persistData, marks 0-item sync as success, and increments retry attemptCount until exhausted', async () => {
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-f-ext-'));
        const store = {};
        const getData = (k, fb) => (k in store ? store[k] : fb);
        const persistData = async (k, v) => { store[k] = v; return true; };

        let ackFailMode = false;
        let referralsPayload = [];
        const mockUpstream = http.createServer((req, res) => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url.startsWith('/api/v1/referrals') && req.method === 'GET') {
                res.end(JSON.stringify({ items: referralsPayload }));
                return;
            }
            if (req.url.startsWith('/api/v1/assessments') && req.method === 'GET') {
                res.end(JSON.stringify({ items: [] }));
                return;
            }
            if (req.url.endsWith('/ack')) {
                if (ackFailMode) {
                    res.statusCode = 502;
                    res.end(JSON.stringify({ error: 'bad gateway' }));
                } else {
                    res.end(JSON.stringify({ acknowledged: true }));
                }
                return;
            }
            res.end(JSON.stringify({ ok: true }));
        });
        await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
        const upstreamUrl = `http://127.0.0.1:${mockUpstream.address().port}`;

        try {
            store.EngineSettings = {
                mode: 'mock',
                enabled: true,
                baseUrl: upstreamUrl,
                orgId: 'fake-org-1',
                pollEnabled: false,
            };

            const engine = await createExternalApiEngine({
                dataDir: tmpDataDir,
                getData,
                persistData,
                requireAuth: (req, _res, next) => { req.auth = { id: 'admin', role: 'admin' }; next(); },
                requireAdmin: (_req, _res, next) => next(),
                auditLogger: async () => {},
            });

            const zeroSummary = await engine.engineService.runSyncCycle({ actorId: 'admin', trigger: 'manual' });
            assert.equal(zeroSummary.received, 0);
            assert.equal(engine.engineService.syncHistory.state.getState().lastSyncStatus, 'success');

            ackFailMode = true;
            referralsPayload = [
                {
                    externalId: 'UUID-RETRY-001',
                    receivedAt: '2026-06-10T02:00:00Z',
                    name: '최재시도가짜',
                    phone: '010-1234-0000',
                },
            ];

            await engine.engineService.runSyncCycle({ actorId: 'admin', trigger: 'manual' });
            assert.equal(engine.engineService.syncHistory.retryQueue.getItem('UUID-RETRY-001', 'referral').attemptCount, 1);

            await engine.engineService.processReferralBatch(referralsPayload, { actorId: 'admin' });
            assert.equal(engine.engineService.syncHistory.retryQueue.getItem('UUID-RETRY-001', 'referral').attemptCount, 2);

            await engine.engineService.processReferralBatch(referralsPayload, { actorId: 'admin' });
            const thirdEntry = engine.engineService.syncHistory.retryQueue.getItem('UUID-RETRY-001', 'referral');
            assert.equal(thirdEntry.attemptCount, 3);
            assert.equal(thirdEntry.status, 'exhausted');
        } finally {
            await new Promise((resolve) => mockUpstream.close(resolve));
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});

describe('Bundle F: Live server E2E for H-05 (attachments & assignedStaffId) and H-22 (voice calls & unified grants)', () => {
    it('verifies assignedStaffId auto-resolution, Korean attachment upload/view/delete across SA/officialDoc/temp folders, and unified voice call operations + streaming grants', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-f-live-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        const audioDir = path.join(tmpRoot, 'private-audio');
        const incomingVoiceDir = path.join(tmpRoot, 'incoming-voice');
        const voiceAccessDir = path.join(dataDir, 'voice-access');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });
        fs.mkdirSync(audioDir, { recursive: true });
        fs.mkdirSync(incomingVoiceDir, { recursive: true });
        fs.mkdirSync(voiceAccessDir, { recursive: true });

        const makeTinyWav = () => {
            const pcm = Buffer.alloc(160, 0);
            const header = Buffer.alloc(44);
            header.write('RIFF', 0);
            header.writeUInt32LE(36 + pcm.length, 4);
            header.write('WAVE', 8);
            header.write('fmt ', 12);
            header.writeUInt32LE(16, 16);
            header.writeUInt16LE(1, 20);
            header.writeUInt16LE(1, 22);
            header.writeUInt32LE(8000, 24);
            header.writeUInt32LE(16000, 28);
            header.writeUInt16LE(2, 32);
            header.writeUInt16LE(16, 34);
            header.write('data', 36);
            header.writeUInt32LE(pcm.length, 40);
            return Buffer.concat([header, pcm]);
        };
        fs.writeFileSync(path.join(incomingVoiceDir, 'fake_call_01.wav'), makeTinyWav());

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                {
                    id: 'admin',
                    username: 'admin',
                    name: '관리자가짜',
                    password: hashPassword('adm1234'),
                    role: 'admin',
                    status: 'active',
                    team: '증진팀',
                    permissions: { VOICE_RECORDING_AI_ACCESS: true, ONLINE_SURVEY_ACCESS: true },
                },
                {
                    id: 'staff_jj',
                    username: 'staff_jj',
                    name: '김가짜',
                    password: hashPassword('pw1234'),
                    role: 'user',
                    status: 'active',
                    team: '증진팀',
                    permissions: {},
                },
                {
                    id: 'staff_other',
                    username: 'staff_other',
                    name: '박타담당',
                    password: hashPassword('pw1234'),
                    role: 'user',
                    status: 'active',
                    team: '회복팀',
                    permissions: {},
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify([
                {
                    uid: '2026-901',
                    name: '오자살시도가짜',
                    team: '증진팀',
                    assignee: '김가짜',
                    processingStatus: '처리중',
                    registrationStatus: '미등록',
                    notes: [],
                    attachments: [],
                    version: 1,
                },
            ])
        );

        const port = 39700 + Math.floor(Math.random() * 1500);
        const child = spawn(process.execPath, ['server.js'], {
            cwd: process.cwd(),
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: audioDir,
                JOYCALL_INCOMING_DIR: incomingVoiceDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'true',
                VOICE_SYSTEM_ACCESS_MODE: 'allowlist',
                VOICE_SYSTEM_ACCESS_DATA_DIR: voiceAccessDir,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stderr = '';
        child.stderr.on('data', (c) => { stderr += c.toString(); });
        const baseUrl = `http://127.0.0.1:${port}`;

        try {
            let ready = false;
            for (let i = 0; i < 100; i++) {
                try {
                    const h = await fetch(`${baseUrl}/api/health`);
                    if (h.ok) { ready = true; break; }
                } catch {}
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.equal(ready, true, `server failed to boot: ${stderr}`);

            const loginAs = async (username, password) => {
                const r = await fetch(`${baseUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                    body: JSON.stringify({ username, password }),
                });
                assert.equal(r.status, 200);
                return (r.headers.get('set-cookie') || '').split(';')[0];
            };

            const adminCookie = await loginAs('admin', 'adm1234');
            const staffCookie = await loginAs('staff_jj', 'pw1234');
            const otherCookie = await loginAs('staff_other', 'pw1234');

            const reqJson = async (cookie, method, route, body) => {
                const r = await fetch(`${baseUrl}${route}`, {
                    method,
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                    },
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });
                return { status: r.status, json: await r.json().catch(() => null) };
            };

            const tempUpload = await reqJson(staffCookie, 'POST', '/api/upload', {
                base64: Buffer.from('%PDF-1.4 fake korean doc').toString('base64'),
                filename: '의뢰공문 한글파일 (가짜).pdf',
                mimeType: 'application/pdf',
                folderType: 'C-1796000001',
            });
            assert.equal(tempUpload.status, 200);
            assert.equal(tempUpload.json.success, true);

            const tempViewRes = await fetch(`${baseUrl}${tempUpload.json.fileUrl}`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(tempViewRes.status, 200);

            const createRefRes = await reqJson(staffCookie, 'POST', '/api/referrals', {
                name: '강수동등록가짜',
                team: '증진팀',
                assignee: '김가짜',
                clientId: 'C-1796000001',
                officialDoc: {
                    id: tempUpload.json.fileId,
                    name: tempUpload.json.filename,
                    type: 'application/pdf',
                    size: tempUpload.json.size,
                    url: tempUpload.json.fileUrl,
                },
            });
            assert.equal(createRefRes.status, 201);
            assert.equal(createRefRes.json.data.assignedStaffId, 'staff_jj');

            const otherDelOfficial = await reqJson(
                otherCookie,
                'DELETE',
                `/api/deleteFile/${encodeURIComponent(tempUpload.json.folder)}/${encodeURIComponent(tempUpload.json.fileId)}`
            );
            assert.equal(otherDelOfficial.status, 403);

            const urlParts = tempUpload.json.fileUrl.split('/');
            const decodedFolder = decodeURIComponent(urlParts[2]);
            const decodedFileId = decodeURIComponent(urlParts[3]);
            const diskOfficialPath = path.join(attDir, decodedFolder, decodedFileId);
            assert.equal(fs.existsSync(diskOfficialPath), true);

            const ownerDelOfficial = await reqJson(
                staffCookie,
                'DELETE',
                `/api/deleteFile/${encodeURIComponent(decodedFolder)}/${encodeURIComponent(decodedFileId)}`
            );
            assert.equal(ownerDelOfficial.status, 200);
            assert.equal(fs.existsSync(diskOfficialPath), false);

            const updateAssigneeRes = await reqJson(staffCookie, 'PUT', `/api/referrals/${createRefRes.json.data.referralId}`, {
                referralId: createRefRes.json.data.referralId,
                refNo: createRefRes.json.data.refNo,
                name: '강수동등록가짜',
                team: '증진팀',
                assignee: '박타담당',
                version: createRefRes.json.data.version,
            });
            assert.equal(updateAssigneeRes.status, 200);
            assert.equal(updateAssigneeRes.json.data.assignedStaffId, 'staff_other');

            const saUpload = await reqJson(staffCookie, 'POST', '/api/upload', {
                base64: Buffer.from('%PDF-1.4 fake sa attachment').toString('base64'),
                filename: '자살시도자 첨부한글.pdf',
                mimeType: 'application/pdf',
                referralId: '2026-901',
                folderType: 'suicideAttempter',
            });
            assert.equal(saUpload.status, 200);
            await reqJson(staffCookie, 'PATCH', '/api/suicideattempters/2026-901', {
                attachments: [{ id: saUpload.json.fileId, name: saUpload.json.filename, type: 'application/pdf', size: saUpload.json.size, url: saUpload.json.fileUrl }],
                version: 1,
            });

            assert.equal((await fetch(`${baseUrl}${saUpload.json.fileUrl}`, { headers: { Cookie: staffCookie } })).status, 200);
            assert.equal(
                (await reqJson(otherCookie, 'DELETE', `/api/deleteFile/${encodeURIComponent(saUpload.json.folder)}/${encodeURIComponent(saUpload.json.fileId)}`)).status,
                403
            );
            assert.equal(
                (await reqJson(staffCookie, 'DELETE', `/api/deleteFile/${encodeURIComponent(saUpload.json.folder)}/${encodeURIComponent(saUpload.json.fileId)}`)).status,
                200
            );
            assert.equal(fs.existsSync(path.join(attDir, saUpload.json.folder, saUpload.json.fileId)), false);

            const grantAdminToggle = await reqJson(adminCookie, 'PATCH', '/api/users/admin/voice-access', { granted: true });
            assert.equal(grantAdminToggle.status, 200);

            const syncRes = await reqJson(adminCookie, 'POST', '/api/voice-calls/sync', {});
            assert.equal(syncRes.status, 200);
            assert.equal(syncRes.json.imported, 1);

            const listCalls = await reqJson(adminCookie, 'GET', '/api/voice-calls');
            assert.equal(listCalls.status, 200);
            const callId = listCalls.json.calls[0].id;

            const assignCallRes = await reqJson(adminCookie, 'POST', `/api/voice-calls/${callId}/assign`, {
                assignedDepartmentId: '증진팀',
                assignedUserId: 'staff_jj',
                assignedUserName: '김가짜',
            });
            assert.equal(assignCallRes.status, 200);
            assert.equal(assignCallRes.json.call.assignedUserId, 'staff_jj');

            const streamBeforeGrant = await fetch(`${baseUrl}/api/voice-calls/${callId}/audio`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(streamBeforeGrant.status, 403);

            const toggleOn = await reqJson(adminCookie, 'PATCH', '/api/users/staff_jj/voice-access', { granted: true });
            assert.equal(toggleOn.status, 200);

            const grantsOnDisk = JSON.parse(fs.readFileSync(path.join(voiceAccessDir, 'VoiceSystemAccessGrants.json'), 'utf8'));
            assert.ok(grantsOnDisk.some((g) => g.userId === 'staff_jj' && g.status === 'active'));

            const streamAfterGrant = await fetch(`${baseUrl}/api/voice-calls/${callId}/audio`, {
                headers: { Cookie: staffCookie, Range: 'bytes=0-31' },
            });
            assert.equal(streamAfterGrant.status, 206);
            await streamAfterGrant.arrayBuffer();

            const classifyRes = await reqJson(staffCookie, 'POST', `/api/voice-calls/${callId}/classify`, {
                callRecordType: 'individual_counseling',
                notes: '가짜 통화 분류 메모',
                clientName: '강수동등록가짜',
            });
            assert.equal(classifyRes.status, 200);
            assert.equal(classifyRes.json.call.callRecordType, 'individual_counseling');

            const linkRes = await reqJson(staffCookie, 'POST', `/api/voice-calls/${callId}/link`, {
                referralId: createRefRes.json.data.referralId,
                refNo: createRefRes.json.data.refNo,
                clientName: '강수동등록가짜',
            });
            assert.equal(linkRes.status, 200);
            assert.equal(linkRes.json.call.subjectLinkStatus, 'linked');

            const toggleOff = await reqJson(adminCookie, 'PATCH', '/api/users/staff_jj/voice-access', { granted: false });
            assert.equal(toggleOff.status, 200);

            const streamAfterRevoke = await fetch(`${baseUrl}/api/voice-calls/${callId}/audio`, {
                headers: { Cookie: staffCookie },
            });
            assert.equal(streamAfterRevoke.status, 403);
        } finally {
            child.kill('SIGTERM');
            await new Promise((resolve) => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
