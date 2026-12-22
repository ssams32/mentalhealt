import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import {
    INVALID_SUICIDE_ASSIGNEE_MESSAGE,
    SUICIDE_PREVENTION_TEAM,
    canBeSuicideAssignee,
    canViewSuicideOverview,
    filterSuicideAssigneeUsers,
    isEligibleSuicideAssigneeName,
} from '../shared/suicideAccess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeUser(overrides = {}) {
    return {
        id: 'u-default',
        username: 'default_user',
        name: '가짜직원',
        role: 'user',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-08',
        status: 'active',
        team: '증진팀',
        ...overrides,
    };
}

function getFreePort() {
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

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Server on port ${port} did not become ready within ${timeoutMs}ms`);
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

async function buildUiHarness() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suicide-ui-harness-'));
    const reactUrl = import.meta.resolve('react');
    const lucideUrl = import.meta.resolve('lucide-react');
    const lodashUrl = import.meta.resolve('lodash');

    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true });
    for (const sharedFile of fs.readdirSync(path.join(repoRoot, 'shared'))) {
        if (sharedFile.endsWith('.js')) {
            fs.copyFileSync(
                path.join(repoRoot, 'shared', sharedFile),
                path.join(tmpDir, 'shared', sharedFile.replace(/\.js$/, '.mjs')),
            );
        }
    }

    const stubs = {
        'services/orgConfig.mjs': `
            export const getRegions = () => ['창전동', '중리동'];
            export const getTeams = () => ['증진팀', '회복팀', '자살예방센터', '아동청소년', '남부분소'];
            export const getOrgConfig = () => ({ homeWorkQueueVisible: true });
            export const getOrgShortName = () => '테스트센터';
        `,
        'services/apiClient.mjs': `
            export const apiClient = {
                getIntakeAssignment: async () => null,
                getMailIntakeEnabled: async () => ({ enabled: false }),
                getPendingReferrals: async () => [],
                getPendingSuicideMailCandidates: async () => [],
                deletePendingReferral: async () => ({ success: true }),
            };
        `,
        'components/common/document-modal/DocumentAttachmentModal.mjs': `
            export default function DocumentAttachmentModal() { return null; }
        `,
        'components/home/ReferralInbox.mjs': `
            export default function ReferralInbox() { return null; }
        `,
        'components/home/SuicideMailReviewInbox.mjs': `
            export default function SuicideMailReviewInbox() { return null; }
        `,
        'components/home/DismissedWebsiteReferrals.mjs': `
            export default function DismissedWebsiteReferrals() { return null; }
        `,
        'components/home/ReleaseNotesCard.mjs': `
            export default function ReleaseNotesCard() { return null; }
        `,
    };

    for (const [relStub, code] of Object.entries(stubs)) {
        const stubPath = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(stubPath), { recursive: true });
        fs.writeFileSync(stubPath, code);
    }

    const compileTs = (relPath) => {
        const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React,
            },
        });
        const rewritten = outputText
            .replace(/from\s+['"]react['"]/g, `from '${reactUrl}'`)
            .replace(/from\s+['"]lucide-react['"]/g, `from '${lucideUrl}'`)
            .replace(/from\s+['"]lodash['"]/g, `from '${lodashUrl}'`)
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, spec) => `from '${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}'`);
        const outPath = path.join(tmpDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, rewritten);
        return outPath;
    };

    compileTs('types.ts');
    compileTs('constants.ts');
    compileTs('utils/date.ts');
    compileTs('utils/clientIdentity.ts');
    compileTs('utils/homeReferralVisibility.ts');
    compileTs('utils/homeKeyStats.ts');
    compileTs('utils/suicideAttempterNoteDraft.ts');
    const workQueuePath = compileTs('utils/workQueue.ts');
    const formModalPath = compileTs('components/suicideAttempters/SuicideAttempterFormModal.tsx');
    const tablePath = compileTs('components/suicideAttempters/SuicideAttempterTable.tsx');
    compileTs('components/home/KeyStatsPanel.tsx');
    const workQueuePanelPath = compileTs('components/home/WorkQueuePanel.tsx');
    const homePagePath = compileTs('components/home/HomePage.tsx');

    const [workQueueMod, formModalMod, tableMod, workQueuePanelMod, homePageMod] = await Promise.all([
        import(pathToFileURL(workQueuePath).href),
        import(pathToFileURL(formModalPath).href),
        import(pathToFileURL(tablePath).href),
        import(pathToFileURL(workQueuePanelPath).href),
        import(pathToFileURL(homePagePath).href),
    ]);

    return {
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
        buildWorkQueue: workQueueMod.buildWorkQueue,
        SuicideAttempterFormModal: formModalMod.default,
        SuicideAttempterTable: tableMod.default,
        WorkQueuePanel: workQueuePanelMod.default,
        HomePage: homePageMod.default,
    };
}

describe('shared/suicideAccess policy predicates', () => {
    it('allows active 자살예방센터 team members of any role', () => {
        for (const role of ['user', 'manager', 'admin']) {
            const member = makeUser({ team: SUICIDE_PREVENTION_TEAM, role });
            assert.equal(canBeSuicideAssignee(member), true);
            assert.equal(canViewSuicideOverview(member), true);
        }
        const legacyStatusOmitted = { name: '가짜자살팀원', team: '자살예방센터', role: 'user' };
        assert.equal(canBeSuicideAssignee(legacyStatusOmitted), true);
        assert.equal(canViewSuicideOverview(legacyStatusOmitted), true);
    });

    it('allows active managers and admins across all other teams', () => {
        for (const team of ['증진팀', '회복팀', '아동청소년', '남부분소']) {
            const manager = makeUser({ team, role: 'manager' });
            const admin = makeUser({ team, role: 'admin' });
            assert.equal(canBeSuicideAssignee(manager), true);
            assert.equal(canViewSuicideOverview(manager), true);
            assert.equal(canBeSuicideAssignee(admin), true);
            assert.equal(canViewSuicideOverview(admin), true);
        }
    });

    it('denies regular users from other teams', () => {
        for (const team of ['증진팀', '회복팀', '아동청소년', '남부분소']) {
            const regularStaff = makeUser({ team, role: 'user' });
            assert.equal(canBeSuicideAssignee(regularStaff), false);
            assert.equal(canViewSuicideOverview(regularStaff), false);
        }
    });

    it('denies suspended or deleted accounts regardless of team or role', () => {
        const suspendedSuicideStaff = makeUser({ team: '자살예방센터', role: 'user', status: 'suspended' });
        const suspendedManager = makeUser({ team: '증진팀', role: 'manager', status: 'suspended' });
        const suspendedAdmin = makeUser({ team: '회복팀', role: 'admin', status: 'suspended' });
        const flaggedDeleted = makeUser({ team: '자살예방센터', role: 'manager', isDeleted: true });
        const flaggedSuspended = makeUser({ team: '자살예방센터', role: 'admin', isSuspended: true });

        for (const account of [suspendedSuicideStaff, suspendedManager, suspendedAdmin, flaggedDeleted, flaggedSuspended]) {
            assert.equal(canBeSuicideAssignee(account), false);
            assert.equal(canViewSuicideOverview(account), false);
        }
    });

    it('fails closed on missing or malformed user values', () => {
        for (const bad of [null, undefined, '', '자살예방센터', 123, [], {}, { team: '외부팀', role: 'guest' }]) {
            assert.equal(canBeSuicideAssignee(bad), false);
            assert.equal(canViewSuicideOverview(bad), false);
        }
    });

    it('filters assignee roster and handles homonyms by active eligibility', () => {
        const roster = [
            makeUser({ id: 'u1', name: '가짜자살팀원', team: '자살예방센터', role: 'user' }),
            makeUser({ id: 'u2', name: '가짜증진팀장', team: '증진팀', role: 'manager' }),
            makeUser({ id: 'u3', name: '가짜관리자', team: '남부분소', role: 'admin' }),
            makeUser({ id: 'u4', name: '가짜일반직원', team: '회복팀', role: 'user' }),
            makeUser({ id: 'u5', name: '가짜휴직팀원', team: '자살예방센터', role: 'user', status: 'suspended' }),
            makeUser({ id: 'u6', name: '가짜동명직원', team: '회복팀', role: 'user', status: 'suspended' }),
            makeUser({ id: 'u7', name: '가짜동명직원', team: '자살예방센터', role: 'user', status: 'active' }),
            makeUser({ id: 'u8', name: '가짜비허용동명', team: '증진팀', role: 'user', status: 'active' }),
            makeUser({ id: 'u9', name: '가짜비허용동명', team: '자살예방센터', role: 'user', status: 'suspended' }),
            makeUser({ id: 'u10', name: '   ', team: '자살예방센터', role: 'user' }),
        ];

        assert.deepEqual(
            filterSuicideAssigneeUsers(roster).map((u) => u.id),
            ['u1', 'u2', 'u3', 'u7'],
        );

        assert.equal(isEligibleSuicideAssigneeName('가짜자살팀원', roster), true);
        assert.equal(isEligibleSuicideAssigneeName('  가짜증진팀장  ', roster), true);
        assert.equal(isEligibleSuicideAssigneeName('가짜관리자', roster), true);
        assert.equal(isEligibleSuicideAssigneeName('가짜동명직원', roster), true);
        assert.equal(isEligibleSuicideAssigneeName('가짜일반직원', roster), false);
        assert.equal(isEligibleSuicideAssigneeName('가짜휴직팀원', roster), false);
        assert.equal(isEligibleSuicideAssigneeName('가짜비허용동명', roster), false);
        assert.equal(isEligibleSuicideAssigneeName('없는이름', roster), false);
        assert.equal(isEligibleSuicideAssigneeName('', roster), false);
    });
});

describe('assignee dropdowns & home overview rendering', () => {
    const roster = [
        makeUser({ id: 'u-sa', name: '가짜자살담당', team: '자살예방센터', role: 'user' }),
        makeUser({ id: 'u-mgr', name: '가짜증진팀장', team: '증진팀', role: 'manager' }),
        makeUser({ id: 'u-adm', name: '가짜센터관리', team: '회복팀', role: 'admin' }),
        makeUser({ id: 'u-reg', name: '가짜일반직원', team: '회복팀', role: 'user' }),
        makeUser({ id: 'u-sus', name: '가짜휴직담당', team: '자살예방센터', role: 'user', status: 'suspended' }),
    ];

    it('renders only eligible assignees in SuicideAttempterFormModal and preserves legacy assignee as disabled when editing', async () => {
        const harness = await buildUiHarness();
        try {
            const newModalHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                }),
            );

            assert.match(newModalHtml, /담당팀을 먼저 선택하세요/);
            assert.match(newModalHtml, /<option value="자살예방센터">자살예방센터<\/option>/);
            assert.match(newModalHtml, /<option value="증진팀">증진팀<\/option>/);
            assert.match(newModalHtml, /<option value="회복팀">회복팀<\/option>/);
            assert.doesNotMatch(newModalHtml, /<option value="아동청소년">아동청소년<\/option>/);
            assert.doesNotMatch(newModalHtml, /<option[^>]*>가짜자살담당/);
            assert.doesNotMatch(newModalHtml, /<option[^>]*>가짜일반직원/);
            assert.doesNotMatch(newModalHtml, /<option[^>]*>가짜휴직담당/);

            const selectedTeamModalHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    initialData: { team: '자살예방센터' },
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                }),
            );
            assert.match(selectedTeamModalHtml, /<option value="가짜자살담당">가짜자살담당<\/option>/);
            assert.doesNotMatch(selectedTeamModalHtml, /가짜증진팀장/);
            assert.doesNotMatch(selectedTeamModalHtml, /가짜일반직원/);
            assert.doesNotMatch(selectedTeamModalHtml, /가짜휴직담당/);

            const legacyRecord = {
                uid: '2026-001',
                sn: '26-001',
                name: '김○○',
                age: 34,
                gender: '남성',
                receiptDate: '2026-12-01',
                privacyAcquisitionDate: '2026-12-01',
                requestAgency: '경찰',
                assignee: '가짜일반직원',
                region: '창전동',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                notes: [],
                attachments: [],
            };

            const editLegacyHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: legacyRecord,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [legacyRecord],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                }),
            );

            assert.match(editLegacyHtml, /<option[^>]*value="가짜일반직원"[^>]*disabled[^>]*>가짜일반직원 \(기존 배정\)<\/option>/);
            assert.doesNotMatch(editLegacyHtml, /가짜일반직원 \(회복팀\)/);
            assert.doesNotMatch(editLegacyHtml, /가짜휴직담당/);

            const tableHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterTable, {
                    data: [legacyRecord],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    currentUser: roster[0],
                    users: roster,
                }),
            );

            assert.match(tableHtml, /가짜자살담당/);
            assert.match(tableHtml, /가짜증진팀장/);
            assert.match(tableHtml, /가짜센터관리/);
            assert.match(tableHtml, /<option[^>]*value="가짜일반직원"[^>]*disabled[^>]*>가짜일반직원 \(기존 배정\)<\/option>/);
            assert.doesNotMatch(tableHtml, /가짜휴직담당/);
        } finally {
            harness.cleanup();
        }
    });

    it('shows HomePage suicide overview only to overview viewers while showing own open legacy-assigned case in WorkQueuePanel', async () => {
        const harness = await buildUiHarness();
        try {
            const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
            const unassignedRegular = makeUser({ id: 'u-reg-none', name: '가짜무배정직원', team: '아동청소년', role: 'user' });
            const teammateRegular = makeUser({ id: 'u-reg-mate', name: '가짜회복동료', team: '회복팀', role: 'user' });
            const fullRoster = [...roster, unassignedRegular, teammateRegular];
            const openReferrals = [
                {
                    refNo: 'R-2026-01',
                    clientId: 'C-01',
                    name: '이○○',
                    gender: '여성',
                    age: 40,
                    requestDate: today,
                    referralPath: '경찰서',
                    requestAgency: '경찰서',
                    diagnosisProtectionRequest: false,
                    writtenRequest: false,
                    phoneRequest: true,
                    diagnosisName: '',
                    interventionContent: '',
                    actionResult: '',
                    closureStatus: '미종결',
                    policeIntervention: false,
                    criLevel: 'b',
                    region: '창전동',
                    assignee: '가짜일반직원',
                    reply: true,
                    team: '회복팀',
                    nextContactDate: today,
                    attachments: [],
                    notes: [],
                },
            ];
            const suicideCases = [
                {
                    uid: '2026-010',
                    sn: '26-010',
                    name: '박○○',
                    age: 29,
                    gender: '남성',
                    receiptDate: today,
                    privacyAcquisitionDate: today,
                    requestAgency: '소방',
                    assignee: '가짜일반직원',
                    region: '창전동',
                    processingStatus: '처리중',
                    interventionStatus: '일반상담(미등록)',
                    registrationStatus: '미등록',
                    nextContactDate: today,
                    notes: [],
                    attachments: [],
                },
                {
                    uid: '2026-011',
                    sn: '26-011',
                    name: '최○○',
                    age: 35,
                    gender: '여성',
                    receiptDate: today,
                    privacyAcquisitionDate: today,
                    requestAgency: '경찰',
                    assignee: '가짜회복동료',
                    region: '창전동',
                    processingStatus: '처리중',
                    interventionStatus: '일반상담(미등록)',
                    registrationStatus: '미등록',
                    nextContactDate: today,
                    notes: [],
                    attachments: [],
                },
                {
                    uid: '2026-012',
                    sn: '26-012',
                    name: '정○○',
                    age: 41,
                    gender: '남성',
                    receiptDate: today,
                    privacyAcquisitionDate: today,
                    requestAgency: '소방',
                    assignee: '가짜일반직원',
                    region: '창전동',
                    processingStatus: '서비스동의',
                    interventionStatus: '자살위기지원서비스(등록_미등록)',
                    registrationStatus: '등록',
                    nextContactDate: today,
                    notes: [],
                    attachments: [],
                },
            ];

            const legacyOnlyQueue = harness.buildWorkQueue({
                referrals: openReferrals,
                suicideAttempters: suicideCases,
                today,
                users: fullRoster,
                includeSuicideAttempters: canViewSuicideOverview(roster[3]) ? true : { assigneeOnly: roster[3].name },
            });
            assert.deepEqual(
                legacyOnlyQueue.followUps.map((item) => `${item.kind}:${item.key}`),
                ['referral:R-2026-01', 'suicideAttempter:2026-010'],
            );

            const unassignedUserQueue = harness.buildWorkQueue({
                referrals: openReferrals,
                suicideAttempters: suicideCases,
                today,
                users: fullRoster,
                includeSuicideAttempters: canViewSuicideOverview(unassignedRegular) ? true : { assigneeOnly: unassignedRegular.name },
            });
            assert.deepEqual(
                unassignedUserQueue.followUps.map((item) => `${item.kind}:${item.key}`),
                ['referral:R-2026-01'],
            );

            const allowedQueue = harness.buildWorkQueue({
                referrals: openReferrals,
                suicideAttempters: suicideCases,
                today,
                users: fullRoster,
                includeSuicideAttempters: canViewSuicideOverview(roster[0]) ? true : { assigneeOnly: roster[0].name },
            });
            assert.deepEqual(
                allowedQueue.followUps.filter((item) => item.kind === 'suicideAttempter').map((item) => item.key).sort(),
                ['2026-010', '2026-011'],
            );

            const renderHomeFor = (viewer) =>
                renderToStaticMarkup(
                    React.createElement(harness.HomePage, {
                        referrals: openReferrals,
                        suicideAttempters: suicideCases,
                        unregistered: [],
                        trashCount: 0,
                        currentUser: viewer,
                        users: fullRoster,
                        onNavigate: () => {},
                        onImportReferral: () => {},
                        selectedTeam: 'all',
                        setSelectedTeam: () => {},
                    }),
                );

            for (const allowedViewer of [roster[0], roster[1], roster[2]]) {
                const html = renderHomeFor(allowedViewer);
                assert.match(html, /집중 사례관리 대상/);
                assert.match(html, /자살시도자 개인정보 동의율/);
                assert.match(html, /자살시도자 7일/);
                assert.match(html, /의뢰일과 자살시도자 접수일로 집계/);
            }

            const legacyAssigneeHomeHtml = renderHomeFor(roster[3]);
            assert.match(legacyAssigneeHomeHtml, /박○○/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /최○○/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /정○○/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /집중 사례관리 대상/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /자살시도자 개인정보 동의율/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /자살시도자 7일/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /자살시도자 접수일로 집계/);
            assert.doesNotMatch(legacyAssigneeHomeHtml, /권한이 없습니다/);
            assert.match(legacyAssigneeHomeHtml, /전체 의뢰/);
            assert.match(legacyAssigneeHomeHtml, /미등록 모니터링/);

            const unassignedUserHomeHtml = renderHomeFor(unassignedRegular);
            assert.doesNotMatch(unassignedUserHomeHtml, /박○○/);
            assert.doesNotMatch(unassignedUserHomeHtml, /최○○/);
            assert.doesNotMatch(unassignedUserHomeHtml, /정○○/);
            assert.doesNotMatch(unassignedUserHomeHtml, /자살시도자/);

            const renderPanelFor = (viewer) =>
                renderToStaticMarkup(
                    React.createElement(harness.WorkQueuePanel, {
                        referrals: openReferrals,
                        suicideAttempters: suicideCases,
                        currentUser: viewer,
                        users: fullRoster,
                        onOpenReferral: () => {},
                        onOpenSuicideAttempters: () => {},
                    }),
                );

            const legacyPanelHtml = renderPanelFor(roster[3]);
            assert.match(legacyPanelHtml, /박○○/);
            assert.doesNotMatch(legacyPanelHtml, /최○○/);
            assert.doesNotMatch(legacyPanelHtml, /정○○/);
            assert.doesNotMatch(legacyPanelHtml, /자살시도자 7일/);

            const unassignedPanelHtml = renderPanelFor(unassignedRegular);
            assert.doesNotMatch(unassignedPanelHtml, /자살시도자/);

            const managerPanelHtml = renderPanelFor(roster[1]);
            assert.match(managerPanelHtml, /자살시도자 7일/);
        } finally {
            harness.cleanup();
        }
    });
});

describe('server /api/suicideattempters assignee validation', () => {
    it('enforces canBeSuicideAssignee on POST/PUT/PATCH while preserving unchanged legacy assignees on update', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mentalhealt-sa-assignee-'));
        const users = [
            {
                id: 'u-admin',
                username: 'admin',
                password: 'AdminPassword1!',
                name: '가짜센터관리',
                role: 'admin',
                team: '회복팀',
                status: 'active',
            },
            {
                id: 'u-sa',
                username: 'sa_staff',
                password: 'StaffPassword1!',
                name: '가짜자살담당',
                role: 'user',
                team: '자살예방센터',
                status: 'active',
            },
            {
                id: 'u-mgr',
                username: 'team_mgr',
                password: 'ManagerPassword1!',
                name: '가짜증진팀장',
                role: 'manager',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'u-reg',
                username: 'other_staff',
                password: 'OtherPassword1!',
                name: '가짜일반직원',
                role: 'user',
                team: '회복팀',
                status: 'active',
            },
            {
                id: 'u-reg-2',
                username: 'other_staff2',
                password: 'OtherPassword2!',
                name: '가짜타팀일반',
                role: 'user',
                team: '아동청소년',
                status: 'active',
            },
            {
                id: 'u-sus',
                username: 'suspended_sa',
                password: 'SuspPassword1!',
                name: '가짜휴직담당',
                role: 'user',
                team: '자살예방센터',
                status: 'suspended',
            },
        ];
        const settings = {
            orgName: '테스트정신건강복지센터',
            orgShortName: '테스트',
            region: '창전동',
            setupCompleted: true,
            teams: [
                { name: '증진팀', code: 'JJ' },
                { name: '회복팀', code: 'HB' },
                { name: '자살예방센터', code: 'SA' },
                { name: '아동청소년', code: 'CY' },
                { name: '남부분소', code: 'SB' },
            ],
            subTeams: [],
            subTeamParent: '',
            regions: ['창전동'],
            referralPaths: ['경찰서'],
        };
        const initialLedger = [
            {
                uid: '2026-001',
                sn: '26-001',
                name: '김○○',
                age: 31,
                gender: '여성',
                receiptDate: '2026-12-01',
                privacyAcquisitionDate: '2026-12-01',
                requestAgency: '경찰',
                assignee: '가짜일반직원',
                region: '창전동',
                processingStatus: '처리중',
                registrationStatus: '미등록',
                version: 1,
                notes: [],
                attachments: [],
            },
        ];

        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'SuicideAttempters.json'), JSON.stringify(initialLedger, null, 2));

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const loginRes = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'sa_staff', password: 'StaffPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            for (const badAssignee of ['가짜일반직원', '가짜휴직담당', '등록안된이름', { bad: true }]) {
                const res = await fetch(`${origin}/api/suicideattempters`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        uid: '2026-050',
                        name: '이○○',
                        age: 28,
                        receiptDate: '2026-12-08',
                        assignee: badAssignee,
                    }),
                });
                assert.equal(res.status, 400);
                const body = await res.json();
                assert.equal(body.success, false);
                assert.equal(body.code, 'INVALID_SUICIDE_ASSIGNEE');
                assert.equal(body.error, INVALID_SUICIDE_ASSIGNEE_MESSAGE);
            }

            const diskAfterRejectedPosts = JSON.parse(
                fs.readFileSync(path.join(tmpDataDir, 'SuicideAttempters.json'), 'utf8'),
            );
            assert.equal(diskAfterRejectedPosts.length, 1);

            for (const [idx, validAssignee] of ['가짜자살담당', '가짜증진팀장', '가짜센터관리', ''].entries()) {
                const res = await fetch(`${origin}/api/suicideattempters`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        uid: `2026-10${idx}`,
                        name: '박○○',
                        age: 42,
                        receiptDate: '2026-12-08',
                        assignee: validAssignee,
                    }),
                });
                assert.equal(res.status, 200);
                const body = await res.json();
                assert.equal(body.success, true);
            }

            const badPut = await fetch(`${origin}/api/suicideattempters`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    uid: '2026-100',
                    name: '박○○',
                    age: 42,
                    receiptDate: '2026-12-08',
                    assignee: '가짜일반직원',
                    version: 1,
                }),
            });
            assert.equal(badPut.status, 400);
            const badPutBody = await badPut.json();
            assert.equal(badPutBody.code, 'INVALID_SUICIDE_ASSIGNEE');

            const badPatch = await fetch(`${origin}/api/suicideattempters/2026-100`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ assignee: '가짜휴직담당', version: 1 }),
            });
            assert.equal(badPatch.status, 400);

            const badLegacyReassign = await fetch(`${origin}/api/suicideattempters`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    ...initialLedger[0],
                    assignee: '가짜타팀일반',
                    version: 1,
                }),
            });
            assert.equal(badLegacyReassign.status, 400);

            const preservedLegacyUpdate = await fetch(`${origin}/api/suicideattempters`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    ...initialLedger[0],
                    processingStatus: '서비스동의',
                    version: 1,
                }),
            });
            assert.equal(preservedLegacyUpdate.status, 200);
            const preservedBody = await preservedLegacyUpdate.json();
            assert.equal(preservedBody.record.assignee, '가짜일반직원');
            assert.equal(preservedBody.record.processingStatus, '서비스동의');

            const validReassign = await fetch(`${origin}/api/suicideattempters`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({
                    ...preservedBody.record,
                    assignee: '가짜증진팀장',
                }),
            });
            assert.equal(validReassign.status, 200);
            const validReassignBody = await validReassign.json();
            assert.equal(validReassignBody.record.assignee, '가짜증진팀장');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
        }
    });
});
