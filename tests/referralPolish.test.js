import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as esbuild from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const REFERRAL_UNSLOP_FILES = [
    'components/referrals/ReferralDashboardV2.tsx',
    'components/referrals/ReferralEditor.tsx',
    'components/referrals/ReferralFormModal.tsx',
    'components/common/ToggleSwitch.tsx',
    'components/mhis/MhisFillButton.tsx',
];

const ALLOWED_RADII = new Set(['rounded-lg', 'rounded']);

async function loadBundledReferralComponents() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'referral-polish-test-'));
    const outFile = path.join(tmpDir, 'ReferralPolishBundle.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        lodash: import.meta.resolve('lodash'),
        xlsx: import.meta.resolve('xlsx'),
        'xlsx-js-style': import.meta.resolve('xlsx-js-style'),
    };
    try {
        await esbuild.build({
            stdin: {
                contents: [
                    "export { default as ReferralDashboardV2 } from './components/referrals/ReferralDashboardV2';",
                    "export { default as ReferralEditor } from './components/referrals/ReferralEditor';",
                    "export { default as ReferralFormModal } from './components/referrals/ReferralFormModal';",
                ].join('\n'),
                resolveDir: repoRoot,
                loader: 'ts',
            },
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            external: Object.keys(resolvedUrls),
            logLevel: 'silent',
        });
        let bundled = fs.readFileSync(outFile, 'utf8');
        for (const [pkg, url] of Object.entries(resolvedUrls)) {
            bundled = bundled
                .replaceAll(`"${pkg}"`, JSON.stringify(url))
                .replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    ReferralDashboardV2,
    ReferralEditor,
    ReferralFormModal,
} = await loadBundledReferralComponents();

describe('referral list and editor unslop design invariants', () => {
    it('enforces 4px-multiple spacing, 2 ledger radii (rounded-lg, rounded), zero purple/gradients/blurs/emojis, and zero shouting typography across referral files', () => {
        const unexpectedRadii = [];
        const invalidSpacings = [];
        const emojiHits = [];
        const slopEffects = [];
        const shoutingWeights = [];
        const purpleHits = [];

        for (const relPath of REFERRAL_UNSLOP_FILES) {
            const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
            const screenSrc =
                relPath === 'components/referrals/ReferralDashboardV2.tsx'
                    ? src.split('const ReferralPrintDocument')[0]
                    : src;

            for (const match of screenSrc.matchAll(/\brounded(?:-[A-Za-z0-9[\]var()-]+)?\b/g)) {
                if (!ALLOWED_RADII.has(match[0])) {
                    unexpectedRadii.push(`${relPath}: ${match[0]}`);
                }
            }

            for (const match of screenSrc.matchAll(/\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|space-x|space-y)-(?:\d+\.5|px|\[[^\]]+\])\b/g)) {
                invalidSpacings.push(`${relPath}: ${match[0]}`);
            }

            for (const match of screenSrc.matchAll(/var\(--(?:space|card|content|modal|font|radius|brand|shadow)[^)]*\)/g)) {
                invalidSpacings.push(`${relPath}: ${match[0]}`);
            }

            if (/\p{Extended_Pictographic}/u.test(src)) {
                emojiHits.push(relPath);
            }

            for (const match of screenSrc.matchAll(/\b(?:bg-gradient-[A-Za-z0-9-]+|backdrop-blur(?:-[A-Za-z0-9]+)?|blur-(?:xl|2xl|3xl)|animate-entrance|animate-ping|animate-in|rotate-3|shadow-xl|shadow-2xl)\b/g)) {
                slopEffects.push(`${relPath}: ${match[0]}`);
            }

            for (const match of screenSrc.matchAll(/\b(?:font-black|font-extrabold|font-mono)\b/g)) {
                shoutingWeights.push(`${relPath}: ${match[0]}`);
            }

            for (const match of src.matchAll(/\b[A-Za-z0-9:/_-]*(?:indigo|violet|purple)[A-Za-z0-9:/_-]*\b|#(6366f1|eef2ff|4338ca|f5f3ff|ede9fe|5b21b6|6d28d9)\b/gi)) {
                purpleHits.push(`${relPath}: ${match[0]}`);
            }
        }

        const dashboardSrc = fs.readFileSync(path.join(repoRoot, 'components/referrals/ReferralDashboardV2.tsx'), 'utf8');
        const printSrc = dashboardSrc.slice(dashboardSrc.indexOf('const ReferralPrintDocument'));
        assert.match(printSrc, /text-2xl font-black mb-2 text-slate-800">의뢰대장 출력<\/h1>/);
        assert.match(printSrc, /text-lg font-black text-slate-800/);
        assert.match(printSrc, /border border-slate-100 p-3 rounded-xl bg-slate-50\/30/);
        assert.match(printSrc, /text-\[11px\] pb-3 border-b border-slate-100/);

        assert.deepEqual(
            purpleHits,
            [],
            `Referral screen must not use purple/indigo/violet classes or hex tokens; use teal-700/teal-800/teal-50 or slate-* instead. Found: ${purpleHits.join(', ')}`,
        );
        assert.deepEqual(
            unexpectedRadii,
            [],
            `Referral screen must use only rounded-lg (8px panels/modals) or rounded (4px controls/badges/switches). Found: ${unexpectedRadii.join(', ')}`,
        );
        assert.deepEqual(
            invalidSpacings,
            [],
            `Referral screen must use 4px-multiple Tailwind spacing tokens instead of .5 half-steps or CSS vars. Found: ${invalidSpacings.join(', ')}`,
        );
        assert.deepEqual(
            emojiHits,
            [],
            `Referral screen must use lucide-react icons inheriting text color instead of emojis. Found in: ${emojiHits.join(', ')}`,
        );
        assert.deepEqual(
            slopEffects,
            [],
            `Referral screen must not use gradients, glass backdrop-blur, rotated empty cards, template animations, or heavy shadow-xl/2xl. Found: ${slopEffects.join(', ')}`,
        );
        assert.deepEqual(
            shoutingWeights,
            [],
            `Referral screen must build hierarchy via font-normal..font-bold and tabular-nums without font-black/font-extrabold/font-mono. Found: ${shoutingWeights.join(', ')}`,
        );
    });

    it('renders flat ledger list rows, neutral header command bar, single teal-700 primary actions, and color-inheriting SVG icons', () => {
        const fakeUser = {
            id: 'u-1',
            username: 'staff1',
            name: '김○○',
            role: 'admin',
            team: '증진팀',
            status: 'active',
            createdDate: '2027-01-01',
            lastLogin: '',
        };

        const fakeReferrals = [
            {
                refNo: 'JJ-27-001',
                referralId: 'ref-27-001',
                clientId: 'C-27-001',
                name: '박○○',
                gender: '여성',
                age: 42,
                phone: '010-0000-0101',
                region: '중앙동',
                diagnosisName: '우울장애',
                requestDate: '2027-01-02',
                referralPath: '의료기관',
                requestAgency: '가상종합병원',
                team: '증진팀',
                assignee: '김○○',
                criLevel: 'b',
                actionResult: '등록관리',
                closureStatus: '미종결',
                notes: [
                    {
                        id: 'n-1',
                        author: '김○○',
                        createdAt: '2027-01-02 10:00',
                        content: '초기 전화 상담 및 내소 일정 조율 완료.',
                    },
                ],
                attachments: [
                    {
                        id: 'att-1',
                        name: '의뢰서_박○○.pdf',
                        type: 'application/pdf',
                        size: 40960,
                        url: '/attachments/JJ-27-001/doc.pdf',
                        uploadedAt: '2027-01-02T01:00:00.000Z',
                    },
                ],
            },
            {
                refNo: 'HB-27-002',
                referralId: 'ref-27-002',
                clientId: 'C-27-002',
                name: '이○○',
                gender: '남성',
                age: 58,
                phone: '010-0000-0102',
                region: '남부동',
                diagnosisName: '조현병',
                requestDate: '2027-01-01',
                referralPath: '읍면동 행정복지센터',
                requestAgency: '남부동 행정복지센터',
                team: '회복팀',
                assignee: '미지정',
                criLevel: 'c',
                actionResult: '상담진행',
                closureStatus: '종결',
            },
        ];

        const dashboardHtml = renderToStaticMarkup(
            React.createElement(ReferralDashboardV2, {
                allReferrals: fakeReferrals,
                setAllReferrals: () => {},
                unregisteredCandidates: [],
                setUnregisteredCandidates: () => {},
                currentUser: fakeUser,
                selectedTeam: 'all',
                setSelectedTeam: () => {},
                users: [fakeUser],
                onUpdateReferral: () => {},
                onAddNewReferral: async () => fakeReferrals[0],
                onOpenMhisTransfer: () => {},
                onOpenOcroOrganizer: () => {},
                showToast: () => {},
            }),
        );

        assert.doesNotMatch(dashboardHtml, /indigo|violet|purple/i);
        assert.match(dashboardHtml, /divide-y divide-slate-200/, 'Referral list must use flat ledger dividers instead of floating cards');
        assert.doesNotMatch(dashboardHtml, /ring-\[3px\]|rounded-2xl|rounded-3xl|rounded-xl|rounded-full/);
        assert.match(dashboardHtml, /B등급\(고위험\)/, 'Referral list CRI badge must display full label with parenthetical description');
        assert.match(dashboardHtml, /C등급\(중위험\)/, 'Referral list CRI badge must display full label with parenthetical description');

        const editorHtml = renderToStaticMarkup(
            React.createElement(ReferralEditor, {
                referralData: fakeReferrals[0],
                siblingReferrals: [fakeReferrals[1]],
                onSelectReferral: () => {},
                currentUser: fakeUser,
                users: [fakeUser],
                isEditing: true,
                mode: 'workspace',
                onSubmit: () => {},
                onDelete: () => {},
                onOpenMhisTransfer: () => {},
                onOpenOcroOrganizer: () => {},
                showToast: () => {},
            }),
        );

        assert.doesNotMatch(editorHtml, /indigo|violet|purple|#(6366f1|eef2ff|4338ca|f5f3ff|ede9fe|5b21b6|6d28d9)/i);
        assert.doesNotMatch(editorHtml, /rounded-2xl|rounded-3xl|rounded-xl|rounded-full|rounded-md/);
        assert.match(editorHtml, /bg-white border-b border-slate-200 flex flex-col px-6 py-4/, 'Editor header must be flat white, not a giant CRI pastel box');
        assert.match(editorHtml, /data-testid="collapsed-duplicate-notice"[^>]*border-l-4 border-l-teal-700/, 'Duplicate notice must use 4px left teal status line');
        assert.match(editorHtml, /B등급\(고위험\)/, 'Editor header CRI badge must display full label with parenthetical description');
        assert.match(editorHtml, /자동저장 준비됨/, 'Editor idle save status must display 자동저장 준비됨');
        assert.doesNotMatch(editorHtml, />자동저장됨</, 'Editor idle save status must not say 자동저장됨');
        assert.match(editorHtml, /font-size:28px;font-weight:900/, 'Hidden website PNG summary card must preserve HEAD title size/weight');
        assert.match(editorHtml, /background:#fff7ed/, 'Hidden website PNG summary card must preserve HEAD medical insurance pastel tone');
        assert.match(editorHtml, /background:#f0fdf4/, 'Hidden website PNG summary card must preserve HEAD disability pastel tone');
        assert.match(editorHtml, /border-bottom:4px solid #0f766e/, 'Hidden website PNG summary card must replace purple accent with teal');

        for (const svgMatch of [...dashboardHtml.matchAll(/<svg\b[^>]*>/g), ...editorHtml.matchAll(/<svg\b[^>]*>/g)]) {
            assert.doesNotMatch(
                svgMatch[0],
                /\btext-(?:indigo|violet|purple|blue|emerald|amber|rose|red|teal|slate)-\d+\b/,
                `SVG icons must inherit parent text color instead of setting independent text-* classes: ${svgMatch[0]}`,
            );
        }

        const modalHtml = renderToStaticMarkup(
            React.createElement(ReferralFormModal, {
                isOpen: true,
                isEditing: false,
                onClose: () => {},
                onSubmit: () => {},
                existingReferrals: fakeReferrals,
                currentUser: fakeUser,
                users: [fakeUser],
                showToast: () => {},
            }),
        );
        assert.doesNotMatch(modalHtml, /indigo|violet|purple|backdrop-blur|rounded-\[2rem\]|rounded-full/i);
    });
});
