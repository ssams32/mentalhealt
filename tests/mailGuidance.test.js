import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

const detailsSrc = fs.readFileSync(path.join(repoRoot, 'components/home/MailReferralDetails.tsx'), 'utf8');
const { outputText } = ts.transpileModule(detailsSrc, {
    compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React,
    },
});
const resolvedOutput = outputText
    .replaceAll("from 'react'", `from '${import.meta.resolve('react')}'`)
    .replaceAll('from "react"', `from "${import.meta.resolve('react')}"`)
    .replaceAll("from 'lucide-react'", `from '${import.meta.resolve('lucide-react')}'`)
    .replaceAll('from "lucide-react"', `from "${import.meta.resolve('lucide-react')}"`);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-guidance-'));
const tmpFile = path.join(tmpDir, 'MailReferralDetails.mjs');
fs.writeFileSync(tmpFile, resolvedOutput);
const { default: MailReferralDetails } = await import(pathToFileURL(tmpFile).href);

const renderDetails = (item) => renderToStaticMarkup(React.createElement(MailReferralDetails, { item }));

describe('MailReferralDetails guidance', () => {
    it('shows the amber no-attachment guidance box when mail.files is empty without duplicating the partial-fields hint', () => {
        const html = renderDetails({
            attachments: [
                { name: '[메일 본문].txt', url: '/attachments/mail-1/mail-body.txt' },
                { name: '[메일 원본].eml', url: '/attachments/mail-1/mail-original.eml' },
            ],
            mail: {
                from: '사상구센터 <test@example.test>',
                subject: '의뢰드립니다',
                receivedAt: '2026-12-06T01:00:00.000Z',
                needsCheck: ['name', 'birthDate', 'phone', 'agency', 'reason'],
                files: [],
            },
        });

        assert.match(html, /bg-amber-50/);
        assert.match(html, /의뢰서 파일이 첨부되지 않았어요\./);
        assert.match(html, /메일 본문에서도 항목을 찾지 못했습니다\. 보낸 기관에 의뢰서 파일\(HWP·PDF\)을 첨부해 다시 보내달라고 요청하세요\./);
        assert.doesNotMatch(html, /메일이 읽히려면:/);
    });

    it('shows the one-line guidance when attachments exist but some fields need checking, keeping fileNote intact', () => {
        const html = renderDetails({
            name: '홍길동',
            attachments: [
                { name: '의뢰서.pdf', url: '/attachments/mail-2/1_referral.pdf' },
            ],
            mail: {
                from: '보건소 <staff@example.test>',
                subject: '의뢰서 송부',
                receivedAt: '2026-12-06T02:00:00.000Z',
                needsCheck: ['phone', 'reason'],
                files: [{ name: '의뢰서.pdf', format: 'pdf', analysed: true, locked: true }],
            },
        });

        assert.doesNotMatch(html, /의뢰서 파일이 첨부되지 않았어요\./);
        assert.match(html, /메일이 읽히려면: 의뢰서 파일\(HWP·HWPX·PDF\)을 첨부하거나, 본문에 &#x27;성명: \/ 생년월일: \/ 연락처: \/ 의뢰기관: \/ 의뢰사유:&#x27;처럼 항목을 적어 보내주세요\./);
        assert.match(html, /암호를 풀지 못했습니다\. 메일 본문에서 암호를 확인하세요\./);
    });

    it('hides both guidance banners when attachments exist and needsCheck is empty', () => {
        const html = renderDetails({
            name: '홍길동',
            attachments: [{ name: '의뢰서.pdf', url: '/attachments/mail-3/1_referral.pdf' }],
            mail: {
                from: '보건소 <staff@example.test>',
                subject: '의뢰서 송부',
                receivedAt: '2026-12-06T02:00:00.000Z',
                needsCheck: [],
                files: [{ name: '의뢰서.pdf', format: 'pdf', analysed: true }],
            },
        });

        assert.doesNotMatch(html, /의뢰서 파일이 첨부되지 않았어요\./);
        assert.doesNotMatch(html, /메일이 읽히려면:/);
    });

    it('renders the attachment password source note when unlocked from an accompanying document', () => {
        const html = renderDetails({
            name: '김○○',
            attachments: [{ name: '내역서.hwp', url: '/attachments/mail-4/2_detail.hwp' }],
            mail: {
                from: '가짜경찰서 <police@example.test>',
                subject: '통보 공문',
                receivedAt: '2026-12-06T02:00:00.000Z',
                needsCheck: [],
                files: [{ name: '내역서.hwp', format: 'hwp', analysed: true, locked: false, passwordSource: 'attachment' }],
            },
        });

        assert.match(html, /첨부 문서에 적힌 암호로 열었습니다\./);
    });
});

describe('ReferralInbox and MailIntakePanel guidance wiring', () => {
    it('adds the unnamed mail hint only for mail referrals without a name in ReferralInbox', () => {
        const inboxSrc = fs.readFileSync(path.join(repoRoot, 'components/home/ReferralInbox.tsx'), 'utf8');

        assert.match(inboxSrc, /referral\.source === 'mail' && !String\(referral\.name \|\| ''\)\.trim\(\)/);
        assert.match(inboxSrc, /항목을 읽지 못했어요 · 원본 확인 필요/);
    });

    it('adds the not_referral explanation next to the count in MailIntakePanel without changing the count display', () => {
        const panelSrc = fs.readFileSync(path.join(repoRoot, 'components/accounts/MailIntakePanel.tsx'), 'utf8');

        assert.match(panelSrc, /status\.counts\.not_referral/);
        assert.match(panelSrc, /항목이 하나도 안 뽑힌 메일과 noreply 메일은 여기에 들어갑니다\. 의뢰서 파일을 첨부하거나 본문에 항목을 적어 보내면 읽힙니다\./);
    });
});
