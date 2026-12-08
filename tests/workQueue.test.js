import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/workQueue.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-queue-'));
const tmpFile = path.join(tmpDir, 'workQueue.mjs');
fs.writeFileSync(tmpFile, outputText);
const { buildWorkQueue, filterWorkQueue } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

const TODAY = '2026-12-01';
const daysAgo = (n) => new Date(Date.UTC(2026, 11, 1) - n * 86400000).toISOString().slice(0, 10);
const noteOn = (date) => ({ id: `n-${date}`, content: '상담', author: '김담당', createdAt: `${date}T03:00:00.000Z` });

let seq = 0;
const referral = (fields) => {
    seq += 1;
    return {
        refNo: `R-${seq}`, name: `대상${seq}`, assignee: '김담당', team: '증진팀', criLevel: 'c', closureStatus: '미종결',
        requestDate: daysAgo(1), referralPath: '경찰서', reply: true, notes: [noteOn(daysAgo(1))], ...fields,
    };
};
const attempter = (fields) => {
    seq += 1;
    return { uid: `SA-${seq}`, name: `시도${seq}`, assignee: '박담당', processingStatus: '처리중', receiptDate: daysAgo(1), notes: [noteOn(daysAgo(1))], ...fields };
};
const queue = (referrals, suicideAttempters = []) => buildWorkQueue({ referrals, suicideAttempters, today: TODAY });
const keys = (items) => items.map(item => item.key);

describe('buildWorkQueue: follow-ups', () => {
    it('lists open referrals whose next contact date is today or past, most overdue first', () => {
        const due = referral({ nextContactDate: TODAY });
        const late = referral({ nextContactDate: daysAgo(3) });
        const later = referral({ nextContactDate: '2026-12-02' });
        const closed = referral({ nextContactDate: daysAgo(3), closureStatus: '종결' });
        const { followUps } = queue([due, late, later, closed]);

        assert.deepEqual(keys(followUps), [late.refNo, due.refNo]);
        assert.deepEqual(followUps.map(f => f.days), [3, 0]);
        assert.equal(followUps[0].kind, 'referral');
        assert.equal(followUps[0].date, daysAgo(3));
    });

    it('includes suicide attempters still being handled', () => {
        const active = attempter({ nextContactDate: daysAgo(1) });
        const refused = attempter({ nextContactDate: daysAgo(1), processingStatus: '거부' });
        const { followUps } = queue([], [active, refused]);

        assert.deepEqual(keys(followUps), [active.uid]);
        assert.equal(followUps[0].kind, 'suicideAttempter');
    });
});

describe('buildWorkQueue: neglected', () => {
    it('applies a shorter limit to higher crisis levels', () => {
        const cases = [
            ['a', 7, true], ['a', 6, false], ['b', 7, true], ['c', 14, true], ['c', 13, false], ['d', 30, true], ['e', 29, false],
        ].map(([criLevel, days, expected]) => ({ expected, record: referral({ criLevel, requestDate: daysAgo(60), notes: [noteOn(daysAgo(days))] }) }));
        const { neglected } = queue(cases.map(c => c.record));

        assert.deepEqual(keys(neglected).sort(), cases.filter(c => c.expected).map(c => c.record.refNo).sort());
    });

    it('counts from the request date when nothing was ever recorded', () => {
        const silent = referral({ criLevel: 'b', requestDate: daysAgo(9), notes: [] });
        const [item] = queue([silent]).neglected;

        assert.equal(item.days, 9);
        assert.equal(item.noRecord, true);
    });

    it('reads the latest note in Korean time and accepts dotted request dates', () => {
        const lateEvening = referral({ criLevel: 'a', notes: [{ ...noteOn('2026-11-23'), createdAt: '2026-11-23T16:00:00.000Z' }] });
        const dotted = referral({ criLevel: 'a', requestDate: '2026.11.20', notes: [] });
        const { neglected } = queue([lateEvening, dotted]);

        assert.deepEqual(neglected.map(n => [n.key, n.days]), [[dotted.refNo, 11], [lateEvening.refNo, 7]]);
    });

    it('leaves out closed referrals and anything with a next contact date', () => {
        const stale = { criLevel: 'a', notes: [noteOn(daysAgo(40))] };
        const { neglected } = queue([
            referral({ ...stale, closureStatus: '종결' }),
            referral({ ...stale, nextContactDate: '2026-12-10' }),
            referral({ ...stale, nextContactDate: daysAgo(2) }),
        ]);

        assert.deepEqual(neglected, []);
    });

    it('puts the highest crisis level first, then the longest silence', () => {
        const c40 = referral({ criLevel: 'c', notes: [noteOn(daysAgo(40))] });
        const a8 = referral({ criLevel: 'a', notes: [noteOn(daysAgo(8))] });
        const a20 = referral({ criLevel: 'a', notes: [noteOn(daysAgo(20))] });

        assert.deepEqual(keys(queue([c40, a8, a20]).neglected), [a20.refNo, a8.refNo, c40.refNo]);
    });

    it('flags suicide attempters in handling with no record for a week', () => {
        const quiet = attempter({ receiptDate: daysAgo(30), notes: [noteOn(daysAgo(7))] });
        const recent = attempter({ notes: [noteOn(daysAgo(6))] });
        const done = attempter({ processingStatus: '서비스동의', notes: [noteOn(daysAgo(30))] });

        assert.deepEqual(keys(queue([], [quiet, recent, done]).neglected), [quiet.uid]);
    });
});

describe('buildWorkQueue: unanswered replies', () => {
    it('lists agency referrals without a reply two weeks after receipt, newest first', () => {
        const d14 = referral({ reply: false, requestDate: daysAgo(14) });
        const d40 = referral({ reply: false, requestDate: daysAgo(40), closureStatus: '종결' });
        const d13 = referral({ reply: false, requestDate: daysAgo(13) });
        const family = referral({ reply: false, requestDate: daysAgo(30), referralPath: '가족' });
        const self = referral({ reply: false, requestDate: daysAgo(30), referralPath: '본인' });
        const replied = referral({ reply: true, requestDate: daysAgo(30) });
        const statusDone = referral({ reply: false, replyStatus: '회신완료', requestDate: daysAgo(30) });
        const { unanswered } = queue([d14, d40, d13, family, self, replied, statusDone]);

        assert.deepEqual(unanswered.map(u => [u.key, u.days]), [[d14.refNo, 14], [d40.refNo, 40]]);
    });
});

describe('filterWorkQueue', () => {
    const mine = referral({ nextContactDate: TODAY, assignee: '김담당', team: '증진팀' });
    const teammate = referral({ nextContactDate: TODAY, assignee: '이동료', team: '증진팀' });
    const other = referral({ nextContactDate: TODAY, assignee: '최타팀', team: '회복팀' });
    const all = queue([mine, teammate, other]);
    const user = { userName: '김담당', team: '증진팀' };

    it('narrows every list to my cases, my team or everything', () => {
        assert.deepEqual(keys(filterWorkQueue(all, { scope: 'mine', ...user }).followUps), [mine.refNo]);
        assert.deepEqual(keys(filterWorkQueue(all, { scope: 'team', ...user }).followUps), [mine.refNo, teammate.refNo]);
        assert.equal(filterWorkQueue(all, { scope: 'all', ...user }).followUps.length, 3);
    });
});

describe('buildWorkQueue: assigneeOnly suicide attempter inclusion', () => {
    const users = [
        { name: '김회복', team: '회복팀', status: 'active' },
        { name: '이회복', team: '회복팀', status: 'active' },
        { name: '박자살', team: '자살예방센터', status: 'active' },
    ];

    it('includes own open suicide attempter cases for non-overview assignee while hiding others and closed cases', () => {
        const ownFollowUp = attempter({ assignee: '김회복', processingStatus: '처리중', nextContactDate: TODAY });
        const ownNeglected = attempter({ assignee: '김회복', processingStatus: '처리중', receiptDate: daysAgo(10), notes: [] });
        const teammateOpen = attempter({ assignee: '이회복', processingStatus: '처리중', nextContactDate: TODAY });
        const suicideTeamOpen = attempter({ assignee: '박자살', processingStatus: '처리중', receiptDate: daysAgo(10), notes: [] });
        const unassignedOpen = attempter({ assignee: '', processingStatus: '처리중', nextContactDate: TODAY });
        const ownConsented = attempter({ assignee: '김회복', processingStatus: '서비스동의', nextContactDate: TODAY });
        const ownRefused = attempter({ assignee: '김회복', processingStatus: '거부', nextContactDate: TODAY });
        const ownDestroyed = attempter({ assignee: '김회복', processingStatus: '개인정보파기', receiptDate: daysAgo(12), notes: [] });

        const records = [
            ownFollowUp,
            ownNeglected,
            teammateOpen,
            suicideTeamOpen,
            unassignedOpen,
            ownConsented,
            ownRefused,
            ownDestroyed,
        ];

        const built = buildWorkQueue({
            referrals: [],
            suicideAttempters: records,
            today: TODAY,
            users,
            includeSuicideAttempters: { assigneeOnly: '김회복' },
        });

        assert.deepEqual(keys(built.followUps), [ownFollowUp.uid]);
        assert.deepEqual(keys(built.neglected), [ownNeglected.uid]);

        for (const scope of ['mine', 'team', 'all']) {
            const filtered = filterWorkQueue(built, { scope, userName: '김회복', team: '회복팀' });
            assert.deepEqual(keys(filtered.followUps), [ownFollowUp.uid]);
            assert.deepEqual(keys(filtered.neglected), [ownNeglected.uid]);
        }
    });

    it('excludes all suicide attempter cases when assigneeOnly is blank or includeSuicideAttempters is false', () => {
        const unassignedOpen = attempter({ assignee: '', processingStatus: '처리중', nextContactDate: TODAY });
        const assignedOpen = attempter({ assignee: '김회복', processingStatus: '처리중', nextContactDate: TODAY });

        for (const inclusion of [false, { assigneeOnly: '' }, { assigneeOnly: '   ' }]) {
            const built = buildWorkQueue({
                referrals: [],
                suicideAttempters: [unassignedOpen, assignedOpen],
                today: TODAY,
                users,
                includeSuicideAttempters: inclusion,
            });
            assert.deepEqual(built.followUps, []);
            assert.deepEqual(built.neglected, []);
        }
    });

    it('preserves full open suicide attempter queue for overview viewers', () => {
        const ownOpen = attempter({ assignee: '박자살', processingStatus: '처리중', nextContactDate: daysAgo(2) });
        const legacyOpen = attempter({ assignee: '김회복', processingStatus: '처리중', nextContactDate: TODAY });
        const unassignedOpen = attempter({ assignee: '', processingStatus: '처리중', receiptDate: daysAgo(9), notes: [] });
        const closed = attempter({ assignee: '박자살', processingStatus: '서비스동의', nextContactDate: TODAY });

        const built = buildWorkQueue({
            referrals: [],
            suicideAttempters: [ownOpen, legacyOpen, unassignedOpen, closed],
            today: TODAY,
            users,
            includeSuicideAttempters: true,
        });

        assert.deepEqual(keys(built.followUps), [ownOpen.uid, legacyOpen.uid]);
        assert.deepEqual(keys(built.neglected), [unassignedOpen.uid]);
    });
});
