import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBundledComponents() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-buttons-disabled-'));
    const outFile = path.join(tmpDir, 'MhisButtonsBundle.mjs');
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
                    "export { default as MhisFillButton } from './components/mhis/MhisFillButton';",
                    "export { default as ReferralEditor } from './components/referrals/ReferralEditor';",
                    "export { default as ReferralDashboardV2 } from './components/referrals/ReferralDashboardV2';",
                    "export { default as SuicideAttempterTable } from './components/suicideAttempters/SuicideAttempterTable';",
                ].join('\n'),
                resolveDir: REPO_ROOT,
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
    MhisFillButton,
    ReferralEditor,
    ReferralDashboardV2,
    SuicideAttempterTable,
} = await loadBundledComponents();

function extractButtons(html) {
    const buttons = [];
    const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    let match;
    while ((match = re.exec(html)) !== null) {
        const attrs = match[1];
        const text = match[2]
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const titleMatch = attrs.match(/\btitle="([^"]*)"/);
        buttons.push({
            attrs,
            text,
            disabled: /\bdisabled\b/.test(attrs),
            title: titleMatch ? titleMatch[1] : '',
        });
    }
    return buttons;
}

const fakeUser = {
    id: 'u-test-1',
    username: 'test_staff',
    name: '김○○',
    role: 'admin',
    team: '증진팀',
    status: 'active',
    createdDate: '2026-01-01',
    lastLogin: '2026-12-23',
};

const sampleReferral = {
    refNo: '2026-0001',
    referralId: 'ref-test-0001',
    clientId: 'client-test-0001',
    name: '김○○',
    gender: '남성',
    age: '35',
    contact: '010-0000-0000',
    requestDate: '2026-12-20',
    requestAgency: '가짜기관',
    team: '증진팀',
    assignee: '이○○',
    criLevel: 'b',
    actionResult: '상담진행',
    closureStatus: '미종결',
    mhisTransferStatus: undefined,
};

const sampleSuicideAttempter = {
    uid: 'sa-test-0001',
    sn: 'SA-2026-001',
    name: '김○○',
    gender: '여성',
    age: '28',
    contact: '010-0000-0000',
    requestDate: '2026-12-20',
    requestAgency: '가짜병원',
    assignee: '이○○',
    processingStatus: '처리중',
    region: '테스트동',
};

describe('MHIS 채우기·옮기기 버튼 비활성화 회귀 검증', () => {
    it('MhisFillButton: 버튼은 숨기지 않고 disabled·준비 중·title 안내를 표시하며 다이얼로그를 열지 않는다', () => {
        const html = renderToStaticMarkup(
            React.createElement(MhisFillButton, { referralId: 'ref-test-0001' })
        );
        const buttons = extractButtons(html);
        const fillBtn = buttons.find((b) => b.text.includes('MHIS에 채우기'));

        assert.ok(fillBtn, 'MHIS에 채우기 버튼이 화면에 남아 있어야 합니다');
        assert.equal(fillBtn.disabled, true, 'MHIS에 채우기 버튼은 disabled여야 합니다');
        assert.match(fillBtn.text, /준비 중/, '버튼 텍스트에 준비 중 표시가 있어야 합니다');
        assert.match(fillBtn.title, /준비 중/, 'title 안내에 준비 중 사유가 있어야 합니다');
        assert.doesNotMatch(html, /role="dialog"/, '초기 렌더에서 다이얼로그가 열리지 않아야 합니다');

        const src = fs.readFileSync(
            path.join(REPO_ROOT, 'components/mhis/MhisFillButton.tsx'),
            'utf8'
        );
        assert.doesNotMatch(
            src,
            /onClick=\{\(\) => setOpen\(true\)\}/,
            'MHIS에 채우기 버튼이 다이얼로그를 여는 onClick 핸들러를 호출하면 안 됩니다'
        );
    });

    it('ReferralEditor: MHIS 옮기기·MHIS에 채우기 버튼이 모두 표시되되 비활성화되고 준비 중 안내가 붙는다', () => {
        const html = renderToStaticMarkup(
            React.createElement(ReferralEditor, {
                referralData: sampleReferral,
                currentUser: fakeUser,
                onSubmit: () => {},
                users: [fakeUser],
                showToast: () => {},
                isEditing: true,
                onOpenMhisTransfer: () => {
                    throw new Error('disabled 버튼은 onOpenMhisTransfer를 호출하면 안 됩니다');
                },
            })
        );
        const buttons = extractButtons(html);
        const transferBtn = buttons.find((b) => b.text.includes('MHIS 옮기기'));

        assert.ok(transferBtn, 'ReferralEditor에 MHIS 옮기기 버튼이 표시되어야 합니다');
        assert.equal(transferBtn.disabled, true, 'ReferralEditor MHIS 옮기기 버튼은 disabled여야 합니다');
        assert.match(transferBtn.text, /준비 중/);
        assert.match(transferBtn.title, /준비 중/);

        const src = fs.readFileSync(
            path.join(REPO_ROOT, 'components/referrals/ReferralEditor.tsx'),
            'utf8'
        );
        assert.match(
            src,
            /<MhisFillButton\b/,
            'ReferralEditor에서 MhisFillButton을 숨기거나 제거하면 안 됩니다'
        );
        assert.doesNotMatch(
            src,
            /onOpenMhisTransfer\s*\(/,
            'ReferralEditor에서 onOpenMhisTransfer를 직접 호출하면 안 됩니다'
        );
    });

    it('ReferralDashboardV2: 카드의 MHIS 옮기기 버튼이 상태와 무관하게 표시되되 비활성화·준비 중 안내를 가진다', () => {
        const referrals = [
            sampleReferral,
            { ...sampleReferral, refNo: '2026-0002', referralId: 'ref-test-0002', name: '이○○', mhisTransferStatus: 'CONFIRMED_SAVED' },
            { ...sampleReferral, refNo: '2026-0003', referralId: 'ref-test-0003', name: '박○○', mhisTransferStatus: 'QUEUED' },
            { ...sampleReferral, refNo: '2026-0004', referralId: 'ref-test-0004', name: '최○○', mhisTransferStatus: 'SAVE_UNCERTAIN_MANUAL_CHECK' },
        ];
        const html = renderToStaticMarkup(
            React.createElement(ReferralDashboardV2, {
                allReferrals: referrals,
                setAllReferrals: () => {},
                unregisteredCandidates: [],
                setUnregisteredCandidates: () => {},
                currentUser: fakeUser,
                selectedTeam: 'all',
                setSelectedTeam: () => {},
                users: [fakeUser],
                onUpdateReferral: () => {},
                onAddNewReferral: async () => sampleReferral,
                onOpenMhisTransfer: () => {
                    throw new Error('disabled 버튼은 onOpenMhisTransfer를 호출하면 안 됩니다');
                },
                showToast: () => {},
            })
        );
        const buttons = extractButtons(html);
        const mhisButtons = buttons.filter((b) => /MHIS (옮기기|완료|대기중|확인필요)/.test(b.text));

        assert.equal(mhisButtons.length, 4, '카드 4건 모두에 MHIS 버튼이 숨기지 않고 표시되어야 합니다');
        for (const btn of mhisButtons) {
            assert.equal(btn.disabled, true, `버튼 "${btn.text}"은 disabled여야 합니다`);
            assert.match(btn.text, /준비 중/, `버튼 "${btn.text}"에 준비 중 표시가 있어야 합니다`);
            assert.match(btn.title, /준비 중/, `버튼 "${btn.text}"에 준비 중 title 안내가 있어야 합니다`);
        }

        const src = fs.readFileSync(
            path.join(REPO_ROOT, 'components/referrals/ReferralDashboardV2.tsx'),
            'utf8'
        );
        assert.doesNotMatch(
            src,
            /onOpenMhisTransfer\s*\(/,
            'ReferralDashboardV2에서 onOpenMhisTransfer를 직접 호출하면 안 됩니다'
        );
    });

    it('SuicideAttempterTable: MHIS 옮기기 버튼이 표시되되 비활성화되고 준비 중·title 안내가 붙는다', () => {
        const items = [
            sampleSuicideAttempter,
            { ...sampleSuicideAttempter, uid: 'sa-test-0002', sn: 'SA-2026-002', name: '이○○', mhisTransferStatus: 'CONFIRMED_SAVED' },
        ];
        const html = renderToStaticMarkup(
            React.createElement(SuicideAttempterTable, {
                data: items,
                onEdit: () => {},
                onOpenNotes: () => {},
                selectedIds: new Set(),
                onToggleSelect: () => {},
                onToggleSelectAll: () => {},
                onOpenAttachments: () => {},
                currentUser: fakeUser,
                users: [fakeUser],
                onOpenMhisTransfer: () => {
                    throw new Error('disabled 버튼은 onOpenMhisTransfer를 호출하면 안 됩니다');
                },
            })
        );
        const buttons = extractButtons(html);
        const mhisButtons = buttons.filter((b) => /MHIS (옮기기|완료|대기중|확인필요)/.test(b.text));

        assert.equal(mhisButtons.length, 2, '행 2건 모두에 MHIS 버튼이 숨기지 않고 표시되어야 합니다');
        for (const btn of mhisButtons) {
            assert.equal(btn.disabled, true, `버튼 "${btn.text}"은 disabled여야 합니다`);
            assert.match(btn.text, /준비 중/, `버튼 "${btn.text}"에 준비 중 표시가 있어야 합니다`);
            assert.match(btn.title, /준비 중/, `버튼 "${btn.text}"에 준비 중 title 안내가 있어야 합니다`);
        }

        const src = fs.readFileSync(
            path.join(REPO_ROOT, 'components/suicideAttempters/SuicideAttempterTable.tsx'),
            'utf8'
        );
        assert.doesNotMatch(
            src,
            /onOpenMhisTransfer\s*\(/,
            'SuicideAttempterTable에서 onOpenMhisTransfer를 직접 호출하면 안 됩니다'
        );
    });
});
