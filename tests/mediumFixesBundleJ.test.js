import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    AUDIT_STORAGE_FILE,
    AUDIT_HEAD_STORAGE_FILE,
    AUDIT_EVENT_TYPES,
    AUDIT_ACTOR_TYPES,
    AUDIT_OUTCOMES,
    AuditRepository,
} from '../server/audit/index.js';
import { PrivateAudioStorage } from '../server/audio-storage/privateAudioStorage.js';
import {
    JoyCallIntakeCoordinator,
    JoyCallIntakeRepository,
    JoyCallIntakeError,
} from '../server/joycall-intake/index.js';
import {
    JOB_STATUS,
    JOB_TYPES,
    JOB_ERROR_CODES,
    VoiceCallJobRepository,
    VoiceCallWorkerRunner,
} from '../server/jobs/index.js';
import {
    ACCESS_SCOPE_TYPE,
    VOICE_ACCESS_CAPABILITIES,
    VoiceAccessRepository,
    VoiceAccessHistoryRepository,
    VoiceAccessAuthorizer,
    VoiceAccessService,
} from '../server/voice-access/index.js';
import {
    TRANSFER_STATUS,
    JoyCallSyncAgent,
    JoyCallTransferManifest,
    JoyCallSingleInstanceGuard,
    runJoyCallSyncCli,
} from '../agent/joycall-sync/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function createSyntheticWavBuffer(sampleCount = 600, seed = 1) {
    const dataSize = sampleCount * 2;
    const buffer = Buffer.alloc(44 + dataSize);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(16000, 24);
    buffer.writeUInt32LE(32000, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < sampleCount; i++) {
        buffer.writeInt16LE(((i + seed) % 180) * 90, 44 + i * 2);
    }
    return buffer;
}

function transpileTsFile(relPath, outDir, outName, rewrites = []) {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    let { outputText } = ts.transpileModule(src, {
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
        },
    });
    for (const [from, to] of rewrites) {
        outputText = outputText.replaceAll(from, to);
    }
    const target = path.join(outDir, outName);
    fs.writeFileSync(target, outputText, 'utf8');
    return target;
}

describe('Bundle J — M-03 dead code, unimplemented API routes, and unused dependencies removal', () => {
    it('removes dead modules, cleans tsconfig/App/apiClient references, and keeps package.json + package-lock.json in sync', () => {
        const removedPaths = [
            'services/authService.ts',
            'hooks/useEssentialData.ts',
            'components/isp-analyzer/ISPAnalyzerPage.tsx',
            'components/calendar/CalendarTodoPage.tsx',
            'components/antigravity',
        ];
        for (const rel of removedPaths) {
            assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} must be removed`);
        }

        const apiSource = fs.readFileSync(path.join(REPO_ROOT, 'services/apiClient.ts'), 'utf8');
        for (const token of ['/todos', '/calendar', '/ai/gemini', 'getTodos', 'getCalendarEvents', 'callGeminiApi']) {
            assert.equal(apiSource.includes(token), false, `apiClient.ts must not contain ${token}`);
        }

        const appSource = fs.readFileSync(path.join(REPO_ROOT, 'App.tsx'), 'utf8');
        assert.equal(appSource.includes('AntiGravityDashboard'), false);
        assert.equal(appSource.includes("case 'antiGravity'"), false);

        const tsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'));
        assert.equal(
            (tsconfig.exclude || []).some((entry) => String(entry).includes('antigravity')),
            false,
            'tsconfig.json exclude must not retain antigravity entries',
        );

        const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
        const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
        const depNames = Object.keys(pkg.dependencies || {});
        assert.equal(depNames.some((d) => d.startsWith('@tiptap/')), false);
        assert.equal(depNames.some((d) => d.startsWith('@fullcalendar/')), false);
        assert.equal(depNames.includes('tippy.js'), false);
        assert.equal(depNames.includes('uuid'), false);
        assert.deepEqual(lock.packages?.['']?.dependencies || {}, pkg.dependencies || {});
    });
});

describe('Bundle J — M-04 unmounted backend subsystems integrity (unit contracts without server.js wiring)', () => {
    it('AuditRepository avoids .json.json double extension and does not collide with plain-array AuditEntries.json', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_audit_'));
        try {
            const plainAuditPath = path.join(tempDir, 'AuditEntries.json');
            fs.writeFileSync(plainAuditPath, JSON.stringify([{ id: 'plain_1', eventType: 'LEGACY_PLAIN' }]), 'utf8');

            const getData = (name, fallback) => {
                const filePath = path.join(tempDir, `${name}.json`);
                if (!fs.existsSync(filePath)) return fallback;
                return JSON.parse(fs.readFileSync(filePath, 'utf8'));
            };
            const persistData = async (name, data) => {
                const filePath = path.join(tempDir, `${name}.json`);
                fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
                return true;
            };

            assert.equal(AUDIT_STORAGE_FILE.endsWith('.json'), false);
            assert.equal(AUDIT_HEAD_STORAGE_FILE.endsWith('.json'), false);

            const repo = new AuditRepository(getData, persistData, { dataDir: tempDir });
            const appended = await repo.appendEvent({
                eventType: AUDIT_EVENT_TYPES.AUTH_LOGIN_SUCCEEDED,
                actorType: AUDIT_ACTOR_TYPES.USER,
                actorId: 'fake_user_01',
                resourceType: 'session',
                resourceId: 'sess_fake_01',
                outcome: AUDIT_OUTCOMES.SUCCESS,
                occurredAt: new Date().toISOString(),
            });

            assert.equal(appended.sequence, 1);
            assert.equal(fs.existsSync(path.join(tempDir, `${AUDIT_STORAGE_FILE}.json`)), true);
            assert.equal(fs.existsSync(path.join(tempDir, `${AUDIT_HEAD_STORAGE_FILE}.json`)), true);
            assert.equal(fs.existsSync(path.join(tempDir, `${AUDIT_STORAGE_FILE}.json.json`)), false);
            assert.equal(fs.existsSync(path.join(tempDir, 'AuditEntries.json.json')), false);

            const plainAfter = JSON.parse(fs.readFileSync(plainAuditPath, 'utf8'));
            assert.equal(plainAfter.length, 1);
            assert.equal(plainAfter[0].id, 'plain_1');
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('JoyCallIntakeCoordinator blocks path traversal/absolute/symlink escapes and stores via PrivateAudioStorage.storeAudioFile', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_joycall_intake_'));
        try {
            const nasDir = path.join(tempDir, 'nas_incoming');
            const outsideDir = path.join(tempDir, 'outside');
            const privateRoot = path.join(tempDir, 'private-audio');
            const tempAudioRoot = path.join(tempDir, 'temp-audio');
            fs.mkdirSync(nasDir, { recursive: true });
            fs.mkdirSync(outsideDir, { recursive: true });
            fs.mkdirSync(privateRoot, { recursive: true });
            fs.mkdirSync(tempAudioRoot, { recursive: true });

            const wavBuf = createSyntheticWavBuffer(800, 7);
            const outsideWav = path.join(outsideDir, 'secret_outside.wav');
            fs.writeFileSync(outsideWav, wavBuf);
            const symlinkInside = path.join(nasDir, 'linked_escape.wav');
            fs.symlinkSync(outsideWav, symlinkInside);

            let storedCalls = [];
            const callRepo = new JoyCallIntakeRepository(
                () => storedCalls,
                (next) => { storedCalls = next; },
            );
            const privateStorage = new PrivateAudioStorage({
                privateAudioRoot: privateRoot,
                temporaryAudioRoot: tempAudioRoot,
                minimumFreeSpaceBytes: 1024,
            });
            const coordinator = new JoyCallIntakeCoordinator({
                nasIncomingDir: nasDir,
                privateAudioStorage: privateStorage,
                repository: callRepo,
            });

            for (const malicious of ['../outside/secret_outside.wav', '..\\outside\\secret_outside.wav', outsideWav, 'sub/nested.wav', 'linked_escape.wav']) {
                await assert.rejects(
                    () => coordinator.processFile(malicious),
                    (err) => err instanceof JoyCallIntakeError && err.code === 'INVALID_SOURCE',
                    `Expected INVALID_SOURCE for ${malicious}`,
                );
            }

            const validNasFile = path.join(nasDir, 'valid_intake_01.wav');
            fs.writeFileSync(validNasFile, wavBuf);
            const res = await coordinator.processFile('valid_intake_01.wav');
            assert.equal(res.status, 'ACCEPTED');
            assert.equal(fs.existsSync(validNasFile), true, 'NAS source file must remain untouched');

            const savedCall = callRepo.findById(res.voiceCallId);
            assert.ok(savedCall);
            assert.match(savedCall.storageKey, /^private-audio\/\d{4}\/\d{2}\/call_jc_/);
            const storedDiskPath = path.join(tempDir, savedCall.storageKey);
            assert.equal(fs.existsSync(storedDiskPath), true);
            assert.equal(fs.statSync(storedDiskPath).size, wavBuf.length);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('VoiceCallJobRepository fixes findByIdempotencyKey, unblocks max-attempt blocked jobs without wedging queue, and WorkerRunner uses post-handler timestamps', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_jobs_'));
        try {
            let store = [];
            const repo = new VoiceCallJobRepository(
                (_name, fallback) => (store.length ? JSON.parse(JSON.stringify(store)) : fallback),
                async (_name, next) => {
                    store = JSON.parse(JSON.stringify(next));
                    return true;
                },
                { dataDir: tempDir, enableSyntheticJobTypes: true },
            );

            const jobA = await repo.createJob({
                callId: 'call_idemp_001',
                jobType: JOB_TYPES.SYNTHETIC_TEST,
                maxAttempts: 1,
            });
            const foundByKey = repo.findByIdempotencyKey(jobA.idempotencyKey);
            assert.ok(foundByKey, 'findByIdempotencyKey must match job.idempotencyKey');
            assert.equal(foundByKey.id, jobA.id);
            assert.equal(repo.findByIdempotencyKey(jobA.id), null);

            const runner = new VoiceCallWorkerRunner({
                repository: repo,
                workerId: 'worker_bundle_j',
            });

            let shouldBlock = true;
            runner.registerHandler(JOB_TYPES.SYNTHETIC_TEST, async () => {
                await new Promise((r) => setTimeout(r, 40));
                if (shouldBlock) {
                    const err = new Error('Provider temporarily unconfigured');
                    err.code = JOB_ERROR_CODES.AI_SERVICE_UNCONFIGURED;
                    throw err;
                }
                return { resultReference: { safeResultCode: 'UNBLOCKED_OK' } };
            });

            const firstRun = await runner.runOnce();
            assert.equal(firstRun.outcome, 'BLOCKED');
            const blockedState = repo.findById(jobA.id);
            assert.equal(blockedState.status, JOB_STATUS.BLOCKED);
            assert.equal(blockedState.attemptCount, 1);

            const unblocked = await repo.unblockJob({ jobId: jobA.id });
            assert.equal(unblocked.status, JOB_STATUS.QUEUED);
            assert.equal(unblocked.attemptCount, 1);
            assert.equal(unblocked.maxAttempts, 2);

            shouldBlock = false;
            const beforeSecondRunMs = Date.now();
            const secondRun = await runner.runOnce();
            assert.equal(secondRun.outcome, 'COMPLETED');

            const completedState = repo.findById(jobA.id);
            assert.equal(completedState.status, JOB_STATUS.COMPLETED);
            assert.equal(completedState.attemptCount, 2);
            const startedMs = new Date(completedState.startedAt).getTime();
            const completedMs = new Date(completedState.completedAt).getTime();
            assert.ok(completedMs >= startedMs + 25, `completedAt (${completedMs}) must reflect post-handler time after startedAt (${startedMs})`);
            assert.ok(completedMs >= beforeSecondRunMs);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('VoiceAccessAuthorizer grants voice_call.upload to authorized admin/manager and VoiceAccessRepository allows new grant after prior grant expires', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_voice_access_'));
        try {
            const grantRepo = new VoiceAccessRepository({ dataDir: tempDir });
            const historyRepo = new VoiceAccessHistoryRepository({ dataDir: tempDir });
            const authorizer = new VoiceAccessAuthorizer({ voiceAccessRepo: grantRepo });
            const service = new VoiceAccessService({
                voiceAccessRepo: grantRepo,
                voiceAccessHistoryRepo: historyRepo,
                voiceAccessAuthorizer: authorizer,
                config: { enabled: true, bootstrapAdminUserId: 'admin_boot_01' },
            });

            const adminActor = { id: 'admin_boot_01', role: 'admin', status: 'active' };
            const managerActor = {
                id: 'mgr_voice_01',
                role: 'manager',
                team: '회복팀',
                status: 'active',
                permissions: { VOICE_RECORDING_AI_ACCESS: true },
            };
            const staffActor = {
                id: 'staff_voice_01',
                role: 'user',
                team: '회복팀',
                status: 'active',
                permissions: { VOICE_RECORDING_AI_ACCESS: true },
            };

            await service.createInitialBootstrapGrant(adminActor, {
                userId: adminActor.id,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.MANAGE_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.UPLOAD,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.ALL },
            });

            const adminUploadAuth = await authorizer.authorize(adminActor, VOICE_ACCESS_CAPABILITIES.UPLOAD);
            assert.equal(adminUploadAuth.allowed, true);
            const adminSummary = await service.getSafeAccessSummary(adminActor);
            assert.equal(adminSummary.canUpload, true);

            await service.createGrant(adminActor, {
                userId: managerActor.id,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.UPLOAD,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.DEPARTMENT, departmentId: '회복팀' },
                expiresAt: new Date(Date.now() - 60_000).toISOString(),
            });

            const expiredCheck = await authorizer.canAccessVoiceSystem(managerActor);
            assert.equal(expiredCheck.allowed, false);
            assert.equal(expiredCheck.reason, 'GRANT_EXPIRED');

            const renewedGrant = await service.createGrant(adminActor, {
                userId: managerActor.id,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.UPLOAD,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.DEPARTMENT, departmentId: '회복팀' },
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            });
            assert.ok(renewedGrant.id);

            const mgrUploadAuth = await authorizer.authorize(managerActor, VOICE_ACCESS_CAPABILITIES.UPLOAD);
            assert.equal(mgrUploadAuth.allowed, true);

            await service.createGrant(adminActor, {
                userId: staffActor.id,
                capabilities: [
                    VOICE_ACCESS_CAPABILITIES.SYSTEM_ACCESS,
                    VOICE_ACCESS_CAPABILITIES.UPLOAD,
                    VOICE_ACCESS_CAPABILITIES.VIEW,
                ],
                scope: { type: ACCESS_SCOPE_TYPE.ASSIGNED_ONLY },
            });
            const staffUploadAuth = await authorizer.authorize(staffActor, VOICE_ACCESS_CAPABILITIES.UPLOAD);
            assert.equal(staffUploadAuth.allowed, false, 'Regular user role must not gain upload capability');
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('JoyCallSyncAgent handles SKIPPED_DUPLICATE in manifest, redacts phone filenames, recovers reboot/PID-reused locks, and supports CLI entrypoint', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_joycall_sync_'));
        try {
            const sourceDir = path.join(tempDir, 'source');
            const nasDir = path.join(tempDir, 'nas');
            const stateDir = path.join(tempDir, 'state');
            fs.mkdirSync(sourceDir, { recursive: true });
            fs.mkdirSync(nasDir, { recursive: true });
            fs.mkdirSync(stateDir, { recursive: true });

            const manifestPath = path.join(stateDir, 'joycall_transfer_manifest.json');
            const wavBuf = createSyntheticWavBuffer(700, 11);
            const phoneFilename = '20261206_010-1234-5678_inbound.wav';
            fs.writeFileSync(path.join(sourceDir, phoneFilename), wavBuf);
            fs.writeFileSync(path.join(nasDir, phoneFilename), wavBuf);

            let transferCalls = 0;
            const agent = new JoyCallSyncAgent({
                sourceDir,
                nasIncomingDir: nasDir,
                stateDir,
                manifestFilePath: manifestPath,
                quietPeriodMs: 0,
                stabilityChecksRequired: 1,
            });
            const origTransfer = agent.transfer.transferFile.bind(agent.transfer);
            agent.transfer.transferFile = async (...args) => {
                transferCalls++;
                return origTransfer(...args);
            };

            const t0 = Date.now() + 10_000;
            const firstSync = await agent.syncOnce(t0);
            assert.equal(firstSync.results[0].status, 'SKIPPED_DUPLICATE_NAS');
            assert.equal(transferCalls, 1);

            const secondSync = await agent.syncOnce(t0 + 5_000);
            assert.equal(secondSync.results[0].status, 'SKIPPED_DUPLICATE_HASH');
            assert.equal(transferCalls, 1, 'SKIPPED_DUPLICATE must be recognized by hasCompletedHash without re-transferring');

            const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
            assert.equal(manifestRaw.includes('010-1234-5678'), false);
            assert.equal(manifestRaw.includes('1234-5678'), false);

            const manifest = new JoyCallTransferManifest(manifestPath);
            manifest.recordFailure(
                {
                    filename: '01098765432.wav',
                    sha256: crypto.randomBytes(32).toString('hex'),
                    sizeBytes: 512,
                },
                'Simulated network error',
                'TRANSFER_FAILED',
            );
            const manifestAfterFail = fs.readFileSync(manifestPath, 'utf8');
            assert.equal(manifestAfterFail.includes('01098765432'), false);
            assert.equal(manifest.hasCompletedHash(firstSync.results[0].sha256), true);

            const rebootLockFile = path.join(stateDir, 'reboot_stale.lock');
            fs.writeFileSync(
                rebootLockFile,
                JSON.stringify({
                    schemaVersion: 2,
                    pid: process.pid,
                    agentInstanceId: 'inst_before_reboot',
                    startedAt: new Date(Date.now() - 3_600_000).toISOString(),
                    executableIdentity: 'node',
                }),
                'utf8',
            );
            const guardAfterReboot = new JoyCallSingleInstanceGuard({
                stateDir,
                lockFilename: 'reboot_stale.lock',
                uptimeSecFn: () => 30,
            });
            assert.equal(guardAfterReboot.acquire(), true, 'Lock older than OS boot time must be recovered even when PID exists');
            guardAfterReboot.release();

            const pidReuseLockFile = path.join(stateDir, 'pid_reuse.lock');
            fs.writeFileSync(
                pidReuseLockFile,
                JSON.stringify({
                    schemaVersion: 2,
                    pid: process.pid,
                    agentInstanceId: 'inst_reused_pid',
                    startedAt: new Date().toISOString(),
                    executableIdentity: 'node.exe',
                }),
                'utf8',
            );
            const guardPidReused = new JoyCallSingleInstanceGuard({
                stateDir,
                lockFilename: 'pid_reuse.lock',
                uptimeSecFn: () => 86_400,
                processExecutableLookup: () => 'svchost.exe',
            });
            assert.equal(guardPidReused.acquire(), true, 'Lock whose PID now belongs to non-Node executable must be recovered');
            guardPidReused.release();

            const cliStateDir = path.join(tempDir, 'cli_state');
            const cliAgent = runJoyCallSyncCli({
                env: {
                    JOYCALL_SOURCE_DIR: sourceDir,
                    NAS_INCOMING_DIR: nasDir,
                    JOYCALL_SYNC_STATE_DIR: cliStateDir,
                },
                pollIntervalMs: 60_000,
                registerSignals: false,
            });
            assert.equal(cliAgent.isRunning, true);
            const cliLockPath = path.join(cliStateDir, 'joycall_sync_agent.lock');
            assert.equal(fs.existsSync(cliLockPath), true);
            await cliAgent.stop();
            assert.equal(cliAgent.isRunning, false);
            assert.equal(fs.existsSync(cliLockPath), false);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });
});

describe('Bundle J — M-15 composite-key O(1) polling index and MemberAnalysisTab redundant fetch removal', () => {
    it('indexes referrals once into a composite Map and classifies pending items in O(1) without scanning all referrals per item', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundlej_m15_'));
        try {
            const modPath = transpileTsFile('utils/clientIdentity.ts', tmpDir, 'clientIdentity.mjs');
            const { buildReferralCompositeIndex, classifyIncomingReferral } = await import(pathToFileURL(modPath).href);

            let propertyReads = 0;
            const rawReferrals = Array.from({ length: 1000 }, (_, i) => {
                const base = {
                    refNo: `REF-${i + 1}`,
                    name: `가짜내담자${i + 1}`,
                    age: 20 + (i % 50),
                    phone: `010-5000-${String(i).padStart(4, '0')}`,
                    requestDate: '2026-04-10',
                };
                return new Proxy(base, {
                    get(target, prop, receiver) {
                        if (prop === 'name') propertyReads++;
                        return Reflect.get(target, prop, receiver);
                    },
                });
            });

            const index = buildReferralCompositeIndex(rawReferrals);
            assert.equal(propertyReads, 1000);

            propertyReads = 0;
            const pendingBatch = [
                { name: '가짜내담자10', age: '29세', phone: '01050000009', requestDate: '2026.04.10' },
                { name: '가짜내담자25', age: 44, phone: '010-5000-0024', requestDate: '2026-09-01' },
                ...Array.from({ length: 38 }, (_, k) => ({
                    name: `신규접수자${k}`,
                    age: 31,
                    phone: `010-9999-${String(k).padStart(4, '0')}`,
                    requestDate: '2026-09-05',
                })),
            ];

            const indexedResults = pendingBatch.map((item) => classifyIncomingReferral(item, index));
            assert.equal(propertyReads, 0, 'O(1) Map lookup must not re-read name across existing referrals');

            const linearResults = pendingBatch.map((item) => classifyIncomingReferral(item, rawReferrals));
            assert.deepEqual(
                indexedResults.map((r) => ({ kind: r.kind, refNo: r.match?.refNo })),
                linearResults.map((r) => ({ kind: r.kind, refNo: r.match?.refNo })),
            );
            assert.equal(indexedResults[0].kind, 'duplicate');
            assert.equal(indexedResults[1].kind, 're-referral');
            assert.equal(indexedResults[2].kind, 'new');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('removes redundant getAnalysisCurrent() call on row expansion in MemberAnalysisTab', () => {
        const memberTabSource = fs.readFileSync(
            path.join(REPO_ROOT, 'components/caseAnalysis/tabs/MemberAnalysisTab.tsx'),
            'utf8',
        );
        assert.equal(memberTabSource.includes('getAnalysisCurrent'), false);
    });
});

describe('Bundle J — M-16 3D office memoized labels, avatarMesh LRU disposal, and AssetPhoto ImageBitmap close', () => {
    it('evicts least-recently-used avatar BufferGeometry entries and calls dispose()', async () => {
        const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-bundlej-m16-'));
        try {
            transpileTsFile('utils/avatar.ts', tmpDir, 'avatar.mjs');
            transpileTsFile('components/assets/three/meshParts.ts', tmpDir, 'meshParts.mjs');
            const avatarMeshPath = transpileTsFile(
                'components/assets/three/avatarMesh.ts',
                tmpDir,
                'avatarMesh.mjs',
                [
                    ["'../../../utils/avatar'", "'./avatar.mjs'"],
                    ["'./meshParts'", "'./meshParts.mjs'"],
                ],
            );

            const { avatarFromSeed } = await import(pathToFileURL(path.join(tmpDir, 'avatar.mjs')).href);
            const {
                avatarGeometry,
                avatarGeometryCacheSize,
                clearAvatarGeometryCache,
            } = await import(pathToFileURL(avatarMeshPath).href);

            clearAvatarGeometryCache();
            assert.equal(avatarGeometryCacheSize(), 0);

            const av1 = avatarFromSeed('fake_staff_seed_alpha');
            const av2 = avatarFromSeed('fake_staff_seed_beta');
            const av3 = avatarFromSeed('fake_staff_seed_gamma');
            const av4 = avatarFromSeed('fake_staff_seed_delta');

            const g1 = avatarGeometry(av1, false, 3);
            const g2 = avatarGeometry(av2, false, 3);
            const g3 = avatarGeometry(av3, false, 3);
            assert.equal(avatarGeometryCacheSize(), 3);

            let g1Disposed = 0;
            let g2Disposed = 0;
            const origDispose1 = g1.dispose.bind(g1);
            const origDispose2 = g2.dispose.bind(g2);
            g1.dispose = () => { g1Disposed++; origDispose1(); };
            g2.dispose = () => { g2Disposed++; origDispose2(); };

            const g1Hit = avatarGeometry(av1, false, 3);
            assert.equal(g1Hit, g1);

            avatarGeometry(av4, false, 3);
            assert.equal(avatarGeometryCacheSize(), 3);
            assert.equal(g1Disposed, 0, 'Recently accessed av1 must stay in LRU cache');
            assert.equal(g2Disposed, 1, 'Least-recently-used av2 must be evicted and disposed');

            clearAvatarGeometryCache();
            assert.equal(g1Disposed, 1);
            assert.equal(avatarGeometryCacheSize(), 0);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('closes ImageBitmap via picture.close() in AssetPhoto shrunkJpeg on both success and draw error', async () => {
        const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-bundlej-photo-'));
        const origCreateImageBitmap = globalThis.createImageBitmap;
        const origDocument = globalThis.document;
        try {
            fs.writeFileSync(path.join(tmpDir, 'assetApi.mjs'), 'export const assetApi = async () => ({ data: null });\n');
            fs.writeFileSync(path.join(tmpDir, 'assetText.mjs'), 'export {};\n');
            const photoModPath = transpileTsFile(
                'components/assets/AssetPhoto.tsx',
                tmpDir,
                'AssetPhoto.mjs',
                [
                    ["'./assetApi'", "'./assetApi.mjs'"],
                    ["'./assetText'", "'./assetText.mjs'"],
                ],
            );

            const { shrunkJpeg } = await import(pathToFileURL(photoModPath).href);

            let closeCalls = 0;
            let shouldThrowOnDraw = false;
            globalThis.createImageBitmap = async () => ({
                width: 2560,
                height: 1440,
                close() {
                    closeCalls++;
                },
            });
            globalThis.document = {
                createElement(tag) {
                    assert.equal(tag, 'canvas');
                    return {
                        width: 0,
                        height: 0,
                        getContext() {
                            return {
                                drawImage() {
                                    if (shouldThrowOnDraw) {
                                        throw new Error('Synthetic canvas draw failure');
                                    }
                                },
                            };
                        },
                        toDataURL(mime) {
                            return `data:${mime};base64,FAKE_JPEG`;
                        },
                    };
                },
            };

            const encoded = await shrunkJpeg(new Blob(['fake-image-bytes']));
            assert.equal(encoded, 'data:image/jpeg;base64,FAKE_JPEG');
            assert.equal(closeCalls, 1);

            shouldThrowOnDraw = true;
            await assert.rejects(() => shrunkJpeg(new Blob(['fake-image-bytes'])), /Synthetic canvas draw failure/);
            assert.equal(closeCalls, 2, 'picture.close() must still execute when canvas draw throws');
        } finally {
            globalThis.createImageBitmap = origCreateImageBitmap;
            globalThis.document = origDocument;
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('memoizes OfficeView3D labels in AssetOfficeMap instead of passing an inline .map() array', () => {
        const mapSource = fs.readFileSync(
            path.join(REPO_ROOT, 'components/assets/AssetOfficeMap.tsx'),
            'utf8',
        );
        assert.match(mapSource, /const officeLabels = useMemo\(/);
        assert.match(mapSource, /labels=\{officeLabels\}/);
        assert.equal(mapSource.includes('labels={named.map('), false);
    });
});
