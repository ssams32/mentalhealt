import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const HOME_UNSLOP_FILES = [
    'components/layout/Sidebar.tsx',
    'components/layout/ManualLinksBar.tsx',
    'components/notifications/NotificationBell.tsx',
    'components/mhis/MhisSyncStatusWidget.tsx',
    'components/home/HomePage.tsx',
    'components/home/KeyStatsPanel.tsx',
    'components/home/WorkQueuePanel.tsx',
    'components/home/ReleaseNotesCard.tsx',
    'components/home/DismissedWebsiteReferrals.tsx',
    'components/home/PendingAssignment.tsx',
    'components/home/ReferralInbox.tsx',
    'components/home/SuicideMailReviewInbox.tsx',
    'components/home/MailReferralDetails.tsx',
    'components/home/MailDocumentViewer.tsx',
    'components/home/SeptemberWebsiteReferralBanner.tsx',
];

const NO_PURPLE_SCOPE_FILES = [
    ...HOME_UNSLOP_FILES,
    'App.tsx',
    'components/layout/PageContainer.tsx',
];

const ALLOWED_RADII = new Set(['rounded-lg', 'rounded']);

describe('home and sidebar unslop design invariants', () => {
    it('enforces 4px-multiple spacing, 2 ledger radii (rounded-lg, rounded), zero purple/gradients/blurs/emojis, and zero shouting typography across home and sidebar files', () => {
        const unexpectedRadii = [];
        const invalidSpacings = [];
        const emojiHits = [];
        const slopEffects = [];
        const shoutingWeights = [];

        for (const relPath of HOME_UNSLOP_FILES) {
            const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');

            for (const match of src.matchAll(/\brounded(?:-[A-Za-z0-9[\]var()-]+)?\b/g)) {
                if (!ALLOWED_RADII.has(match[0])) {
                    unexpectedRadii.push(`${relPath}: ${match[0]}`);
                }
            }

            for (const match of src.matchAll(/\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|space-x|space-y)-(?:\d+\.5|\[[^\]]+\])\b/g)) {
                invalidSpacings.push(`${relPath}: ${match[0]}`);
            }

            for (const match of src.matchAll(/var\(--(?:space|card|content|radius|brand|shadow)[^)]*\)/g)) {
                invalidSpacings.push(`${relPath}: ${match[0]}`);
            }

            if (/[📌👋🔄🌐⚠️🔒📢]/u.test(src)) {
                emojiHits.push(relPath);
            }

            for (const match of src.matchAll(/\b(?:bg-gradient-[A-Za-z0-9-]+|backdrop-blur(?:-[A-Za-z0-9]+)?|blur-(?:xl|2xl|3xl)|animate-entrance|animate-ping)\b/g)) {
                slopEffects.push(`${relPath}: ${match[0]}`);
            }

            for (const match of src.matchAll(/\b(?:font-black|font-extrabold|font-mono)\b/g)) {
                shoutingWeights.push(`${relPath}: ${match[0]}`);
            }
        }

        const appSrc = fs.readFileSync(path.join(repoRoot, 'App.tsx'), 'utf8');
        if (/[📌👋🔄🌐⚠️🔒📢]/u.test(appSrc)) {
            emojiHits.push('App.tsx');
        }
        assert.match(
            appSrc,
            /\[서버 연결 불가\] 서버에서 데이터를 불러오지 못했습니다\. 데이터 무결성을 위해 신규 저장\/수정이 제한됩니다\. 잠시 후 다시 연결해 주세요\./,
            'App.tsx must preserve full HEAD offline fallback warning notice',
        );
        assert.match(
            appSrc,
            /서버 재연결 시도/,
            'App.tsx offline fallback button must preserve HEAD reconnect label',
        );

        const bannerSrc = fs.readFileSync(path.join(repoRoot, 'components/home/SeptemberWebsiteReferralBanner.tsx'), 'utf8');
        assert.match(
            bannerSrc,
            /\{item\.externalIdx && \(\s*<span[^>]*>\s*\{item\.externalIdx\}\s*<\/span>\s*\)\}/,
            'SeptemberWebsiteReferralBanner modal card must display item.externalIdx badge',
        );

        const homeSrc = fs.readFileSync(path.join(repoRoot, 'components/home/HomePage.tsx'), 'utf8');
        assert.doesNotMatch(
            homeSrc,
            /오늘도 안전한 하루 되세요|안녕하세요,|의뢰관리 시스템 대시보드/,
            'HomePage must not render chatbot greeting filler or bloated system dashboard heading',
        );

        assert.deepEqual(
            unexpectedRadii,
            [],
            `Home/Sidebar must use only rounded-lg (8px panels/modals) or rounded (4px controls/badges/bars). Found: ${unexpectedRadii.join(', ')}`,
        );
        assert.deepEqual(
            invalidSpacings,
            [],
            `Home/Sidebar must use 4px-multiple Tailwind spacing tokens (1=4px, 2=8px, 3=12px, 4=16px, 5=20px, 6=24px) instead of .5 half-steps or Fibonacci CSS vars. Found: ${invalidSpacings.join(', ')}`,
        );
        assert.deepEqual(
            emojiHits,
            [],
            `Home/Sidebar/App shell must use lucide-react icons inheriting text color instead of emojis. Found in: ${emojiHits.join(', ')}`,
        );
        assert.deepEqual(
            slopEffects,
            [],
            `Home/Sidebar must not use decorative gradients, glass backdrop-blur, glow orbs, or template slide-up entrance animations. Found: ${slopEffects.join(', ')}`,
        );
        assert.deepEqual(
            shoutingWeights,
            [],
            `Home/Sidebar must build hierarchy via size and slate tone (font-normal..font-bold) without font-black/font-extrabold or font-mono labels. Found: ${shoutingWeights.join(', ')}`,
        );

        const purpleHits = [];
        for (const relPath of NO_PURPLE_SCOPE_FILES) {
            const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
            for (const match of src.matchAll(/\b[A-Za-z0-9:/_-]*(?:indigo|violet|purple)[A-Za-z0-9:/_-]*\b/gi)) {
                purpleHits.push(`${relPath}: ${match[0]}`);
            }
        }

        assert.deepEqual(
            purpleHits,
            [],
            `Home/Sidebar must not use purple/indigo/violet tokens; use single deep-teal accent (teal-700/teal-800/teal-50) or neutral slate-* instead. Found: ${purpleHits.join(', ')}`,
        );
    });

    it('highlights only the single top referral path bar in KeyStatsPanel, removes outer grey wrapper boxes, and aligns docked Sidebar items without two-tone heading splits', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-polish-test-'));
        try {
            const reactUrl = pathToFileURL(require.resolve('react')).href;
            const lucideUrl = pathToFileURL(require.resolve('lucide-react')).href;

            const writeModule = (relOut, code) => {
                const target = path.join(tmpDir, relOut);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, code, 'utf8');
                return target;
            };

            writeModule(
                'services/orgConfig.mjs',
                `export const getOrgConfig = () => ({ orgName: '가상센터', orgShortName: '가상센터', suicideAccessScope: 'suicide_team' });
                 export const getOrgShortName = () => '가상센터';
                 export const getTeams = () => ['증진팀', '회복팀'];`,
            );
            writeModule('shared/referralDomain.mjs', `export const REFERRAL_PATH_OPTIONS = [];`);
            writeModule(
                'shared/suicideAccess.mjs',
                `export const SUICIDE_DISPOSAL_PROOF_OPTIONS = [];
                 export const canViewSuicideOverview = () => true;
                 export const normalizeSuicideAccessScope = (v) => v || 'suicide_team';`,
            );
            writeModule('utils/date.mjs', `export const todayKST = () => '2027-01-02';`);
            writeModule(
                'components/notifications/NotificationBell.mjs',
                `export function NotificationBell() { return null; }`,
            );

            const compileTs = (relSrc) => {
                const absSrc = path.join(repoRoot, relSrc);
                const raw = fs.readFileSync(absSrc, 'utf8');
                const { outputText } = ts.transpileModule(raw, {
                    compilerOptions: {
                        module: ts.ModuleKind.ESNext,
                        target: ts.ScriptTarget.ES2022,
                        jsx: ts.JsxEmit.React,
                    },
                    fileName: absSrc,
                });
                const rewritten = outputText
                    .replace(/from\s+['"]react['"]/g, `from '${reactUrl}'`)
                    .replace(/from\s+['"]lucide-react['"]/g, `from '${lucideUrl}'`)
                    .replace(/from\s+(['"])(\.\.?\/[^'"]+)\1/g, (_m, q, spec) => `from ${q}${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}${q}`);
                return writeModule(relSrc.replace(/\.tsx?$/, '.mjs'), rewritten);
            };

            compileTs('types.ts');
            compileTs('constants.ts');
            compileTs('utils/releaseNotes.ts');
            compileTs('utils/permissionFlags.ts');
            compileTs('utils/homeKeyStats.ts');
            const keyStatsPath = compileTs('components/home/KeyStatsPanel.tsx');
            const sidebarPath = compileTs('components/layout/Sidebar.tsx');

            const { default: KeyStatsPanel } = await import(pathToFileURL(keyStatsPath).href);
            const { default: Sidebar } = await import(pathToFileURL(sidebarPath).href);

            const statsHtml = renderToStaticMarkup(
                React.createElement(KeyStatsPanel, {
                    currentUser: {
                        id: 'u-1',
                        username: 'admin1',
                        name: '김○○',
                        role: 'admin',
                        team: '증진팀',
                        status: 'active',
                        createdDate: '2027-01-01',
                        lastLogin: '',
                    },
                    referrals: [
                        { team: '증진팀', requestDate: '2027-01-01', closureStatus: '미종결', referralPath: '의료기관' },
                        { team: '증진팀', requestDate: '2027-01-02', closureStatus: '미종결', referralPath: '의료기관' },
                        { team: '증진팀', requestDate: '2027-01-02', closureStatus: '종결', referralPath: '의료기관' },
                        { team: '회복팀', requestDate: '2027-01-01', closureStatus: '미종결', referralPath: '읍면동 행정복지센터' },
                        { team: '회복팀', requestDate: '2027-01-02', closureStatus: '미종결', referralPath: '경찰서' },
                    ],
                    suicideAttempters: [
                        { receiptDate: '2027-01-01', processingStatus: '서비스동의' },
                        { receiptDate: '2027-01-02', processingStatus: '거부' },
                    ],
                }),
            );

            const pathBarMatches = [...statsHtml.matchAll(/<span class="block h-full rounded ([^"]+)"/g)].map(m => m[1]);
            assert.deepEqual(
                pathBarMatches,
                ['bg-teal-700', 'bg-slate-300', 'bg-slate-300'],
                'Only the highest-count referral path bar should carry single deep-teal accent color',
            );
            assert.doesNotMatch(statsHtml, /indigo|violet|purple/i, 'KeyStatsPanel markup must not contain purple/indigo/violet classes');
            assert.doesNotMatch(statsHtml, /bg-slate-50\/80/, 'KeyStatsPanel must not wrap inner panels in a redundant grey outer card');
            assert.match(statsHtml, /읍면동 행정복지센터/);

            const sidebarHtml = renderToStaticMarkup(
                React.createElement(Sidebar, {
                    activePage: 'home',
                    setActivePage: () => {},
                    onOpenOcroSticky: () => {},
                    onLogout: () => {},
                    pendingCount: 2,
                    surveyPendingCount: 1,
                    currentUser: {
                        id: 'u-1',
                        username: 'admin1',
                        name: '김○○',
                        role: 'admin',
                        team: '증진팀',
                        status: 'active',
                        createdDate: '2027-01-01',
                        lastLogin: '',
                    },
                }),
            );

            assert.doesNotMatch(sidebarHtml, /\bml-2\b/, 'Sidebar tool items must align to the same left edge as primary nav items');
            assert.doesNotMatch(sidebarHtml, /var\(--/, 'Sidebar must not contain unresolved CSS custom properties');
            assert.doesNotMatch(sidebarHtml, /indigo|violet|purple/i, 'Sidebar markup must not contain purple/indigo/violet classes');
            assert.doesNotMatch(sidebarHtml, /rounded-2xl/, 'Sidebar must be a docked rail, not a floating rounded-2xl card');
            assert.match(sidebarHtml, /<h2[^>]*>가상센터 의뢰관리<\/h2>/, 'Sidebar brand title must be single-color text without colored word split');
            assert.match(sidebarHtml, /MSE 보조도구/);
            assert.match(sidebarHtml, /가계도 보조도구/);
            assert.match(sidebarHtml, /접수상담 정리기/);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
