import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { hashPassword } from '../server/auth/passwordHash.js';
import { createBackupService } from '../server/backup/backupService.js';
import { PrivateAudioReconciliationService } from '../server/audio-storage/privateAudioReconciliation.js';
import { STORAGE_RECONCILIATION_CHECKS } from '../server/audio-storage/privateAudioStorageConstants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function importTsModule(relPath, deps = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-e-ts-'));
    try {
        for (const [depName, depRelPath] of Object.entries(deps)) {
            const depSrc = fs.readFileSync(path.join(__dirname, depRelPath), 'utf8');
            const transpiledDep = ts.transpileModule(depSrc, {
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
            });
            fs.writeFileSync(path.join(tmpDir, `${depName}.mjs`), transpiledDep.outputText);
        }
        let src = fs.readFileSync(path.join(__dirname, relPath), 'utf8');
        for (const depName of Object.keys(deps)) {
            src = src.replace(new RegExp(`from '\\./${depName}'`, 'g'), `from './${depName}.mjs'`);
        }
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        });
        const entryPath = path.join(tmpDir, 'entry.mjs');
        fs.writeFileSync(entryPath, outputText);
        return await import(pathToFileURL(entryPath).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

describe('Bundle E: H-12 client mergeNotes conflict detection', () => {
    it('flags note conflict when both sides modified or deleted the same note differently', async () => {
        const { mergeReferralEdits } = await importTsModule('../utils/referralMerge.ts');

        const base = {
            refNo: 'JJ-26-001',
            notes: [
                { id: 'n1', content: '초기 메모', author: '김가짜', createdAt: '2026-01-01' },
            ],
        };
        const server = {
            refNo: 'JJ-26-001',
            version: 2,
            notes: [
                { id: 'n1', content: '서버 수정본', author: '김가짜', createdAt: '2026-01-01' },
            ],
        };
        const yours = {
            refNo: 'JJ-26-001',
            version: 1,
            notes: [
                { id: 'n1', content: '내 로컬 수정본', author: '김가짜', createdAt: '2026-01-01' },
            ],
        };

        const conflictResult = mergeReferralEdits(base, server, yours);
        assert.deepEqual(conflictResult.conflicts, ['notes']);

        const nonConflictingYours = {
            refNo: 'JJ-26-001',
            version: 1,
            notes: [
                { id: 'n1', content: '초기 메모', author: '김가짜', createdAt: '2026-01-01' },
                { id: 'n2', content: '추가된 새 메모', author: '이가짜', createdAt: '2026-01-02' },
            ],
        };
        const mergedResult = mergeReferralEdits(base, server, nonConflictingYours);
        assert.deepEqual(mergedResult.conflicts, []);
        assert.equal(mergedResult.merged.notes.length, 2);
        assert.equal(mergedResult.merged.notes[0].content, '서버 수정본');
        assert.equal(mergedResult.merged.notes[1].content, '추가된 새 메모');
    });
});

describe('Bundle E: H-15 & H-16 budget tree, plan migration, and multi-proposal reconciliation', () => {
    it('rollupAmount derives from child presence even when children sum to 0, and syncHierarchyTreeWithPlans searches inside hang groups recursively', async () => {
        const budgetTree = await importTsModule('../components/budget/budgetTree.ts');
        const budgetYear = await importTsModule('../components/budget/budgetYear.ts');

        assert.equal(budgetTree.rollupAmount(500000, []), 500000);
        assert.equal(budgetTree.rollupAmount(500000, [0, 0]), 0);
        assert.equal(budgetTree.rollupAmount(500000, [100000, 200000]), 300000);

        const initialTree = [
            {
                id: 'root-jj',
                name: '증진팀',
                type: 'root',
                amount: 0,
                children: [
                    {
                        id: 'hang-ops',
                        name: '운영비그룹',
                        type: 'hang',
                        amount: 0,
                        children: [
                            { id: 'mok-car', name: '차량운영비', type: 'mok', amount: 100000, children: [] },
                        ],
                    },
                    {
                        id: 'hang-empty',
                        name: '빈그룹',
                        type: 'hang',
                        amount: 0,
                        children: [],
                    },
                ],
            },
        ];

        const plans = {
            '2026_증진_차량운영비': {
                department: '증진팀',
                budgetItem: '차량운영비',
                budgetAmount: 250000,
                year: 2026,
            },
        };

        const synced = budgetTree.syncHierarchyTreeWithPlans(initialTree, plans, {
            normalizeDept: budgetYear.normalizeDepartmentName,
            normalizeItem: budgetYear.normalizeBudgetItem,
            toBaseKey: budgetYear.toBudgetKeyNoYear,
            stripYear: budgetYear.stripYearFromKey,
            getPlanYear: budgetYear.getPlanYear,
            legacyYear: budgetYear.LEGACY_PLAN_YEAR,
        });

        assert.equal(synced.changed, true);
        assert.equal(synced.tree[0].children.length, 2);
        assert.equal(synced.tree[0].children[0].id, 'hang-ops');
        assert.equal(synced.tree[0].children[0].children[0].amount, 250000);
        assert.equal(synced.tree[0].children[1].id, 'hang-empty');

        const migrated = budgetTree.migratePlansOnRename(
            {
                '2026_증진_차량운영비': {
                    department: '증진',
                    budgetItem: '차량운영비',
                    category2: '차량운영비',
                    budgetAmount: 250000,
                    year: 2026,
                },
                '2027_증진_차량운영비': {
                    department: '증진',
                    budgetItem: '차량운영비',
                    category2: '차량운영비',
                    budgetAmount: 300000,
                    year: 2027,
                },
            },
            {
                oldDepartment: '증진팀',
                newDepartment: '회복팀',
                oldItemName: '차량운영비',
                newItemName: '공용차량비',
            },
            {
                normalizeDept: budgetYear.normalizeDepartmentName,
                normalizeItem: budgetYear.normalizeBudgetItem,
                toPlanKey: budgetYear.toBudgetKey,
                getPlanYear: budgetYear.getPlanYear,
            }
        );
        assert.equal(migrated.changed, true);
        assert.ok(migrated.plans['2026_회복_공용차량비']);
        assert.ok(migrated.plans['2027_회복_공용차량비']);
        assert.equal(migrated.plans['2026_증진_차량운영비'], undefined);
    });

    it('reconcileBudget matches multiple proposal rows sharing the same approvalNo to their respective cells', async () => {
        const { reconcileBudget } = await importTsModule('../components/budget/reconcile.ts', {
            budgetYear: '../components/budget/budgetYear.ts',
        });

        const proposals = [
            { id: 'p1', approvalNo: 'AP-2026-100', date: '2026-05-10', year: 2026, department: '증진팀', budgetItem: '사무용품비', amount: 30000, type: '품의' },
            { id: 'p2', approvalNo: 'AP-2026-100', date: '2026-05-10', year: 2026, department: '증진팀', budgetItem: '다과비', amount: 20000, type: '품의' },
        ];
        const plans = [
            {
                department: '증진',
                budgetItem: '사무용품비',
                year: 2026,
                manualEntries: [{ id: 'm1', date: '2026-05-11', amount: 30000, description: '볼펜 구입', approvalNo: 'AP-2026-100' }],
            },
            {
                department: '증진',
                budgetItem: '다과비',
                year: 2026,
                manualEntries: [{ id: 'm2', date: '2026-05-11', amount: 20000, description: '회의 다과', approvalNo: 'AP-2026-100' }],
            },
        ];

        const res = reconcileBudget(2026, proposals, plans);
        assert.equal(res.proposals.length, 2);
        assert.equal(res.proposals[0].status, 'matched');
        assert.equal(res.proposals[1].status, 'matched');
    });
});

describe('Bundle E: H-24 async backup progress, 15-min auto-backup window, and streaming audio hash', () => {
    it('completes async backup with live status, skips auto-backup outside the 15-min window, and streams SHA-256 in PrivateAudioReconciler', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-e-backup-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        const backupDest = path.join(tmpRoot, 'backups');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });
        fs.mkdirSync(backupDest, { recursive: true });
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([{ refNo: 'JJ-26-001' }]));
        fs.writeFileSync(path.join(attDir, 'sample.txt'), 'synthetic-attachment-body');

        try {
            const svc = createBackupService({
                dataDir,
                attachmentsDir: attDir,
                env: {
                    BACKUP_TARGET_1_NAME: '테스트백업디스크',
                    BACKUP_TARGET_1_PATH: backupDest,
                },
            });
            svc.updateSettings({
                activeTargetId: 1,
                autoEnabled: true,
                autoTimes: ['02:00'],
                retentionCount: 3,
            });

            const daytimeRestart = new Date(2026, 5, 10, 14, 30, 0);
            const triggeredDaytime = svc.checkAutoBackup(daytimeRestart);
            assert.equal(triggeredDaytime, false);
            assert.equal(svc.isRunning(), false);
            assert.equal(svc.getStatus().state, 'idle');

            const withinWindow = new Date(2026, 5, 10, 2, 10, 0);
            const triggeredNight = svc.checkAutoBackup(withinWindow);
            assert.equal(triggeredNight, true);
            for (let i = 0; i < 60; i++) {
                if (!svc.isRunning() && svc.getStatus().state === 'done') break;
                await new Promise((r) => setTimeout(r, 30));
            }
            const status = svc.getStatus();
            assert.equal(svc.isRunning(), false);
            assert.equal(status.state, 'done');
            assert.ok(status.copiedFiles >= 2);
            assert.equal(svc.readSettings().lastRunResult, 'success');
            const snapshots = fs.readdirSync(backupDest).filter((n) => n.startsWith('imhc-backup-'));
            assert.equal(snapshots.length, 1);
            assert.ok(fs.existsSync(path.join(backupDest, snapshots[0], 'Referrals.json')));
            assert.ok(fs.existsSync(path.join(backupDest, snapshots[0], 'attachments', 'sample.txt')));

            const failDest = path.join(tmpRoot, 'fail-backups');
            fs.mkdirSync(failDest, { recursive: true });
            const failSvc = createBackupService({
                dataDir,
                attachmentsDir: attDir,
                env: {
                    BACKUP_TARGET_1_NAME: '실패디스크',
                    BACKUP_TARGET_1_PATH: failDest,
                },
            });
            failSvc.updateSettings({ activeTargetId: 1, autoEnabled: false, autoTimes: ['02:00'], retentionCount: 3 });
            const startedFail = failSvc.startConfiguredBackup();
            assert.equal(startedFail.started, true);
            fs.rmSync(failDest, { recursive: true, force: true });
            fs.writeFileSync(failDest, 'blocked-by-file');
            for (let i = 0; i < 60; i++) {
                if (!failSvc.isRunning() && failSvc.getStatus().state === 'error') break;
                await new Promise((r) => setTimeout(r, 30));
            }
            assert.equal(failSvc.getStatus().state, 'error');
            assert.ok(failSvc.getStatus().error);
            assert.equal(failSvc.readSettings().lastRunResult, 'error');

            const audioRoot = path.join(tmpRoot, 'private-audio');
            const quarantineRoot = path.join(tmpRoot, 'quarantine-audio');
            fs.mkdirSync(path.join(audioRoot, '2026', '06', 'vc-1'), { recursive: true });
            fs.mkdirSync(quarantineRoot, { recursive: true });
            const audioContent = Buffer.from('FAKE_RIFF_WAVE_CONTENT');
            const audioFile = path.join(audioRoot, '2026', '06', 'vc-1', 'obj-1.wav');
            fs.writeFileSync(audioFile, audioContent);

            const reconciler = new PrivateAudioReconciliationService({
                audioStorage: {
                    config: {
                        privateAudioRoot: audioRoot,
                        quarantineAudioRoot: quarantineRoot,
                    },
                },
                voiceCallRepo: {
                    list: () => [
                        {
                            id: 'vc-1',
                            storageKey: 'private-audio/2026/06/vc-1/obj-1.wav',
                            fileSize: audioContent.length,
                            contentHash: '0000000000000000000000000000000000000000000000000000000000000000',
                        },
                    ],
                },
            });
            const auditReport = await reconciler.runReconciliation();
            assert.ok(auditReport.issues.some((i) => i.checkCode === STORAGE_RECONCILIATION_CHECKS.STORAGE_HASH_MISMATCH));
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

describe('Bundle E: Live server E2E for H-12, H-13, H-14 (OCC, consecutive saves, team rename, PC assets, rollback)', () => {
    it('verifies strict OCC on consecutive stale saves, normal consecutive saves with updated version, team rename propagation, single-item PATCH OCC, and persistData rollback', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-e-live-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                { id: 'admin', username: 'admin', name: '관리자', password: hashPassword('adm1234'), role: 'admin', status: 'active', team: '증진팀', permissions: {} },
                { id: 'staff_jj', username: 'staff_jj', name: '김가짜', password: hashPassword('pw1234'), role: 'user', status: 'active', team: '증진팀', budgetEditor: true, permissions: {} },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '테스트센터',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '남부분소', code: 'NB' },
                ],
                subTeamParent: '남부분소',
                subTeams: ['청년'],
                subTeamReports: { 청년: true },
                caseAnalysisExtraStaff: [{ name: '외부상담원', team: '증진팀' }],
                regions: ['중앙동'],
            })
        );

        fs.writeFileSync(
            path.join(dataDir, 'IntakeAssignmentSettings.json'),
            JSON.stringify({
                regionTeamMap: { 중앙동: '증진팀' },
                teamReceivers: { 증진팀: ['staff_jj'] },
            })
        );

        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify([
                {
                    referralId: 'ref-live-1',
                    refNo: 'JJ-26-001',
                    name: '홍가짜',
                    team: '증진팀',
                    assignee: '김가짜',
                    assignedStaffId: 'staff_jj',
                    version: 1,
                    notes: [{ id: 'n1', content: '최초 노트', author: '김가짜', createdAt: '2026-06-01' }],
                },
                {
                    referralId: 'ref-live-2',
                    refNo: 'NB-26-001',
                    name: '박가짜',
                    team: '남부분소',
                    subTeam: '청년',
                    assignee: '관리자',
                    version: 1,
                    notes: [],
                },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'Trash.json'),
            JSON.stringify([
                { referralId: 'trash-1', refNo: 'NB-26-099', name: '휴지통가짜', team: '남부분소', subTeam: '청년' },
            ])
        );

        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify([
                {
                    uid: 'SA-001',
                    name: '최가짜',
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

        fs.writeFileSync(
            path.join(dataDir, 'PC_Assets.json'),
            JSON.stringify([
                { id: 'pc-1', assetNo: 'PC-001', userName: '김가짜', department: '증진팀', version: 1 },
            ])
        );

        const port = 38100 + Math.floor(Math.random() * 1500);
        const child = spawn(process.execPath, ['server.js'], {
            cwd: process.cwd(),
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let childStderr = '';
        child.stderr.on('data', (chunk) => { childStderr += chunk.toString(); });
        const baseUrl = `http://127.0.0.1:${port}`;
        try {
            let ready = false;
            for (let i = 0; i < 100; i++) {
                try {
                    const h = await fetch(`${baseUrl}/api/health`);
                    if (h.ok) {
                        ready = true;
                        break;
                    }
                } catch {}
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.equal(ready, true, `server failed to start: ${childStderr}`);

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

            const reqJson = async (cookie, method, route, body, extraHeaders = {}) => {
                const r = await fetch(`${baseUrl}${route}`, {
                    method,
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: cookie,
                        ...extraHeaders,
                    },
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });
                return { status: r.status, json: await r.json().catch(() => null) };
            };

            const save1 = await reqJson(staffCookie, 'PUT', '/api/referrals/ref-live-1', {
                referralId: 'ref-live-1',
                refNo: 'JJ-26-001',
                name: '홍가짜',
                team: '증진팀',
                assignee: '김가짜',
                assignedStaffId: 'staff_jj',
                address: '가짜로 1길',
                version: 1,
                notes: [{ id: 'n1', content: '최초 노트', author: '김가짜', createdAt: '2026-06-01' }],
            });
            assert.equal(save1.status, 200);
            assert.equal(save1.json.data.version, 2);

            const staleConsecutiveSave = await reqJson(staffCookie, 'PUT', '/api/referrals/ref-live-1', {
                referralId: 'ref-live-1',
                refNo: 'JJ-26-001',
                name: '홍가짜',
                team: '증진팀',
                assignee: '김가짜',
                assignedStaffId: 'staff_jj',
                address: '구버전 연속 저장 시도',
                version: 1,
                notes: [{ id: 'n1', content: '최초 노트', author: '김가짜', createdAt: '2026-06-01' }],
            });
            assert.equal(staleConsecutiveSave.status, 409);
            assert.equal(staleConsecutiveSave.json.code || staleConsecutiveSave.json.error?.code, 'VERSION_CONFLICT');

            const validConsecutiveSave = await reqJson(staffCookie, 'PUT', '/api/referrals/ref-live-1', {
                referralId: 'ref-live-1',
                refNo: 'JJ-26-001',
                name: '홍가짜',
                team: '증진팀',
                assignee: '김가짜',
                assignedStaffId: 'staff_jj',
                address: '가짜로 2길 정상 연속저장',
                version: save1.json.data.version,
                notes: [{ id: 'n1', content: '최초 노트', author: '김가짜', createdAt: '2026-06-01' }],
            });
            assert.equal(validConsecutiveSave.status, 200);
            assert.equal(validConsecutiveSave.json.data.version, 3);

            const staleSaveNotes = await reqJson(staffCookie, 'POST', '/api/saveNotes', {
                refNo: 'JJ-26-001',
                referralId: 'ref-live-1',
                version: 2,
                notes: [{ id: 'n1', content: '구버전 노트 덮어쓰기', author: '김가짜', createdAt: '2026-06-01' }],
            });
            assert.equal(staleSaveNotes.status, 409);
            assert.equal(staleSaveNotes.json.code || staleSaveNotes.json.error?.code, 'VERSION_CONFLICT');

            const pcForbidden = await reqJson(staffCookie, 'POST', '/api/pcassets', []);
            assert.equal(pcForbidden.status, 403);

            const pcEmptyBlocked = await reqJson(adminCookie, 'POST', '/api/pcassets', []);
            assert.equal(pcEmptyBlocked.status, 400);
            assert.equal(pcEmptyBlocked.json.code, 'EMPTY_ASSETS_REJECTED');

            const pcStaffPatchForbidden = await reqJson(staffCookie, 'PATCH', '/api/pcassets/pc-1', {
                os: 'Windows 11 Pro',
                version: 1,
            });
            assert.equal(pcStaffPatchForbidden.status, 403);

            const pcPatch = await reqJson(adminCookie, 'PATCH', '/api/pcassets/pc-1', {
                os: 'Windows 11 Pro',
                version: 1,
            });
            assert.equal(pcPatch.status, 200);
            assert.equal(pcPatch.json.data.version, 2);

            const saPatch1 = await reqJson(staffCookie, 'PATCH', '/api/suicideattempters/SA-001', {
                processingStatus: '서비스동의',
                version: 1,
            });
            assert.equal(saPatch1.status, 200);
            assert.equal(saPatch1.json.record.version, 2);

            const saStalePatch = await reqJson(staffCookie, 'PATCH', '/api/suicideattempters/SA-001', {
                processingStatus: '거부',
                version: 1,
            });
            assert.equal(saStalePatch.status, 409);
            assert.equal(saStalePatch.json.code, 'VERSION_CONFLICT');

            const unregCreate = await reqJson(staffCookie, 'POST', '/api/unregistered', {
                refNo: 'UNREG-26-001',
                clientId: 'C-UNREG-001',
                name: '임미등록가짜',
                team: '증진팀',
                isUnregistered: true,
            });
            assert.equal(unregCreate.status, 200);
            assert.equal(unregCreate.json.record.version, 1);

            const unregPatch1 = await reqJson(staffCookie, 'PATCH', '/api/unregistered/UNREG-26-001', {
                address: '가짜동 1번지',
                version: unregCreate.json.record.version,
            });
            assert.equal(unregPatch1.status, 200);
            assert.equal(unregPatch1.json.record.version, 2);

            const unregPatch2 = await reqJson(staffCookie, 'PATCH', '/api/unregistered/UNREG-26-001', {
                address: '가짜동 2번지 연속저장',
                version: unregPatch1.json.record.version,
            });
            assert.equal(unregPatch2.status, 200);
            assert.equal(unregPatch2.json.record.version, 3);

            const unregStale = await reqJson(staffCookie, 'PATCH', '/api/unregistered/UNREG-26-001', {
                address: '구버전 충돌',
                version: 1,
            });
            assert.equal(unregStale.status, 409);
            assert.equal(unregStale.json.code, 'VERSION_CONFLICT');

            const planPatch1 = await reqJson(staffCookie, 'PATCH', '/api/budget/plans/2026_%EC%A6%9D%EC%A7%84_%EC%97%AC%EB%B9%84', {
                department: '증진',
                budgetItem: '여비',
                budgetAmount: 400000,
                manualEntries: [],
                year: 2026,
            });
            assert.equal(planPatch1.status, 200);
            assert.equal(planPatch1.json.plan.version, 1);

            const planStale = await reqJson(staffCookie, 'PATCH', '/api/budget/plans/2026_%EC%A6%9D%EC%A7%84_%EC%97%AC%EB%B9%84', {
                department: '증진',
                budgetItem: '여비',
                budgetAmount: 999999,
                manualEntries: [],
                year: 2026,
                version: 0,
            });
            assert.equal(planStale.status, 409);

            const renameRes = await reqJson(adminCookie, 'PUT', '/api/settings', {
                orgName: '테스트센터',
                teams: [
                    { name: '정신건강증진팀', code: 'JJ', was: '증진팀' },
                    { name: '남부분소', code: 'NB', was: '남부분소' },
                ],
                subTeamParent: '남부분소',
                subTeams: [{ name: '청년·성인', was: '청년' }],
                regions: ['중앙동'],
            });
            assert.equal(renameRes.status, 200);
            assert.deepEqual(renameRes.json.settings.subTeamReports, { '청년·성인': true });
            assert.deepEqual(renameRes.json.settings.caseAnalysisExtraStaff, [{ name: '외부상담원', team: '정신건강증진팀' }]);

            const refsAfterRename = JSON.parse(fs.readFileSync(path.join(dataDir, 'Referrals.json'), 'utf8'));
            assert.equal(refsAfterRename.find((r) => r.referralId === 'ref-live-1').team, '정신건강증진팀');
            assert.equal(refsAfterRename.find((r) => r.referralId === 'ref-live-2').subTeam, '청년·성인');

            const trashAfterRename = JSON.parse(fs.readFileSync(path.join(dataDir, 'Trash.json'), 'utf8'));
            assert.equal(trashAfterRename[0].subTeam, '청년·성인');

            const intakeAfterRename = JSON.parse(fs.readFileSync(path.join(dataDir, 'IntakeAssignmentSettings.json'), 'utf8'));
            assert.equal(intakeAfterRename.regionTeamMap['중앙동'], '정신건강증진팀');

            const saFilePath = path.join(dataDir, 'SuicideAttempters.json');
            const saBackupBytes = fs.readFileSync(saFilePath);
            fs.unlinkSync(saFilePath);
            fs.mkdirSync(saFilePath);
            try {
                const failedWrite = await reqJson(adminCookie, 'PATCH', '/api/suicideattempters/SA-001', {
                    processingStatus: '거부',
                    version: 2,
                });
                assert.equal(failedWrite.status, 500);
            } finally {
                fs.rmSync(saFilePath, { recursive: true, force: true });
                fs.writeFileSync(saFilePath, saBackupBytes);
            }
            const saAfterFailedPersist = await reqJson(adminCookie, 'GET', '/api/suicideattempters');
            assert.equal(saAfterFailedPersist.status, 200);
            const targetSa = saAfterFailedPersist.json.find((r) => r.uid === 'SA-001');
            assert.equal(targetSa.processingStatus, '서비스동의');
            assert.equal(targetSa.version, 2);
            assert.ok(fs.existsSync(saFilePath));
        } finally {
            try { fs.chmodSync(dataDir, 0o755); } catch {}
            child.kill('SIGTERM');
            await new Promise((resolve) => child.once('exit', resolve));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
