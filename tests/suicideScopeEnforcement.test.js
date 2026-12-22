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
import { hashPassword } from '../server/auth/passwordHash.js';
import { normalizeAnonymizeDestroyedSuicide } from '../shared/suicideAccess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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
        await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Server on port ${port} did not start within ${timeoutMs}ms`);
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

async function buildFrontendBundle(initialOrgConfig = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-scope-enforce-ui-'));
    const reactUrl = import.meta.resolve('react');
    const lucideUrl = import.meta.resolve('lucide-react');
    const lodashUrl = import.meta.resolve('lodash');
    const xlsxUrl = import.meta.resolve('xlsx');

    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true });
    for (const sharedFile of fs.readdirSync(path.join(repoRoot, 'shared'))) {
        if (sharedFile.endsWith('.js')) {
            fs.copyFileSync(
                path.join(repoRoot, 'shared', sharedFile),
                path.join(tmpDir, 'shared', sharedFile.replace(/\.js$/, '.mjs')),
            );
        }
    }

    globalThis.__testScopeOrgConfig = {
        homeWorkQueueVisible: true,
        suicideAccessScope: 'suicide_team',
        anonymizeDestroyedSuicide: false,
        teams: [
            { name: '증진팀', code: 'JJ' },
            { name: '회복팀', code: 'HB' },
            { name: '자살예방팀', code: 'SA' },
        ],
        regions: ['가짜동'],
        ...initialOrgConfig,
    };

    const stubs = {
        'services/orgConfig.mjs': `
            export const getRegions = () => globalThis.__testScopeOrgConfig.regions || ['가짜동'];
            export const getTeams = () => (globalThis.__testScopeOrgConfig.teams || []).map((t) => t.name);
            export const getOrgConfig = () => globalThis.__testScopeOrgConfig;
            export const getOrgShortName = () => '가짜센터';
            export const getAnonymizeDestroyedSuicide = () => Boolean(globalThis.__testScopeOrgConfig.anonymizeDestroyedSuicide);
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
                logActivity: async () => ({ success: true }),
            };
        `,
        'components/notifications/NotificationBell.mjs': `
            export function NotificationBell() { return null; }
        `,
        'components/layout/PageContainer.mjs': `
            import React from '${reactUrl}';
            export default function PageContainer({ children }) { return React.createElement('div', null, children); }
        `,
        'components/common/StatCard.mjs': `
            export default function StatCard() { return null; }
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
            .replace(/from\s+['"]xlsx['"]/g, `from '${xlsxUrl}'`)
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
    compileTs('utils/workQueue.ts');
    compileTs('utils/releaseNotes.ts');
    compileTs('utils/permissionFlags.ts');
    compileTs('utils/excelSanitize.ts');
    compileTs('components/home/PendingAssignment.tsx');
    compileTs('components/home/SuicideMailReviewInbox.tsx');
    compileTs('components/home/KeyStatsPanel.tsx');
    compileTs('components/home/WorkQueuePanel.tsx');
    const homePagePath = compileTs('components/home/HomePage.tsx');
    const sidebarPath = compileTs('components/layout/Sidebar.tsx');
    const dataMgmtPath = compileTs('components/data/DataManagementPage.tsx');

    const [homePageMod, sidebarMod, dataMgmtMod] = await Promise.all([
        import(pathToFileURL(homePagePath).href),
        import(pathToFileURL(sidebarPath).href),
        import(pathToFileURL(dataMgmtPath).href),
    ]);

    return {
        setOrgConfig: (patch) => {
            globalThis.__testScopeOrgConfig = { ...globalThis.__testScopeOrgConfig, ...patch };
        },
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
        HomePage: homePageMod.default,
        Sidebar: sidebarMod.default,
        buildJsonExportPayload: dataMgmtMod.buildJsonExportPayload,
    };
}

describe('#01 suicideAccessScope enforcement across server APIs, UI, legacy work queue, and JSON backup', () => {
    it('blocks non-suicide-team regular staff from ledger, mail candidates, and attachments in suicide_team mode while preserving legacy work queue and allowing all_staff mode', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-scope-api-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(path.join(attDir, '2026-001'), { recursive: true });
        fs.mkdirSync(path.join(attDir, 'sa_cand_1'), { recursive: true });
        fs.writeFileSync(path.join(attDir, '2026-001', 'police_doc.pdf'), '%PDF-1.4 fake sa police doc');
        fs.writeFileSync(path.join(attDir, 'sa_cand_1', 'er_notice.pdf'), '%PDF-1.4 fake er candidate doc');

        const users = [
            { id: 'u-admin', username: 'admin', password: hashPassword('Pass1234!'), name: '가짜관리자', role: 'admin', team: '증진팀', status: 'active' },
            { id: 'u-mgr', username: 'mgr_jj', password: hashPassword('Pass1234!'), name: '가짜증진팀장', role: 'manager', team: '증진팀', status: 'active' },
            { id: 'u-sa', username: 'sa_member', password: hashPassword('Pass1234!'), name: '가짜예방팀원', role: 'user', team: '자살예방팀', status: 'active' },
            { id: 'u-other', username: 'hb_staff', password: hashPassword('Pass1234!'), name: '가짜회복직원', role: 'user', team: '회복팀', status: 'active' },
            { id: 'u-legacy', username: 'legacy_staff', password: hashPassword('Pass1234!'), name: '가짜옛담당', role: 'user', team: '증진팀', status: 'active' },
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '가짜센터',
                suicideAccessScope: 'suicide_team',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '회복팀', code: 'HB' },
                    { name: '자살예방팀', code: 'SA' },
                ],
            }),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify([
                {
                    uid: '2026-001',
                    sn: '2026-001',
                    name: '가짜자살대상A',
                    phoneNumber: '010-1111-2222',
                    team: '자살예방팀',
                    assignee: '가짜예방팀원',
                    processingStatus: '처리중',
                    registrationStatus: '미등록',
                    receiptDate: '2026-12-10',
                    attachments: [{ id: 'police_doc.pdf', name: 'police_doc.pdf', url: '/attachments/2026-001/police_doc.pdf' }],
                    notes: [{ id: 'n1', content: '민감메모', createdAt: '2026-12-10' }],
                    version: 1,
                },
                {
                    uid: '2026-002',
                    sn: '2026-002',
                    name: '가짜옛배정대상B',
                    phoneNumber: '010-3333-4444',
                    team: '증진팀',
                    assignee: '가짜옛담당',
                    processingStatus: '처리중',
                    registrationStatus: '미등록',
                    receiptDate: '2026-12-01',
                    nextContactDate: '2026-12-10',
                    attachments: [],
                    notes: [{ id: 'n2', content: '옛배정민감메모원문', createdAt: '2026-12-02' }],
                    version: 1,
                },
            ]),
        );
        fs.writeFileSync(
            path.join(dataDir, 'PendingReferrals.json'),
            JSON.stringify([
                {
                    id: 'sa_cand_1',
                    source: 'mail',
                    isWebsiteReferral: false,
                    isSuicideCandidate: true,
                    intakeTarget: 'suicide_attempter',
                    name: '가짜응급실후보',
                    attachments: [{ id: 'er_notice.pdf', name: 'er_notice.pdf', url: '/attachments/sa_cand_1/er_notice.pdf' }],
                    mail: { suicideCandidate: true, subject: '자살시도 의뢰' },
                },
            ]),
        );

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const login = async (username) => {
                const res = await fetch(`${origin}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: origin },
                    body: JSON.stringify({ username, password: 'Pass1234!' }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };

            const adminCookie = await login('admin');
            const mgrCookie = await login('mgr_jj');
            const saCookie = await login('sa_member');
            const otherCookie = await login('hb_staff');
            const legacyCookie = await login('legacy_staff');

            const call = async (cookie, method, route, body) => {
                const res = await fetch(`${origin}${route}`, {
                    method,
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: origin,
                        Cookie: cookie,
                    },
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });
                return { status: res.status, json: await res.json().catch(() => null) };
            };

            assert.equal((await call(otherCookie, 'GET', '/api/suicideattempters')).status, 403);
            assert.equal((await call(otherCookie, 'POST', '/api/suicideattempters', { name: '무단등록', assignee: '가짜예방팀원' })).status, 403);
            assert.equal((await call(otherCookie, 'PATCH', '/api/suicideattempters/2026-001', { region: '가짜동', version: 1 })).status, 403);
            assert.equal((await call(otherCookie, 'PUT', '/api/suicideattempters', { uid: '2026-001', region: '가짜동', version: 1 })).status, 403);
            assert.equal((await call(otherCookie, 'GET', '/api/pending-referrals/suicide-candidates')).status, 403);
            assert.equal((await call(otherCookie, 'DELETE', '/api/pending-referrals/sa_cand_1')).status, 403);
            assert.equal((await fetch(`${origin}/attachments/2026-001/police_doc.pdf`, { headers: { Cookie: otherCookie } })).status, 403);
            assert.equal((await fetch(`${origin}/attachments/sa_cand_1/er_notice.pdf`, { headers: { Cookie: otherCookie } })).status, 403);
            assert.equal(
                (
                    await call(otherCookie, 'POST', '/api/upload', {
                        base64: Buffer.from('%PDF-1.4 unauthorized').toString('base64'),
                        filename: 'unauth.pdf',
                        mimeType: 'application/pdf',
                        folderType: 'suicideAttempter',
                    })
                ).status,
                403,
            );
            assert.equal((await call(otherCookie, 'DELETE', '/api/deleteFile/2026-001/police_doc.pdf')).status, 403);

            for (const authorizedCookie of [saCookie, mgrCookie, adminCookie]) {
                assert.equal((await call(authorizedCookie, 'GET', '/api/suicideattempters')).status, 200);
                assert.equal((await call(authorizedCookie, 'GET', '/api/pending-referrals/suicide-candidates')).status, 200);
                assert.equal((await fetch(`${origin}/attachments/2026-001/police_doc.pdf`, { headers: { Cookie: authorizedCookie } })).status, 200);
                assert.equal((await fetch(`${origin}/attachments/sa_cand_1/er_notice.pdf`, { headers: { Cookie: authorizedCookie } })).status, 200);
            }

            assert.equal((await call(legacyCookie, 'GET', '/api/suicideattempters')).status, 403);
            const myOpen = await call(legacyCookie, 'GET', '/api/suicideattempters/my-open-work-queue');
            assert.equal(myOpen.status, 200);
            assert.equal(myOpen.json.length, 1);
            assert.equal(myOpen.json[0].uid, '2026-002');
            assert.equal(myOpen.json[0].phoneNumber, undefined);
            assert.equal(myOpen.json[0].notes[0].content, undefined);

            const otherOpen = await call(otherCookie, 'GET', '/api/suicideattempters/my-open-work-queue');
            assert.equal(otherOpen.status, 200);
            assert.deepEqual(otherOpen.json, []);

            const switchAll = await call(adminCookie, 'PUT', '/api/settings', { suicideAccessScope: 'all_staff' });
            assert.equal(switchAll.status, 200);
            assert.equal((await call(otherCookie, 'GET', '/api/suicideattempters')).status, 200);
            assert.equal((await call(otherCookie, 'GET', '/api/pending-referrals/suicide-candidates')).status, 200);
            assert.equal((await fetch(`${origin}/attachments/2026-001/police_doc.pdf`, { headers: { Cookie: otherCookie } })).status, 200);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('hides HomePage suicide mail inbox and Sidebar suicide menu for non-scope staff while preserving legacy work queue and masking destroyed records in JSON export', async () => {
        const ui = await buildFrontendBundle({ suicideAccessScope: 'suicide_team', anonymizeDestroyedSuicide: false });
        try {
            const otherUser = { id: 'u-other', username: 'hb_staff', name: '가짜옛담당', role: 'user', team: '회복팀', status: 'active', createdDate: '2026-01-01', lastLogin: '2026-12-13' };
            const saUser = { id: 'u-sa', username: 'sa_member', name: '가짜예방팀원', role: 'user', team: '자살예방팀', status: 'active', createdDate: '2026-01-01', lastLogin: '2026-12-13' };
            const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

            const candidates = [
                {
                    id: 'sa_cand_1',
                    name: '가짜응급실후보노출금지',
                    createdAt: '2026-12-13T00:00:00.000Z',
                    mail: { suicideCandidate: true, matchedKeywords: ['자살시도'] },
                },
            ];
            const ownLegacySa = [
                {
                    uid: '2026-002',
                    sn: '2026-002',
                    name: '가짜본인옛배정미종결',
                    assignee: '가짜옛담당',
                    team: '회복팀',
                    receiptDate: today,
                    processingStatus: '처리중',
                    nextContactDate: today,
                    notes: [],
                    attachments: [],
                },
            ];

            const otherHomeHtml = renderToStaticMarkup(
                React.createElement(ui.HomePage, {
                    referrals: [],
                    suicideAttempters: ownLegacySa,
                    unregistered: [],
                    trashCount: 0,
                    currentUser: otherUser,
                    users: [otherUser, saUser],
                    onNavigate: () => {},
                    onImportReferral: () => {},
                    suicideMailCandidates: candidates,
                    onRegisterSuicideCandidate: () => {},
                    onDismissSuicideCandidate: () => {},
                    selectedTeam: 'all',
                    setSelectedTeam: () => {},
                }),
            );
            assert.doesNotMatch(otherHomeHtml, /suicide-mail-review-inbox/);
            assert.doesNotMatch(otherHomeHtml, /가짜응급실후보노출금지/);
            assert.match(otherHomeHtml, /가짜본인옛배정미종결/);

            const saHomeHtml = renderToStaticMarkup(
                React.createElement(ui.HomePage, {
                    referrals: [],
                    suicideAttempters: ownLegacySa,
                    unregistered: [],
                    trashCount: 0,
                    currentUser: saUser,
                    users: [otherUser, saUser],
                    onNavigate: () => {},
                    onImportReferral: () => {},
                    suicideMailCandidates: candidates,
                    onRegisterSuicideCandidate: () => {},
                    onDismissSuicideCandidate: () => {},
                    selectedTeam: 'all',
                    setSelectedTeam: () => {},
                }),
            );
            assert.match(saHomeHtml, /suicide-mail-review-inbox/);
            assert.match(saHomeHtml, /가짜응급실후보노출금지/);

            const otherSidebarHtml = renderToStaticMarkup(
                React.createElement(ui.Sidebar, {
                    currentUser: otherUser,
                    activePage: 'home',
                    setActivePage: () => {},
                    onLogout: () => {},
                }),
            );
            assert.doesNotMatch(otherSidebarHtml, /자살시도자/);

            const saSidebarHtml = renderToStaticMarkup(
                React.createElement(ui.Sidebar, {
                    currentUser: saUser,
                    activePage: 'home',
                    setActivePage: () => {},
                    onLogout: () => {},
                }),
            );
            assert.match(saSidebarHtml, /자살시도자/);

            ui.setOrgConfig({ suicideAccessScope: 'all_staff' });
            const allStaffSidebarHtml = renderToStaticMarkup(
                React.createElement(ui.Sidebar, {
                    currentUser: otherUser,
                    activePage: 'home',
                    setActivePage: () => {},
                    onLogout: () => {},
                }),
            );
            assert.match(allStaffSidebarHtml, /자살시도자/);

            assert.equal(normalizeAnonymizeDestroyedSuicide(undefined), false);
            const destroyedCase = {
                uid: '2026-099',
                sn: '2026-099',
                name: '가짜파기실명',
                gender: '여성',
                age: 33,
                birthDate: '1993-04-01',
                phoneNumber: '010-9999-8888',
                address: '가짜시 가짜로 99',
                processingStatus: '개인정보파기',
                notes: [{ id: 'n99', content: '파기된상담노트', createdAt: '2026-12-01' }],
                attachments: [],
            };
            const activeCase = {
                uid: '2026-100',
                sn: '2026-100',
                name: '가짜진행실명',
                gender: '남성',
                age: 40,
                birthDate: '1986-01-01',
                phoneNumber: '010-1234-5678',
                address: '가짜시 정상로 1',
                processingStatus: '처리중',
                notes: [{ id: 'n100', content: '정상노트', createdAt: '2026-12-01' }],
                attachments: [],
            };

            const jsonWhenOff = ui.buildJsonExportPayload({
                isSA: true,
                referrals: [],
                suicideAttempterReferrals: [destroyedCase, activeCase],
                anonymizeDestroyed: false,
            });
            assert.equal(jsonWhenOff[0].name, '가짜파기실명');
            assert.equal(jsonWhenOff[0].phoneNumber, '010-9999-8888');

            const jsonWhenOn = ui.buildJsonExportPayload({
                isSA: true,
                referrals: [],
                suicideAttempterReferrals: [destroyedCase, activeCase],
                anonymizeDestroyed: true,
            });
            assert.equal(jsonWhenOn[0].sn, '2026-099');
            assert.equal(jsonWhenOn[0].name, '');
            assert.equal(jsonWhenOn[0].phoneNumber, '');
            assert.equal(jsonWhenOn[0].birthDate, '');
            assert.equal(jsonWhenOn[0].address, '');
            assert.deepEqual(jsonWhenOn[0].notes, []);
            assert.equal(jsonWhenOn[1].name, '가짜진행실명');
            assert.equal(jsonWhenOn[1].phoneNumber, '010-1234-5678');
        } finally {
            ui.cleanup();
        }
    });
});
