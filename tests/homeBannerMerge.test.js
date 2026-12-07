import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

const helperSrc = fs.readFileSync(path.join(repoRoot, 'utils/websiteReferralSummary.ts'), 'utf8');
const { outputText } = ts.transpileModule(helperSrc, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'website-referral-summary-'));
const tmpFile = path.join(tmpDir, 'websiteReferralSummary.mjs');
fs.writeFileSync(tmpFile, outputText);
const {
    computeWebsiteReferralCounts,
    formatWebsiteReferralSummary,
    getUnseenSignature,
} = await import(pathToFileURL(tmpFile).href);

describe('websiteReferralSummary helper', () => {
    it('returns all zeros when both pending list and summary are empty', () => {
        const counts = computeWebsiteReferralCounts([], {
            success: true,
            periodStart: '2026-09-01T00:00:00+09:00',
            total: 0,
            unseen: 0,
            pending: 0,
            processing: 0,
            completed: 0,
            failedDetailCount: 0,
            lastSuccessfulSyncAt: null,
            lastSyncStatus: 'idle',
            lastSyncError: null,
            syncInProgress: false,
            items: [],
        });

        assert.deepEqual(counts, {
            totalCount: 0,
            unseenCount: 0,
            unregisteredCount: 0,
            registeredCount: 0,
        });
        assert.equal(
            formatWebsiteReferralSummary(counts),
            '신규 의뢰 0건 (미확인 0 · 미등록 0 · 등록 완료 0)'
        );
    });

    it('deduplicates pending items against summary items and counts registered vs unregistered accurately', () => {
        const pending = [
            { id: 'ext_101', externalIdx: 'ext_101', name: '김민수', source: 'website', isWebsiteReferral: true, isSeen: false },
            { id: 'mail_201', name: '이영희', source: 'mail', isWebsiteReferral: true, isSeen: true },
        ];
        const summary = {
            success: true,
            periodStart: '2026-09-01T00:00:00+09:00',
            total: 2,
            unseen: 1,
            pending: 1,
            processing: 1,
            completed: 0,
            failedDetailCount: 0,
            lastSuccessfulSyncAt: '2026-12-05T10:00:00Z',
            lastSyncStatus: 'success',
            lastSyncError: null,
            syncInProgress: false,
            items: [
                { id: 'ext_101', externalIdx: 'ext_101', name: '김민수', source: 'pending', isWebsiteReferral: true, isSeen: false, status: 'pending' },
                { id: 'ref_301', externalIdx: 'ext_100', refNo: '2026-001', name: '박철수', source: 'registered', isWebsiteReferral: true, isSeen: true, status: 'processing' },
            ],
        };

        const counts = computeWebsiteReferralCounts(pending, summary);
        assert.deepEqual(counts, {
            totalCount: 3,
            unseenCount: 1,
            unregisteredCount: 2,
            registeredCount: 1,
        });
        assert.equal(
            formatWebsiteReferralSummary(counts),
            '신규 의뢰 3건 (미확인 1 · 미등록 2 · 등록 완료 1)'
        );

        const countsWhenMailOff = computeWebsiteReferralCounts(pending, summary, false);
        assert.deepEqual(countsWhenMailOff, {
            totalCount: 2,
            unseenCount: 1,
            unregisteredCount: 1,
            registeredCount: 1,
        });

        const summaryAfterMarkSeen = {
            ...summary,
            unseen: 0,
            items: summary.items.map(item => ({ ...item, isSeen: true })),
        };
        const countsAfterSeenMailOff = computeWebsiteReferralCounts(
            [{ id: 'ext_101', externalIdx: 'ext_101', name: '김민수', source: 'website', isWebsiteReferral: true }],
            summaryAfterMarkSeen,
            false
        );
        assert.equal(countsAfterSeenMailOff.unseenCount, 0);
    });

    it('excludes online surveys, voice calls, and scanner probes from summary counts', () => {
        const pending = [
            { id: 's1', name: '설문대상', source: 'online_survey', isWebsiteReferral: true },
            { id: 'v1', name: '통화대상', source: 'voice_call', isWebsiteReferral: true },
            { id: 'x1', name: 'sparrow test', source: 'website', isWebsiteReferral: true },
            { id: 'w1', name: '정상대상', source: 'website', isWebsiteReferral: true, isSeen: false },
        ];

        const counts = computeWebsiteReferralCounts(pending, null);
        assert.deepEqual(counts, {
            totalCount: 1,
            unseenCount: 1,
            unregisteredCount: 1,
            registeredCount: 0,
        });
    });

    it('builds a stable unseen signature and returns null when unseen is 0', () => {
        assert.equal(getUnseenSignature(null), null);
        assert.equal(getUnseenSignature({ total: 2, unseen: 0, items: [] }), null);

        const sig1 = getUnseenSignature({
            total: 2,
            unseen: 1,
            items: [
                { id: 'ext_1', externalIdx: 'ext_1', isSeen: false },
                { id: 'ext_2', externalIdx: 'ext_2', isSeen: true },
            ],
        });
        const sig2 = getUnseenSignature({
            total: 3,
            unseen: 2,
            items: [
                { id: 'ext_1', externalIdx: 'ext_1', isSeen: false },
                { id: 'ext_3', externalIdx: 'ext_3', isSeen: false },
            ],
        });
        assert.equal(sig1, 'ext_1');
        assert.equal(sig2, 'ext_1,ext_3');
        assert.notEqual(sig1, sig2);
    });
});

describe('home banner merge wiring', () => {
    it('removes SeptemberWebsiteReferralBanner from HomePage while keeping its file and always rendering ReferralInbox', () => {
        const homeSrc = fs.readFileSync(path.join(repoRoot, 'components/home/HomePage.tsx'), 'utf8');
        const bannerPath = path.join(repoRoot, 'components/home/SeptemberWebsiteReferralBanner.tsx');

        assert.ok(fs.existsSync(bannerPath), 'SeptemberWebsiteReferralBanner.tsx file should remain on disk');
        assert.doesNotMatch(homeSrc, /SeptemberWebsiteReferralBanner/);
        assert.doesNotMatch(homeSrc, /(?:activeWebsiteItems|visibleWebsiteItems)\.length\s*>\s*0\s*&&\s*\(\s*<ReferralInbox/);
        assert.match(homeSrc, /<ReferralInbox[\s\S]*pendingReferrals=\{visibleWebsiteItems\}[\s\S]*mailIntakeEnabled=\{mailIntakeEnabled\}[\s\S]*onSyncComplete=\{/);
        assert.match(homeSrc, /<DismissedWebsiteReferrals\b/);
        assert.match(homeSrc, /<KeyStatsPanel\b/);
        assert.match(homeSrc, /<WorkQueuePanel\b/);
        assert.match(homeSrc, /<ReleaseNotesCard\s*\/>/);
    });

    it('moves summary counts, refresh sync, auto mark-seen, and 0-item empty state into ReferralInbox without modal', () => {
        const inboxSrc = fs.readFileSync(path.join(repoRoot, 'components/home/ReferralInbox.tsx'), 'utf8');

        assert.match(inboxSrc, /apiClient\.getWebsiteReferralsSummary\(\)/);
        assert.match(inboxSrc, /apiClient\.syncWebsiteReferrals\(\)/);
        assert.match(inboxSrc, /apiClient\.markWebsiteReferralsSeen\(\)/);
        assert.match(inboxSrc, /formatWebsiteReferralSummary/);
        assert.match(inboxSrc, /새로고침/);
        assert.match(inboxSrc, /신규 의뢰가 없습니다/);
        assert.doesNotMatch(inboxSrc, /신규 의뢰 확인하기/);
        assert.doesNotMatch(inboxSrc, /role="dialog"/);
    });
});
