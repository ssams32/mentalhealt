/**
 * 대상자 복합키[이름·연령·연락처] + 의뢰날짜 판정 테스트 (CLAUDE.md §1, §2)
 * Run with: node --test tests/clientIdentity.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/clientIdentity.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-identity-'));
const tmpFile = path.join(tmpDir, 'clientIdentity.mjs');
fs.writeFileSync(tmpFile, outputText);
const {
    normalizeAge,
    getClientCompositeKey,
    classifyIncomingReferral,
    normalizeDate,
    collapseSuspectedDuplicates,
    findSuspectedDuplicateMatches,
} = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

const existing = [
    { refNo: 'R-1', name: '김민수', age: 34, phone: '010-1111-2222', requestDate: '2026-03-02' },
    { refNo: 'R-2', name: '이영희', age: '27', phone: '01033334444', requestDate: '2026-05-10' },
];

describe('getClientCompositeKey', () => {
    it('normalizes spaces, age text and phone formatting', () => {
        assert.equal(
            getClientCompositeKey({ name: ' 김 민수 ', age: '34세', phone: '010 1111 2222' }),
            getClientCompositeKey({ name: '김민수', age: 34, phone: '010-1111-2222' }),
        );
        assert.equal(normalizeAge('25세(1999년생)'), 25);
        assert.equal(normalizeAge(0), 0);
        assert.equal(normalizeAge(130), 130);
        assert.equal(normalizeAge(131), null);
        assert.equal(normalizeAge('-5'), null);
    });
    it('returns null when any key part is missing', () => {
        assert.equal(getClientCompositeKey({ name: '김민수', age: 34, phone: '' }), null);
        assert.equal(getClientCompositeKey({ name: '김민수', age: '', phone: '01011112222' }), null);
        assert.equal(getClientCompositeKey({ name: '김민수', age: null, phone: '01011112222' }), null);
        assert.equal(getClientCompositeKey({ name: '', age: 34, phone: '01011112222' }), null);
    });
});

describe('normalizeDate', () => {
    it('accepts dotted, slashed and ISO forms', () => {
        assert.equal(normalizeDate('2026.3.2'), '2026-03-02');
        assert.equal(normalizeDate('2026/03/02'), '2026-03-02');
        assert.equal(normalizeDate('2026-03-02T09:00:00Z'), '2026-03-02');
        assert.equal(normalizeDate('없음'), '');
    });
});

describe('classifyIncomingReferral', () => {
    it('same composite key and same date → duplicate (no alert)', () => {
        const r = classifyIncomingReferral({ name: '김민수', age: '34', phone: '01011112222', requestDate: '2026.03.02' }, existing);
        assert.equal(r.kind, 'duplicate');
        assert.equal(r.match.refNo, 'R-1');
    });
    it('same composite key but different date → re-referral (alert)', () => {
        const r = classifyIncomingReferral({ name: '김민수', age: 34, phone: '010-1111-2222', requestDate: '2026-11-19' }, existing);
        assert.equal(r.kind, 're-referral');
        assert.equal(r.match.refNo, 'R-1');
    });
    it('same name and age but different phone → new person (never merged)', () => {
        const r = classifyIncomingReferral({ name: '김민수', age: 34, phone: '01099998888', requestDate: '2026-03-02' }, existing);
        assert.equal(r.kind, 'new');
    });
    it('missing phone cannot be identified → new', () => {
        const r = classifyIncomingReferral({ name: '김민수', age: 34, requestDate: '2026-03-02' }, existing);
        assert.equal(r.kind, 'new');
    });
});

describe('collapseSuspectedDuplicates', () => {
    it('collapses a duplicate pair to the later-registered record by createdAt or array order without mutating input', () => {
        const byArrayOrder = Object.freeze([
            { referralId: 'ref-1', refNo: 'JJ-26-001', name: '김가상', age: 31, phone: '010-1234-5678', requestDate: '2026-12-01', assignee: '김담당' },
            { referralId: 'ref-2', refNo: 'JJ-26-002', name: ' 김 가상 ', age: '31세', phone: '01012345678', requestDate: '2026.12.01', assignee: '이담당' },
        ]);
        const collapsedOrder = collapseSuspectedDuplicates(byArrayOrder);
        assert.equal(collapsedOrder.length, 1);
        assert.equal(collapsedOrder[0].referralId, 'ref-2');
        assert.notEqual(collapsedOrder, byArrayOrder);

        const byCreatedAtPrepended = [
            { referralId: 'ref-later', refNo: 'JJ-26-002', name: '김가상', age: 31, phone: '010-1234-5678', requestDate: '2026-12-01', createdAt: '2026-12-01T11:00:00.000Z' },
            { referralId: 'ref-earlier', refNo: 'JJ-26-001', name: '김가상', age: 31, phone: '010-1234-5678', requestDate: '2026-12-01', createdAt: '2026-12-01T09:00:00.000Z' },
        ];
        const snapshot = [...byCreatedAtPrepended];
        const collapsedTs = collapseSuspectedDuplicates(byCreatedAtPrepended);
        assert.equal(collapsedTs.length, 1);
        assert.equal(collapsedTs[0].referralId, 'ref-later');
        assert.deepEqual(byCreatedAtPrepended, snapshot);
    });

    it('collapses a 3-record duplicate group to the single latest-registered record', () => {
        const records = [
            { referralId: 'r-1', name: '박예시', age: 42, phone: '010-2222-3333', requestDate: '2026-11-20', createdAt: '2026-11-20T09:00:00Z' },
            { referralId: 'r-3', name: '박예시', age: 42, phone: '01022223333', requestDate: '2026-11-20', createdAt: '2026-11-20T15:30:00Z' },
            { referralId: 'r-2', name: '박예시', age: 42, phone: '010-2222-3333', requestDate: '2026-11-20', createdAt: '2026-11-20T12:00:00Z' },
        ];
        const collapsed = collapseSuspectedDuplicates(records);
        assert.deepEqual(collapsed.map(r => r.referralId), ['r-3']);
    });

    it('does not collapse records of the same client on different referral dates', () => {
        const records = [
            { referralId: 'r-apr', name: '최테스트', age: 29, phone: '010-4444-5555', requestDate: '2026-04-10' },
            { referralId: 'r-oct', name: '최테스트', age: 29, phone: '010-4444-5555', requestDate: '2026-10-10' },
        ];
        const collapsed = collapseSuspectedDuplicates(records);
        assert.deepEqual(collapsed.map(r => r.referralId), ['r-apr', 'r-oct']);
    });

    it('does not collapse records with the same name and date when phone differs', () => {
        const records = [
            { referralId: 'r-a', name: '정동명', age: 35, phone: '010-1111-0001', requestDate: '2026-12-05' },
            { referralId: 'r-b', name: '정동명', age: 35, phone: '010-1111-0002', requestDate: '2026-12-05' },
        ];
        const collapsed = collapseSuspectedDuplicates(records);
        assert.deepEqual(collapsed.map(r => r.referralId), ['r-a', 'r-b']);
    });

    it('passes non-group and incomplete records through unchanged', () => {
        const records = [
            { referralId: 'solo-1', name: '한단독', age: 50, phone: '010-7777-8888', requestDate: '2026-12-02' },
            { referralId: 'no-phone-1', name: '미상자', age: 40, phone: '', requestDate: '2026-12-02' },
            { referralId: 'no-phone-2', name: '미상자', age: 40, phone: '', requestDate: '2026-12-02' },
            { referralId: 'dup-1', name: '오중복', age: 26, phone: '010-5555-6666', requestDate: '2026-12-03' },
            { referralId: 'dup-2', name: '오중복', age: 26, phone: '010-5555-6666', requestDate: '2026-12-03' },
        ];
        const collapsed = collapseSuspectedDuplicates(records);
        assert.deepEqual(collapsed.map(r => r.referralId), ['solo-1', 'no-phone-1', 'no-phone-2', 'dup-2']);
    });
});

describe('findSuspectedDuplicateMatches', () => {
    const ledger = [
        { referralId: 'ref-10', refNo: 'JJ-26-010', name: '강하늘', age: 28, phone: '010-8888-9999', requestDate: '2026-12-07', assignee: '박상담' },
        { referralId: 'ref-11', refNo: 'JJ-26-011', name: '강하늘', age: 28, phone: '010-8888-9999', requestDate: '2026-06-01', assignee: '김상담' },
    ];

    it('matches existing records with identical composite key and normalized referral date', () => {
        const matches = findSuspectedDuplicateMatches(
            { name: ' 강 하늘 ', age: '28', phone: '01088889999', requestDate: '2026.12.07' },
            ledger,
        );
        assert.deepEqual(matches.map(m => m.refNo), ['JJ-26-010']);
    });

    it('returns empty array when any key field is missing, date differs, or phone differs', () => {
        assert.deepEqual(
            findSuspectedDuplicateMatches({ name: '강하늘', age: '', phone: '010-8888-9999', requestDate: '2026-12-07' }, ledger),
            [],
        );
        assert.deepEqual(
            findSuspectedDuplicateMatches({ name: '강하늘', age: 28, phone: '', requestDate: '2026-12-07' }, ledger),
            [],
        );
        assert.deepEqual(
            findSuspectedDuplicateMatches({ name: '강하늘', age: 28, phone: '010-8888-9999', requestDate: '2026-12-08' }, ledger),
            [],
        );
        assert.deepEqual(
            findSuspectedDuplicateMatches({ name: '강하늘', age: 28, phone: '010-0000-9999', requestDate: '2026-12-07' }, ledger),
            [],
        );
    });
});
