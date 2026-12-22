import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import {
    INVALID_SUICIDE_ASSIGNEE_MESSAGE,
    canBeSuicideAssignee,
    canViewSuicideOverview,
    filterSuicideAssigneeUsers,
    filterSuicideAssigneesByTeam,
    getEligibleSuicideTeams,
    isEligibleSuicideAssigneeName,
    maskDestroyedSuicideRecordForExport,
    shouldMaskDestroyedSuicideRecord,
} from '../shared/suicideAccess.js';
import { createIntakeAssignment } from '../server/intake-assignment/index.js';
import { canAssignTeam, normalizeSettings } from '../server/intake-assignment/policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeUser(overrides = {}) {
    return {
        id: 'u-fake-default',
        username: 'fake_user',
        name: '가짜직원',
        role: 'user',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-11',
        status: 'active',
        team: '증진팀',
        ...overrides,
    };
}

function makeFakeDestroyedCase(overrides = {}) {
    return {
        uid: '2026-009',
        sn: '2026-009',
        name: '가짜파기대상',
        age: 27,
        gender: '남성',
        birthDate: '1999-05-15',
        phoneNumber: '010-0000-9999',
        address: '가짜구 가짜동 100',
        receiptDate: '2026-12-10',
        privacyAcquisitionDate: '2026-12-10',
        requestAgency: '경찰',
        pic: '가짜담당경관',
        infoTarget: '본인',
        assignee: '가짜예방팀원',
        team: '자살예방팀',
        region: '가짜동',
        processingStatus: '개인정보파기',
        disposalReason: '개인정보파기요청',
        interventionStatus: '일반상담(미등록)',
        registrationStatus: '미등록',
        notes: [
            {
                id: 'fake-note-1',
                author: '가짜예방팀원',
                content: '가짜상담메모비공개확인용',
                createdAt: '2026-12-10 10:00:00',
            },
        ],
        attachments: [],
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

async function buildTestBundle(initialOrgConfig = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suicide-brief-18-'));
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

    globalThis.__testLiveOrgConfig = {
        homeWorkQueueVisible: true,
        teams: [
            { name: '증진팀', code: 'JJ' },
            { name: '회복팀', code: 'HB' },
            { name: '자살예방팀', code: 'SA' },
            { name: '자살예방센터', code: 'SC' },
            { name: '아동청소년', code: 'AC' },
        ],
        regions: ['가짜동', '테스트동'],
        ...initialOrgConfig,
    };

    const stubs = {
        'services/orgConfig.mjs': `
            export const getRegions = () => globalThis.__testLiveOrgConfig.regions || ['가짜동'];
            export const getTeams = () => (globalThis.__testLiveOrgConfig.teams || []).map((t) => t.name);
            export const getOrgConfig = () => globalThis.__testLiveOrgConfig;
            export const getOrgShortName = () => '가짜센터';
        `,
        'services/apiClient.mjs': `
            export const apiClient = {
                getIntakeAssignment: async () => null,
                getMailIntakeEnabled: async () => ({ enabled: true }),
                getPendingReferrals: async () => [],
                getPendingSuicideMailCandidates: async () => [],
                deletePendingReferral: async () => ({ success: true }),
                refreshMailIntake: async () => ({ ok: true }),
                claimPendingSuicide: async (id) => ({ item: { id } }),
            };
        `,
        'components/common/document-modal/DocumentAttachmentModal.mjs': `
            export default function DocumentAttachmentModal() { return null; }
        `,
        'components/home/ReferralInbox.mjs': `
            export default function ReferralInbox() { return null; }
        `,
        'components/home/MailReferralDetails.mjs': `
            export default function MailReferralDetails() { return null; }
        `,
        'components/home/MailDocumentViewer.mjs': `
            export default function MailDocumentViewer() { return null; }
            export function getMailAttachmentKey(att) { return String(att?.url || att?.id || att?.name || ''); }
            export function isPreviewableMailAttachment() { return false; }
            export function resolveActiveMailAttachment() { return null; }
            export function applyMailDraftFieldChange(prevDraft, item, field, value) { return { ...(prevDraft || {}), [field]: value }; }
            export function mergeMailDraftIntoItem(item, draft) { return draft ? { ...item, ...draft } : item; }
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
    compileTs('utils/workQueue.ts');
    const reportsExportPath = compileTs('utils/reportsExport.ts');
    compileTs('components/home/PendingAssignment.tsx');
    const inboxPath = compileTs('components/home/SuicideMailReviewInbox.tsx');
    const formModalPath = compileTs('components/suicideAttempters/SuicideAttempterFormModal.tsx');
    const tablePath = compileTs('components/suicideAttempters/SuicideAttempterTable.tsx');
    compileTs('components/home/KeyStatsPanel.tsx');
    compileTs('components/home/WorkQueuePanel.tsx');
    const homePagePath = compileTs('components/home/HomePage.tsx');

    const realOrgConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-orgconfig-'));
    fs.writeFileSync(
        path.join(realOrgConfigDir, 'constants.mjs'),
        `export const TEAM_CODES = { '증진팀': 'JJ', '회복팀': 'HB', '자살예방센터': 'JY', '아동청소년': 'AC' }; export const TEAMS_CONFIG = {};`,
    );
    const realOrgSrc = fs
        .readFileSync(path.join(repoRoot, 'services/orgConfig.ts'), 'utf8')
        .replace("from '../constants'", "from './constants.mjs'");
    const realOrgOut = ts.transpileModule(realOrgSrc, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const realOrgMjs = path.join(realOrgConfigDir, 'orgConfig.mjs');
    fs.writeFileSync(realOrgMjs, realOrgOut);

    const [inboxMod, formModalMod, tableMod, homePageMod, reportsExportMod, realOrgConfigMod] = await Promise.all([
        import(pathToFileURL(inboxPath).href),
        import(pathToFileURL(formModalPath).href),
        import(pathToFileURL(tablePath).href),
        import(pathToFileURL(homePagePath).href),
        import(pathToFileURL(reportsExportPath).href),
        import(pathToFileURL(realOrgMjs).href),
    ]);

    return {
        setLiveOrgConfig: (patch) => {
            globalThis.__testLiveOrgConfig = { ...globalThis.__testLiveOrgConfig, ...patch };
        },
        cleanup: () => {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            fs.rmSync(realOrgConfigDir, { recursive: true, force: true });
        },
        SuicideMailReviewInbox: inboxMod.default,
        SuicideAttempterFormModal: formModalMod.default,
        SuicideAttempterTable: tableMod.default,
        HomePage: homePageMod.default,
        resolveReportsBulkExport: reportsExportMod.resolveReportsBulkExport,
        realOrgConfig: realOrgConfigMod,
    };
}

async function serveIntakeClaim(initialScope = 'suicide_team', assignmentSettings = { managersCanAssignTeam: true, teamAssignerIds: [] }) {
    const roster = [
        makeUser({ id: 'u-admin', name: '가짜관리자', role: 'admin', team: '증진팀' }),
        makeUser({ id: 'u-mgr', name: '가짜증진팀장', role: 'manager', team: '증진팀' }),
        makeUser({ id: 'u-sa-team', name: '가짜예방팀원', role: 'user', team: '자살예방팀' }),
        makeUser({ id: 'u-sa-center', name: '가짜센터팀원', role: 'user', team: '자살예방센터' }),
        makeUser({ id: 'u-other-staff', name: '가짜회복직원', role: 'user', team: '회복팀' }),
    ];
    let currentScope = initialScope;
    const tables = {
        Users: roster,
        IntakeAssignmentSettings: assignmentSettings,
        PendingReferrals: [
            {
                id: 'sa_mail_1',
                name: '가짜의심메일A',
                source: 'mail',
                mail: { suicideCandidate: true, matchedKeywords: ['자살시도'] },
            },
            {
                id: 'sa_mail_2',
                name: '가짜의심메일B',
                source: 'mail',
                mail: { suicideCandidate: true, matchedKeywords: ['자살시도'] },
            },
        ],
    };
    let actorId = 'u-sa-team';
    const findActor = () => roster.find((u) => u.id === actorId);
    const requireAuth = (req, _res, next) => {
        req.auth = findActor();
        next();
    };
    const requireAdmin = (req, res, next) =>
        findActor()?.role === 'admin' ? requireAuth(req, res, next) : res.status(403).json({ error: 'forbidden' });

    const intake = createIntakeAssignment({
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => {
            tables[name] = value;
        },
        requireAuth,
        requireAdmin,
        getTeams: () => ['증진팀', '회복팀', '자살예방팀', '자살예방센터'],
        getSuicideAccessScope: () => currentScope,
        notificationRepository: { createNotification: async () => {} },
    });

    const app = express();
    app.use(express.json());
    app.use('/api/intake-assignment', intake.router);
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}/api/intake-assignment`;
    return {
        roster,
        tables,
        setScope: (nextScope) => {
            currentScope = nextScope;
        },
        claim: async (asId, pendingId) => {
            actorId = asId;
            const res = await fetch(`${base}/pending/${encodeURIComponent(pendingId)}/claim`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
            });
            return { status: res.status, json: await res.json() };
        },
        close: () => server.close(),
    };
}

describe('할 일 1~3: 자살예방팀 판정 완화 및 담당팀-담당자 연결 표시 (회귀 1~5)', () => {
    const roster = [
        makeUser({ id: 'u-sa-team', name: '가짜예방팀원', team: '자살예방팀', role: 'user' }),
        makeUser({ id: 'u-sa-center', name: '가짜예방센터원', team: '자살예방센터', role: 'user' }),
        makeUser({ id: 'u-other-user', name: '가짜회복일반', team: '회복팀', role: 'user' }),
        makeUser({ id: 'u-youth-user', name: '가짜아동일반', team: '아동청소년', role: 'user' }),
        makeUser({ id: 'u-jj-mgr', name: '가짜증진팀장', team: '증진팀', role: 'manager' }),
        makeUser({ id: 'u-jj-user', name: '가짜증진일반', team: '증진팀', role: 'user' }),
        makeUser({ id: 'u-hb-admin', name: '가짜회복관리자', team: '회복팀', role: 'admin' }),
    ];

    it('1. 팀 이름이 자살예방팀인 일반 직원이 담당자 후보에 뜬다', async () => {
        const saTeamStaff = roster[0];
        assert.equal(canBeSuicideAssignee(saTeamStaff), true);
        assert.equal(canViewSuicideOverview(saTeamStaff), true);
        assert.equal(isEligibleSuicideAssigneeName('가짜예방팀원', roster), true);
        assert.equal(
            filterSuicideAssigneeUsers(roster).some((u) => u.name === '가짜예방팀원'),
            true,
        );

        const bundle = await buildTestBundle();
        try {
            const modalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    initialData: { team: '자살예방팀' },
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: saTeamStaff,
                    showToast: () => {},
                    users: roster,
                }),
            );
            assert.match(modalHtml, /<option[^>]*value="자살예방팀"[^>]*>자살예방팀<\/option>/);
            assert.match(modalHtml, /<option[^>]*value="가짜예방팀원"[^>]*>가짜예방팀원<\/option>/);
        } finally {
            bundle.cleanup();
        }
    });

    it('2. 팀 이름이 자살예방센터인 일반 직원도 여전히 담당자 후보에 뜬다', async () => {
        const saCenterStaff = roster[1];
        assert.equal(canBeSuicideAssignee(saCenterStaff), true);
        assert.equal(canViewSuicideOverview(saCenterStaff), true);
        assert.equal(isEligibleSuicideAssigneeName('가짜예방센터원', roster), true);

        const bundle = await buildTestBundle();
        try {
            const modalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    initialData: { team: '자살예방센터' },
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: saCenterStaff,
                    showToast: () => {},
                    users: roster,
                }),
            );
            assert.match(modalHtml, /<option[^>]*value="자살예방센터"[^>]*>자살예방센터<\/option>/);
            assert.match(modalHtml, /<option[^>]*value="가짜예방센터원"[^>]*>가짜예방센터원<\/option>/);
        } finally {
            bundle.cleanup();
        }
    });

    it('3. 다른 팀 일반 직원은 안 뜨고 팀장·관리자는 뜨며 안내 문구가 자살예방팀 기준으로 표시된다', () => {
        assert.equal(
            INVALID_SUICIDE_ASSIGNEE_MESSAGE,
            '자살시도자 담당자는 자살예방팀 팀원 또는 팀장·관리자만 지정할 수 있습니다.',
        );
        assert.equal(canBeSuicideAssignee(roster[2]), false);
        assert.equal(canBeSuicideAssignee(roster[3]), false);
        assert.equal(canBeSuicideAssignee(roster[5]), false);
        assert.equal(canBeSuicideAssignee(roster[4]), true);
        assert.equal(canBeSuicideAssignee(roster[6]), true);

        assert.deepEqual(
            filterSuicideAssigneeUsers(roster).map((u) => u.name),
            ['가짜예방팀원', '가짜예방센터원', '가짜증진팀장', '가짜회복관리자'],
        );
    });

    it('4. 담당팀을 고르면 그 팀의 자격 있는 사람만 담당자 목록에 뜨고 미선택 시 비워둔다', async () => {
        const configuredTeams = ['증진팀', '회복팀', '자살예방팀', '자살예방센터', '아동청소년'];
        assert.deepEqual(getEligibleSuicideTeams(roster, configuredTeams), [
            '증진팀',
            '회복팀',
            '자살예방팀',
            '자살예방센터',
        ]);
        assert.deepEqual(filterSuicideAssigneesByTeam(roster, ''), []);
        assert.deepEqual(
            filterSuicideAssigneesByTeam(roster, '증진팀').map((u) => u.name),
            ['가짜증진팀장'],
        );
        assert.deepEqual(
            filterSuicideAssigneesByTeam(roster, '자살예방팀').map((u) => u.name),
            ['가짜예방팀원'],
        );

        const bundle = await buildTestBundle();
        try {
            const unselectedHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                    teams: configuredTeams,
                }),
            );
            assert.match(unselectedHtml, /담당팀을 먼저 선택하세요/);
            assert.doesNotMatch(unselectedHtml, /<option value="아동청소년">/);
            assert.doesNotMatch(unselectedHtml, /<option value="가짜예방팀원">/);
            assert.doesNotMatch(unselectedHtml, /<option value="가짜증진팀장">/);

            const jjSelectedHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    initialData: { team: '증진팀' },
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                    teams: configuredTeams,
                }),
            );
            assert.match(jjSelectedHtml, /<option[^>]*value="가짜증진팀장"[^>]*>가짜증진팀장<\/option>/);
            assert.doesNotMatch(jjSelectedHtml, /<option[^>]*>가짜증진일반/);
            assert.doesNotMatch(jjSelectedHtml, /<option[^>]*>가짜예방팀원/);
            assert.doesNotMatch(jjSelectedHtml, /<option[^>]*>가짜회복관리자/);
        } finally {
            bundle.cleanup();
        }
    });

    it('5. 이미 배정된 옛 담당자 및 다른 팀 팀장 배정은 목록에 없어도 편집 폼에 그대로 보인다', async () => {
        const bundle = await buildTestBundle();
        try {
            const legacyIneligibleRecord = {
                ...makeFakeDestroyedCase({ processingStatus: '처리중' }),
                team: '',
                assignee: '가짜회복일반',
            };
            const legacyHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: legacyIneligibleRecord,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [legacyIneligibleRecord],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                }),
            );
            assert.match(
                legacyHtml,
                /<option[^>]*value="가짜회복일반"[^>]*disabled[^>]*>가짜회복일반 \(기존 배정\)<\/option>/,
            );

            const crossTeamManagerRecord = {
                ...makeFakeDestroyedCase({ processingStatus: '처리중' }),
                team: '자살예방팀',
                assignee: '가짜증진팀장',
            };
            const crossTeamHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: crossTeamManagerRecord,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [crossTeamManagerRecord],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                }),
            );
            assert.match(crossTeamHtml, /<option[^>]*value="가짜증진팀장"[^>]*>가짜증진팀장 \(기존 배정\)<\/option>/);
        } finally {
            bundle.cleanup();
        }
    });
});

describe('할 일 4: 관리자 자살시도자 담당 범위 선택 연동 (회귀 6~8)', () => {
    const roster = [
        makeUser({ id: 'u-sa', name: '가짜예방팀원', team: '자살예방팀', role: 'user' }),
        makeUser({ id: 'u-other', name: '가짜아동직원', team: '아동청소년', role: 'user' }),
        makeUser({ id: 'u-admin', name: '가짜관리자', team: '증진팀', role: 'admin' }),
    ];

    it('6. 기본값(설정 없음)은 자살예방팀만(suicide_team)으로 동작한다', async () => {
        const bundle = await buildTestBundle();
        try {
            assert.equal(bundle.realOrgConfig.DEFAULT_SETTINGS.suicideAccessScope, 'suicide_team');
            assert.equal(bundle.realOrgConfig.sanitizeOrgSettings({}).suicideAccessScope, 'suicide_team');
            assert.equal(
                bundle.realOrgConfig.sanitizeOrgSettings({ teams: [{ name: '증진팀', code: 'JJ' }] }).suicideAccessScope,
                'suicide_team',
            );
            assert.equal(canBeSuicideAssignee(roster[1]), false);
            assert.equal(canViewSuicideOverview(roster[1]), false);

            const homeHtml = renderToStaticMarkup(
                React.createElement(bundle.HomePage, {
                    referrals: [],
                    suicideAttempters: [makeFakeDestroyedCase({ processingStatus: '처리중' })],
                    unregistered: [],
                    trashCount: 0,
                    currentUser: roster[1],
                    users: roster,
                    onNavigate: () => {},
                    onImportReferral: () => {},
                    selectedTeam: 'all',
                    setSelectedTeam: () => {},
                }),
            );
            assert.doesNotMatch(homeHtml, /집중 사례관리 대상/);
        } finally {
            bundle.cleanup();
        }
    });

    it('7. 전 직원 모드에서는 다른 팀 일반 직원도 담당자 후보·메인화면·서버 검증에 허용된다', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-scope-server-'));
        const usersWithPasswords = [
            {
                id: 'u-admin',
                username: 'admin',
                password: 'AdminPassword1!',
                name: '가짜관리자',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'u-other',
                username: 'youth_staff',
                password: 'StaffPassword1!',
                name: '가짜아동직원',
                role: 'user',
                team: '아동청소년',
                status: 'active',
            },
        ];
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(usersWithPasswords, null, 2));
        fs.writeFileSync(
            path.join(tmpDataDir, 'Settings.json'),
            JSON.stringify({
                orgName: '가짜센터',
                orgShortName: '가짜',
                region: '가짜동',
                setupCompleted: true,
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '자살예방팀', code: 'SA' },
                    { name: '아동청소년', code: 'AC' },
                ],
                regions: ['가짜동'],
                referralPaths: ['경찰서'],
            }),
        );

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });
        const bundle = await buildTestBundle({ suicideAccessScope: 'all_staff' });

        try {
            assert.equal(canBeSuicideAssignee(roster[1], 'all_staff'), true);
            assert.equal(canViewSuicideOverview(roster[1], 'all_staff'), true);

            const allStaffHomeHtml = renderToStaticMarkup(
                React.createElement(bundle.HomePage, {
                    referrals: [],
                    suicideAttempters: [makeFakeDestroyedCase({ processingStatus: '처리중' })],
                    unregistered: [],
                    trashCount: 0,
                    currentUser: roster[1],
                    users: roster,
                    onNavigate: () => {},
                    onImportReferral: () => {},
                    selectedTeam: 'all',
                    setSelectedTeam: () => {},
                }),
            );
            assert.match(allStaffHomeHtml, /집중 사례관리 대상/);

            const allStaffModalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    initialData: { team: '아동청소년' },
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: roster[1],
                    showToast: () => {},
                    users: roster,
                    suicideAccessScope: 'all_staff',
                }),
            );
            assert.match(allStaffModalHtml, /<option[^>]*value="아동청소년"[^>]*>아동청소년<\/option>/);
            assert.match(allStaffModalHtml, /<option[^>]*value="가짜아동직원"[^>]*>가짜아동직원<\/option>/);

            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const loginRes = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'admin', password: 'AdminPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const initialSettings = await (await fetch(`${origin}/api/settings`, { headers })).json();
            assert.equal(initialSettings.suicideAccessScope, 'suicide_team');

            const enableAllRes = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ suicideAccessScope: 'all_staff' }),
            });
            assert.equal(enableAllRes.status, 200);

            const allowedPost = await fetch(`${origin}/api/suicideattempters`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    uid: '2026-201',
                    name: '가짜허용테스트',
                    age: 30,
                    receiptDate: '2026-12-11',
                    assignee: '가짜아동직원',
                }),
            });
            assert.equal(allowedPost.status, 200);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
            bundle.cleanup();
        }
    });

    it('8. 설정을 다시 자살예방팀만으로 바꾸면 다른 팀 일반 직원은 후보·메인화면·서버 저장에서 다시 차단된다', async () => {
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-scope-revert-'));
        fs.writeFileSync(
            path.join(tmpDataDir, 'Users.json'),
            JSON.stringify([
                {
                    id: 'u-admin',
                    username: 'admin',
                    password: 'AdminPassword1!',
                    name: '가짜관리자',
                    role: 'admin',
                    team: '증진팀',
                    status: 'active',
                },
                {
                    id: 'u-other',
                    username: 'youth_staff',
                    password: 'StaffPassword1!',
                    name: '가짜아동직원',
                    role: 'user',
                    team: '아동청소년',
                    status: 'active',
                },
            ]),
        );
        fs.writeFileSync(
            path.join(tmpDataDir, 'Settings.json'),
            JSON.stringify({
                orgName: '가짜센터',
                orgShortName: '가짜',
                region: '가짜동',
                setupCompleted: true,
                suicideAccessScope: 'all_staff',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '자살예방팀', code: 'SA' },
                    { name: '아동청소년', code: 'AC' },
                ],
                regions: ['가짜동'],
                referralPaths: ['경찰서'],
            }),
        );

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: { ...process.env, PORT: String(port), DATA_DIR: tmpDataDir },
            stdio: 'ignore',
        });
        const bundle = await buildTestBundle({ suicideAccessScope: 'all_staff' });

        try {
            bundle.setLiveOrgConfig({ suicideAccessScope: 'suicide_team' });
            const revertedModalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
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
            assert.doesNotMatch(revertedModalHtml, /<option value="아동청소년">/);
            assert.doesNotMatch(revertedModalHtml, /가짜아동직원/);

            const revertedHomeHtml = renderToStaticMarkup(
                React.createElement(bundle.HomePage, {
                    referrals: [],
                    suicideAttempters: [makeFakeDestroyedCase({ processingStatus: '처리중' })],
                    unregistered: [],
                    trashCount: 0,
                    currentUser: roster[1],
                    users: roster,
                    onNavigate: () => {},
                    onImportReferral: () => {},
                    selectedTeam: 'all',
                    setSelectedTeam: () => {},
                }),
            );
            assert.doesNotMatch(revertedHomeHtml, /집중 사례관리 대상/);

            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const loginRes = await fetch(`${origin}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: origin },
                body: JSON.stringify({ username: 'admin', password: 'AdminPassword1!' }),
            });
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            const headers = { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie };

            const revertRes = await fetch(`${origin}/api/settings`, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ suicideAccessScope: 'suicide_team' }),
            });
            assert.equal(revertRes.status, 200);

            const blockedPost = await fetch(`${origin}/api/suicideattempters`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    uid: '2026-202',
                    name: '가짜차단테스트',
                    age: 30,
                    receiptDate: '2026-12-11',
                    assignee: '가짜아동직원',
                }),
            });
            assert.equal(blockedPost.status, 400);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
            bundle.cleanup();
        }
    });
});

describe('할 일 5: 자살시도자 검토함 배정 역할 제거 및 직접 가져가기 (회귀 9~12)', () => {
    it('9. 자살예방팀 일반 팀원이 가져가기 요청 시 본인과 본인 팀으로 즉시 지정되고 검토함에 내가 접수하기 단추만 표시된다', async () => {
        const api = await serveIntakeClaim('suicide_team');
        const bundle = await buildTestBundle();
        try {
            const inboxHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideMailReviewInbox, {
                    candidates: [
                        {
                            id: 'sa_mail_1',
                            name: '가짜의심메일A',
                            createdAt: '2026-12-11T00:00:00.000Z',
                            mail: { suicideCandidate: true, matchedKeywords: ['자살시도'] },
                        },
                    ],
                    mailIntakeEnabled: true,
                    onDismiss: () => {},
                    onRegisterToLedger: () => {},
                    currentUser: api.roster[2],
                    users: api.roster,
                    assignment: {
                        settings: { managersCanAssignTeam: true, teamAssignerIds: ['u-admin'] },
                        teams: ['증진팀', '자살예방팀'],
                        me: { canAssignTeam: true, staffAssignTeams: ['자살예방팀'] },
                    },
                    onItemUpdated: () => {},
                }),
            );
            assert.match(inboxHtml, /내가 접수하기/);
            assert.doesNotMatch(inboxHtml, /aria-label="팀 배정"/);
            assert.doesNotMatch(inboxHtml, /aria-label="담당자 지정"/);

            const claimed = await api.claim('u-sa-team', 'sa_mail_1');
            assert.equal(claimed.status, 200);
            assert.equal(claimed.json.item.assignedTeam, '자살예방팀');
            assert.equal(claimed.json.item.assignedStaffId, 'u-sa-team');
            assert.equal(claimed.json.item.assignedStaffName, '가짜예방팀원');
        } finally {
            api.close();
            bundle.cleanup();
        }
    });

    it('10. 팀 배정 권한이 없는 일반 팀원도 배정 역할 없이 직접 가져갈 수 있다', async () => {
        const strictSettings = normalizeSettings({ managersCanAssignTeam: false, teamAssignerIds: [] });
        const api = await serveIntakeClaim('suicide_team', strictSettings);
        try {
            const saRegularStaff = api.roster[2];
            assert.equal(canAssignTeam(saRegularStaff, strictSettings), false);

            const claimed = await api.claim('u-sa-team', 'sa_mail_1');
            assert.equal(claimed.status, 200);
            assert.equal(claimed.json.item.assignedStaffId, 'u-sa-team');
            assert.equal(claimed.json.item.assignedStaffName, '가짜예방팀원');
        } finally {
            api.close();
        }
    });

    it('11. 이미 가져간 건은 두 번째 사람이 못 가져가고 기존 접수자가 유지된다', async () => {
        const api = await serveIntakeClaim('suicide_team');
        const bundle = await buildTestBundle();
        try {
            const first = await api.claim('u-sa-team', 'sa_mail_1');
            assert.equal(first.status, 200);

            const second = await api.claim('u-sa-center', 'sa_mail_1');
            assert.equal(second.status, 409);
            assert.match(second.json.error, /가짜예방팀원/);

            const stored = api.tables.PendingReferrals.find((p) => p.id === 'sa_mail_1');
            assert.equal(stored.assignedStaffId, 'u-sa-team');
            assert.equal(stored.assignedStaffName, '가짜예방팀원');

            const claimedInboxHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideMailReviewInbox, {
                    candidates: [
                        {
                            ...stored,
                            createdAt: '2026-12-11T00:00:00.000Z',
                        },
                    ],
                    mailIntakeEnabled: true,
                    onDismiss: () => {},
                    onRegisterToLedger: () => {},
                    currentUser: api.roster[3],
                    users: api.roster,
                }),
            );
            assert.doesNotMatch(claimedInboxHtml, /내가 접수하기/);
            assert.match(claimedInboxHtml, /자살예방팀 · 가짜예방팀원/);
        } finally {
            api.close();
            bundle.cleanup();
        }
    });

    it('11-1. 자살 팀원이라도 일반 의뢰 건은 직접 접수(claim)할 수 없다', async () => {
        const api = await serveIntakeClaim('suicide_team');
        try {
            api.tables.PendingReferrals.push({
                id: 'general_1',
                name: '가짜일반의뢰',
                source: 'mail',
                mail: { subject: '일반 의뢰서 송부' },
            });
            const claimed = await api.claim('u-sa-team', 'general_1');
            assert.equal(claimed.status, 403);
            const stored = api.tables.PendingReferrals.find((p) => p.id === 'general_1');
            assert.equal(stored.assignedStaffId, undefined);
            assert.equal(stored.assignedTeam, undefined);
        } finally {
            api.close();
        }
    });

    it('12. 전 직원 모드에서는 다른 팀 일반 직원도 가져갈 수 있고 자살예방팀만 모드에서는 거부된다', async () => {
        const api = await serveIntakeClaim('suicide_team');
        try {
            const deniedInTeamOnly = await api.claim('u-other-staff', 'sa_mail_1');
            assert.equal(deniedInTeamOnly.status, 403);

            api.setScope('all_staff');
            const allowedInAllStaff = await api.claim('u-other-staff', 'sa_mail_1');
            assert.equal(allowedInAllStaff.status, 200);
            assert.equal(allowedInAllStaff.json.item.assignedTeam, '회복팀');
            assert.equal(allowedInAllStaff.json.item.assignedStaffId, 'u-other-staff');
            assert.equal(allowedInAllStaff.json.item.assignedStaffName, '가짜회복직원');
        } finally {
            api.close();
        }
    });
});

describe('할 일 6: 개인정보파기 건 익명 처리 관리자 선택 기능 (회귀 13~18)', () => {
    const roster = [
        makeUser({ id: 'u-sa', name: '가짜예방팀원', team: '자살예방팀', role: 'user' }),
    ];

    it('13. 설정 켜짐 + 처리상태 개인정보파기인 가짜 건의 카드와 엑셀 내보내기에서 이름·성별·나이·연락처·메모가 숨겨지고 SN과 업무 칸만 보인다', async () => {
        const bundle = await buildTestBundle({ anonymizeDestroyedSuicide: true });
        try {
            const destroyed = makeFakeDestroyedCase();
            const cardHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterTable, {
                    data: [destroyed],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    currentUser: roster[0],
                    users: roster,
                    anonymizeDestroyed: true,
                }),
            );

            assert.match(cardHtml, /2026-009/);
            assert.match(cardHtml, /익명 처리됨/);
            assert.match(cardHtml, /가짜예방팀원/);
            assert.match(cardHtml, /개인정보파기/);
            assert.doesNotMatch(cardHtml, /가짜파기대상/);
            assert.doesNotMatch(cardHtml, /010-0000-9999/);
            assert.doesNotMatch(cardHtml, /연락처 미상/);
            assert.doesNotMatch(cardHtml, /27세/);
            assert.doesNotMatch(cardHtml, /\[남성/);
            assert.doesNotMatch(cardHtml, /가짜상담메모비공개확인용/);
            assert.doesNotMatch(cardHtml, /신규 상담 메모 추가/);

            const maskedExport = maskDestroyedSuicideRecordForExport(destroyed, true);
            assert.equal(maskedExport.sn, '2026-009');
            assert.equal(maskedExport.name, '');
            assert.equal(maskedExport.phoneNumber, '');
            assert.equal(maskedExport.gender, '');
            assert.equal(maskedExport.age, '');
            assert.deepEqual(maskedExport.notes, []);

            const reportPlan = bundle.resolveReportsBulkExport({
                activeTab: 'suicide',
                selectedTeam: '전체',
                branchTeam: '',
                filteredReferrals: [],
                filteredSaReferrals: [destroyed],
                anonymizeDestroyedSuicide: true,
            });
            assert.equal(reportPlan.kind, 'download');
            assert.equal(reportPlan.rows[0].name, '');
            assert.equal(reportPlan.rows[0].sn, '2026-009');
        } finally {
            bundle.cleanup();
        }
    });

    it('14. 설정 꺼짐 + 같은 개인정보파기 건은 카드와 엑셀 내보내기에서 그대로 보인다', async () => {
        const bundle = await buildTestBundle({ anonymizeDestroyedSuicide: false });
        try {
            const destroyed = makeFakeDestroyedCase();
            const cardHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterTable, {
                    data: [destroyed],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    currentUser: roster[0],
                    users: roster,
                    anonymizeDestroyed: false,
                }),
            );

            assert.match(cardHtml, /가짜파기대상/);
            assert.match(cardHtml, /010-0000-9999/);
            assert.match(cardHtml, /남성/);
            assert.match(cardHtml, /27세/);
            assert.match(cardHtml, /가짜상담메모비공개확인용/);
            assert.match(cardHtml, /신규 상담 메모 추가/);
            assert.doesNotMatch(cardHtml, /익명 처리됨/);

            const unmaskedExport = maskDestroyedSuicideRecordForExport(destroyed, false);
            assert.equal(unmaskedExport.name, '가짜파기대상');
            assert.equal(unmaskedExport.phoneNumber, '010-0000-9999');
        } finally {
            bundle.cleanup();
        }
    });

    it('15. 설정 없음(기본값)일 때 익명 처리 꺼짐으로 동작하여 그대로 보인다', async () => {
        const bundle = await buildTestBundle();
        try {
            assert.equal(bundle.realOrgConfig.DEFAULT_SETTINGS.anonymizeDestroyedSuicide, false);
            assert.equal(bundle.realOrgConfig.sanitizeOrgSettings({}).anonymizeDestroyedSuicide, false);
            assert.equal(shouldMaskDestroyedSuicideRecord({ processingStatus: '개인정보파기' }), false);

            const destroyed = makeFakeDestroyedCase();
            const cardHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterTable, {
                    data: [destroyed],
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
            assert.match(cardHtml, /2026-009/);
            assert.match(cardHtml, /가짜파기대상/);
            assert.match(cardHtml, /010-0000-9999/);
        } finally {
            bundle.cleanup();
        }
    });

    it('16. 같은 개인정보파기 건의 상세·편집 화면(SuicideAttempterFormModal)에서도 설정대로 숨겨지거나 표시된다', async () => {
        const bundle = await buildTestBundle();
        try {
            const destroyed = makeFakeDestroyedCase();

            const maskedModalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: destroyed,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [destroyed],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                    anonymizeDestroyed: true,
                }),
            );
            assert.match(maskedModalHtml, /value="2026-009"/);
            assert.doesNotMatch(maskedModalHtml, /가짜파기대상/);
            assert.doesNotMatch(maskedModalHtml, /010-0000-9999/);
            assert.doesNotMatch(maskedModalHtml, /1999-05-15/);
            assert.doesNotMatch(maskedModalHtml, /가짜상담메모비공개확인용/);
            assert.doesNotMatch(maskedModalHtml, /상담\/개입 내용을 입력하세요/);

            const unmaskedModalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: destroyed,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [destroyed],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                    anonymizeDestroyed: false,
                }),
            );
            assert.match(unmaskedModalHtml, /가짜파기대상/);
            assert.match(unmaskedModalHtml, /010-0000-9999/);
            assert.match(unmaskedModalHtml, /1999-05-15/);
            assert.match(unmaskedModalHtml, /가짜상담메모비공개확인용/);
        } finally {
            bundle.cleanup();
        }
    });

    it('17. 처리상태를 개인정보파기에서 다른 상태로 되돌리면 카드와 상세 화면에서 개인정보가 다시 보인다', async () => {
        const bundle = await buildTestBundle({ anonymizeDestroyedSuicide: true });
        try {
            const restored = makeFakeDestroyedCase({ processingStatus: '처리중' });

            const cardHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterTable, {
                    data: [restored],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    currentUser: roster[0],
                    users: roster,
                    anonymizeDestroyed: true,
                }),
            );
            assert.match(cardHtml, /가짜파기대상/);
            assert.match(cardHtml, /010-0000-9999/);
            assert.match(cardHtml, /27세/);
            assert.match(cardHtml, /가짜상담메모비공개확인용/);

            const modalHtml = renderToStaticMarkup(
                React.createElement(bundle.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: restored,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [restored],
                    currentUser: roster[0],
                    showToast: () => {},
                    users: roster,
                    anonymizeDestroyed: true,
                }),
            );
            assert.match(modalHtml, /가짜파기대상/);
            assert.match(modalHtml, /010-0000-9999/);
            assert.match(modalHtml, /가짜상담메모비공개확인용/);
        } finally {
            bundle.cleanup();
        }
    });

    it('18. 처리상태가 개인정보파기가 아닌 건은 설정과 무관하게 항상 그대로 보인다', async () => {
        const bundle = await buildTestBundle({ anonymizeDestroyedSuicide: true });
        try {
            for (const status of ['처리중', '서비스동의', '거부']) {
                const activeRecord = makeFakeDestroyedCase({
                    uid: `2026-30-${status}`,
                    name: `가짜일반상태_${status}`,
                    processingStatus: status,
                });
                assert.equal(shouldMaskDestroyedSuicideRecord(activeRecord, true), false);
                assert.equal(shouldMaskDestroyedSuicideRecord(activeRecord, false), false);

                const cardHtml = renderToStaticMarkup(
                    React.createElement(bundle.SuicideAttempterTable, {
                        data: [activeRecord],
                        onEdit: () => {},
                        onOpenNotes: () => {},
                        selectedIds: new Set(),
                        onToggleSelect: () => {},
                        onToggleSelectAll: () => {},
                        onOpenAttachments: () => {},
                        currentUser: roster[0],
                        users: roster,
                        anonymizeDestroyed: true,
                    }),
                );
                assert.match(cardHtml, new RegExp(`가짜일반상태_${status}`));
                assert.match(cardHtml, /010-0000-9999/);
                assert.match(cardHtml, /가짜상담메모비공개확인용/);
            }
        } finally {
            bundle.cleanup();
        }
    });
});
