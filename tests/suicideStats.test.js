import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hashPassword } from '../server/auth/passwordHash.js';
import { todayKst } from '../shared/referralDomain.js';
import {
    applyAutomaticSuicideClosedDate,
    buildReferralTransferPrefillFromSuicide,
    hasSuicidePreventionBusinessAssignment,
    isSuicideStatsTeamMember,
} from '../shared/suicideAccess.js';
import { transpileGraph } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const statsModGraph = transpileGraph(['utils/suicideStats.ts'], {}, 'suicide-stats-mod-');
const {
    computeSuicideDashboardStats,
    hasSixMonthsElapsed,
    computeAgeAtDate,
    isActiveInSuicideCaseloadAtMonthEnd,
    isReferralServiceRegistered,
    isSuicideTargetReferral,
    normalizeSuicideAssigneeName,
    resolveAvailableSuicideStatsYears,
} = await statsModGraph.importModule('utils/suicideStats.mjs');
statsModGraph.cleanup();

let saSeq = 0;
function makeSa(overrides = {}) {
    saSeq += 1;
    return {
        uid: `2026-${String(saSeq).padStart(3, '0')}`,
        sn: `2026-${String(saSeq).padStart(3, '0')}`,
        requestAgency: '경찰',
        pic: `26-10${saSeq}`,
        name: '가○○',
        receiptDate: '2026-03-10',
        privacyAcquisitionDate: '2026-03-10',
        gender: '남성',
        birthDate: '1988-05-10',
        age: 38,
        infoTarget: '자살시도자',
        processingStatus: '서비스동의',
        disposalReason: '',
        interventionStatus: '자살위기지원서비스(등록_미등록)',
        registrationStatus: '등록',
        region: '창전',
        assignee: '김○○',
        notes: [],
        attachments: [],
        ...overrides,
    };
}

let refSeq = 0;
function makeReferral(overrides = {}) {
    refSeq += 1;
    return {
        referralId: `ref-id-${refSeq}`,
        refNo: `JY-26-${String(refSeq).padStart(3, '0')}`,
        clientId: `C-${refSeq}`,
        name: '나○○',
        phone: `010-1234-${String(refSeq).padStart(4, '0')}`,
        gender: '여성',
        age: 42,
        requestDate: '2026-04-15',
        referralPath: '의료기관',
        requestAgency: '이천병원',
        diagnosisProtectionRequest: false,
        writtenRequest: false,
        phoneRequest: true,
        diagnosisName: '우울증',
        interventionContent: '',
        actionResult: '지속상담',
        closureStatus: '미종결',
        policeIntervention: false,
        criLevel: 'b',
        region: '중리',
        assignee: '김○○',
        reply: false,
        team: '자살예방센터',
        attachments: [],
        notes: [],
        suicideCategory: '시도자',
        suicideRiskLevel: '미평가',
        suicideLinkagePath: '미지정',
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

describe('computeSuicideDashboardStats: 6 core suicide management metrics', () => {
    it('Metric 1: computes month-end cumulative active caseload (carry-over, receipt/closure month boundaries, legacy closed exclusion, registered/unregistered split, and >1.5x overload without minimum count)', () => {
        const jan31Receipt = makeSa({ receiptDate: '2026-01-31', registrationStatus: '등록' });
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(jan31Receipt, '2026-01-31'), true);

        const closedMidMar = makeSa({
            receiptDate: '2026-01-10',
            registrationStatus: '종결',
            closedDate: '2026-03-15',
        });
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedMidMar, '2026-01-31'), true);
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedMidMar, '2026-02-28'), true);
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedMidMar, '2026-03-31'), false);

        const closedOnMonthEnd = makeSa({
            receiptDate: '2026-01-10',
            registrationStatus: '종결',
            closedDate: '2026-02-28',
        });
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedOnMonthEnd, '2026-01-31'), true);
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedOnMonthEnd, '2026-02-28'), false);

        const closedNextMonthFirstDay = makeSa({
            receiptDate: '2026-01-10',
            registrationStatus: '종결',
            closedDate: '2026-03-01',
        });
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedNextMonthFirstDay, '2026-02-28'), true);
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(closedNextMonthFirstDay, '2026-03-31'), false);

        const legacyClosedNoDate = makeSa({
            receiptDate: '2026-01-05',
            registrationStatus: '종결',
            closedDate: undefined,
        });
        assert.equal(isActiveInSuicideCaseloadAtMonthEnd(legacyClosedNoDate, '2026-01-31'), false);

        const records = [
            makeSa({ name: '오○○', assignee: '김○○', receiptDate: '2025-12-20', registrationStatus: '등록' }),
            makeSa({ name: '윤○○', assignee: '김○○', receiptDate: '2026-01-31', registrationStatus: '기등록' }),
            makeSa({
                name: '장○○',
                assignee: '박○○',
                receiptDate: '2026-01-15',
                registrationStatus: '종결',
                closedDate: '2026-03-10',
                interventionStatus: '퇴록(등록)',
            }),
            makeSa({
                name: '임○○',
                assignee: '이○○',
                receiptDate: '',
                privacyAcquisitionDate: '2026-02-28',
                registrationStatus: '확인중',
            }),
            makeSa({
                name: '한○○',
                assignee: '김○○',
                receiptDate: '2026-02-05',
                registrationStatus: '미등록',
            }),
            makeSa({
                name: '신○○',
                assignee: '김○○',
                receiptDate: '2026-02-06',
                registrationStatus: '등록',
            }),
            makeSa({
                name: '조○○',
                assignee: '김○○',
                receiptDate: '2026-02-07',
                registrationStatus: '종결',
                closedDate: '2026-04-01',
                interventionStatus: '일반상담(미등록)',
            }),
            makeSa({
                name: '문○○',
                assignee: '김○○',
                receiptDate: '2026-01-12',
                registrationStatus: '종결',
            }),
            makeSa({
                name: '양○○',
                assignee: '김○○',
                receiptDate: '2026-01-13',
                registrationStatus: '미등록',
                processingStatus: '개인정보파기',
            }),
            makeSa({
                name: '배○○',
                assignee: '',
                receiptDate: '2026-01-20',
                registrationStatus: '미등록',
            }),
        ];

        const statsQ1 = computeSuicideDashboardStats({
            suicideAttempters: records,
            referrals: [],
            year: '2026',
            referenceDate: '2026-04-15',
            overloadMultiplier: 1.5,
        });

        assert.equal(statsQ1.workload.managerCount, 3);
        assert.equal(statsQ1.workload.evaluatedThroughMonth, 4);
        assert.equal(statsQ1.workload.legacyClosedExcludedCount, 1);

        const kimRow = statsQ1.workload.rows.find((r) => r.assignee === '김○○');
        const parkRow = statsQ1.workload.rows.find((r) => r.assignee === '박○○');
        const leeRow = statsQ1.workload.rows.find((r) => r.assignee === '이○○');
        const unassignedRow = statsQ1.workload.rows.find((r) => r.isUnassigned);
        assert.ok(kimRow && parkRow && leeRow && unassignedRow);

        assert.deepEqual(kimRow.months[0], {
            month: 1,
            registered: 2,
            unregistered: 0,
            total: 2,
            isOverloaded: true,
        });
        assert.deepEqual(parkRow.months[0], {
            month: 1,
            registered: 1,
            unregistered: 0,
            total: 1,
            isOverloaded: false,
        });
        assert.deepEqual(leeRow.months[0], {
            month: 1,
            registered: 0,
            unregistered: 0,
            total: 0,
            isOverloaded: false,
        });
        assert.equal(statsQ1.workload.monthlySummaries[0].assignedTotal, 3);
        assert.equal(statsQ1.workload.monthlySummaries[0].averagePerManager, 1);
        assert.equal(statsQ1.workload.monthlySummaries[0].overloadThreshold, 1.5);

        assert.deepEqual(kimRow.months[1], {
            month: 2,
            registered: 3,
            unregistered: 2,
            total: 5,
            isOverloaded: true,
        });
        assert.equal(parkRow.months[1].total, 1);
        assert.equal(leeRow.months[1].unregistered, 1);
        assert.equal(statsQ1.workload.monthlySummaries[1].assignedTotal, 7);

        assert.deepEqual(kimRow.months[2], {
            month: 3,
            registered: 3,
            unregistered: 2,
            total: 5,
            isOverloaded: true,
        });
        assert.equal(parkRow.months[2].total, 0);
        assert.equal(leeRow.months[2].total, 1);
        assert.equal(statsQ1.workload.monthlySummaries[2].assignedTotal, 6);
        assert.equal(statsQ1.workload.monthlySummaries[2].overloadThreshold, 3);

        assert.deepEqual(kimRow.months[3], {
            month: 4,
            registered: 3,
            unregistered: 1,
            total: 4,
            isOverloaded: true,
        });
        assert.equal(statsQ1.workload.snapshotMonth, 4);
        assert.equal(statsQ1.workload.snapshotRegistered, 3);
        assert.equal(statsQ1.workload.snapshotUnregistered, 3);
        assert.equal(statsQ1.workload.monthlySummaries[4].total, 0);

        assert.equal(unassignedRow.months[0].total, 1);
        assert.equal(unassignedRow.months[3].total, 1);
        assert.deepEqual(statsQ1.workload.overloadedManagers, ['김○○']);

        const serialized = JSON.stringify(statsQ1);
        assert.equal(serialized.includes('오○○'), false);
        assert.equal(serialized.includes('윤○○'), false);

        const statsHigherThreshold = computeSuicideDashboardStats({
            suicideAttempters: records,
            referrals: [],
            year: '2026',
            referenceDate: '2026-04-15',
            overloadMultiplier: 3.0,
        });
        assert.equal(statsHigherThreshold.workload.overloadCellCount, 0);
        assert.deepEqual(statsHigherThreshold.workload.overloadedManagers, []);
    });

    it('Metric 2: enforces exact 6-month calendar boundary (with privacyAcquisitionDate fallback) and splits by infoTarget', () => {
        assert.equal(hasSixMonthsElapsed('2026-06-17', '2026-12-17'), true);
        assert.equal(hasSixMonthsElapsed('2026-06-18', '2026-12-17'), false);
        assert.equal(hasSixMonthsElapsed('2026-08-31', '2027-02-28'), true);
        assert.equal(hasSixMonthsElapsed('2027-02-27', '2026-08-31'), false);
        assert.equal(hasSixMonthsElapsed('2026-08-31', '2027-02-27'), false);

        const records = [
            makeSa({
                receiptDate: '2026-06-17',
                infoTarget: '자살시도자',
                registrationStatus: '등록',
                processingStatus: '서비스동의',
            }),
            makeSa({
                receiptDate: '2026-04-01',
                infoTarget: '자살시도자',
                registrationStatus: '종결',
                processingStatus: '서비스동의',
            }),
            makeSa({
                receiptDate: '2026-05-01',
                infoTarget: '자살시도자 가족',
                registrationStatus: '미등록',
                processingStatus: '개인정보파기',
            }),
            makeSa({
                receiptDate: '2026-05-10',
                infoTarget: '자살시도자가족',
                registrationStatus: '미등록',
                processingStatus: '처리중',
            }),
            makeSa({
                receiptDate: '',
                privacyAcquisitionDate: '2026-03-15',
                infoTarget: '자살유족',
                registrationStatus: '등록',
                processingStatus: '서비스동의',
            }),
            makeSa({
                receiptDate: '2026-06-18',
                infoTarget: '자살시도자',
                registrationStatus: '등록',
                processingStatus: '서비스동의',
            }),
        ];

        const stats = computeSuicideDashboardStats({
            suicideAttempters: records,
            referrals: [],
            year: '2026',
            referenceDate: '2026-12-17',
        });

        assert.deepEqual(stats.sixMonthRetention.total, {
            numerator: 3,
            denominator: 5,
            rate: 60,
        });
        assert.deepEqual(stats.sixMonthRetention.byTarget.attempter, {
            label: '시도자',
            numerator: 1,
            denominator: 2,
            rate: 50,
        });
        assert.deepEqual(stats.sixMonthRetention.byTarget.family, {
            label: '가족',
            numerator: 1,
            denominator: 2,
            rate: 50,
        });
        assert.deepEqual(stats.sixMonthRetention.byTarget.bereaved, {
            label: '유족',
            numerator: 1,
            denominator: 1,
            rate: 100,
        });
    });

    it('Metric 3: ignores suicide ledger registrationStatus="등록" when not registered in referrals, counts only registered suicide-target referrals by requestDate month, and deduplicates same client', () => {
        const ledgerRecords = [
            makeSa({ receiptDate: '2026-03-01', registrationStatus: '등록', processingStatus: '서비스동의' }),
            makeSa({ receiptDate: '2026-03-15', registrationStatus: '기등록', processingStatus: '서비스동의' }),
            makeSa({ receiptDate: '2026-03-20', registrationStatus: '기등록자', processingStatus: '서비스동의' }),
            makeSa({ receiptDate: '2026-03-22', registrationStatus: '미등록', processingStatus: '처리중' }),
            makeSa({ receiptDate: '2026-03-25', registrationStatus: '확인중', processingStatus: '처리중' }),
            makeSa({ receiptDate: '2026-03-28', registrationStatus: '종결', processingStatus: '서비스동의' }),
            makeSa({ receiptDate: '2026-04-02', registrationStatus: '등록', processingStatus: '개인정보파기' }),
            makeSa({ receiptDate: '', privacyAcquisitionDate: '2026-07-09', registrationStatus: '등록', processingStatus: '서비스동의' }),
        ];

        const ledgerOnlyStats = computeSuicideDashboardStats({
            suicideAttempters: ledgerRecords,
            referrals: [],
            year: '2026',
            referenceDate: '2026-12-17',
        });

        assert.equal(ledgerOnlyStats.newRegistrations.total, 0);
        assert.deepEqual(ledgerOnlyStats.newRegistrations.monthly, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

        const referrals = [
            makeReferral({
                name: '김○○',
                age: 34,
                phone: '010-1111-2222',
                requestDate: '2026-08-20',
                team: '자살예방센터',
                suicideCategory: undefined,
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '김 ○○',
                age: 34,
                phone: '010 1111 2222',
                requestDate: '2026-03-12',
                team: '자살예방팀',
                suicideCategory: undefined,
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '박○○',
                age: 48,
                phone: '010-2222-3333',
                requestDate: '2026-04-05',
                team: '자살예방센터',
                suicideCategory: undefined,
                actionResult: '지속상담',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '이○○',
                age: 52,
                phone: '010-3333-4444',
                requestDate: '2026-07-09',
                team: '회복팀',
                suicideCategory: '시도자',
                actionResult: '지속상담',
                registrationStatus: '등록',
            }),
            makeReferral({
                name: '최○○',
                age: 29,
                phone: '010-4444-5555',
                requestDate: '2026-07-15',
                team: '회복팀',
                suicideCategory: undefined,
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '정○○',
                age: 39,
                phone: '010-5555-6666',
                requestDate: '2026-07-18',
                team: '자살예방센터',
                actionResult: '등록관리(기등록 포함)',
                isUnregistered: true,
            }),
        ];

        const stats = computeSuicideDashboardStats({
            suicideAttempters: ledgerRecords,
            referrals,
            year: '2026',
            referenceDate: '2026-12-17',
        });

        assert.equal(stats.newRegistrations.total, 2);
        assert.equal(stats.newRegistrations.monthly[2], 1);
        assert.equal(stats.newRegistrations.monthly[3], 0);
        assert.equal(stats.newRegistrations.monthly[6], 1);
        assert.equal(stats.newRegistrations.monthly[7], 0);
    });

    it('Metrics 4 & 5: keeps hospital-discharge linkages on suicide-designated referrals while computing high-risk service registration rate across suicide-target referrals', () => {
        const referrals = [
            makeReferral({
                requestDate: '2026-02-10',
                suicideCategory: '시도자',
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                requestDate: '2026-05-18',
                suicideCategory: '시도자',
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '서비스연계',
            }),
            makeReferral({
                requestDate: '2026-06-11',
                suicideCategory: '고위험군',
                suicideRiskLevel: '고',
                suicideLinkagePath: '경찰',
                actionResult: '지속상담',
                registrationStatus: '등록',
            }),
            makeReferral({
                requestDate: '2026-06-20',
                suicideCategory: '유족',
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
                isUnregistered: true,
            }),
            makeReferral({
                requestDate: '2026-07-04',
                suicideCategory: '고위험군',
                suicideRiskLevel: '고',
                suicideLinkagePath: '기타',
                actionResult: '정보제공',
                referralStatus: 'REGISTERED',
            }),
            makeReferral({
                requestDate: '2026-08-01',
                suicideCategory: '시도자',
                suicideRiskLevel: '중',
                suicideLinkagePath: '소방',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                requestDate: '2026-09-12',
                team: '자살예방센터',
                suicideCategory: '해당없음',
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                requestDate: '2026-09-15',
                team: '회복팀',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
            }),
        ];

        assert.equal(isReferralServiceRegistered(referrals[0]), true);
        assert.equal(isReferralServiceRegistered(referrals[1]), false);
        assert.equal(isReferralServiceRegistered(referrals[2]), true);
        assert.equal(isReferralServiceRegistered(referrals[3]), false);
        assert.equal(isReferralServiceRegistered(referrals[4]), false);

        const stats = computeSuicideDashboardStats({
            suicideAttempters: [],
            referrals,
            year: '2026',
            referenceDate: '2026-12-17',
        });

        assert.equal(stats.dischargedLinkages.total, 3);
        assert.equal(stats.dischargedLinkages.attempterCount, 2);
        assert.equal(stats.dischargedLinkages.otherCategoryCount, 1);
        assert.equal(stats.dischargedLinkages.monthly[1], 1);
        assert.equal(stats.dischargedLinkages.monthly[4], 1);
        assert.equal(stats.dischargedLinkages.monthly[5], 1);

        assert.deepEqual(stats.highRiskRegistration, {
            numerator: 3,
            denominator: 6,
            rate: 50,
        });
    });

    it('Metric 6: enforces exact 65-year age boundary on receipt/request date and keeps suicide ledger and referral counts separate', () => {
        assert.equal(computeAgeAtDate('1961-06-15', 64, '2026-06-15'), 65);
        assert.equal(computeAgeAtDate('1961-06-16', 65, '2026-06-15'), 64);
        assert.equal(computeAgeAtDate('', 65, '2026-06-15'), 65);
        assert.equal(computeAgeAtDate('', 64, '2026-06-15'), 64);

        const suicideAttempters = [
            makeSa({ receiptDate: '2026-06-15', birthDate: '1961-06-15', age: 65 }),
            makeSa({ receiptDate: '2026-06-15', birthDate: '1961-06-16', age: 65 }),
            makeSa({ receiptDate: '2026-10-03', birthDate: '', age: 65 }),
            makeSa({
                receiptDate: '2026-10-05',
                birthDate: '1950-01-01',
                age: 76,
                processingStatus: '개인정보파기',
            }),
        ];

        const referrals = [
            makeReferral({ requestDate: '2026-06-15', birthDate: '1961-06-15', age: 65, suicideCategory: '시도자' }),
            makeReferral({ requestDate: '2026-06-15', birthDate: '1961-06-16', age: 65, suicideCategory: '시도자' }),
            makeReferral({ requestDate: '2026-11-01', birthDate: '', age: 65, suicideCategory: '유족' }),
            makeReferral({ requestDate: '2026-11-02', birthDate: '', age: 64, suicideCategory: '고위험군' }),
            makeReferral({
                requestDate: '2026-11-03',
                birthDate: '',
                age: 72,
                team: '회복팀',
                suicideCategory: '해당없음',
            }),
        ];

        const statsMasked = computeSuicideDashboardStats({
            suicideAttempters,
            referrals,
            year: '2026',
            referenceDate: '2026-12-17',
            anonymizeDestroyed: true,
        });

        assert.equal(statsMasked.elderlyReferrals.suicideLedgerCount, 2);
        assert.equal(statsMasked.elderlyReferrals.suicideLedgerMonthly[5], 1);
        assert.equal(statsMasked.elderlyReferrals.suicideLedgerMonthly[9], 1);
        assert.equal(statsMasked.elderlyReferrals.referralCount, 2);
        assert.equal(statsMasked.elderlyReferrals.referralMonthly[5], 1);
        assert.equal(statsMasked.elderlyReferrals.referralMonthly[10], 1);

        const years = resolveAvailableSuicideStatsYears({
            suicideAttempters: [...suicideAttempters, makeSa({ receiptDate: '2025-11-01' })],
            referrals,
            defaultYear: '2026',
        });
        assert.deepEqual(years, ['2026', '2025']);
    });

    it('Metric 6 referral target filter: counts 65+ referrals when team includes 자살예방 (even without suicideCategory) or when suicideCategory is designated (regardless of team), excludes other-team undesignated 65+ referrals, leaves metrics 1~5 and ledger 65+ untouched, and keeps card 6 and trend table in sync', async () => {
        assert.equal(isSuicideTargetReferral({ team: '자살예방팀', suicideCategory: undefined }), true);
        assert.equal(isSuicideTargetReferral({ team: '자살예방센터', suicideCategory: '해당없음' }), true);
        assert.equal(isSuicideTargetReferral({ team: '자살예방사업팀', suicideCategory: undefined }), true);
        assert.equal(isSuicideTargetReferral({ team: '회복팀', suicideCategory: undefined }), false);
        assert.equal(isSuicideTargetReferral({ team: '증진팀', suicideCategory: '해당없음' }), false);
        assert.equal(isSuicideTargetReferral({ team: '회복팀', suicideCategory: '시도자' }), true);
        assert.equal(isSuicideTargetReferral({ team: '증진팀', suicideCategory: '유족' }), true);
        assert.equal(isSuicideTargetReferral({ team: '', suicideCategory: '고위험군' }), true);

        const suicideAttempters = [
            makeSa({ receiptDate: '2026-03-12', birthDate: '1958-01-10', age: 68, registrationStatus: '등록' }),
        ];

        const referrals = [
            makeReferral({
                requestDate: '2026-01-14',
                birthDate: '1959-05-01',
                age: 66,
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                requestDate: '2026-03-20',
                birthDate: '1961-03-20',
                age: 65,
                team: '자살예방팀',
                suicideCategory: '해당없음',
            }),
            makeReferral({
                requestDate: '2026-04-08',
                birthDate: '',
                age: 74,
                team: '자살예방사업팀',
                suicideCategory: undefined,
            }),
            makeReferral({
                requestDate: '2026-03-20',
                birthDate: '1961-03-21',
                age: 65,
                team: '자살예방센터',
                suicideCategory: undefined,
            }),
            makeReferral({
                requestDate: '2026-05-11',
                birthDate: '1954-02-10',
                age: 72,
                team: '회복팀',
                suicideCategory: undefined,
            }),
            makeReferral({
                requestDate: '2026-05-19',
                birthDate: '',
                age: 70,
                team: '증진팀',
                suicideCategory: '해당없음',
            }),
            makeReferral({
                requestDate: '2026-07-03',
                birthDate: '1956-06-01',
                age: 70,
                team: '회복팀',
                suicideCategory: '시도자',
                suicideLinkagePath: '병원 퇴원',
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                requestDate: '2026-09-15',
                birthDate: '',
                age: 68,
                team: '아동청소년',
                suicideCategory: '유족',
            }),
            makeReferral({
                requestDate: '2026-09-22',
                birthDate: '1955-01-01',
                age: 71,
                team: '자살예방센터',
                suicideCategory: '고위험군',
            }),
        ];

        const stats = computeSuicideDashboardStats({
            suicideAttempters,
            referrals,
            year: '2026',
            referenceDate: '2026-12-18',
        });

        assert.equal(stats.elderlyReferrals.suicideLedgerCount, 1);
        assert.deepEqual(stats.elderlyReferrals.suicideLedgerMonthly, [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert.equal(stats.elderlyReferrals.referralCount, 6);
        assert.deepEqual(stats.elderlyReferrals.referralMonthly, [1, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 0]);

        assert.equal(stats.dischargedLinkages.total, 1);
        assert.deepEqual(stats.highRiskRegistration, {
            numerator: 2,
            denominator: 2,
            rate: 100,
        });

        const yearsWithTeamOnly2024 = resolveAvailableSuicideStatsYears({
            suicideAttempters: [],
            referrals: [
                makeReferral({
                    requestDate: '2024-08-10',
                    age: 69,
                    team: '자살예방팀',
                    suicideCategory: undefined,
                }),
                makeReferral({
                    requestDate: '2023-05-10',
                    age: 75,
                    team: '회복팀',
                    suicideCategory: undefined,
                }),
            ],
            defaultYear: '2026',
        });
        assert.deepEqual(yearsWithTeamOnly2024, ['2026', '2024']);

        const graph = transpileGraph(['components/reports/SuicideStatsView.tsx'], {}, 'suicide-stats-elderly-ref-');
        try {
            const viewMod = await graph.importModule('components/reports/SuicideStatsView.mjs');
            const SuicideStatsView = viewMod.default;
            const html = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals: suicideAttempters,
                    referenceDate: '2026-12-18',
                }),
            );

            assert.match(html, /data-testid="metric-card-6-ledger-count"[^>]*>1<\/span>/);
            assert.match(html, /data-testid="metric-card-6-referral-count"[^>]*>6<\/span>/);
            assert.equal(html.includes('65세 이상 · 의뢰관리 (합계 6건)'), true);
            assert.match(
                html,
                /65세 이상 의뢰 \(의뢰관리\)<\/td>(?:<td[^>]*>\d+<\/td>){12}<td[^>]*>6건<\/td>/,
            );
            assert.equal(html.includes('의뢰관리는 자살예방 팀 또는 자살 구분 지정'), true);
        } finally {
            graph.cleanup();
        }
    });

    it('Metrics 3 & 5 regression: counts actual referral new registrations & high-risk registration rate with person deduplication, unkeyed record fallback, empty-risk exclusion, and synced UI captions', async () => {
        const ledgerRegisteredNotInReferrals = makeSa({
            name: '가○○',
            age: 31,
            phoneNumber: '010-9000-0001',
            receiptDate: '2026-01-10',
            registrationStatus: '등록',
            suicideRiskLevel: '고',
        });
        const ledgerTransferredHighRisk = makeSa({
            name: '나○○',
            birthDate: '1985-04-10',
            age: 41,
            phoneNumber: '010-9000-0002',
            receiptDate: '2026-02-01',
            registrationStatus: '미등록',
            suicideRiskLevel: '고',
        });

        const transferredPrefill = buildReferralTransferPrefillFromSuicide(ledgerTransferredHighRisk, {
            today: '2026-02-05',
            authorName: '김○○',
            defaultTeam: '자살예방센터',
        });

        const referrals = [
            makeReferral({
                ...transferredPrefill,
                suicideCategory: undefined,
                actionResult: '등록관리(기등록 포함)',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '다○○',
                age: 36,
                phone: '010-9000-0003',
                requestDate: '2026-03-11',
                team: '자살예방팀',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '처리중',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '다○○',
                age: 36,
                phone: '010-9000-0003',
                requestDate: '2026-05-19',
                team: '자살예방팀',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '라○○',
                age: 28,
                phone: '010-9000-0004',
                requestDate: '2026-09-02',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '라○○',
                age: 28,
                phone: '010-9000-0004',
                requestDate: '2026-04-14',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '마○○',
                age: 50,
                phone: '010-9000-0005',
                requestDate: '2026-06-08',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '지속상담',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '마○○',
                age: 50,
                phone: '010-9000-0005',
                requestDate: '2026-07-08',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '서비스연계',
                registrationStatus: '미등록',
            }),
            makeReferral({
                name: '바○○',
                age: 44,
                phone: '010-9000-0006',
                requestDate: '2026-08-12',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: undefined,
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '사○○',
                age: 39,
                phone: '010-9000-0007',
                requestDate: '2026-08-25',
                team: '자살예방팀',
                suicideCategory: undefined,
                suicideRiskLevel: '미평가',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '아○○',
                age: 45,
                phone: '',
                requestDate: '2026-10-03',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
            }),
            makeReferral({
                name: '아○○',
                age: 45,
                phone: '',
                requestDate: '2026-10-18',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '지속상담',
            }),
            makeReferral({
                name: '자○○',
                age: 33,
                phone: '010-9000-0009',
                requestDate: '2026-11-05',
                team: '자살예방센터',
                suicideCategory: undefined,
                suicideRiskLevel: undefined,
                actionResult: '지속상담',
                registrationStatus: '확인중',
            }),
            makeReferral({
                name: '차○○',
                age: 37,
                phone: '010-9000-0010',
                requestDate: '2026-11-12',
                team: '회복팀',
                suicideCategory: undefined,
                suicideRiskLevel: '고',
                actionResult: '등록관리(기등록 포함)',
            }),
        ];

        const stats = computeSuicideDashboardStats({
            suicideAttempters: [ledgerRegisteredNotInReferrals, ledgerTransferredHighRisk],
            referrals,
            year: '2026',
            referenceDate: '2026-12-18',
        });

        assert.equal(stats.newRegistrations.total, 6);
        assert.deepEqual(stats.newRegistrations.monthly, [0, 1, 0, 1, 1, 0, 0, 2, 0, 1, 0, 0]);

        assert.deepEqual(stats.highRiskRegistration, {
            numerator: 4,
            denominator: 6,
            rate: 66.7,
        });

        const graph = transpileGraph(['components/reports/SuicideStatsView.tsx'], {}, 'suicide-stats-newreg-ui-');
        try {
            const viewMod = await graph.importModule('components/reports/SuicideStatsView.mjs');
            const SuicideStatsView = viewMod.default;
            const html = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals: [ledgerRegisteredNotInReferrals, ledgerTransferredHighRisk],
                    referenceDate: '2026-12-18',
                }),
            );

            assert.match(html, /data-testid="metric-card-3-new-reg"[\s\S]*?>6명<\/span>/);
            assert.equal(html.includes('1Q 1 · 2Q 2 · 3Q 2 · 4Q 1'), true);
            assert.equal(html.includes('신규 등록 · 의뢰관리 (합계 6명)'), true);
            assert.equal(html.includes('신규 등록 (대장)'), false);
            assert.match(
                html,
                /신규 등록 \(의뢰관리\)<\/td>(?:<td[^>]*>\d+<\/td>){12}<td[^>]*>6명<\/td>/,
            );
            assert.equal(html.includes('별도 등록일 필드 없어 의뢰일 기준'), true);
            assert.match(html, /data-testid="metric-card-5-high-risk"[\s\S]*?>66\.7%<\/span>/);
            assert.equal(html.includes('4/6건'), true);
            assert.equal(html.includes('위험도 미입력·미평가 분모 제외'), true);
        } finally {
            graph.cleanup();
        }
    });

    it('automatically records closedDate on transition to 종결, preserves it on unrelated edits, and clears it on revert across POST/PATCH/PUT and share endpoints', async () => {
        const createdOpen = applyAutomaticSuicideClosedDate(
            null,
            { uid: '2026-001', registrationStatus: '등록', closedDate: '2020-01-01' },
            '2026-12-17',
        );
        assert.equal(Object.prototype.hasOwnProperty.call(createdOpen, 'closedDate'), false);

        const createdClosed = applyAutomaticSuicideClosedDate(
            null,
            { uid: '2026-002', registrationStatus: '종결' },
            '2026-12-17',
        );
        assert.equal(createdClosed.closedDate, '2026-12-17');

        const transitionedToClosed = applyAutomaticSuicideClosedDate(
            { uid: '2026-001', registrationStatus: '등록' },
            { uid: '2026-001', registrationStatus: '종결' },
            '2026-05-10',
        );
        assert.equal(transitionedToClosed.closedDate, '2026-05-10');

        const editedWhileClosed = applyAutomaticSuicideClosedDate(
            transitionedToClosed,
            { ...transitionedToClosed, remarks: '메모 추가', closedDate: '1999-01-01' },
            '2026-12-17',
        );
        assert.equal(editedWhileClosed.closedDate, '2026-05-10');

        const legacyClosedEdited = applyAutomaticSuicideClosedDate(
            { uid: '2025-099', registrationStatus: '종결' },
            { uid: '2025-099', registrationStatus: '종결', remarks: '비고 보완' },
            '2026-12-17',
        );
        assert.equal(Object.prototype.hasOwnProperty.call(legacyClosedEdited, 'closedDate'), false);

        const revertedToOpen = applyAutomaticSuicideClosedDate(
            editedWhileClosed,
            { ...editedWhileClosed, registrationStatus: '등록' },
            '2026-12-17',
        );
        assert.equal(revertedToOpen.closedDate, '');

        const legacyPrefill = buildReferralTransferPrefillFromSuicide(
            makeSa({ name: '최○○', suicideRiskLevel: undefined, suicideLinkagePath: undefined }),
            { today: '2026-12-17', authorName: '김○○' },
        );
        assert.equal(Object.prototype.hasOwnProperty.call(legacyPrefill, 'suicideRiskLevel'), false);
        assert.equal(Object.prototype.hasOwnProperty.call(legacyPrefill, 'suicideLinkagePath'), false);

        const enrichedPrefill = buildReferralTransferPrefillFromSuicide(
            makeSa({ name: '정○○', suicideRiskLevel: '고', suicideLinkagePath: '병원 퇴원' }),
            { today: '2026-12-17', authorName: '김○○' },
        );
        assert.equal(enrichedPrefill.suicideRiskLevel, '고');
        assert.equal(enrichedPrefill.suicideLinkagePath, '병원 퇴원');

        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'suicide-referral-api-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const adminPass = 'TestPass!2026';
        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify(
                [
                    {
                        id: 'admin_1',
                        username: 'admin_1',
                        name: '김○○',
                        password: hashPassword(adminPass),
                        role: 'admin',
                        status: 'active',
                        team: '자살예방센터',
                    },
                ],
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({ orgName: '가짜정신건강복지센터', setupCompleted: true }, null, 2),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify(
                [
                    {
                        referralId: 'legacy-ref-1',
                        refNo: 'JY-26-001',
                        clientId: 'C-legacy-1',
                        version: 1,
                        name: '박○○',
                        phone: '010-0000-0001',
                        gender: '남성',
                        age: 67,
                        requestDate: '2026-05-01',
                        referralPath: '의료기관',
                        requestAgency: '가짜병원',
                        diagnosisName: '우울증',
                        actionResult: '지속상담',
                        closureStatus: '미종결',
                        criLevel: 'b',
                        region: '창전',
                        assignee: '김○○',
                        team: '자살예방센터',
                        attachments: [],
                        notes: [],
                    },
                ],
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify(
                [
                    makeSa({
                        uid: '2025-001',
                        sn: '2025-001',
                        name: '구○○',
                        receiptDate: '2025-06-10',
                        registrationStatus: '종결',
                        assignee: '김○○',
                        version: 1,
                    }),
                ],
                null,
                2,
            ),
        );

        const port = await getFreePort();
        const child = spawn(process.execPath, ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                EXTERNAL_SCRAPER_ENABLED: 'false',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const baseUrl = `http://127.0.0.1:${port}`;
        try {
            await waitForServer(port);
            const expectedToday = todayKst();

            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'admin_1', password: adminPass }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

            const putRes = await fetch(`${baseUrl}/api/referrals/legacy-ref-1`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    referralId: 'legacy-ref-1',
                    refNo: 'JY-26-001',
                    version: 1,
                    suicideCategory: '시도자',
                    suicideRiskLevel: '고',
                    suicideLinkagePath: '병원 퇴원',
                    actionResult: '등록관리(기등록 포함)',
                }),
            });
            assert.equal(putRes.status, 200);
            const putJson = await putRes.json();
            assert.equal(putJson.data.suicideCategory, '시도자');
            assert.equal(putJson.data.suicideRiskLevel, '고');
            assert.equal(putJson.data.suicideLinkagePath, '병원 퇴원');

            const postOpenRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify(
                    makeSa({
                        uid: '2026-101',
                        sn: '2026-101',
                        name: '강○○',
                        assignee: '김○○',
                        registrationStatus: '등록',
                        closedDate: '2020-01-01',
                    }),
                ),
            });
            assert.equal(postOpenRes.status, 200);
            const postOpenJson = await postOpenRes.json();
            assert.equal(postOpenJson.record.closedDate, undefined);

            const postClosedRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify(
                    makeSa({
                        uid: '2026-102',
                        sn: '2026-102',
                        name: '노○○',
                        assignee: '김○○',
                        registrationStatus: '종결',
                    }),
                ),
            });
            assert.equal(postClosedRes.status, 200);
            const postClosedJson = await postClosedRes.json();
            assert.equal(postClosedJson.record.closedDate, expectedToday);

            const patchCloseRes = await fetch(`${baseUrl}/api/suicideattempters/2026-101`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    registrationStatus: '종결',
                    version: postOpenJson.record.version,
                }),
            });
            assert.equal(patchCloseRes.status, 200);
            const patchCloseJson = await patchCloseRes.json();
            assert.equal(patchCloseJson.record.registrationStatus, '종결');
            assert.equal(patchCloseJson.record.closedDate, expectedToday);

            const patchReopenRes = await fetch(`${baseUrl}/api/suicideattempters/2026-101`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    registrationStatus: '미등록',
                    version: patchCloseJson.record.version,
                }),
            });
            assert.equal(patchReopenRes.status, 200);
            const patchReopenJson = await patchReopenRes.json();
            assert.equal(patchReopenJson.record.registrationStatus, '미등록');
            assert.equal(patchReopenJson.record.closedDate, '');

            const putCloseModalRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    ...patchReopenJson.record,
                    registrationStatus: '종결',
                    version: patchReopenJson.record.version,
                }),
            });
            assert.equal(putCloseModalRes.status, 200);
            const putCloseModalJson = await putCloseModalRes.json();
            assert.equal(putCloseModalJson.record.closedDate, expectedToday);

            const putReopenModalRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    ...putCloseModalJson.record,
                    registrationStatus: '등록',
                    closedDate: expectedToday,
                    version: putCloseModalJson.record.version,
                }),
            });
            assert.equal(putReopenModalRes.status, 200);
            const putReopenModalJson = await putReopenModalRes.json();
            assert.equal(putReopenModalJson.record.registrationStatus, '등록');
            assert.equal(putReopenModalJson.record.closedDate, '');

            const patchLegacyClosedRes = await fetch(`${baseUrl}/api/suicideattempters/2025-001`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    remarks: '옛 종결 건 비고 보완',
                    version: 1,
                }),
            });
            assert.equal(patchLegacyClosedRes.status, 200);
            const patchLegacyClosedJson = await patchLegacyClosedRes.json();
            assert.equal(patchLegacyClosedJson.record.registrationStatus, '종결');
            assert.equal(patchLegacyClosedJson.record.closedDate, undefined);

            const shareEnableRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ enabled: true, password: 'SharePw!26' }),
            });
            assert.equal(shareEnableRes.status, 200);
            const { token: shareToken } = await shareEnableRes.json();

            const shareVerifyRes = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'SharePw!26' }),
            });
            assert.equal(shareVerifyRes.status, 200);
            const { shareSessionToken } = await shareVerifyRes.json();

            const shareCloseRes = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-101`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        registrationStatus: '종결',
                        version: putReopenModalJson.record.version,
                    }),
                },
            );
            assert.equal(shareCloseRes.status, 200);
            const shareCloseJson = await shareCloseRes.json();
            assert.equal(shareCloseJson.record.closedDate, expectedToday);

            const shareReopenRes = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-101`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        registrationStatus: '등록',
                        version: shareCloseJson.record.version,
                    }),
                },
            );
            assert.equal(shareReopenRes.status, 200);
            const shareReopenJson = await shareReopenRes.json();
            assert.equal(shareReopenJson.record.closedDate, '');

            const summarySaRes = await fetch(`${baseUrl}/api/suicideattempters?view=summary`, {
                headers: { Cookie: cookie },
            });
            assert.equal(summarySaRes.status, 200);
            const summarySaList = await summarySaRes.json();
            const closedInSummary = summarySaList.find((r) => r.uid === '2026-102');
            const reopenedInSummary = summarySaList.find((r) => r.uid === '2026-101');
            assert.equal(closedInSummary.closedDate, expectedToday);
            assert.equal(reopenedInSummary.closedDate, '');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('SuicideStatsView renders Stitch layout elements with real computed numbers, overload range summaries, sparklines, flat trend bars, and separate 65+ counts without exposing client names', async () => {
        const graph = transpileGraph(['components/reports/SuicideStatsView.tsx'], {}, 'suicide-stats-view-');
        try {
            const viewMod = await graph.importModule('components/reports/SuicideStatsView.mjs');
            const SuicideStatsView = viewMod.default;
            const { formatOverloadMonthsSummary } = viewMod;

            assert.equal(formatOverloadMonthsSummary([]), '0개월');
            assert.equal(formatOverloadMonthsSummary([5]), '1개월 (5월)');
            assert.equal(
                formatOverloadMonthsSummary([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
                '11개월 (2~12월)',
            );
            assert.equal(
                formatOverloadMonthsSummary([11, 2, 3, 7, 12, 3]),
                '5개월 (2~3, 7, 11~12월)',
            );

            const suicideAttempterReferrals = [
                makeSa({ name: '사○○', assignee: '김○○', receiptDate: '2025-11-10', registrationStatus: '등록', age: 40, birthDate: '1986-01-10' }),
                makeSa({ name: '아○○', assignee: '김○○', receiptDate: '2025-12-05', registrationStatus: '등록', age: 41, birthDate: '1985-01-10' }),
                makeSa({ name: '자○○', assignee: '김○○', receiptDate: '2026-01-12', registrationStatus: '등록', infoTarget: '자살시도자', age: 68, birthDate: '1957-03-10' }),
                makeSa({ name: '카○○', assignee: '김○○', receiptDate: '2026-02-14', registrationStatus: '기등록', infoTarget: '자살유족' }),
                makeSa({ name: '타○○', assignee: '김○○', receiptDate: '2026-02-20', registrationStatus: '등록', infoTarget: '자살시도자가족' }),
                makeSa({ name: '파○○', assignee: '김○○', receiptDate: '2026-04-08', registrationStatus: '등록', infoTarget: '자살시도자', age: 70, birthDate: '1955-08-01' }),
                makeSa({ name: '하○○', assignee: '김○○', receiptDate: '2026-06-05', registrationStatus: '등록', infoTarget: '자살유족' }),
                makeSa({ name: '거○○', assignee: '김○○', receiptDate: '2026-08-19', registrationStatus: '등록', infoTarget: '자살시도자', age: 66, birthDate: '1960-02-01' }),
                makeSa({ name: '너○○', assignee: '김○○', receiptDate: '2026-11-04', registrationStatus: '등록', infoTarget: '자살시도자' }),
                makeSa({ name: '더○○', assignee: '김○○', receiptDate: '2026-12-02', registrationStatus: '미등록', closedDate: undefined }),
                makeSa({ name: '러○○', assignee: '김○○', receiptDate: '2026-02-01', registrationStatus: '종결', closedDate: '2026-12-01', interventionStatus: '퇴록(등록)' }),
                makeSa({ name: '머○○', assignee: '박○○', receiptDate: '2025-12-01', registrationStatus: '기등록' }),
                makeSa({ name: '노○○', assignee: '박○○', receiptDate: '2025-12-10', registrationStatus: '기등록' }),
                makeSa({ name: '버○○', assignee: '박○○', receiptDate: '2026-01-15', registrationStatus: '기등록' }),
                makeSa({ name: '서○○', assignee: '박○○', receiptDate: '2026-03-09', registrationStatus: '등록' }),
                makeSa({ name: '어○○', assignee: '이○○', receiptDate: '2026-01-20', registrationStatus: '기등록' }),
                makeSa({ name: '저○○', assignee: '이○○', receiptDate: '2026-05-11', registrationStatus: '등록' }),
                makeSa({ name: '처○○', assignee: '최○○', receiptDate: '2026-01-22', registrationStatus: '기등록' }),
                makeSa({ name: '커○○', assignee: '', receiptDate: '2026-02-18', registrationStatus: '미등록', closedDate: '2026-03-05' }),
            ];

            const referrals = [
                makeReferral({
                    name: '터○○',
                    requestDate: '2026-02-10',
                    suicideCategory: '시도자',
                    suicideRiskLevel: '고',
                    suicideLinkagePath: '병원 퇴원',
                    actionResult: '등록관리(기등록 포함)',
                    age: 67,
                    birthDate: '1958-10-10',
                }),
                makeReferral({
                    name: '퍼○○',
                    requestDate: '2026-05-19',
                    suicideCategory: '고위험군',
                    suicideRiskLevel: '고',
                    suicideLinkagePath: '병원 퇴원',
                    actionResult: '지속상담',
                    registrationStatus: '미등록',
                    age: 45,
                    birthDate: '1981-02-02',
                }),
            ];

            const html = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals,
                    referenceDate: '2026-12-18',
                }),
            );

            assert.equal(html.includes('data-testid="suicide-stats-view"'), true);
            assert.equal(html.includes('data-testid="metric-card-1-overload-badge"'), true);
            assert.equal(html.includes('과중 11건'), true);
            assert.equal(html.includes('11개월 (2~12월)'), true);
            assert.equal(html.includes('0개월'), true);
            assert.equal(html.includes('9/1'), true);
            assert.equal(html.includes('data-overloaded="true"'), true);
            assert.equal(html.includes('data-testid="workload-row-sparkline"'), true);
            assert.equal(html.includes('bg-[#B91C1C]'), true);
            assert.equal(html.includes('data-testid="suicide-monthly-trends-chart"'), true);
            assert.equal(html.includes('bg-[#B45309]'), true);
            assert.equal(html.includes('bg-gradient'), false);
            assert.match(html, /data-testid="metric-card-6-ledger-count"[^>]*>3<\/span>/);
            assert.match(html, /data-testid="metric-card-6-referral-count"[^>]*>1<\/span>/);
            assert.equal(html.includes('사○○'), false);
            assert.equal(html.includes('터○○'), false);
            assert.equal(html.includes('data-testid="suicide-workload-users-fallback-notice"'), true);
        } finally {
            graph.cleanup();
        }
    });

    it('filters caseload workload table, manager count, averages, and overload strictly to active suicide-team or suicide-business-checked staff, excludes non-suicide admins/managers/other-team staff with numeric-only notice, preserves unassigned & metrics 2~6, normalizes whitespace, avoids merging homonyms, and falls back when users is empty', async () => {
        assert.equal(
            isSuicideStatsTeamMember({ id: 'u1', name: '김○○', team: '자살예방센터', role: 'user', status: 'active' }),
            true,
        );
        assert.equal(
            isSuicideStatsTeamMember({ id: 'u2', name: '박○○', team: '자살예방팀', role: 'manager', status: 'active' }),
            true,
        );
        assert.equal(
            isSuicideStatsTeamMember({
                id: 'u3',
                name: '이○○',
                team: '회복팀',
                role: 'user',
                status: 'active',
                assignedBusinesses: ['자살예방센터'],
            }),
            true,
        );
        assert.equal(
            isSuicideStatsTeamMember({ id: 'u4', name: '최○○', team: '회복팀', role: 'user', status: 'active' }),
            false,
        );
        assert.equal(
            isSuicideStatsTeamMember({ id: 'u5', name: '정○○', team: '증진팀', role: 'admin', status: 'active' }),
            false,
        );
        assert.equal(
            isSuicideStatsTeamMember({
                id: 'u6',
                name: '한○○',
                team: '아동청소년',
                role: 'manager',
                status: 'active',
                assignedBusinesses: ['회복팀'],
            }),
            false,
        );
        assert.equal(
            isSuicideStatsTeamMember({
                id: 'u7',
                name: '오○○',
                team: '자살예방센터',
                role: 'user',
                status: 'suspended',
            }),
            false,
        );
        assert.equal(hasSuicidePreventionBusinessAssignment(['회복팀', '자살예방사업팀']), true);
        assert.equal(hasSuicidePreventionBusinessAssignment(['회복팀', '아동청소년']), false);
        assert.equal(normalizeSuicideAssigneeName('  김 ○○ \u200B '), '김○○');

        const users = [
            { id: 'u-suicide-1', name: '김○○', team: '자살예방센터', role: 'user', status: 'active' },
            {
                id: 'u-biz-checked',
                name: '박○○',
                team: '회복팀',
                role: 'user',
                status: 'active',
                assignedBusinesses: ['자살예방센터'],
            },
            { id: 'u-suicide-mgr', name: '유○○', team: '자살예방팀', role: 'manager', status: 'active' },
            { id: 'u-other-staff', name: '최○○', team: '회복팀', role: 'user', status: 'active' },
            { id: 'u-other-admin', name: '정○○', team: '증진팀', role: 'admin', status: 'active' },
            { id: 'u-other-mgr', name: '한○○', team: '아동청소년', role: 'manager', status: 'active' },
            { id: 'u-suspended', name: '오○○', team: '자살예방센터', role: 'user', status: 'suspended' },
        ];

        const suicideAttempters = [
            makeSa({ name: '가○○', assignee: '김○○', receiptDate: '2026-01-05', registrationStatus: '등록', age: 68, birthDate: '1957-05-01' }),
            makeSa({ name: '나○○', assignee: '  김○○  ', receiptDate: '2026-01-10', registrationStatus: '등록' }),
            makeSa({ name: '다○○', assignee: '김 ○○', receiptDate: '2026-01-12', registrationStatus: '미등록' }),
            makeSa({ name: '라○○', assignee: '김○○', receiptDate: '2026-01-15', registrationStatus: '등록' }),
            makeSa({ name: '마○○', assignee: '박○○', receiptDate: '2026-01-08', registrationStatus: '등록' }),
            makeSa({ name: '바○○', assignee: '유○○', receiptDate: '2026-01-20', registrationStatus: '기등록' }),
            makeSa({ name: '사○○', assignee: '최○○', receiptDate: '2026-01-07', registrationStatus: '등록', infoTarget: '자살시도자', age: 70, birthDate: '1955-03-01' }),
            makeSa({ name: '아○○', assignee: '최 ○○', receiptDate: '2026-02-03', registrationStatus: '미등록' }),
            makeSa({ name: '자○○', assignee: '정○○', receiptDate: '2026-01-18', registrationStatus: '등록' }),
            makeSa({ name: '차○○', assignee: '한○○', receiptDate: '2026-02-11', registrationStatus: '등록' }),
            makeSa({ name: '카○○', assignee: '오○○', receiptDate: '2026-01-25', registrationStatus: '등록' }),
            makeSa({ name: '타○○', assignee: '김○○외1', receiptDate: '2026-01-28', registrationStatus: '미등록' }),
            makeSa({ name: '파○○', assignee: '', receiptDate: '2026-01-22', registrationStatus: '미등록' }),
            makeSa({ name: '하○○', assignee: ' 미배정 ', receiptDate: '2026-02-14', registrationStatus: '확인중' }),
        ];

        const referrals = [
            makeReferral({
                requestDate: '2026-02-10',
                suicideCategory: '시도자',
                suicideRiskLevel: '고',
                suicideLinkagePath: '병원 퇴원',
                actionResult: '등록관리(기등록 포함)',
                age: 67,
                birthDate: '1958-04-01',
            }),
        ];

        const filteredStats = computeSuicideDashboardStats({
            suicideAttempters,
            referrals,
            users,
            year: '2026',
            referenceDate: '2026-08-01',
            overloadMultiplier: 1.5,
        });

        assert.equal(filteredStats.workload.teamFilterApplied, true);
        assert.equal(filteredStats.workload.managerCount, 3);
        assert.deepEqual(
            filteredStats.workload.rows.map((r) => r.assignee),
            ['김○○', '박○○', '유○○', '미배정'],
        );

        const kimRow = filteredStats.workload.rows.find((r) => r.assignee === '김○○');
        const parkRow = filteredStats.workload.rows.find((r) => r.assignee === '박○○');
        const yooRow = filteredStats.workload.rows.find((r) => r.assignee === '유○○');
        const unassignedRow = filteredStats.workload.rows.find((r) => r.isUnassigned);
        assert.ok(kimRow && parkRow && yooRow && unassignedRow);

        assert.equal(kimRow.months[0].total, 4);
        assert.equal(kimRow.months[0].registered, 3);
        assert.equal(kimRow.months[0].unregistered, 1);
        assert.equal(parkRow.months[0].total, 1);
        assert.equal(yooRow.months[0].total, 1);
        assert.equal(filteredStats.workload.monthlySummaries[0].assignedTotal, 6);
        assert.equal(filteredStats.workload.monthlySummaries[0].averagePerManager, 2);
        assert.equal(filteredStats.workload.monthlySummaries[0].overloadThreshold, 3);
        assert.equal(kimRow.months[0].isOverloaded, true);
        assert.deepEqual(filteredStats.workload.overloadedManagers, ['김○○']);

        assert.equal(unassignedRow.months[0].total, 1);
        assert.equal(unassignedRow.months[1].total, 2);
        assert.equal(filteredStats.workload.excludedNonTeamAssigneeCount, 5);
        assert.equal(filteredStats.workload.excludedNonTeamCaseCount, 6);
        assert.equal(filteredStats.workload.ambiguousHomonymAssigneeCount, 0);
        assert.equal(filteredStats.workload.ambiguousHomonymCaseCount, 0);

        const fallbackEmptyUsersStats = computeSuicideDashboardStats({
            suicideAttempters,
            referrals,
            users: [],
            year: '2026',
            referenceDate: '2026-08-01',
            overloadMultiplier: 1.5,
        });

        assert.equal(fallbackEmptyUsersStats.workload.teamFilterApplied, false);
        assert.equal(fallbackEmptyUsersStats.workload.excludedNonTeamAssigneeCount, 0);
        assert.equal(fallbackEmptyUsersStats.workload.excludedNonTeamCaseCount, 0);
        assert.equal(
            fallbackEmptyUsersStats.workload.rows.some((r) => r.assignee === '최○○'),
            true,
        );
        assert.equal(
            fallbackEmptyUsersStats.workload.rows.some((r) => r.assignee === '정○○'),
            true,
        );

        assert.deepEqual(filteredStats.sixMonthRetention, fallbackEmptyUsersStats.sixMonthRetention);
        assert.deepEqual(filteredStats.newRegistrations, fallbackEmptyUsersStats.newRegistrations);
        assert.deepEqual(filteredStats.dischargedLinkages, fallbackEmptyUsersStats.dischargedLinkages);
        assert.deepEqual(filteredStats.highRiskRegistration, fallbackEmptyUsersStats.highRiskRegistration);
        assert.deepEqual(filteredStats.elderlyReferrals, fallbackEmptyUsersStats.elderlyReferrals);

        const homonymUsers = [
            ...users,
            { id: 'u-homonym-a', name: '강○○', team: '자살예방센터', role: 'user', status: 'active' },
            { id: 'u-homonym-b', name: '강○○', team: '회복팀', role: 'user', status: 'active' },
            { id: 'u-inactive-same', name: '김○○', team: '회복팀', role: 'user', status: 'suspended' },
        ];
        const homonymStats = computeSuicideDashboardStats({
            suicideAttempters: [
                ...suicideAttempters,
                makeSa({ name: '거○○', assignee: '강○○', receiptDate: '2026-01-19', registrationStatus: '등록' }),
            ],
            referrals,
            users: homonymUsers,
            year: '2026',
            referenceDate: '2026-08-01',
        });
        assert.equal(
            homonymStats.workload.rows.some((r) => r.assignee === '강○○'),
            false,
        );
        assert.equal(
            homonymStats.workload.rows.some((r) => r.assignee === '김○○'),
            true,
        );
        assert.equal(homonymStats.workload.ambiguousHomonymAssigneeCount, 1);
        assert.equal(homonymStats.workload.ambiguousHomonymCaseCount, 1);

        const graph = transpileGraph(['components/reports/SuicideStatsView.tsx'], {}, 'suicide-stats-team-ui-');
        try {
            const viewMod = await graph.importModule('components/reports/SuicideStatsView.mjs');
            const SuicideStatsView = viewMod.default;

            const filteredHtml = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals: suicideAttempters,
                    users,
                    referenceDate: '2026-08-01',
                }),
            );

            assert.equal(filteredHtml.includes('김○○'), true);
            assert.equal(filteredHtml.includes('박○○'), true);
            assert.equal(filteredHtml.includes('유○○'), true);
            assert.equal(filteredHtml.includes('미배정'), true);
            assert.equal(filteredHtml.includes('최○○'), false);
            assert.equal(filteredHtml.includes('최 ○○'), false);
            assert.equal(filteredHtml.includes('정○○'), false);
            assert.equal(filteredHtml.includes('한○○'), false);
            assert.equal(filteredHtml.includes('오○○'), false);
            assert.equal(filteredHtml.includes('김○○외1'), false);
            assert.equal(filteredHtml.includes('data-testid="suicide-workload-excluded-notice"'), true);
            assert.equal(
                (filteredHtml.match(/data-testid="suicide-workload-excluded-notice"/g) || []).length,
                1,
            );
            assert.equal(filteredHtml.includes('직원 5명의 관리 사례 6건'), true);
            assert.equal(filteredHtml.includes('data-testid="suicide-workload-users-fallback-notice"'), false);

            const fallbackHtml = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals: suicideAttempters,
                    users: [],
                    referenceDate: '2026-08-01',
                }),
            );
            assert.equal(fallbackHtml.includes('data-testid="suicide-workload-users-fallback-notice"'), true);
            assert.equal(
                (fallbackHtml.match(/data-testid="suicide-workload-users-fallback-notice"/g) || []).length,
                1,
            );
            assert.equal(fallbackHtml.includes('최○○'), true);
            assert.equal(fallbackHtml.includes('정○○'), true);

            const homonymHtml = renderToStaticMarkup(
                React.createElement(SuicideStatsView, {
                    referrals,
                    suicideAttempterReferrals: [
                        ...suicideAttempters,
                        makeSa({ name: '거○○', assignee: '강○○', receiptDate: '2026-01-19', registrationStatus: '등록' }),
                    ],
                    users: homonymUsers,
                    referenceDate: '2026-08-01',
                }),
            );
            assert.equal(
                (homonymHtml.match(/data-testid="suicide-workload-homonym-notice"/g) || []).length,
                1,
            );
            assert.equal(homonymHtml.includes('강○○'), false);
        } finally {
            graph.cleanup();
        }
    });
});
