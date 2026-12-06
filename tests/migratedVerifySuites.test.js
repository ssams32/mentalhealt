import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    SurveyKeyProvider,
    SurveyDecryptionService,
    SURVEY_ERROR_CODES,
} from '../server/survey/index.js';
import {
    formatKstDateTime,
    getNextKstPurgeTime,
    canAccessReferralAttachment,
    getKstDateRangeUtcBoundaries,
    getKstPresetDateStrings,
} from '../server/survey/kstUtils.js';
import {
    VOICE_CAPABILITIES,
    VOICE_RECORDING_AI_ACCESS,
    ONLINE_SURVEY_ACCESS,
    SURVEY_ASSIGNMENT_ACCESS,
    isPermissionFlagGranted,
    hasOnlineSurveyAccess,
    hasSurveyAssignmentAccess,
    hasVoiceAiAccess,
    getEffectiveVoiceCapabilities,
    hasVoiceCapability,
} from '../server/permissions/voiceCapabilities.js';
import {
    requireOnlineSurveyAccess,
    requireVoiceAiAccess,
    requireVoiceCapability,
} from '../server/permissions/permissionMiddleware.js';
import express from 'express';
import {
    generatePermanentStorageKey,
    generateQuarantineStorageKey,
    isSafePrivateStorageKey,
    resolveAndValidatePath,
    PrivateAudioStorage,
    PrivateAudioReconciliationService,
    STORAGE_RECONCILIATION_CHECKS,
} from '../server/audio-storage/index.js';
import {
    PrivateAudioAccessService,
    createAudioStreamingRouter,
    STREAMING_ERROR_CODES,
} from '../server/audio-streaming/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadFrontendModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrated-verify-ts-'));
    try {
        const stubFileSaver = path.join(tmpDir, 'fileSaverStub.mjs');
        fs.writeFileSync(stubFileSaver, 'export const saveAs = () => {};\n');

        const compile = (relPath) => {
            const raw = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
            const { outputText } = ts.transpileModule(raw, {
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2022,
                    moduleResolution: ts.ModuleResolutionKind.NodeNext,
                },
            });
            const rewritten = outputText
                .replace(/import\.meta\.env/g, '({ VITE_API_BASE_URL: "/api" })')
                .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, p) => `from '${p.endsWith('.mjs') ? p : `${p}.mjs`}'`)
                .replace(
                    /from\s+['"]xlsx['"]/g,
                    `from '${pathToFileURL(path.join(REPO_ROOT, 'node_modules/xlsx/xlsx.mjs')).href}'`
                )
                .replace(/from\s+['"]file-saver['"]/g, `from '${pathToFileURL(stubFileSaver).href}'`);

            const outPath = path.join(tmpDir, relPath.replace(/\.ts$/, '.mjs'));
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, rewritten);
            return outPath;
        };

        compile('types.ts');
        compile('utils/date.ts');
        compile('utils/excelSanitize.ts');
        compile('utils/clientIdentity.ts');
        const briefingPath = compile('utils/briefingUtils.ts');
        const apiClientPath = compile('services/apiClient.ts');

        const briefingUtils = await import(pathToFileURL(briefingPath).href);
        const apiClient = await import(pathToFileURL(apiClientPath).href);
        return { briefingUtils, apiClient };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const { briefingUtils, apiClient } = await loadFrontendModules();

describe('Survey encryption & PEM validation contracts (migrated from verify-encryption-contract & verify-staging-e2e)', () => {
    function buildEnvelope(payload, { pubKey, algorithm = 'AES-GCM-256/RSA-OAEP-SHA256', keyVersion = 'v1-2026', tamperTag = false, tamperKey = false, badIv = false }) {
        const dek = crypto.randomBytes(32);
        const iv = badIv ? crypto.randomBytes(8) : crypto.randomBytes(12);
        const cipherIv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', dek, badIv ? cipherIv : iv);
        const enc = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
        const tag = cipher.getAuthTag();
        if (tamperTag) tag[0] ^= 0xff;

        const wrappedKey = crypto.publicEncrypt(
            { key: pubKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
            dek
        );
        if (tamperKey) wrappedKey[0] ^= 0xff;

        return {
            submissionId: payload.submissionId,
            schemaVersion: 'v1.0',
            keyVersion,
            algorithm,
            iv: iv.toString('base64'),
            wrappedKey: wrappedKey.toString('base64'),
            ciphertext: Buffer.concat([enc, tag]).toString('base64'),
        };
    }

    it('decrypts canonical AES-GCM-256/RSA-OAEP-SHA256 envelope and rejects tampered tag, wrappedKey, IV, wrong key, bad algorithm, or invalid PEM', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-pem-'));
        try {
            const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
                modulusLength: 2048,
                publicKeyEncoding: { type: 'spki', format: 'pem' },
                privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
            });
            const pemPath = path.join(tmpDir, 'survey_private_key.pem');
            fs.writeFileSync(pemPath, privateKey, { mode: 0o600 });

            const keyProvider = new SurveyKeyProvider({ secretPath: pemPath });
            assert.equal(keyProvider.validateKeyFilePermissions(), true);
            const decryptor = new SurveyDecryptionService({ keyProvider });

            const samplePayload = {
                submissionId: 'sub-enc-001',
                contact: { clientName: '김복호', phone: '010-4444-5555' },
                assessmentId: 'phq-9',
            };

            const validEnv = buildEnvelope(samplePayload, { pubKey: publicKey });
            const decrypted = decryptor.decryptEnvelope(validEnv);
            assert.deepEqual(decrypted, samplePayload);

            assert.throws(
                () => decryptor.decryptEnvelope(buildEnvelope(samplePayload, { pubKey: publicKey, algorithm: 'AES-CBC' })),
                (err) => err.code === SURVEY_ERROR_CODES.UNSUPPORTED_ALGORITHM
            );

            assert.throws(
                () => decryptor.decryptEnvelope(buildEnvelope(samplePayload, { pubKey: publicKey, keyVersion: 'v0-unknown' })),
                (err) => err.code === SURVEY_ERROR_CODES.UNSUPPORTED_KEY_VERSION
            );

            for (const opts of [{ tamperTag: true }, { tamperKey: true }, { badIv: true }]) {
                assert.throws(
                    () => decryptor.decryptEnvelope(buildEnvelope(samplePayload, { pubKey: publicKey, ...opts })),
                    (err) =>
                        err.code === SURVEY_ERROR_CODES.CIPHERTEXT_AUTHENTICATION_FAILED &&
                        !err.message.includes('010-4444-5555') &&
                        !err.message.includes('BEGIN PRIVATE KEY')
                );
            }

            const otherPair = crypto.generateKeyPairSync('rsa', {
                modulusLength: 2048,
                publicKeyEncoding: { type: 'spki', format: 'pem' },
                privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
            });
            assert.throws(
                () => decryptor.decryptEnvelope(buildEnvelope(samplePayload, { pubKey: otherPair.publicKey })),
                (err) => err.code === SURVEY_ERROR_CODES.CIPHERTEXT_AUTHENTICATION_FAILED
            );

            const badPemPath = path.join(tmpDir, 'invalid.pem');
            fs.writeFileSync(badPemPath, 'not-a-valid-pem-key');
            const badProvider = new SurveyKeyProvider({ secretPath: badPemPath });
            assert.throws(
                () => badProvider.validateKeyFilePermissions(),
                (err) => err.code === SURVEY_ERROR_CODES.PRIVATE_KEY_UNAVAILABLE
            );
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe('Campaign URL & label helpers (migrated from verify-campaign-frontend)', () => {
    it('normalizes campaign distribution URLs and resolves campaign registration labels', () => {
        const { buildCampaignDistributionUrl, getCampaignLabelInfo } = apiClient;

        assert.equal(
            buildCampaignDistributionUrl('  sec-2026  ', 'https://survey.center.local/survey///'),
            'https://survey.center.local/survey?c=SEC-2026'
        );
        assert.equal(
            buildCampaignDistributionUrl('CAMP 2026+SPECIAL', 'https://survey.center.local/survey?theme=blue'),
            'https://survey.center.local/survey?theme=blue&c=CAMP%202026%2BSPECIAL'
        );
        assert.equal(
            buildCampaignDistributionUrl(
                'CAMP-SCALES',
                'https://survey.center.local/survey',
                ['phq-9', 'invalid-scale', 'ces-d']
            ),
            'https://survey.center.local/survey?c=CAMP-SCALES&scales=phq-9%2Cces-d'
        );
        assert.equal(buildCampaignDistributionUrl('', 'https://survey.center.local/survey'), '');
        assert.equal(buildCampaignDistributionUrl(null, 'https://survey.center.local/survey'), '');
        assert.equal(buildCampaignDistributionUrl('CAMP-01', ''), '');

        const reg = getCampaignLabelInfo({
            campaignCode: '  camp-01 ',
            campaignName: '가짜기업캠페인',
            campaignRegistrationStatus: 'REGISTERED',
        });
        assert.deepEqual(reg, {
            label: '가짜기업캠페인',
            code: 'CAMP-01',
            type: 'registered',
            isWarning: false,
        });

        const regFallback = getCampaignLabelInfo({
            campaignCode: 'CAMP-02',
            campaignName: '   ',
            campaignRegistrationStatus: 'REGISTERED',
        });
        assert.deepEqual(regFallback, {
            label: 'CAMP-02',
            code: 'CAMP-02',
            type: 'registered',
            isWarning: false,
        });

        const unreg = getCampaignLabelInfo({
            campaignCode: 'UNREG-99',
            campaignRegistrationStatus: 'UNREGISTERED',
        });
        assert.deepEqual(unreg, {
            label: '미등록 캠페인',
            code: 'UNREG-99',
            type: 'unregistered',
            isWarning: true,
        });

        const unspec = getCampaignLabelInfo({
            campaignCode: '   ',
            campaignRegistrationStatus: 'ABSENT',
        });
        assert.deepEqual(unspec, {
            label: '미지정',
            code: null,
            type: 'unspecified',
            isWarning: false,
        });
    });
});

describe('Briefing pure helpers (migrated from verify-briefing against real briefingUtils.ts)', () => {
    it('verifies ISP_NEED_LABELS, anonymizeMemberName, parseGoals, normalizeManagementCategory, getTargetFrequencyPerMonth, and evaluateSuitability', () => {
        assert.equal(briefingUtils.ISP_NEED_LABELS.length, 16);
        assert.equal(briefingUtils.ISP_NEED_LABELS[0], '자살·자해 및 타해 위험');

        assert.equal(briefingUtils.anonymizeMemberName('홍길동'), '홍00');
        assert.equal(briefingUtils.anonymizeMemberName('김00'), '김00');
        assert.equal(briefingUtils.anonymizeMemberName(''), '익00');

        const split = briefingUtils.parseGoals('<장기 목표> 지역사회 자립\n<단기 목표> 주 1회 외출');
        assert.equal(split.isSplit, true);
        assert.equal(split.longTermGoal, '지역사회 자립');
        assert.equal(split.shortTermGoal, '주 1회 외출');

        const single = briefingUtils.parseGoals('단일 목표 서술');
        assert.equal(single.isSplit, false);
        assert.equal(single.longTermGoal, '단일 목표 서술');
        assert.equal(single.shortTermGoal, '');

        assert.equal(briefingUtils.normalizeManagementCategory(' 집중 관리 '), '집중관리');
        assert.equal(briefingUtils.normalizeManagementCategory('유지관리군'), '유지관리');
        assert.equal(briefingUtils.normalizeManagementCategory('일시'), '일시관리');
        assert.equal(briefingUtils.normalizeManagementCategory(null), '미분류');

        assert.equal(briefingUtils.getTargetFrequencyPerMonth('집중관리'), 4);
        assert.equal(briefingUtils.getTargetFrequencyPerMonth('유지관리'), 1);
        assert.equal(briefingUtils.getTargetFrequencyPerMonth('일시관리'), 1);
        assert.equal(briefingUtils.getTargetFrequencyPerMonth('미분류'), 0);

        const makeSessions = (dates, extra = {}) =>
            dates.map((date, idx) => ({
                id: `sess-${idx}`,
                date,
                category: 'individual',
                counselor: '김상담',
                content: '가짜 상담 내용',
                ...extra,
            }));

        const suitAdequate = briefingUtils.evaluateSuitability({
            managementCategory: '집중관리',
            establishedDateStr: '2026-04-05',
            dateRange: { start: '2026-01-01', end: '2026-06-30' },
            today: new Date('2026-07-01T00:00:00.000Z'),
            sessions: [
                ...makeSessions([
                    '2026-04-06', '2026-04-13', '2026-04-20', '2026-04-27',
                    '2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25',
                    '2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22',
                ]),
                ...makeSessions(['2026-06-29'], { absent: true }),
            ],
        });
        assert.equal(suitAdequate.suitability, '적정');
        assert.equal(suitAdequate.totalTargetMonths, 3);
        assert.equal(suitAdequate.achievedMonthsCount, 3);
        assert.equal(suitAdequate.achievementRate, 1);
        assert.equal(suitAdequate.isExcessive, false);

        const suitInsufficient = briefingUtils.evaluateSuitability({
            managementCategory: '집중관리',
            establishedDateStr: '2026-04-01',
            dateRange: { start: '2026-04-01', end: '2026-06-30' },
            today: new Date('2026-07-01T00:00:00.000Z'),
            sessions: makeSessions(['2026-04-10', '2026-05-10']),
        });
        assert.equal(suitInsufficient.suitability, '부족');
        assert.equal(suitInsufficient.achievedMonthsCount, 0);

        const suitNone = briefingUtils.evaluateSuitability({
            managementCategory: '유지관리',
            establishedDateStr: '2026-04-01',
            dateRange: { start: '2026-04-01', end: '2026-06-30' },
            sessions: makeSessions(['2026-05-01'], { absent: true }),
        });
        assert.equal(suitNone.suitability, '개입없음');

        const suitExcluded = briefingUtils.evaluateSuitability({
            managementCategory: '미분류',
            dateRange: { start: '2026-04-01', end: '2026-06-30' },
            sessions: makeSessions(['2026-05-01']),
        });
        assert.equal(suitExcluded.suitability, '판정제외');
    });
});

describe('Online survey & Voice AI permission matrix (migrated from verify-account-permission-matrix & verify-voice-recording-ai-access)', () => {
    function runMiddleware(mw, auth) {
        let statusCode = 200;
        let nextCalled = false;
        const req = { auth };
        const res = {
            status(c) {
                statusCode = c;
                return this;
            },
            json() {
                return this;
            },
        };
        mw(req, res, () => {
            nextCalled = true;
        });
        return { statusCode, nextCalled };
    }

    it('evaluates tolerant permission flags and enforces default-deny across admin, dual, survey-only, voice-only, inactive, and unauthenticated callers', () => {
        assert.equal(isPermissionFlagGranted(true), true);
        assert.equal(isPermissionFlagGranted('TRUE'), true);
        assert.equal(isPermissionFlagGranted('1'), true);
        assert.equal(isPermissionFlagGranted('false'), false);
        assert.equal(isPermissionFlagGranted(0), false);

        const admin = { id: 'a1', role: 'admin', status: 'active', team: '증진팀' };
        const dualUser = {
            id: 'u-dual',
            role: 'user',
            status: 'active',
            team: '증진팀',
            permissions: {
                [ONLINE_SURVEY_ACCESS]: true,
                [SURVEY_ASSIGNMENT_ACCESS]: 'true',
                [VOICE_RECORDING_AI_ACCESS]: 1,
            },
        };
        const surveyOnly = {
            id: 'u-survey',
            role: 'user',
            status: 'active',
            team: '증진팀',
            permissions: { [ONLINE_SURVEY_ACCESS]: true, [VOICE_RECORDING_AI_ACCESS]: false },
        };
        const inactiveAdmin = { id: 'a-off', role: 'admin', status: 'inactive', team: '증진팀' };
        const teamlessManager = {
            id: 'm-noteam',
            role: 'manager',
            status: 'active',
            team: '',
            permissions: { [VOICE_RECORDING_AI_ACCESS]: true },
        };

        assert.equal(hasOnlineSurveyAccess(admin), true);
        assert.equal(hasVoiceAiAccess(admin), true);
        assert.equal(hasSurveyAssignmentAccess(dualUser), true);
        assert.equal(hasVoiceCapability(admin, VOICE_CAPABILITIES.MANAGE_SETTINGS), true);
        assert.equal(hasVoiceCapability(dualUser, VOICE_CAPABILITIES.PLAY_AUDIO), true);
        assert.equal(hasVoiceCapability(dualUser, VOICE_CAPABILITIES.MANAGE_SETTINGS), false);
        assert.equal(getEffectiveVoiceCapabilities(surveyOnly).length, 0);
        assert.equal(getEffectiveVoiceCapabilities(inactiveAdmin).length, 0);
        assert.equal(getEffectiveVoiceCapabilities(teamlessManager).length, 0);

        const surveyGuard = requireOnlineSurveyAccess();
        const voiceGuard = requireVoiceAiAccess();
        const manageGuard = requireVoiceCapability(VOICE_CAPABILITIES.MANAGE_SETTINGS);

        assert.equal(runMiddleware(surveyGuard, null).statusCode, 401);
        assert.equal(runMiddleware(surveyGuard, inactiveAdmin).statusCode, 403);
        assert.equal(runMiddleware(surveyGuard, surveyOnly).nextCalled, true);
        assert.equal(runMiddleware(voiceGuard, surveyOnly).statusCode, 403);
        assert.equal(runMiddleware(voiceGuard, dualUser).nextCalled, true);
        assert.equal(runMiddleware(manageGuard, dualUser).statusCode, 403);
        assert.equal(runMiddleware(manageGuard, admin).nextCalled, true);
    });
});

describe('KST date boundaries, referral attachment auth, and private audio storage keys', () => {
    it('formats KST timestamps without shifting date-only strings, computes 03:30 KST purge UTC time, and enforces attachment ownership', () => {
        assert.equal(formatKstDateTime('1990-05-15', 'date'), '1990-05-15');
        assert.equal(formatKstDateTime('1990-05-15', 'detail'), '1990년 5월 15일');
        assert.equal(formatKstDateTime('2026-01-15T15:30:00.000Z', 'list'), '2026-01-16 00:30');

        const nextPurge = getNextKstPurgeTime(new Date('2026-05-10T00:00:00.000Z'));
        assert.equal(nextPurge.toISOString(), '2026-05-10T18:30:00.000Z');

        const bounds = getKstDateRangeUtcBoundaries('2026-05-01', '2026-05-01');
        assert.equal(bounds.startUtcIso, '2026-04-30T15:00:00.000Z');
        assert.equal(bounds.endUtcIso, '2026-05-01T14:59:59.999Z');
        assert.throws(() => getKstDateRangeUtcBoundaries('2026-05-10', '2026-05-01'), /시작일/);

        const preset = getKstPresetDateStrings('today', new Date('2026-05-01T16:00:00.000Z'));
        assert.deepEqual(preset, { fromDate: '2026-05-02', toDate: '2026-05-02' });

        assert.equal(
            canAccessReferralAttachment({
                authUser: { id: 'staff-1', role: 'user', status: 'active' },
                referral: { referralId: 'r1', assignedStaffId: 'staff-1' },
            }).allowed,
            true
        );
        assert.equal(
            canAccessReferralAttachment({
                authUser: { id: 'staff-2', role: 'user', status: 'active' },
                referral: { referralId: 'r1', assignedStaffId: 'staff-1' },
            }).allowed,
            false
        );
        assert.equal(
            canAccessReferralAttachment({
                authUser: { id: 'staff-1', role: 'user', status: 'active' },
                referral: { referralId: 'r-legacy' },
            }).allowed,
            false
        );
    });

    it('generates confined private-audio/quarantine storage keys and rejects traversal, Windows drive paths, and disallowed extensions', () => {
        const permKey = generatePermanentStorageKey('call_001', 'mp3', new Date('2026-09-15T00:00:00.000Z'));
        assert.equal(isSafePrivateStorageKey(permKey), true);

        const quarKey = generateQuarantineStorageKey('intake_001', new Date('2026-09-15T00:00:00.000Z'));
        assert.equal(isSafePrivateStorageKey(quarKey), true);

        for (const unsafe of [
            '../etc/passwd',
            'private-audio/2026/09/../call_001/obj.mp3',
            'C:\\Users\\admin\\audio.mp3',
            'private-audio\\2026\\09\\call_001\\obj.mp3',
            'private-audio/2026/09/call_001/obj.exe',
        ]) {
            assert.equal(isSafePrivateStorageKey(unsafe), false);
            assert.throws(() => resolveAndValidatePath('/var/app/storage', unsafe));
        }

        const resolved = resolveAndValidatePath('/var/app/storage/private-audio', permKey);
        assert.equal(resolved.resolvedPath.startsWith('/var/app/storage/private-audio/2026/09/call_001/'), true);
        assert.equal(resolved.resolvedPath.includes('/private-audio/private-audio/'), false);
    });

    it('streams full and HTTP Range audio, blocks symlinks and cross-team access, and detects tampered hashes in reconciliation', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-stream-reconcile-'));
        try {
            const privateRoot = path.join(tmpRoot, 'private-audio');
            const tempRoot = path.join(tmpRoot, 'temp-audio');
            fs.mkdirSync(privateRoot, { recursive: true });
            fs.mkdirSync(tempRoot, { recursive: true });

            const validKey = generatePermanentStorageKey('call_ok_1', 'mp3', new Date('2026-09-15T00:00:00.000Z'));
            const symlinkKey = generatePermanentStorageKey('call_sym_1', 'mp3', new Date('2026-09-15T00:00:00.000Z'));
            const missingKey = generatePermanentStorageKey('call_miss_1', 'mp3', new Date('2026-09-15T00:00:00.000Z'));

            const validPath = resolveAndValidatePath(tmpRoot, validKey).resolvedPath;
            const symlinkPath = resolveAndValidatePath(tmpRoot, symlinkKey).resolvedPath;
            fs.mkdirSync(path.dirname(validPath), { recursive: true });
            fs.mkdirSync(path.dirname(symlinkPath), { recursive: true });

            const mp3Payload = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'), Buffer.from('0123456789ABCDEF')]);
            fs.writeFileSync(validPath, mp3Payload);
            const secretTarget = path.join(tmpRoot, 'outside-secret.txt');
            fs.writeFileSync(secretTarget, 'secret-data');
            fs.symlinkSync(secretTarget, symlinkPath);

            const expectedHash = crypto.createHash('sha256').update(mp3Payload).digest('hex');
            const calls = new Map([
                [
                    'call_ok_1',
                    {
                        id: 'call_ok_1',
                        storagePromotionStatus: 'linked',
                        storageKey: validKey,
                        fileSize: mp3Payload.length,
                        contentHash: expectedHash,
                        verifiedFormat: 'mp3',
                        assignedDepartmentId: 'DEPT_PROMOTION',
                        assignedUserId: 'staff-jj',
                        processingStatus: 'completed',
                    },
                ],
                [
                    'call_sym_1',
                    {
                        id: 'call_sym_1',
                        storagePromotionStatus: 'linked',
                        storageKey: symlinkKey,
                        fileSize: 11,
                        verifiedFormat: 'mp3',
                        assignedDepartmentId: 'DEPT_PROMOTION',
                        assignedUserId: 'staff-jj',
                        processingStatus: 'completed',
                    },
                ],
                [
                    'call_miss_1',
                    {
                        id: 'call_miss_1',
                        storagePromotionStatus: 'linked',
                        storageKey: missingKey,
                        fileSize: 20,
                        verifiedFormat: 'mp3',
                        assignedDepartmentId: 'DEPT_PROMOTION',
                        assignedUserId: 'staff-jj',
                        processingStatus: 'completed',
                    },
                ],
            ]);

            const accessService = new PrivateAudioAccessService({ storageRoot: tmpRoot });
            const actors = {
                admin: { id: 'admin-1', role: 'admin', status: 'active', team: '증진팀' },
                otherTeam: {
                    id: 'mgr-hb',
                    role: 'manager',
                    status: 'active',
                    team: '회복팀',
                    permissions: { [VOICE_RECORDING_AI_ACCESS]: true },
                },
            };

            const app = express();
            app.use(
                '/api/voice-calls',
                createAudioStreamingRouter({
                    requireAuth: (req, res, next) => {
                        const actorKey = req.headers['x-actor'];
                        if (!actorKey || !actors[actorKey]) return res.status(401).json({ error: 'unauth' });
                        req.auth = actors[actorKey];
                        next();
                    },
                    voiceCallRepository: {
                        findById: (id) => calls.get(id) || null,
                        list: () => [...calls.values()],
                    },
                    privateAudioAccessService: accessService,
                    voiceAccessAuthorizer: {
                        authorize: async () => ({ allowed: true }),
                    },
                })
            );

            const srv = await new Promise((resolve) => {
                const s = app.listen(0, '127.0.0.1', () => resolve(s));
            });
            const baseUrl = `http://127.0.0.1:${srv.address().port}`;

            try {
                const fullRes = await fetch(`${baseUrl}/api/voice-calls/call_ok_1/audio`, {
                    headers: { 'x-actor': 'admin' },
                });
                assert.equal(fullRes.status, 200);
                assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
                assert.match(fullRes.headers.get('cache-control') || '', /no-store/);
                const fullBytes = Buffer.from(await fullRes.arrayBuffer());
                assert.deepEqual(fullBytes, mp3Payload);

                const rangeRes = await fetch(`${baseUrl}/api/voice-calls/call_ok_1/audio`, {
                    headers: { 'x-actor': 'admin', Range: 'bytes=10-15' },
                });
                assert.equal(rangeRes.status, 206);
                assert.equal(rangeRes.headers.get('content-range'), `bytes 10-15/${mp3Payload.length}`);
                const sliceBytes = Buffer.from(await rangeRes.arrayBuffer());
                assert.equal(sliceBytes.toString('utf8'), '012345');

                const badRange = await fetch(`${baseUrl}/api/voice-calls/call_ok_1/audio`, {
                    headers: { 'x-actor': 'admin', Range: 'bytes=999-1000' },
                });
                assert.equal(badRange.status, 416);

                const symRes = await fetch(`${baseUrl}/api/voice-calls/call_sym_1/audio`, {
                    headers: { 'x-actor': 'admin' },
                });
                assert.equal(symRes.status, 403);
                const symBody = await symRes.json();
                assert.equal(symBody.error.code, STREAMING_ERROR_CODES.AUDIO_FILE_IS_SYMLINK);
                assert.equal(JSON.stringify(symBody).includes(tmpRoot), false);

                const missRes = await fetch(`${baseUrl}/api/voice-calls/call_miss_1/audio`, {
                    headers: { 'x-actor': 'admin' },
                });
                assert.equal(missRes.status, 404);
                const missBody = await missRes.json();
                assert.equal(JSON.stringify(missBody).includes(tmpRoot), false);

                const crossTeamRes = await fetch(`${baseUrl}/api/voice-calls/call_ok_1/audio`, {
                    headers: { 'x-actor': 'otherTeam' },
                });
                assert.equal(crossTeamRes.status, 404);
            } finally {
                await new Promise((resolve) => srv.close(resolve));
            }

            fs.writeFileSync(validPath, Buffer.concat([mp3Payload.subarray(0, mp3Payload.length - 1), Buffer.from('Z')]));
            const audioStorage = new PrivateAudioStorage({
                privateAudioRoot: privateRoot,
                temporaryAudioRoot: tempRoot,
                minimumFreeSpaceBytes: 1024,
            });
            const reconciler = new PrivateAudioReconciliationService({
                voiceCallRepo: { list: () => [calls.get('call_ok_1')] },
                audioStorage,
            });
            const audit = await reconciler.runReconciliation();
            assert.equal(
                audit.issues.some((i) => i.checkCode === STORAGE_RECONCILIATION_CHECKS.STORAGE_HASH_MISMATCH),
                true
            );
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
