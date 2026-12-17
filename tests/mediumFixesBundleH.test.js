import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { hashPassword } from '../server/auth/passwordHash.js';
import {
    isPlaceholderInitPassword,
    validatePasswordPolicy,
} from '../server/auth/passwordPolicy.js';
import {
    sanitizeExcelCell as backendSanitizeExcelCell,
    containsFormulaInjectionRisk,
    sanitizeWorksheetStrings as backendSanitizeWorksheetStrings,
    formatExportCell,
} from '../server/assets/assetExcelSanitizer.js';
import { createCorsOptions } from '../server/config/corsPolicy.js';
import { requireDepartmentScope } from '../server/permissions/permissionMiddleware.js';
import {
    isPermissionFlagGranted,
    hasVoiceAiAccess,
    hasOnlineSurveyAccess,
    getEffectiveVoiceCapabilities,
    VOICE_RECORDING_AI_ACCESS,
} from '../server/permissions/voiceCapabilities.js';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue, maskSensitiveMailText } from '../server/mail-intake/referralQueue.js';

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

async function compileFrontendBundleH() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-h-ts-'));
    const capturedSaves = [];
    const fileSaverStub = path.join(tmpDir, 'fileSaverStub.mjs');
    fs.writeFileSync(
        fileSaverStub,
        `export const captured = [];\nexport const saveAs = (blob, name) => { captured.push({ blob, name }); };\n`
    );
    const reactStub = path.join(tmpDir, 'reactStub.mjs');
    fs.writeFileSync(
        reactStub,
        `const React = { memo: (fn) => fn, useMemo: (fn) => fn(), createElement: () => null };\nexport default React;\nexport const useMemo = (fn) => fn();\n`
    );
    const emptyStub = path.join(tmpDir, 'emptyStub.mjs');
    fs.writeFileSync(
        emptyStub,
        `export default {};\nexport const PieChart = () => null;\nexport const Pie = () => null;\nexport const Cell = () => null;\nexport const Tooltip = () => null;\nexport const Legend = () => null;\nexport const BarChart = () => null;\nexport const Bar = () => null;\nexport const XAxis = () => null;\nexport const YAxis = () => null;\nexport const CartesianGrid = () => null;\nexport const ResponsiveContainer = () => null;\nexport const LabelList = () => null;\n`
    );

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
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, p) => `from '${p.endsWith('.mjs') ? p : `${p}.mjs`}'`)
            .replace(/from\s+['"]xlsx['"]/g, `from '${pathToFileURL(path.join(rootDir, 'node_modules/xlsx/xlsx.mjs')).href}'`)
            .replace(/from\s+['"]file-saver['"]/g, `from '${pathToFileURL(fileSaverStub).href}'`)
            .replace(/from\s+['"]react['"]/g, `from '${pathToFileURL(reactStub).href}'`)
            .replace(/from\s+['"]recharts['"]/g, `from '${pathToFileURL(emptyStub).href}'`)
            .replace(/from\s+['"]html2canvas['"]/g, `from '${pathToFileURL(emptyStub).href}'`);
        fs.writeFileSync(outPath, rewritten);
        return outPath;
    };

    compileOne('types.ts');
    compileOne('utils/date.ts');
    const excelSanitizeOut = compileOne('utils/excelSanitize.ts');
    const previewGuardOut = compileOne('utils/previewUrlGuard.ts');
    const permFlagsOut = compileOne('utils/permissionFlags.ts');
    const briefingOut = compileOne('utils/briefingUtils.ts');
    const surveyChartsOut = compileOne('components/survey/SurveyCharts.tsx');

    const saverMod = await import(pathToFileURL(fileSaverStub).href);
    const excelSanitizeMod = await import(pathToFileURL(excelSanitizeOut).href);
    const previewGuardMod = await import(pathToFileURL(previewGuardOut).href);
    const permFlagsMod = await import(pathToFileURL(permFlagsOut).href);
    const briefingMod = await import(pathToFileURL(briefingOut).href);
    const surveyChartsMod = await import(pathToFileURL(surveyChartsOut).href);

    return {
        saverCaptured: saverMod.captured,
        capturedSaves,
        excelSanitizeMod,
        previewGuardMod,
        permFlagsMod,
        briefingMod,
        surveyChartsMod,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

describe('Bundle H: M-05 Docker/deploy config & bootstrap placeholder password rejection', () => {
    it('configures Watchtower target container without schedule quotes, keeps .env.production in .dockerignore, and uses npm ci in Dockerfile', () => {
        const compose = fs.readFileSync(path.join(rootDir, 'docker-compose.yml'), 'utf8');
        assert.match(compose, /WATCHTOWER_SCHEDULE=0 0 0 \* \* \*/);
        assert.equal(compose.includes('WATCHTOWER_SCHEDULE="0 0 0 * * *"'), false);
        assert.match(
            compose,
            /command:\s*\$\{WATCHTOWER_API_TOKEN:\+--http-api-update --http-api-periodic-polls\}\s+referral-system-v3/,
        );

        const dockerignore = fs.readFileSync(path.join(rootDir, '.dockerignore'), 'utf8');
        const lines = dockerignore.split(/\r?\n/).map((l) => l.trim());
        const envGlobIdx = lines.indexOf('.env*');
        const unignoreProdIdx = lines.indexOf('!.env.production');
        assert.ok(envGlobIdx >= 0 && unignoreProdIdx > envGlobIdx);

        const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
        assert.match(dockerfile, /RUN npm ci(\r?\n)/);
        assert.match(dockerfile, /RUN npm ci --omit=dev/);
        assert.equal(/RUN npm install\b/.test(dockerfile), false);
    });

    it('rejects placeholder ADMIN_INIT_PASSWORD values in unit helper and live server bootstrap (fail-closed 503)', async () => {
        assert.equal(isPlaceholderInitPassword(''), true);
        assert.equal(isPlaceholderInitPassword('   '), true);
        assert.equal(isPlaceholderInitPassword('여기에_초기관리자_비밀번호_입력'), true);
        assert.equal(isPlaceholderInitPassword('여기에_임시값'), true);
        assert.equal(isPlaceholderInitPassword('changeme'), true);
        assert.equal(isPlaceholderInitPassword('CHANGE_ME'), true);
        assert.equal(isPlaceholderInitPassword('<init-password>'), true);
        assert.equal(isPlaceholderInitPassword('RealInitPass2026!'), false);

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-h-boot-'));
        const child = spawn('node', ['server.js'], {
            cwd: rootDir,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpData,
                ATTACHMENTS_DIR: path.join(tmpData, 'attachments'),
                PRIVATE_AUDIO_DIR: path.join(tmpData, 'private-audio'),
                ADMIN_INIT_PASSWORD: '여기에_초기관리자_비밀번호_입력',
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);
            const res = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin', password: '여기에_초기관리자_비밀번호_입력' }),
            });
            assert.equal(res.status, 503);
            const body = await res.json();
            assert.equal(body.error?.code, 'ADMIN_INIT_NOT_CONFIGURED');
            assert.equal(fs.existsSync(path.join(tmpData, 'Users.json')), false);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpData, { recursive: true, force: true });
        }
    });
});

describe('Bundle H: M-06 unified Excel formula injection sanitization (including leading whitespace)', () => {
    it('blocks leading-whitespace formulas in assetExcelSanitizer, SurveyCharts.downloadExcel, and briefingUtils.exportBriefingToExcel', async () => {
        assert.equal(containsFormulaInjectionRisk('  =1+1'), true);
        assert.equal(containsFormulaInjectionRisk('\t+SUM(A1:A2)'), true);
        assert.equal(containsFormulaInjectionRisk('\n-2+3'), true);
        assert.equal(containsFormulaInjectionRisk('   @HYPERLINK("http://127.0.0.1")'), true);
        assert.equal(containsFormulaInjectionRisk('일반 텍스트'), false);

        assert.equal(backendSanitizeExcelCell('  =1+1'), "'  =1+1");
        assert.equal(formatExportCell(12500), 12500);
        assert.equal(formatExportCell('  =CMD|"/C calc"!A0'), "'  =CMD|\"/C calc\"!A0");

        const rawWs = {
            A1: { t: 's', v: '  =1+1', w: '  =1+1', f: '1+1' },
            B1: { t: 'n', v: 42 },
        };
        backendSanitizeWorksheetStrings(rawWs);
        assert.equal(rawWs.A1.v, "'  =1+1");
        assert.equal('f' in rawWs.A1, false);
        assert.equal(rawWs.B1.v, 42);

        const fe = await compileFrontendBundleH();
        try {
            fe.saverCaptured.length = 0;
            fe.surveyChartsMod.downloadExcel(
                [{ '  =악성헤더': '  =1+1', 일반열: '\t@위험수식' }],
                '설문통계_가짜테스트'
            );
            assert.equal(fe.saverCaptured.length, 1);
            const chartBuf = Buffer.from(await fe.saverCaptured[0].blob.arrayBuffer());
            const chartWb = XLSX.read(chartBuf, { type: 'buffer' });
            const chartWs = chartWb.Sheets.Sheet1;
            assert.equal(chartWs.A1.v, "'  =악성헤더");
            assert.equal(chartWs.A2.v, "'  =1+1");
            assert.equal(chartWs.B2.v, "'\t@위험수식");

            fe.saverCaptured.length = 0;
            fe.briefingMod.exportBriefingToExcel({
                members: [
                    {
                        id: 'reg:FAKE001',
                        memberName: '홍길동',
                        goalsRaw: '  =1+1',
                        counselor: ' +김테스트',
                    },
                ],
                comments: {
                    'reg:FAKE001': [
                        { id: 'c1', author: '박예시', text: '  -SUM(1,2)', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
                    ],
                },
                fileName: '브리핑_가짜테스트.xlsx',
            });
            assert.equal(fe.saverCaptured.length, 1);
            const briefBuf = Buffer.from(await fe.saverCaptured[0].blob.arrayBuffer());
            const briefWb = XLSX.read(briefBuf, { type: 'buffer' });
            const briefWs = briefWb.Sheets['풀브리핑_수퍼비전'];
            assert.equal(briefWs.B2.v, "'  =1+1");
            assert.equal(briefWs.C2.v, "' +김테스트");
        } finally {
            fe.cleanup();
        }
    });
});

describe('Bundle H: M-07 preview URL allowlist, CDN removal, mail source masking, and M-08 unit contracts', () => {
    it('allows only safe preview URL schemes and removes external unverified pdf.min.js / drive.google.com embeds', async () => {
        const fe = await compileFrontendBundleH();
        try {
            const { isAllowedPreviewUrl } = fe.previewGuardMod;
            assert.equal(isAllowedPreviewUrl('/attachments/folder_1/file.pdf'), true);
            assert.equal(isAllowedPreviewUrl('/api/surveys/submissions/s1/report'), true);
            assert.equal(isAllowedPreviewUrl('blob:http://127.0.0.1:3000/1234-5678'), true);
            assert.equal(isAllowedPreviewUrl('data:application/pdf;base64,JVBERi0xLjQK'), true);
            assert.equal(isAllowedPreviewUrl('data:image/png;base64,iVBORw0KGgo='), true);

            assert.equal(isAllowedPreviewUrl('javascript:alert(1)'), false);
            assert.equal(isAllowedPreviewUrl('https://drive.google.com/file/d/abc/preview'), false);
            assert.equal(isAllowedPreviewUrl('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js'), false);
            assert.equal(isAllowedPreviewUrl('//evil.example/attachments/a.pdf'), false);
            assert.equal(isAllowedPreviewUrl('/attachments/../Users.json'), false);
            assert.equal(isAllowedPreviewUrl('/attachments/%2e%2e/Users.json'), false);
            assert.equal(isAllowedPreviewUrl('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='), false);
            assert.equal(isAllowedPreviewUrl('data:image/svg+xml;base64,PHN2Zy8+'), false);

            const modalSrc = fs.readFileSync(path.join(rootDir, 'components/common/FilePreviewModal.tsx'), 'utf8');
            assert.equal(modalSrc.includes('URL.revokeObjectURL'), true);
            assert.equal(modalSrc.includes('drive.google.com'), false);

            const editorSrc = fs.readFileSync(path.join(rootDir, 'components/referrals/ReferralEditor.tsx'), 'utf8');
            assert.equal(editorSrc.includes('pdf.min.js'), false);
            assert.equal(editorSrc.includes('drive.google.com'), false);
            assert.equal(editorSrc.includes('isAllowedPreviewUrl'), true);
        } finally {
            fe.cleanup();
        }
    });

    it('masks RRN and password hints when copying mail-body.txt and mail-original.eml into attachmentsDir', async () => {
        assert.equal(
            maskSensitiveMailText('주민번호 900101-1234567 / 첨부 비밀번호: mySecret99 확인 바랍니다.'),
            '주민번호 900101-******* / 첨부 비밀번호: [마스킹됨] 확인 바랍니다.'
        );

        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-h-mail-'));
        try {
            const tables = {};
            const getData = (name, fb = []) => tables[name] ?? fb;
            const persistData = async (name, val) => { tables[name] = val; };
            const store = createMailStore({ dir: path.join(tmpRoot, 'mail'), getData, persistData });
            const attachmentsDir = path.join(tmpRoot, 'attachments');
            const queue = createReferralQueue({ getData, persistData, attachmentsDir, store });

            store.writeFile('m999', 'message.eml', 'Subject: 의뢰\r\n\r\n대상자 주민번호: 880505-2345678\r\n암호: pass4321');
            store.writeFile('m999', 'body.txt', '대상자 홍길동 (880505-2345678)\n첨부파일 비밀번호: pass4321');

            await queue.enqueue({
                mailKey: 'm999',
                subject: '의뢰',
                from: '기관 <sender@example.test>',
                receivedAt: '2026-12-01T00:00:00.000Z',
                bodyFile: 'body.txt',
                attachments: [],
            });

            const copiedBody = fs.readFileSync(path.join(attachmentsDir, 'mail-m999', 'mail-body.txt'), 'utf8');
            const copiedEml = fs.readFileSync(path.join(attachmentsDir, 'mail-m999', 'mail-original.eml'), 'utf8');
            assert.equal(copiedBody.includes('2345678'), false);
            assert.equal(copiedBody.includes('pass4321'), false);
            assert.equal(copiedBody.includes('880505-*******'), true);
            assert.equal(copiedEml.includes('2345678'), false);
            assert.equal(copiedEml.includes('pass4321'), false);

            const rawStoreEml = store.readFile('m999', 'message.eml').toString('utf8');
            assert.equal(rawStoreEml.includes('880505-2345678'), true);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('enforces PATCH in corsPolicy, strict requireDepartmentScope (req.auth.id + non-empty team), and isPermissionFlagGranted across false/0 strings', async () => {
        const corsOpts = createCorsOptions();
        assert.equal(corsOpts.methods.includes('PATCH'), true);

        const runScope = (auth, teamVal, assigneeVal) => {
            const mw = requireDepartmentScope(() => teamVal, () => assigneeVal);
            let statusCode = 200;
            let nextCalled = false;
            const req = { auth };
            const res = {
                status(c) { statusCode = c; return this; },
                json() { return this; },
            };
            mw(req, res, () => { nextCalled = true; });
            return { statusCode, nextCalled };
        };

        assert.equal(runScope({ id: 'mgr1', role: 'manager', team: '증진팀' }, '', null).statusCode, 403);
        assert.equal(runScope({ id: 'mgr1', role: 'manager', team: '증진팀' }, null, null).statusCode, 403);
        assert.equal(runScope({ id: 'mgr1', role: 'manager', team: '증진팀' }, '회복팀', null).statusCode, 403);
        assert.equal(runScope({ id: 'mgr1', role: 'manager', team: '증진팀' }, '증진팀', null).nextCalled, true);

        assert.equal(runScope({ id: 'staff_1', userId: 'spoofed_id', name: '김가짜', role: 'user', team: '증진팀' }, '증진팀', 'spoofed_id').statusCode, 403);
        assert.equal(runScope({ id: 'staff_1', name: '김가짜', role: 'user', team: '증진팀' }, '', 'staff_1').statusCode, 403);
        assert.equal(runScope({ id: 'staff_1', name: '김가짜', role: 'user', team: '증진팀' }, '증진팀', '').statusCode, 403);
        assert.equal(runScope({ id: 'staff_1', name: '김가짜', role: 'user', team: '증진팀' }, '증진팀', 'staff_1').nextCalled, true);

        const stringFalseVoiceUser = {
            id: 'u1',
            role: 'user',
            status: 'active',
            team: '증진팀',
            permissions: { voiceCalls: 'false' },
        };
        const stringZeroVoiceUser = {
            id: 'u2',
            role: 'user',
            status: 'active',
            team: '증진팀',
            permissions: { [VOICE_RECORDING_AI_ACCESS]: '0', voiceCalls: '0' },
        };
        assert.equal(hasVoiceAiAccess(stringFalseVoiceUser), false);
        assert.equal(hasVoiceAiAccess(stringZeroVoiceUser), false);
        assert.equal(getEffectiveVoiceCapabilities(stringFalseVoiceUser).length, 0);
        assert.equal(getEffectiveVoiceCapabilities(stringZeroVoiceUser).length, 0);
        assert.equal(
            hasOnlineSurveyAccess({ id: 'u3', role: 'user', status: 'active', permissions: { onlineSurveyAccess: 'false' } }),
            false
        );

        const fe = await compileFrontendBundleH();
        try {
            assert.equal(fe.permFlagsMod.hasActiveVoiceAiAccess(stringFalseVoiceUser), false);
            assert.equal(fe.permFlagsMod.hasActiveVoiceAiAccess(stringZeroVoiceUser), false);
            assert.equal(
                fe.permFlagsMod.hasActiveVoiceAiAccess({
                    id: 'u4',
                    role: 'user',
                    status: 'active',
                    permissions: { voiceCalls: 'true' },
                }),
                true
            );
            assert.equal(isPermissionFlagGranted('false'), false);
            assert.equal(isPermissionFlagGranted('0'), false);
        } finally {
            fe.cleanup();
        }
    });
});

describe('Bundle H: Live server.js end-to-end verification (M-07, M-08, M-17)', () => {
    it('enforces M-17 password policy on POST /api/setup without mutating Settings on failure', async () => {
        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-h-setup-'));
        fs.writeFileSync(
            path.join(tmpData, 'Settings.json'),
            JSON.stringify({ setupCompleted: false, orgName: '', teams: [] }, null, 2)
        );

        const child = spawn('node', ['server.js'], {
            cwd: rootDir,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpData,
                ATTACHMENTS_DIR: path.join(tmpData, 'attachments'),
                PRIVATE_AUDIO_DIR: path.join(tmpData, 'private-audio'),
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        try {
            await waitForHealth(baseUrl);

            const weakSetupRes = await fetch(`${baseUrl}/api/setup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({
                    orgName: '가짜정신건강복지센터',
                    teams: [{ name: '증진팀', code: 'JJ' }],
                    admin: { username: 'admin', password: '1234', name: '관리자' },
                }),
            });
            assert.equal(weakSetupRes.status, 400);
            const savedSettingsAfterWeak = JSON.parse(fs.readFileSync(path.join(tmpData, 'Settings.json'), 'utf8'));
            assert.equal(savedSettingsAfterWeak.setupCompleted, false);

            const strongSetupRes = await fetch(`${baseUrl}/api/setup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({
                    orgName: '가짜정신건강복지센터',
                    teams: [{ name: '증진팀', code: 'JJ' }],
                    admin: { username: 'admin', password: 'SetupAdmin99', name: '관리자' },
                }),
            });
            assert.equal(strongSetupRes.status, 200);
            const savedSettingsAfterStrong = JSON.parse(fs.readFileSync(path.join(tmpData, 'Settings.json'), 'utf8'));
            assert.equal(savedSettingsAfterStrong.setupCompleted, true);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpData, { recursive: true, force: true });
        }
    });

    it('verifies M-07 mail attachment restriction + audit logging, M-08 CORS PATCH + authorId comment ownership, and M-17 user password routes without retroactive lockout', async () => {
        assert.equal(validatePasswordPolicy('1234').valid, false);
        assert.equal(validatePasswordPolicy('abcdefgh').valid, false);
        assert.equal(validatePasswordPolicy('12345678').valid, false);
        assert.equal(validatePasswordPolicy('ValidPass1').valid, true);

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-h-live-'));
        const attDir = path.join(tmpData, 'attachments');
        fs.mkdirSync(path.join(attDir, 'mail-k1'), { recursive: true });
        fs.writeFileSync(path.join(attDir, 'mail-k1', '1_의뢰서.pdf'), '%PDF-FAKE');
        fs.writeFileSync(path.join(attDir, 'mail-k1', 'mail-body.txt'), '마스킹된 본문 900101-*******');
        fs.writeFileSync(path.join(attDir, 'mail-k1', 'mail-original.eml'), 'Subject: Fake Original');

        fs.writeFileSync(
            path.join(tmpData, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '테스트센터',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '회복팀', code: 'HB' },
                ],
            })
        );
        fs.writeFileSync(
            path.join(tmpData, 'Users.json'),
            JSON.stringify([
                { id: 'admin', username: 'admin', name: '관리자', password: hashPassword('AdminStrong123'), role: 'admin', status: 'active', team: '증진팀' },
                { id: 'counselor_a', username: 'counselor_a', name: '김동명', password: hashPassword('StaffPass123'), role: 'user', status: 'active', team: '증진팀' },
                { id: 'counselor_b', username: 'counselor_b', name: '김동명', password: hashPassword('StaffPass456'), role: 'user', status: 'active', team: '회복팀' },
                { id: 'legacy_short', username: 'legacy_short', name: '기존직원', password: hashPassword('1234'), role: 'user', status: 'active', team: '증진팀' },
            ])
        );
        fs.writeFileSync(
            path.join(tmpData, 'PendingReferrals.json'),
            JSON.stringify([
                {
                    id: 'mail_k1',
                    externalIdx: 'mail_k1',
                    source: 'mail',
                    name: '가짜내담자',
                    team: '증진팀',
                    assignedUserId: 'counselor_a',
                    assignee: '김동명',
                    attachments: [
                        { id: 'mail-k1/1_의뢰서.pdf', name: '의뢰서.pdf', url: '/attachments/mail-k1/1_%EC%9D%98%EB%A2%B0%EC%84%9C.pdf' },
                        { id: 'mail-k1/mail-body.txt', name: '[메일 본문].txt', url: '/attachments/mail-k1/mail-body.txt' },
                        { id: 'mail-k1/mail-original.eml', name: '[메일 원본].eml', url: '/attachments/mail-k1/mail-original.eml' },
                    ],
                },
            ])
        );

        const child = spawn('node', ['server.js'], {
            cwd: rootDir,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpData,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: path.join(tmpData, 'private-audio'),
                CORS_ALLOWED_ORIGINS: baseUrl,
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        const loginAs = async (username, password) => {
            const res = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username, password }),
            });
            const body = await res.json();
            const setCookie = res.headers.get('set-cookie') || '';
            return { status: res.status, cookie: setCookie.split(';')[0], body };
        };

        try {
            await waitForHealth(baseUrl);

            const preflightRes = await fetch(`${baseUrl}/api/users/counselor_a/voice-access`, {
                method: 'OPTIONS',
                headers: {
                    Origin: baseUrl,
                    'Access-Control-Request-Method': 'PATCH',
                },
            });
            assert.ok(preflightRes.status === 200 || preflightRes.status === 204);
            const allowMethods = preflightRes.headers.get('access-control-allow-methods') || '';
            assert.match(allowMethods, /PATCH/);

            const adminLogin = await loginAs('admin', 'AdminStrong123');
            assert.equal(adminLogin.status, 200);
            const loginA = await loginAs('counselor_a', 'StaffPass123');
            assert.equal(loginA.status, 200);
            const loginB = await loginAs('counselor_b', 'StaffPass456');
            assert.equal(loginB.status, 200);

            const legacyLogin = await loginAs('legacy_short', '1234');
            assert.equal(legacyLogin.status, 200);
            assert.equal(legacyLogin.body.passwordChangeRecommended, true);

            const weakCreate = await fetch(`${baseUrl}/api/users`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminLogin.cookie },
                body: JSON.stringify({ id: 'new_weak', name: '신규', password: '1234', role: 'user', team: '증진팀' }),
            });
            assert.equal(weakCreate.status, 400);

            const strongCreate = await fetch(`${baseUrl}/api/users`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminLogin.cookie },
                body: JSON.stringify({ id: 'new_strong', name: '신규', password: 'NewUserPass1', role: 'user', team: '증진팀' }),
            });
            assert.equal(strongCreate.status, 200);

            const weakReset = await fetch(`${baseUrl}/api/users/reset-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminLogin.cookie },
                body: JSON.stringify({ targetId: 'new_strong', newPassword: 'onlyletters' }),
            });
            assert.equal(weakReset.status, 400);

            const weakChange = await fetch(`${baseUrl}/api/users/change-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: legacyLogin.cookie },
                body: JSON.stringify({ userId: 'legacy_short', oldPassword: '1234', newPassword: '5678' }),
            });
            assert.equal(weakChange.status, 400);

            const strongChange = await fetch(`${baseUrl}/api/users/change-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: legacyLogin.cookie },
                body: JSON.stringify({ userId: 'legacy_short', oldPassword: '1234', newPassword: 'UpgradedPass88' }),
            });
            assert.equal(strongChange.status, 200);

            const freshLegacyLogin = await loginAs('legacy_short', 'UpgradedPass88');
            assert.equal(freshLegacyLogin.status, 200);

            const staffEmlRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-original.eml`, {
                headers: { Cookie: freshLegacyLogin.cookie },
            });
            assert.equal(staffEmlRes.status, 403);

            const staffBodyRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-body.txt`, {
                headers: { Cookie: freshLegacyLogin.cookie },
            });
            assert.equal(staffBodyRes.status, 403);

            const homonymBodyRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-body.txt`, {
                headers: { Cookie: loginB.cookie },
            });
            assert.equal(homonymBodyRes.status, 403);

            const assignedBodyRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-body.txt`, {
                headers: { Cookie: loginA.cookie },
            });
            assert.equal(assignedBodyRes.status, 200);

            const assignedEmlRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-original.eml`, {
                headers: { Cookie: loginA.cookie },
            });
            assert.equal(assignedEmlRes.status, 403);

            const adminEmlRes = await fetch(`${baseUrl}/attachments/mail-k1/mail-original.eml`, {
                headers: { Cookie: adminLogin.cookie },
            });
            assert.equal(adminEmlRes.status, 200);

            const logBulkRes = await fetch(`${baseUrl}/api/activity`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminLogin.cookie },
                body: JSON.stringify({
                    menu: '데이터 관리',
                    action: '일반의뢰 전체 JSON 백업',
                    details: 'referrals.json (15건)',
                }),
            });
            assert.equal(logBulkRes.status, 200);
            const activityListRes = await fetch(`${baseUrl}/api/activity?q=referrals.json`, {
                headers: { Cookie: adminLogin.cookie },
            });
            assert.equal(activityListRes.status, 200);
            const activityList = await activityListRes.json();
            assert.equal(
                Array.isArray(activityList.entries || activityList) &&
                    (activityList.entries || activityList).some((e) => e.action === '일반의뢰 전체 JSON 백업'),
                true
            );

            const dataPageSrc = fs.readFileSync(path.join(rootDir, 'components/data/DataManagementPage.tsx'), 'utf8');
            assert.match(dataPageSrc, /currentUser\?\.role === ["']admin["']/);
            assert.match(dataPageSrc, /apiClient\.logActivity/);
            const reportsPageSrc = fs.readFileSync(path.join(rootDir, 'components/reports/ReportsPage.tsx'), 'utf8');
            assert.match(reportsPageSrc, /currentUser\?\.role === ['"]admin['"]/);
            assert.match(reportsPageSrc, /apiClient\.logActivity/);

            const createCommentRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: loginA.cookie },
                body: JSON.stringify({ memberKey: 'reg:FAKE_M1', text: '수퍼비전 초안 코멘트' }),
            });
            assert.equal(createCommentRes.status, 200);
            const createdCommentJson = await createCommentRes.json();
            assert.equal(createdCommentJson.comment.author, '김동명');
            assert.equal(createdCommentJson.comment.authorId, 'counselor_a');
            const cid = createdCommentJson.comment.id;

            const homonymEditRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: loginB.cookie },
                body: JSON.stringify({ memberKey: 'reg:FAKE_M1', commentId: cid, text: '동명이인 변조 시도' }),
            });
            assert.equal(homonymEditRes.status, 403);

            const homonymDeleteRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: loginB.cookie },
                body: JSON.stringify({ memberKey: 'reg:FAKE_M1', commentId: cid }),
            });
            assert.equal(homonymDeleteRes.status, 403);

            const ownerEditRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: loginA.cookie },
                body: JSON.stringify({ memberKey: 'reg:FAKE_M1', commentId: cid, text: '작성자 본인 수정 완료' }),
            });
            assert.equal(ownerEditRes.status, 200);

            const adminDeleteRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminLogin.cookie },
                body: JSON.stringify({ memberKey: 'reg:FAKE_M1', commentId: cid }),
            });
            assert.equal(adminDeleteRes.status, 200);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpData, { recursive: true, force: true });
        }
    });
});
