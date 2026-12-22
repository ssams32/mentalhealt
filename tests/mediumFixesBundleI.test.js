import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import express from 'express';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { hashPassword } from '../server/auth/passwordHash.js';
import { parseSessionCookie } from '../server/auth/authMiddleware.js';
import { safeDecodeURIComponent } from '../server/http/asyncRouter.js';
import { createActivityLog } from '../server/activity/activityLog.js';
import { createIntakeAssignment } from '../server/intake-assignment/index.js';
import { createCaseMeetingReports } from '../server/reports/caseMeetingReports.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';
import { HomepagePayloadValidator } from '../server/external-api/payloadValidator.js';
import { mapReferralToPending } from '../server/external-api/intakeAdapter.js';
import { SyncStateStore, SyncHistoryStore, RetryQueueStore } from '../server/external-api/syncHistory.js';
import { saveEncryptedApiKey, saveEngineSettings } from '../server/external-api/engineConfig.js';
import { findCriEscalations, buildCriNotifications } from '../server/referrals/criEscalation.js';
import { mutatePendingReferrals } from '../server/referrals/pendingReferralsMutex.js';
import { SurveyImportRepository } from '../server/survey/surveyImportRepository.js';
import { SurveyAssignmentRepository } from '../server/survey/surveyAssignmentRepository.js';
import {
    todayKst,
    toKstDateString,
    normalizeReferralPath,
    classifyReferralPath,
    isWebsiteReferralItem,
    normalizeSurveyGender,
    REFERRAL_PATH_OPTIONS,
} from '../shared/referralDomain.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close((err) => (err ? reject(err) : resolve(port)));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) {
        child.kill('SIGKILL');
    }
}

async function compileTsModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-i-ts-'));
    const reactStub = path.join(tmpDir, 'reactStub.mjs');
    fs.writeFileSync(
        reactStub,
        `const React = { memo: (fn) => fn, useMemo: (fn) => fn(), useState: (v) => [v, () => {}], useEffect: () => {}, useCallback: (fn) => fn, createElement: () => null };\nexport default React;\nexport const useMemo = (fn) => fn();\nexport const useState = (v) => [v, () => {}];\nexport const useEffect = () => {};\nexport const useCallback = (fn) => fn;\n`,
    );
    const emptyStub = path.join(tmpDir, 'emptyStub.mjs');
    fs.writeFileSync(
        emptyStub,
        `export default function Stub() { return null; }\nexport const PieChart = () => null;\nexport const Pie = () => null;\nexport const Cell = () => null;\nexport const Tooltip = () => null;\nexport const Legend = () => null;\nexport const BarChart = () => null;\nexport const Bar = () => null;\nexport const XAxis = () => null;\nexport const YAxis = () => null;\nexport const CartesianGrid = () => null;\nexport const ResponsiveContainer = () => null;\nexport const LabelList = () => null;\nexport const AlertCircleIcon = () => null;\nexport const CircleUserIcon = () => null;\nexport const FileIcon = () => null;\nexport const HistoryIcon = () => null;\nexport const HospitalIcon = () => null;\nexport const ListIcon = () => null;\nexport const Loader2Icon = () => null;\nexport const MapPinnedIcon = () => null;\nexport const PaperclipIcon = () => null;\nexport const PenIcon = () => null;\nexport const SquarePenIcon = () => null;\nexport const Trash2Icon = () => null;\nexport const XIcon = () => null;\nexport const saveAs = () => {};\nexport const getRegions = () => ['창전동'];\n`,
    );
    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true });
    for (const sharedFile of fs.readdirSync(path.join(rootDir, 'shared'))) {
        if (sharedFile.endsWith('.js')) {
            fs.copyFileSync(
                path.join(rootDir, 'shared', sharedFile),
                path.join(tmpDir, 'shared', sharedFile.replace(/\.js$/, '.mjs')),
            );
        }
    }

    const compileOne = (relPath) => {
        const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                moduleResolution: ts.ModuleResolutionKind.NodeNext,
                jsx: ts.JsxEmit.React,
            },
        });
        const outPath = path.join(tmpDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const rewritten = outputText
            .replace(/from\s+['"]\.\.\/\.\.\/services\/orgConfig['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"]\.\.\/common\/document-modal\/DocumentAttachmentModal['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, p) => `from '${p.endsWith('.mjs') ? p : `${p}.mjs`}'`)
            .replace(/from\s+['"]xlsx['"]/g, `from '${pathToFileURL(path.join(rootDir, 'node_modules/xlsx/xlsx.mjs')).href}'`)
            .replace(/from\s+['"]file-saver['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"]react['"]/g, `from '${pathToFileURL(reactStub).href}'`)
            .replace(/from\s+['"]recharts['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"]lucide-react['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"]html2canvas['"]/g, `from '${pathToFileURL(emptyStub).href}'`);
        fs.writeFileSync(outPath, rewritten);
        return outPath;
    };

    compileOne('types.ts');
    compileOne('constants.ts');
    compileOne('utils/date.ts');
    compileOne('utils/excelSanitize.ts');
    const workQueueOut = compileOne('utils/workQueue.ts');
    const clientIdentityOut = compileOne('utils/clientIdentity.ts');
    const surveyChartsOut = compileOne('components/survey/SurveyCharts.tsx');
    const saModalOut = compileOne('components/suicideAttempters/SuicideAttempterFormModal.tsx');
    const perfReportOut = compileOne('utils/performanceReport.ts');
    const homeStatsOut = compileOne('utils/homeKeyStats.ts');

    return {
        tmpDir,
        workQueueMod: await import(pathToFileURL(workQueueOut).href),
        clientIdentityMod: await import(pathToFileURL(clientIdentityOut).href),
        surveyChartsMod: await import(pathToFileURL(surveyChartsOut).href),
        saModalMod: await import(pathToFileURL(saModalOut).href),
        perfReportMod: await import(pathToFileURL(perfReportOut).href),
        homeStatsMod: await import(pathToFileURL(homeStatsOut).href),
    };
}

describe('Bundle I: M-09 async router error forwarding & safeDecodeURIComponent', () => {
    it('forwards async rejections in express.Router handlers (intake-assignment & caseMeetingReports) instead of hanging', async () => {
        const app = express();
        app.use(express.json());
        const adminUser = { id: 'admin', name: '관리자', role: 'admin', status: 'active', team: '증진팀' };
        const requireAuth = (req, _res, next) => { req.auth = adminUser; next(); };
        const requireAdmin = (req, _res, next) => { req.auth = adminUser; next(); };

        const intake = createIntakeAssignment({
            getData: (key, fallback = []) => {
                if (key === 'Users') return [adminUser];
                if (key === 'PendingReferrals') return [{ id: 'ext_101', name: '가짜대상', isWebsiteReferral: true }];
                return fallback;
            },
            persistData: async () => {
                throw new Error('DISK_WRITE_FAILED_SIMULATED');
            },
            requireAuth,
            requireAdmin,
            getTeams: () => ['증진팀', '회복팀'],
            notificationRepository: { createNotification: async () => {} },
        });

        const reports = createCaseMeetingReports({
            getData: () => ({}),
            persistData: async () => {
                throw new Error('REPORT_SAVE_FAILED_SIMULATED');
            },
            requireAuth,
        });

        app.use('/api/intake-assignment', intake.router);
        app.use('/api/case-meeting-reports', reports.router);
        app.use((err, _req, res, _next) => {
            res.status(500).json({ error: err.message });
        });

        const server = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3000);
            try {
                const r1 = await fetch(`${base}/api/intake-assignment/pending/ext_101/team`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ team: '증진팀' }),
                    signal: controller.signal,
                });
                assert.equal(r1.status, 500);
                const j1 = await r1.json();
                assert.match(j1.error, /DISK_WRITE_FAILED_SIMULATED/);

                const r2 = await fetch(`${base}/api/intake-assignment/settings`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ managersCanAssignTeam: true, teamAssignerIds: [] }),
                    signal: controller.signal,
                });
                assert.equal(r2.status, 500);

                const r3 = await fetch(`${base}/api/case-meeting-reports/2026-11`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ overview: { place: '회의실' } }),
                    signal: controller.signal,
                });
                assert.equal(r3.status, 500);
            } finally {
                clearTimeout(timer);
            }
        } finally {
            server.close();
        }
    });

    it('handles malformed % sequences in safeDecodeURIComponent, parseSessionCookie, and activityLog without throwing URIError', async () => {
        assert.equal(safeDecodeURIComponent('%E0%A4%A', null), null);
        assert.equal(safeDecodeURIComponent('%E0%A4%A'), '%E0%A4%A');
        assert.equal(safeDecodeURIComponent('100%25_%ED%85%8C%EC%8A%A4%ED%8A%B8'), '100%_테스트');
        assert.equal(parseSessionCookie('mind_session=%E0%A4%A'), null);

        const recorded = [];
        const log = createActivityLog({
            getData: (k, fb = []) => fb,
            persistData: async (_k, data) => { recorded.push(...data); },
        });
        const app = express();
        app.use((req, _res, next) => { req.auth = { id: 'admin', name: '관리자' }; next(); });
        app.use('/api', log.routeRecorder);
        app.use('/api/users', (_req, res) => res.json({ ok: true }));

        const server = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const res = await fetch(`${base}/api/users/%E0%A4%A`, { method: 'DELETE' });
            assert.equal(res.status, 200);
            await new Promise((r) => setTimeout(r, 50));
            assert.equal(recorded.length, 1);
            assert.equal(recorded[0].target, '%E0%A4%A');
        } finally {
            server.close();
        }
    });
});

describe('Bundle I: M-10, M-11, M-12, M-13, M-18 pure domain & UI logic contracts', () => {
    it('verifies KST midnight boundary, referralPath Korean/slug mapping, website classification parity, workQueue SA team, age/birthDate, gender & CRI rules', async () => {
        const mods = await compileTsModules();
        try {
            // M-10: KST 01:30 AM (UTC previous day 16:30) resolves to next day in KST
            const kstAfterMidnight = new Date('2026-12-06T16:30:00.000Z');
            assert.equal(todayKst(kstAfterMidnight), '2026-12-07');
            assert.equal(toKstDateString('2026-12-06T16:30:00.000Z'), '2026-12-07');
            assert.equal(toKstDateString('1990-05-15'), '1990-05-15');

            // M-18: referralPath canonical mapping (Korean + English slugs preserved, unknown -> null)
            const validator = new HomepagePayloadValidator();
            for (const [rawPath, expected] of [
                ['보건소', '보건소'],
                ['의료기관', '의료기관'],
                ['경찰서', '경찰서'],
                ['읍면동 행정복지센터', '읍면동 행정복지센터'],
                ['기관의뢰', '의뢰기관'],
                ['health-center', '보건소'],
                ['medical-institution', '의료기관'],
                ['icheon-city-hall', '이천시청'],
                ['referral-agency', '의뢰기관'],
                ['other', '기타'],
                ['unknown-invalid-slug', null],
            ]) {
                const validated = validator.validateReferralItem({
                    externalId: 'EXT-PATH-1',
                    receivedAt: '2026-10-01T00:00:00Z',
                    name: '가짜이름',
                    referralPath: rawPath,
                });
                assert.equal(validated.status, 'valid');
                assert.equal(validated.normalized.referralPath, expected);
            }
            for (const opt of REFERRAL_PATH_OPTIONS) {
                assert.equal(normalizeReferralPath(opt), opt);
            }
            assert.equal(classifyReferralPath('이천시 보건소'), '보건소');
            assert.equal(classifyReferralPath('가짜정신건강의학과의원'), '의료기관');
            const mappedPending = mapReferralToPending(
                { externalId: 'EXT-10', receivedAt: '2026-12-06T16:30:00Z', name: '김가짜', agency: '이천시보건소' },
                { externalId: 'EXT-10', receivedAt: '2026-12-06T16:30:00Z', name: '김가짜', agency: '이천시보건소' },
                { receivedAt: '2026-12-06T16:30:00Z' },
            );
            assert.equal(mappedPending.referralPath, '보건소');
            assert.equal(mappedPending.registrationDate, '2026-12-07');

            // M-18: Website referral item classification parity & report count stability on fake dataset
            const fakeItems = [
                { id: 'ext_1', source: 'website', isWebsiteReferral: true, name: '웹의뢰1', requestDate: '2026-11-05', team: '증진팀', closureStatus: '미종결', referralPath: '보건소', criLevel: 'c', actionResult: '처리중', diagnosisName: '우울증', region: '부발읍', age: 31, gender: '여성', assignee: '김담당', notes: [] },
                { id: 'api_1', source: 'homepage-api', isWebsiteReferral: true, name: 'API의뢰1', requestDate: '2026-11-12', team: '회복팀', closureStatus: '종결', referralPath: '의료기관', criLevel: 'b', actionResult: '치료연계', diagnosisName: '조현병', region: '창전동', age: 42, gender: '남성', assignee: '이담당', notes: [] },
                { id: 'srv_1', source: 'online_survey', sourceSubmissionId: 'sub_1', isWebsiteReferral: true, name: '설문의뢰', requestDate: '2026-11-15', team: '증진팀', closureStatus: '미종결', referralPath: '온라인설문', criLevel: 'c', actionResult: '', diagnosisName: '', region: '중리동', age: 25, gender: '여성', assignee: '김담당', notes: [] },
                { id: 'vc_1', source: 'voice_call', voiceCallId: 'v1', referralPath: '음성접수', isWebsiteReferral: true, name: '음성의뢰', requestDate: '2026-11-16' },
                { id: 'spam_1', source: 'website', isWebsiteReferral: true, name: '<script>alert(1)</script>', requestDate: '2026-11-17' },
            ];
            const webFiltered = fakeItems.filter((i) => isWebsiteReferralItem(i, { rejectSpam: true }));
            assert.deepEqual(webFiltered.map((i) => i.id), ['ext_1', 'api_1']);

            const ledgerRows = fakeItems.slice(0, 3).map((r, idx) => ({ ...r, refNo: `JJ-26-00${idx + 1}`, referralId: `ref_${idx + 1}` }));
            const perf = mods.perfReportMod.buildPerformanceReport({
                referrals: ledgerRows,
                suicideAttempters: [],
                from: '2026-11-01',
                to: '2026-11-30',
            });
            assert.equal(perf.summary.find((s) => s.label === '신규 접수').value, 3);
            assert.equal(perf.summary.find((s) => s.label === '홈페이지 접수').value, 3);
            const homeStats = mods.homeStatsMod.buildHomeKeyStats({
                referrals: ledgerRows,
                suicideAttempters: [],
                today: '2026-11-20',
                teams: ['증진팀', '회복팀'],
            });
            assert.equal(homeStats.referrals.thisMonth, 3);

            // M-11: buildWorkQueue injects assignee team on suicideAttempter items for manager team view
            const { buildWorkQueue, filterWorkQueue } = mods.workQueueMod;
            const queue = buildWorkQueue({
                referrals: [],
                suicideAttempters: [
                    { uid: '2026-001', name: '팀원담당시도자', assignee: '박팀원', processingStatus: '처리중', receiptDate: '2026-11-01', notes: [] },
                    { uid: '2026-002', name: '타팀담당시도자', assignee: '최타팀', processingStatus: '처리중', receiptDate: '2026-11-01', notes: [] },
                ],
                today: '2026-11-20',
                users: [
                    { id: 'mgr', name: '김팀장', role: 'manager', team: '자살예방센터', status: 'active' },
                    { id: 'st1', name: '박팀원', role: 'user', team: '자살예방센터', status: 'active' },
                    { id: 'st2', name: '최타팀', role: 'user', team: '회복팀', status: 'active' },
                ],
            });
            const teamVisible = filterWorkQueue(queue, { scope: 'team', userName: '김팀장', team: '자살예방센터' });
            assert.deepEqual(teamVisible.neglected.map((i) => i.key), ['2026-001']);

            // M-12: normalizeAge, nextSuicideAttempterUid, parseEightDigitBirthDate
            const { normalizeAge } = mods.clientIdentityMod;
            assert.equal(normalizeAge('25세(1999년생)'), 25);
            assert.equal(normalizeAge('0세'), 0);
            assert.equal(normalizeAge(0), 0);
            assert.equal(normalizeAge(130), 130);
            assert.equal(normalizeAge(131), null);
            assert.equal(normalizeAge('-10'), null);

            const { nextSuicideAttempterUid, parseEightDigitBirthDate } = mods.saModalMod;
            assert.equal(nextSuicideAttempterUid([{ uid: '2026-001' }, { uid: '2026-002' }], 2026), '2026-003');
            assert.equal(parseEightDigitBirthDate('900101', 2026).valid, false);
            assert.equal(parseEightDigitBirthDate('19900230', 2026).valid, false);
            const validBirth = parseEightDigitBirthDate('1990-05-15', 2026);
            assert.equal(validBirth.valid, true);
            assert.equal(validBirth.age, 36);

            // M-13: Shared survey gender normalization ('여'/'남'/'F'/'M')
            const { aggregateGender } = mods.surveyChartsMod;
            assert.equal(normalizeSurveyGender('여'), '여성');
            assert.equal(normalizeSurveyGender('F'), '여성');
            assert.equal(normalizeSurveyGender({ contact: { gender: 'M' } }), '남성');
            assert.equal(normalizeSurveyGender({ identity: { gender: '남' } }), '남성');
            const genderAgg = aggregateGender([
                { gender: '여' },
                { gender: 'F' },
                { contact: { gender: '남' } },
                { identity: { gender: 'M' } },
                { gender: '기타' },
                {},
            ]);
            assert.deepEqual(genderAgg, [
                { name: '남성', value: 2 },
                { name: '여성', value: 2 },
                { name: '기타', value: 1 },
                { name: '미상', value: 1 },
            ]);

            // M-13: CRI escalation branch sub-team manager matching & referralId deduplicationKey
            const escalations = findCriEscalations(
                [],
                [
                    { referralId: 'ref-nambu-1', refNo: undefined, team: '남부분소', subTeam: '회복', assignee: '송담당', criLevel: 'a' },
                    { referralId: 'ref-nambu-2', refNo: undefined, team: '남부분소', subTeam: '회복', assignee: '송담당', criLevel: 'a' },
                ],
            );
            const criNotifs = buildCriNotifications({
                escalations,
                users: [
                    { id: 'admin', role: 'admin', status: 'active', team: '증진팀' },
                    { id: 'mgr-branch', role: 'manager', status: 'active', team: '남부분소' },
                    { id: 'mgr-sub', role: 'manager', status: 'active', team: '회복' },
                    { id: 'mgr-other', role: 'manager', status: 'active', team: '아동청소년' },
                ],
                actorUserId: 'staff-1',
                today: '2026-12-07',
                branchTeam: '남부분소',
            });
            const recipientsForFirst = criNotifs.filter((n) => n.deduplicationKey.includes('ref-nambu-1')).map((n) => n.recipientUserId);
            assert.deepEqual(recipientsForFirst, ['admin', 'mgr-branch', 'mgr-sub']);
            const uniqueDedupKeys = new Set(criNotifs.map((n) => n.deduplicationKey));
            assert.equal(uniqueDedupKeys.size, 6);
            assert.ok([...uniqueDedupKeys].every((k) => !k.includes('undefined')));
        } finally {
            fs.rmSync(mods.tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Bundle I: M-14 PendingReferrals mutex, atomic writes, and scoped survey attachment deletion', () => {
    it('serializes concurrent PendingReferrals mutations across intake-assignment, mail queue, and direct mutators without lost updates', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-i-mutex-'));
        try {
            let store = [{ id: 'ext_base', name: '초기대기', isWebsiteReferral: true }];
            let mailRecords = [];
            const getData = (key, fb = []) => {
                if (key === 'PendingReferrals') return store;
                if (key === 'MailIntakeRecords') return mailRecords;
                if (key === 'Users') return [{ id: 'admin', name: '관리자', role: 'admin', status: 'active', team: '증진팀' }];
                return fb;
            };
            const persistData = async (key, data) => {
                await new Promise((r) => setTimeout(r, 15));
                if (key === 'PendingReferrals') store = structuredClone(data);
                if (key === 'MailIntakeRecords') mailRecords = structuredClone(data);
            };

            const mailStore = createMailStore({ dir: path.join(tmpDir, 'mail'), getData, persistData });
            const attachmentsDir = path.join(tmpDir, 'attachments');
            fs.mkdirSync(attachmentsDir, { recursive: true });
            const records = [];
            for (let i = 1; i <= 4; i++) {
                const key = `m_${i}`;
                records.push({
                    mailKey: key,
                    provider: 'gmail',
                    uid: i,
                    from: 'agency@example.test',
                    subject: `가짜의뢰 ${i}`,
                    receivedAt: '2026-11-10T02:00:00Z',
                    status: 'analysed',
                    bodyFile: 'body.txt',
                    attachments: [],
                });
                mailStore.writeFile(key, 'body.txt', `성명: 가짜${i}\n연락처: 010-0000-000${i}\n의뢰기관: 이천시보건소\n의뢰사유: 상담요청`);
                mailStore.writeFile(key, 'message.eml', 'Subject: Fake\n\nBody');
            }
            const queue = createReferralQueue({ getData, persistData, attachmentsDir, store: mailStore });
            const intake = createIntakeAssignment({
                getData,
                persistData,
                requireAuth: (req, _res, next) => { req.auth = { id: 'admin', role: 'admin', status: 'active', team: '증진팀' }; next(); },
                requireAdmin: (req, _res, next) => { req.auth = { id: 'admin', role: 'admin', status: 'active', team: '증진팀' }; next(); },
                getTeams: () => ['증진팀', '회복팀'],
                notificationRepository: { createNotification: async () => {} },
            });
            const app = express();
            app.use(express.json());
            app.use('/intake', intake.router);
            const server = await new Promise((resolve) => {
                const s = app.listen(0, '127.0.0.1', () => resolve(s));
            });

            try {
                const base = `http://127.0.0.1:${server.address().port}`;
                await Promise.all([
                    queue.enqueue(records[0]),
                    queue.enqueue(records[1]),
                    queue.enqueue(records[2]),
                    queue.enqueue(records[3]),
                    fetch(`${base}/intake/pending/ext_base/team`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ team: '증진팀' }),
                    }),
                    mutatePendingReferrals({ getData, persistData }, (list) => [
                        ...list,
                        { id: 'ext_extra', name: '추가웹의뢰', isWebsiteReferral: true },
                    ]),
                ]);

                const ids = store.map((p) => p.id).sort();
                assert.deepEqual(ids, ['ext_base', 'ext_extra', 'mail_m_1', 'mail_m_2', 'mail_m_3', 'mail_m_4']);
                const updatedBase = store.find((p) => p.id === 'ext_base');
                assert.equal(updatedBase.assignedTeam, '증진팀');
            } finally {
                server.close();
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('writes syncHistory and engineConfig atomically without leaving .tmp files and scopes deleteSubmissionCascading to exact survey files', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-i-atomic-'));
        try {
            const dataDir = path.join(tmpDir, 'data');
            fs.mkdirSync(dataDir, { recursive: true });

            const stateStore = new SyncStateStore({ dataDir });
            stateStore.markAttemptStart(false);
            stateStore.markSuccess({ received: 2, stored: 2, duplicates: 0, failed: 0 });

            const historyStore = new SyncHistoryStore({ dataDir });
            historyStore.addCycle({ cycleId: 'c1', startedAt: new Date().toISOString(), status: 'success' });

            const retryStore = new RetryQueueStore({ dataDir });
            retryStore.addOrUpdate({ externalId: 'EXT-1', kind: 'referral', lastErrorCode: 'NET_ERR' });

            await saveEngineSettings(
                { mode: 'mock', baseUrl: 'http://127.0.0.1:19999', orgId: 'fake-org', pollIntervalSeconds: 120 },
                'admin',
                { dataDir },
            );
            const masterKeyHex = 'a'.repeat(64);
            await saveEncryptedApiKey('test-secret-api-key-12345', { dataDir, masterKey: masterKeyHex });

            const files = fs.readdirSync(dataDir);
            assert.equal(files.some((f) => f.endsWith('.tmp')), false);
            const encStat = fs.statSync(path.join(dataDir, 'ExternalApiKey.enc.json'));
            assert.equal(encStat.mode & 0o077, 0);

            // Scoped survey attachment deletion: short submissionId '12' must NOT delete unrelated files containing '12'
            const attachmentsDir = path.join(tmpDir, 'attachments');
            const surveyFolder = path.join(attachmentsDir, 'srv_sub_12');
            const unrelatedRefFolder = path.join(attachmentsDir, 'JJ-26-012');
            const legacyFolder = path.join(attachmentsDir, 'legacy');
            const mailFolder = path.join(attachmentsDir, 'mail-12');
            for (const d of [surveyFolder, unrelatedRefFolder, legacyFolder, mailFolder]) {
                fs.mkdirSync(d, { recursive: true });
            }
            const surveyPdf = path.join(surveyFolder, 'survey-report_uuid12.pdf');
            const unrelatedRefFile = path.join(unrelatedRefFolder, 'consent_12.pdf');
            const legacyFile = path.join(legacyFolder, 'archive_12.pdf');
            const mailFile = path.join(mailFolder, '1_request_12.pdf');
            fs.writeFileSync(surveyPdf, '%PDF-1.4 survey');
            fs.writeFileSync(unrelatedRefFile, '%PDF-1.4 referral');
            fs.writeFileSync(legacyFile, '%PDF-1.4 legacy');
            fs.writeFileSync(mailFile, '%PDF-1.4 mail');

            const mem = {
                SurveySubmissions: [{
                    submissionId: '12',
                    internalSurveyId: 'srv_sub_12',
                    attachmentId: 'survey-report_uuid12.pdf',
                    deletionStatus: 'deleted',
                    status: 'deleted',
                }],
                SurveyIntakeLedger: [],
                SurveyConsentEvidence: [],
                Referrals: [],
                PendingReferrals: [],
                SurveyWorkflowJournal: [],
                SurveyImportAudit: [],
            };
            const repo = new SurveyImportRepository({
                getData: (k, fb = []) => mem[k] ?? fb,
                persistData: async (k, v) => { mem[k] = v; },
                assignmentRepository: new SurveyAssignmentRepository({
                    getData: (k, fb = []) => mem[k] ?? fb,
                    persistData: async (k, v) => { mem[k] = v; },
                }),
                attachmentsDir,
            });

            await repo.deleteSubmissionCascading({ submissionId: '12', actorId: 'admin' });

            assert.equal(fs.existsSync(surveyPdf), false);
            assert.equal(fs.existsSync(unrelatedRefFile), true);
            assert.equal(fs.existsSync(legacyFile), true);
            assert.equal(fs.existsSync(mailFile), true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Bundle I: Live server.js end-to-end verification (M-09, M-10, M-11, M-13)', () => {
    it('verifies malformed /attachments URL 400, ISP duplicate regNo blocking & Date.UTC days, pending registration vs dismissal separation, survey campaign/history fixes, and asset UPSERT rules', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-i-live-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attachmentsDir = path.join(tmpRoot, 'attachments');
        const privateAudioDir = path.join(tmpRoot, 'private-audio');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attachmentsDir, { recursive: true });
        fs.mkdirSync(privateAudioDir, { recursive: true });

        const adminPw = 'AdminPass123';
        fs.writeFileSync(path.join(dataDir, 'Settings.json'), JSON.stringify({
            orgName: '가짜정신건강복지센터',
            orgShortName: '가짜센터',
            setupCompleted: true,
            teams: [
                { name: '증진팀', code: 'JJ' },
                { name: '회복팀', code: 'HB' },
                { name: '남부분소', code: 'NB' },
            ],
            subTeams: ['회복', '자살'],
            subTeamParent: '남부분소',
            regions: ['창전동', '부발읍'],
            referralPaths: REFERRAL_PATH_OPTIONS,
        }, null, 2));

        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify([
            {
                id: 'admin',
                username: 'admin',
                name: '시스템관리자',
                password: hashPassword(adminPw),
                role: 'admin',
                status: 'active',
                team: '증진팀',
                permissions: { ONLINE_SURVEY_ACCESS: true, SURVEY_IMPORT_MANAGER: true },
            },
            {
                id: 'staff1',
                username: 'staff1',
                name: '김가짜상담사',
                password: hashPassword('StaffPass123'),
                role: 'user',
                status: 'active',
                team: '증진팀',
                permissions: { ONLINE_SURVEY_ACCESS: true },
            },
        ], null, 2));

        fs.writeFileSync(path.join(dataDir, 'PendingReferrals.json'), JSON.stringify([
            {
                id: 'ext_901',
                externalIdx: 'ext_901',
                name: '웹등록대상',
                phone: '010-1111-2222',
                source: 'website',
                isWebsiteReferral: true,
                externalReceivedAt: '2026-11-10T03:00:00Z',
                registrationDate: '2026-11-10',
                status: 'pending',
            },
            {
                id: 'mail_902',
                externalIdx: 'mail_902',
                name: '메일등록대상',
                phone: '010-3333-4444',
                source: 'mail',
                isWebsiteReferral: true,
                externalReceivedAt: '2026-11-11T03:00:00Z',
                registrationDate: '2026-11-11',
                status: 'pending',
            },
            {
                id: 'ext_903',
                externalIdx: 'ext_903',
                name: '제외테스트대상',
                phone: '010-5555-6666',
                source: 'website',
                isWebsiteReferral: true,
                externalReceivedAt: '2026-11-12T03:00:00Z',
                registrationDate: '2026-11-12',
                status: 'pending',
            },
        ], null, 2));

        fs.writeFileSync(path.join(dataDir, 'GlobalCaseAnalysis.json'), JSON.stringify({
            savedAt: '2026-12-07T00:00:00Z',
            memberPerformance: [
                { memberId: 'm1', memberName: '중복회원A', registrationNo: 'REG/2026-01', detailedSessions: [] },
                { memberId: 'm2', memberName: '중복회원B', registrationNo: 'REG_2026_01', detailedSessions: [] },
                {
                    memberId: 'm3',
                    memberName: '정상회원C',
                    registrationNo: 'REG-2026-99',
                    detailedSessions: [
                        { month: 3, category: '개별상담', type: '내소', value: 3 },
                    ],
                },
            ],
            ispPlans: [
                { registrationNo: 'REG202601', memberName: '중복회원A', establishedDate: '2026-01-01', managementCategory: '집중관리' },
                { registrationNo: 'REG-2026-99', memberName: '정상회원C', establishedDate: '2026.3.1', managementCategory: '집중관리' },
                { registrationNo: 'REG-2026-99', memberName: '정상회원C', establishedDate: '2026/03/16 09:30', managementCategory: '유지관리' },
            ],
        }, null, 2));

        fs.writeFileSync(path.join(dataDir, 'SurveyCampaigns.json'), JSON.stringify([
            { code: 'CAMP2026', name: '가짜캠페인', status: 'ACTIVE', createdAt: '2026-11-01T00:00:00Z' },
        ], null, 2));

        fs.writeFileSync(path.join(dataDir, 'SurveySubmissions.json'), JSON.stringify([
            {
                submissionId: 'sub_open',
                internalSurveyId: 'srv_open',
                campaignCode: 'CAMP2026',
                requestType: 'CONSULTATION_REQUEST',
                consultationRequested: true,
                processingStatus: 'REGISTERED',
                referralId: 'ref_open_1',
                version: 1,
            },
            {
                submissionId: 'sub_closed',
                internalSurveyId: 'srv_closed',
                campaignCode: 'CAMP2026',
                requestType: 'CONSULTATION_REQUEST',
                consultationRequested: true,
                processingStatus: 'REGISTERED',
                referralId: 'ref_closed_1',
                version: 1,
            },
            {
                submissionId: 'sub_assign',
                internalSurveyId: 'srv_assign',
                campaignCode: 'CAMP2026',
                requestType: 'CONSULTATION_REQUEST',
                consultationRequested: true,
                processingStatus: 'PENDING_STAFF_REVIEW',
                assignmentStatus: 'unassigned',
                version: 1,
            },
        ], null, 2));

        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([
            {
                referralId: 'ref_open_1',
                refNo: 'JJ-26-001',
                clientId: 'C-1',
                name: '미종결설문대상',
                source: 'online_survey',
                sourceSubmissionId: 'sub_open',
                closureStatus: '미종결',
                team: '증진팀',
                requestDate: '2026-11-05',
                version: 1,
            },
            {
                referralId: 'ref_closed_1',
                refNo: 'JJ-26-002',
                clientId: 'C-2',
                name: '종결설문대상',
                source: 'online_survey',
                sourceSubmissionId: 'sub_closed',
                closureStatus: '종결',
                team: '증진팀',
                requestDate: '2026-11-06',
                version: 1,
            },
        ], null, 2));

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, ['server.js'], {
            cwd: rootDir,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attachmentsDir,
                PRIVATE_AUDIO_DIR: privateAudioDir,
                EXTERNAL_SCRAPER_ENABLED: 'false',
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);

            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin', password: adminPw }),
            });
            assert.equal(loginRes.status, 200);
            const setCookie = loginRes.headers.get('set-cookie') || '';
            const cookie = setCookie.split(';')[0];
            assert.ok(cookie.startsWith('mind_session='));

            const authed = (urlPath, opts = {}) => fetch(`${baseUrl}${urlPath}`, {
                ...opts,
                headers: {
                    Cookie: cookie,
                    Origin: baseUrl,
                    ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
                    ...(opts.headers || {}),
                },
            });

            // 1. M-09: Malformed % URL in /attachments returns 400 cleanly instead of crashing/500
            const badUrlRes = await authed('/attachments/%E0%A4%A/test.pdf');
            assert.equal(badUrlRes.status, 400);

            // 2. M-10: ISP yearly analytics unifies registrationNo & uses Date.UTC integer day math
            const ispRes = await authed('/api/analysis/isp-achievement-yearly?year=2026&detailLevel=detailed');
            assert.equal(ispRes.status, 200);
            const ispBody = await ispRes.json();
            assert.equal(ispBody.data['id:m1'].ispMatchStatus, 'DUPLICATE_REG_BLOCKED');
            assert.equal(ispBody.data['id:m2'].ispMatchStatus, 'DUPLICATE_REG_BLOCKED');
            assert.equal(ispBody.data['id:m3'].ispMatchStatus, 'MATCHED');
            const marchDetail = ispBody.data['id:m3'].monthly.find((x) => x.month === 3);
            assert.deepEqual(marchDetail.mergedSegments, [
                { managementType: '집중관리', days: 15, target: 3 },
                { managementType: '유지관리', days: 16, target: 1 },
            ]);

            // 3. M-11: Registering ext_901 and mail_902 removes both from pending WITHOUT adding to dismissed
            for (const pendingItem of [
                { pendingReferralId: 'ext_901', externalIdx: 'ext_901', name: '웹등록대상', phone: '010-1111-2222', source: 'website', isWebsiteReferral: true, requestDate: '2026-11-10', team: '증진팀', referralPath: '기타', closureStatus: '미종결', criLevel: 'c' },
                { pendingReferralId: 'mail_902', externalIdx: 'mail_902', name: '메일등록대상(수정)', phone: '010-9999-8888', source: 'mail', isWebsiteReferral: false, requestDate: '2026-11-15', team: '증진팀', referralPath: '보건소', closureStatus: '미종결', criLevel: 'c' },
            ]) {
                const regRes = await authed('/api/referrals', {
                    method: 'POST',
                    body: JSON.stringify(pendingItem),
                });
                assert.equal(regRes.status, 201);
            }

            const remainingPending = await (await authed('/api/pending-referrals')).json();
            assert.deepEqual(remainingPending.map((p) => p.id), ['ext_903']);

            const dismissedAfterReg = await (await authed('/api/pending-referrals/dismissed')).json();
            assert.deepEqual(dismissedAfterReg, []);

            // Explicitly dismissing ext_903 puts ONLY ext_903 in dismissed
            const delRes = await authed('/api/pending-referrals/ext_903', { method: 'DELETE' });
            assert.equal(delRes.status, 200);
            const dismissedAfterExplicit = await (await authed('/api/pending-referrals/dismissed')).json();
            assert.deepEqual(dismissedAfterExplicit.map((p) => p.id), ['ext_903']);

            // 4. M-13: Survey campaign completedCount counts ONLY closureStatus === '종결' (not '미종결'), and assign writes 1 history entry
            const campRes = await authed('/api/surveys/campaigns');
            assert.equal(campRes.status, 200);
            const campBody = await campRes.json();
            const campStats = campBody.campaigns.find((c) => c.code === 'CAMP2026');
            assert.equal(campStats.registeredReferralCount, 2);
            assert.equal(campStats.completedCount, 1);

            const assignRes = await authed('/api/surveys/sub_assign/assign', {
                method: 'POST',
                body: JSON.stringify({ assignedUserId: 'staff1', reason: '초기배정' }),
            });
            assert.equal(assignRes.status, 200);
            const historyDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'SurveyAssignmentHistory.json'), 'utf8'));
            assert.equal(historyDisk.filter((h) => h.surveySubmissionId === 'srv_assign' || h.submissionId === 'sub_assign').length, 1);

            // 5. M-13: Asset UPSERT validates DISPOSED state transitions and preserves existing fields on blank cells
            const createCatRes = await authed('/api/assets-v2/imports', {
                method: 'POST',
                body: JSON.stringify({
                    importMode: 'INSERT_ONLY',
                    rows: [
                        {
                            assetNumber: 'AST-100',
                            name: '상담실노트북',
                            categoryName: '전산장비',
                            manufacturer: 'LG',
                            modelName: 'Gram16',
                            serialNumber: 'SN-GRAM-100',
                            departmentCode: '증진팀',
                            operationalStatus: '폐기예정',
                            notes: '초기메모',
                        },
                        {
                            assetNumber: 'AST-200',
                            name: '폐기완료모니터',
                            operationalStatus: '폐기완료',
                        },
                    ],
                }),
            });
            assert.equal(createCatRes.status, 201);
            const seedJob = (await createCatRes.json()).data;
            assert.equal((await authed(`/api/assets-v2/imports/${seedJob.id}/commit`, { method: 'POST', body: '{}' })).status, 200);

            // Attempt invalid transition DISPOSED -> IN_USE on AST-200 + blank-cell partial update on AST-100
            const badUpsertRes = await authed('/api/assets-v2/imports', {
                method: 'POST',
                body: JSON.stringify({
                    importMode: 'UPSERT',
                    rows: [
                        { assetNumber: 'AST-200', name: '폐기완료모니터', operationalStatus: '사용중' },
                        { assetNumber: 'AST-100', name: '상담실노트북(메모갱신)', notes: '변경된메모' },
                    ],
                }),
            });
            assert.equal(badUpsertRes.status, 201);
            const upsertJob = (await badUpsertRes.json()).data;
            assert.equal(upsertJob.validRows, 1);
            assert.equal(upsertJob.errorRows, 1);

            const previewRows = (await (await authed(`/api/assets-v2/imports/${upsertJob.id}`)).json()).data.rows;
            assert.ok(previewRows[0].errorCodes.includes('INVALID_STATUS_TRANSITION'));
            assert.equal(previewRows[1].validationStatus, 'VALID');

            const commitUpsertRes = await authed(`/api/assets-v2/imports/${upsertJob.id}/commit`, { method: 'POST', body: '{}' });
            assert.equal(commitUpsertRes.status, 200);

            const assetsAfter = (await (await authed('/api/assets-v2/assets')).json()).data;
            const ast100 = assetsAfter.find((a) => a.assetNumber === 'AST-100');
            const ast200 = assetsAfter.find((a) => a.assetNumber === 'AST-200');
            assert.equal(ast100.name, '상담실노트북(메모갱신)');
            assert.equal(ast100.notes, '변경된메모');
            assert.equal(ast100.manufacturer, 'LG');
            assert.equal(ast100.modelName, 'Gram16');
            assert.equal(ast100.serialNumber, 'SNGRAM100');
            assert.equal(ast100.team, '증진팀');
            assert.equal(ast100.operationalStatus, 'DISPOSAL_PLANNED');
            assert.ok(ast100.categoryId);
            assert.equal(ast200.operationalStatus, 'DISPOSED');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
