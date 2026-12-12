import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMailStore } from '../server/mail-intake/mailStore.js';
import { createReferralQueue } from '../server/mail-intake/referralQueue.js';
import { createMailIntake, REFRESH_COOLDOWN_MS } from '../server/mail-intake/index.js';
import { SUICIDE_MAIL_KEYWORDS, matchSuicideKeywords } from '../server/mail-intake/suicideKeywords.js';
import { isWebsiteReferralItem, isSuicideMailCandidateItem } from '../shared/referralDomain.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

function memoryData() {
    const tables = {};
    return {
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        tables,
    };
}

const GMAIL_ENV = { GMAIL_IMAP_USER: 'center@gmail.com', GMAIL_APP_PASSWORD: 'gmail-secret-pw' };

async function serveMailIntake({
    env = GMAIL_ENV,
    requireAuth = (req, res, next) => next(),
    requireAdmin = (req, res, next) => next(),
    createSource,
    now,
} = {}) {
    const data = memoryData();
    const intake = createMailIntake({
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-refresh-')),
        attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-refresh-att-')),
        getData: data.getData,
        persistData: data.persistData,
        requireAuth,
        requireAdmin,
        env,
        logger: { info() {}, warn() {}, error() {} },
        createSource,
        now,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/mail-intake', intake.router);
    const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}/api/mail-intake`;
    const call = async (method, route, body) => {
        const res = await fetch(base + route, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        return { status: res.status, text, json: text ? JSON.parse(text) : null };
    };
    return { call, data, intake, close: () => server.close() };
}

describe('suicide keyword classification and separate review queue', () => {
    let data, store, attachmentsDir, queue;

    beforeEach(() => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-suicide-q-'));
        data = memoryData();
        store = createMailStore({ dir: path.join(root, 'mail'), getData: data.getData, persistData: data.persistData });
        attachmentsDir = path.join(root, 'attachments');
        queue = createReferralQueue({ getData: data.getData, persistData: data.persistData, attachmentsDir, store });
    });

    it('matches whitespace variations of 자살시도 across subject, body, and parsed attachments', () => {
        assert.deepEqual(SUICIDE_MAIL_KEYWORDS, ['자살시도', '시도자유가족']);
        assert.equal(matchSuicideKeywords({ subject: '응급실 자살 시도 대상자 의뢰' }).matched, true);
        assert.equal(matchSuicideKeywords({ documents: [{ source: '메일 본문', text: '자살 시도자 사후관리 연계 요청' }] }).matched, true);
        assert.equal(matchSuicideKeywords({ documents: [{ source: '의뢰서.hwp', text: '주요문제: 자살\n시도 이력 확인' }] }).matched, true);
        assert.equal(matchSuicideKeywords({ subject: '일반 정신건강 상담 의뢰', documents: [{ source: '메일 본문', text: '우울감 상담 요청' }] }).matched, false);
    });

    it('routes a mail containing suicide keywords to the suicide review inbox instead of general referrals', async () => {
        store.writeFile('sa01', 'message.eml', 'RAW SA MAIL');
        store.writeFile('sa01', 'body.txt', '의뢰기관: 테스트응급의료센터\n담당자: 김담당 031-000-0000');
        store.writeFile('sa01', 'attachment-1.pdf', 'PDF');
        store.writeFile('sa01', 'attachment-1.pdf.md', '| 성명 | 홍길동 | 생년월일 | 1990-01-01 |\n| 연락처 | 010-0000-0000 | 의뢰사유 | 응급실 자살 시도 사후관리 의뢰 |');

        const result = await queue.enqueue({
            mailKey: 'sa01',
            subject: '사후관리 연계 의뢰서 송부',
            from: '응급실 <er@example.test>',
            receivedAt: '2026-12-07T01:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [
                {
                    fileName: '의뢰서.pdf',
                    storedName: 'attachment-1.pdf',
                    contentType: 'application/pdf',
                    size: 10,
                    analysed: true,
                    format: 'pdf',
                    markdownFile: 'attachment-1.pdf.md',
                    locked: false,
                    needsManualReview: false,
                },
            ],
        });

        assert.deepEqual(result, { pendingId: 'mail_sa01', created: true });
        const [item] = data.getData('PendingReferrals', []);
        assert.equal(isSuicideMailCandidateItem(item), true);
        assert.equal(isWebsiteReferralItem(item), false);
        assert.equal(item.isWebsiteReferral, false);
        assert.equal(item.intakeTarget, 'suicide_attempter');
        assert.deepEqual(item.mail.matchedKeywords, ['자살시도']);
        assert.deepEqual(item.mail.matchedSources, ['의뢰서.pdf']);
        assert.equal(data.getData('SuicideAttempters', []).length, 0);
    });

    it('keeps an empty mail with no extracted referral fields when a suicide keyword is present', async () => {
        store.writeFile('sa_empty01', 'message.eml', 'RAW EMPTY SA');
        store.writeFile('sa_empty01', 'body.txt', '응급실 내원 자살 시도자 연계 협조 부탁드립니다. 상세 내용은 유선 전달 예정입니다.');

        const result = await queue.enqueue({
            mailKey: 'sa_empty01',
            subject: '긴급 연계 협조 요청',
            from: '병원 <hospital@example.test>',
            receivedAt: '2026-12-07T02:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });

        assert.deepEqual(result, { pendingId: 'mail_sa_empty01', created: true });
        assert.equal(result.notReferral, undefined);
        const [item] = data.getData('PendingReferrals', []);
        assert.equal(item.name, undefined);
        assert.equal(isSuicideMailCandidateItem(item), true);
        assert.equal(isWebsiteReferralItem(item), false);
        assert.deepEqual(item.mail.matchedSources, ['메일 본문']);
    });

    it('routes a regular mail without suicide keywords to the general referral inbox', async () => {
        store.writeFile('gen01', 'message.eml', 'RAW GENERAL');
        store.writeFile('gen01', 'body.txt', '성명: 홍길동\n연락처: 010-0000-0000\n의뢰기관: 테스트보건소\n의뢰사유: 일반 상담 의뢰');

        const result = await queue.enqueue({
            mailKey: 'gen01',
            subject: '일반 상담 의뢰서 송부',
            from: '보건소 <health@example.test>',
            receivedAt: '2026-12-07T03:00:00.000Z',
            status: 'parsed',
            bodyFile: 'body.txt',
            attachments: [],
        });

        assert.deepEqual(result, { pendingId: 'mail_gen01', created: true });
        const [item] = data.getData('PendingReferrals', []);
        assert.equal(isWebsiteReferralItem(item), true);
        assert.equal(isSuicideMailCandidateItem(item), false);
        assert.equal(item.isWebsiteReferral, true);
    });
});

describe('POST /api/mail-intake/refresh auto-fetch and 2-minute throttle', () => {
    it('allows authenticated staff to refresh, throttles repeated calls within 2 minutes, shares in-flight runs, and respects the master switch', async () => {
        let clock = 1_000_000;
        let fetchCount = 0;
        let releaseFetch = null;

        const createSource = (id) => ({
            id,
            async fetchNew() {
                fetchCount += 1;
                if (releaseFetch) {
                    await releaseFetch;
                }
                return { messages: [], cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 0 } };
            },
            async testConnection() {
                return { messages: 0 };
            },
        });

        const api = await serveMailIntake({
            requireAuth: (req, res, next) => next(),
            requireAdmin: (req, res) => res.status(403).json({ error: 'forbidden' }),
            createSource,
            now: () => clock,
        });

        try {
            await api.data.persistData('MailIntakeSettings', {
                mailIntakeEnabled: true,
                gmail: { enabled: true, folder: '의뢰서' },
            });

            const first = await api.call('POST', '/refresh');
            assert.equal(first.status, 200);
            assert.equal(first.json.ran, true);
            assert.equal(first.json.throttled, false);
            assert.equal(fetchCount, 1);
            assert.equal(first.text.includes('center@gmail.com'), false);
            assert.equal(first.text.includes('gmail-secret-pw'), false);

            clock += 30 * 1000;
            const secondWithinCooldown = await api.call('POST', '/refresh');
            assert.equal(secondWithinCooldown.status, 200);
            assert.equal(secondWithinCooldown.json.ran, false);
            assert.equal(secondWithinCooldown.json.throttled, true);
            assert.equal(fetchCount, 1);

            clock += REFRESH_COOLDOWN_MS;
            let unblock;
            releaseFetch = new Promise((resolve) => {
                unblock = resolve;
            });
            const inFlightA = api.call('POST', '/refresh');
            await new Promise((resolve) => setTimeout(resolve, 30));
            const inFlightB = api.call('POST', '/refresh');
            await new Promise((resolve) => setTimeout(resolve, 30));
            unblock();
            const [resA, resB] = await Promise.all([inFlightA, inFlightB]);
            releaseFetch = null;

            assert.equal(resA.status, 200);
            assert.equal(resB.status, 200);
            assert.equal(resA.json.ran, true);
            assert.equal(resB.json.ran, true);
            assert.equal(resB.json.shared, true);
            assert.equal(fetchCount, 2);

            clock += REFRESH_COOLDOWN_MS + 1000;
            await api.data.persistData('MailIntakeSettings', {
                mailIntakeEnabled: false,
                gmail: { enabled: true, folder: '의뢰서' },
            });
            const whenOff = await api.call('POST', '/refresh');
            assert.equal(whenOff.status, 200);
            assert.equal(whenOff.json.enabled, false);
            assert.equal(whenOff.json.ran, false);
            assert.equal(whenOff.json.skipped, 'off');
            assert.equal(fetchCount, 2);

            assert.equal((await api.call('POST', '/run')).status, 403);
        } finally {
            api.close();
        }
    });

    it('blocks unauthenticated callers from POST /refresh', async () => {
        const unauthApi = await serveMailIntake({
            requireAuth: (req, res) => res.status(401).json({ error: 'UNAUTHENTICATED' }),
            requireAdmin: (req, res) => res.status(401).json({ error: 'UNAUTHENTICATED' }),
        });
        try {
            const res = await unauthApi.call('POST', '/refresh');
            assert.equal(res.status, 401);
        } finally {
            unauthApi.close();
        }
    });
});

describe('SuicideMailReviewInbox badge and guidance rendering', () => {
    it('renders the 자살시도자 의심 badge and manual review guidance', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-inbox-render-'));
        const reactUrl = import.meta.resolve('react');
        const lucideUrl = import.meta.resolve('lucide-react');
        const stubModules = {
            'apiClient.mjs': 'export const apiClient = { refreshMailIntake: async () => ({ ok: true }) };',
            'MailReferralDetails.mjs': `import React from '${reactUrl}'; export default function MailReferralDetails() { return React.createElement('div', null, 'MAIL_DETAILS'); }`,
            'MailDocumentViewer.mjs': `import React from '${reactUrl}'; export function applyMailDraftFieldChange(prev, _item, field, value) { return { ...(prev || {}), [field]: value }; } export function getMailAttachmentKey(att) { return String(att?.url || att?.name || ''); } export function isPreviewableMailAttachment() { return true; } export function mergeMailDraftIntoItem(item, draft) { return { ...item, ...(draft || {}) }; } export function resolveActiveMailAttachment(list) { return Array.isArray(list) && list.length > 0 ? list[0] : null; } export default function MailDocumentViewer() { return React.createElement('div', null, 'MAIL_VIEWER'); }`,
            'PendingAssignment.mjs': `import React from '${reactUrl}'; export function AssignmentChip() { return null; } export function AssignmentControls() { return null; }`,
        };
        for (const [file, code] of Object.entries(stubModules)) {
            fs.writeFileSync(path.join(tmpDir, file), code);
        }

        const inboxSrc = fs.readFileSync(path.join(repoRoot, 'components/home/SuicideMailReviewInbox.tsx'), 'utf8');
        const { outputText } = ts.transpileModule(inboxSrc, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: ts.JsxEmit.React,
            },
        });
        const resolved = outputText
            .replaceAll("from 'react'", `from '${reactUrl}'`)
            .replaceAll('from "react"', `from "${reactUrl}"`)
            .replaceAll("from 'lucide-react'", `from '${lucideUrl}'`)
            .replaceAll('from "lucide-react"', `from "${lucideUrl}"`)
            .replaceAll('../../services/apiClient', './apiClient.mjs')
            .replaceAll('./MailReferralDetails', './MailReferralDetails.mjs')
            .replaceAll('./MailDocumentViewer', './MailDocumentViewer.mjs')
            .replaceAll('./PendingAssignment', './PendingAssignment.mjs');

        const inboxMjs = path.join(tmpDir, 'SuicideMailReviewInbox.mjs');
        fs.writeFileSync(inboxMjs, resolved);
        const { default: SuicideMailReviewInbox } = await import(pathToFileURL(inboxMjs).href);

        const html = renderToStaticMarkup(React.createElement(SuicideMailReviewInbox, {
            candidates: [{
                id: 'mail_sa_test_1',
                name: '홍길동',
                phone: '010-0000-0000',
                agency: '테스트응급의료센터',
                registrationDate: '2026-12-07',
                createdAt: '2026-12-07T01:00:00.000Z',
                mail: {
                    subject: '가짜 테스트 사후관리 의뢰',
                    suicideCandidate: true,
                    matchedKeywords: ['자살시도'],
                    matchedSources: ['메일 본문'],
                },
            }],
            mailIntakeEnabled: true,
            onDismiss: () => {},
            onRegisterToLedger: () => {},
            currentUser: { id: 'u1', username: 'staff1', name: '테스트직원', role: 'user', createdDate: '', lastLogin: '', status: 'active', team: '자살예방센터' },
            users: [],
        }));

        assert.match(html, /자살시도자 대장 검토함/);
        assert.match(html, /자살시도자 의심/);
        assert.match(html, /원본 확인 후 대장에 등록/);
        assert.match(html, /자동 등록되지 않습니다/);
        assert.match(html, /홍길동/);
    });
});
