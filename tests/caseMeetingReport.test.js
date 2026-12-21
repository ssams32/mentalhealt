import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transpileGraph, CASE_MEETING_DOCUMENT_FILES } from './caseMeetingTranspile.js';

const graph = transpileGraph(CASE_MEETING_DOCUMENT_FILES, { 'types.mjs': 'export {};' });
const {
    programOf, maskName, buildCaseMeetingReport, caseManagementTotals, parseRegistrationSheet,
    caseGroupOf, parseMemberSheet, addContact, addAssigneeContact, buildCaseManagementAuto,
    UNASSIGNED_TEAM, resolveTeamForAssignee, registrantProgramForTeam, resolveRegistrantProgram,
    buildTeamCaseManagementSummary, TREATMENT_SUPPORT_FIELDS, emptyTreatmentSupport, resolveTreatmentSupport,
    emptyCaseManagementNumbers, emergencyCandidatesOf, selectedEmergencyKeys,
} = await graph.importModule('utils/caseMeetingReport.mjs');
const { default: CaseMeetingDocument } = await graph.importModule('components/reports/CaseMeetingDocument.mjs');
graph.cleanup();
const ICHEON = {
    teams: [
        { name: '증진팀', report: '나이' },
        { name: '회복팀', report: '회복' },
        { name: '자살예방센터', report: '자살' },
        { name: '아동청소년', report: '' },
        { name: '남부분소', report: '' },
    ],
    subTeamParent: '남부분소',
    subTeamReports: { 회복: '회복', 아청: '아동/청소년', 자살: '자살', 청년: '청년' },
};

let seq = 0;
const referral = (fields) => {
    seq += 1;
    return { refNo: `R-${seq}`, name: '홍길동', gender: '남성', age: 30, team: '회복팀', assignee: '김담당', requestDate: '2026-09-10', diagnosisName: '우울증', ...fields };
};

describe('programOf', () => {
    it('counts a team under the report group chosen for it', () => {
        assert.equal(programOf({ team: '회복팀', age: 40 }, ICHEON), '회복');
        assert.equal(programOf({ team: '자살예방센터', age: 40 }, ICHEON), '자살');
    });

    it('splits a team grouped by age: 18 and under is child/adolescent, otherwise youth', () => {
        assert.equal(programOf({ team: '증진팀', age: 12 }, ICHEON), '아동/청소년');
        assert.equal(programOf({ team: '증진팀', age: 18 }, ICHEON), '아동/청소년');
        assert.equal(programOf({ team: '증진팀', age: 19 }, ICHEON), '청년');
        assert.equal(programOf({ team: '증진팀', age: 33 }, ICHEON), '청년');
        assert.equal(programOf({ team: '증진팀', age: 0 }, ICHEON), '청년');
    });

    it('counts the team with sub-teams by the report group chosen for each sub-team', () => {
        assert.equal(programOf({ team: '남부분소', subTeam: '회복' }, ICHEON), '회복');
        assert.equal(programOf({ team: '남부분소', subTeam: '청년' }, ICHEON), '청년');
        assert.equal(programOf({ team: '남부분소', subTeam: '아청' }, ICHEON), '아동/청소년');
        assert.equal(programOf({ team: '남부분소', subTeam: '자살' }, ICHEON), '자살');
    });

    it('follows whatever another centre named its teams and sub-teams', () => {
        const other = {
            teams: [{ name: '성인팀', report: '회복' }, { name: '생명존중팀', report: '자살' }, { name: '북부분소', report: '' }],
            subTeamParent: '북부분소',
            subTeamReports: { 청소년: '아동/청소년', 성인: '나이' },
        };
        assert.equal(programOf({ team: '성인팀', age: 40 }, other), '회복');
        assert.equal(programOf({ team: '생명존중팀', age: 40 }, other), '자살');
        assert.equal(programOf({ team: '북부분소', subTeam: '청소년' }, other), '아동/청소년');
        assert.equal(programOf({ team: '북부분소', subTeam: '성인', age: 25 }, other), '청년');
        assert.equal(programOf({ team: '회복팀', age: 40 }, other), null);
    });

    it('leaves teams and sub-teams without a report group unclassified', () => {
        assert.equal(programOf({ team: '아동청소년', age: 10 }, ICHEON), null);
        assert.equal(programOf({ team: '남부분소', subTeam: '' }, ICHEON), null);
        assert.equal(programOf({ team: '없는팀' }, ICHEON), null);
        assert.equal(programOf({ team: '남부분소', subTeam: '청년' }, { ...ICHEON, subTeamParent: '' }), null);
    });
});

describe('maskName', () => {
    it('hides the second character the way the centre form does', () => {
        assert.equal(maskName('홍길동'), '홍0동');
        assert.equal(maskName('김테스트'), '김0스트');
        assert.equal(maskName('김철'), '김0');
        assert.equal(maskName('김'), '김');
        assert.equal(maskName(''), '');
    });
});

describe('parseRegistrationSheet', () => {
    const header = ['No', '기관명', '등록처리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별', '1순위 진단코드', '1순위 진단명', '연락처(HP)', '등록일'];

    it('reads the 등록_리스트 sheet by its column titles and masks member names', () => {
        const rows = [
            ['등록 리스트'],
            header,
            [1, '00시정신건강복지센터', '김담당', '2026-0001', '자살예방', '홍길동', '19900101', '남성', 'F00.0', '예시진단A', '010-0000-0000', '20260901'],
            [2, '00시정신건강복지센터', '이담당', '2026-0002', '청년', '박예시', new Date(Date.UTC(1995, 0, 1, 15)), '여성', 'F00.1', '예시진단B', '', new Date(Date.UTC(2026, 8, 0, 15))],
            ['', '', '', '', '', '', '', '', '', '', '', ''],
        ];
        assert.deepEqual(parseRegistrationSheet(rows), [
            { assignee: '김담당', name: '홍0동', gender: '남성', program: '자살예방', birthDate: '1990-01-01', registeredDate: '2026-09-01', diagnosis: '예시진단A' },
            { assignee: '이담당', name: '박0시', gender: '여성', program: '청년', birthDate: '1995-01-02', registeredDate: '2026-09-01', diagnosis: '예시진단B' },
        ]);
    });

    it('finds columns wherever they are and tolerates other title wording', () => {
        const rows = [['등록일자', '회원명', '담당자', '사업구분', '성별', '진단명', '생년월일'], ['2026.9.3', '최가상', '박담당', '자살예방', '여성', '예시진단C', '1950-01-01']];
        assert.deepEqual(parseRegistrationSheet(rows), [
            { assignee: '박담당', name: '최0상', gender: '여성', program: '자살예방', birthDate: '1950-01-01', registeredDate: '2026-09-03', diagnosis: '예시진단C' },
        ]);
    });

    it('returns nothing when the sheet has no member name and registration date columns', () => {
        assert.deepEqual(parseRegistrationSheet([['No', '기관명', '회원등록번호', '회원명'], [1, 'x', '1', '홍길동']]), []);
        assert.deepEqual(parseRegistrationSheet([]), []);
    });
});

describe('buildCaseMeetingReport', () => {
    const referrals = [
        referral({ name: '홍길동', team: '자살예방센터', age: 28 }),
        referral({ name: '박예시', team: '증진팀', age: 12, requestDate: '2026-08-30' }),
        referral({ name: '등록전', team: '회복팀' }),
        referral({ name: '지난달', team: '회복팀', requestDate: '2026-08-15' }),
        referral({ name: '이합성', team: '자살예방센터', age: 16, requestDate: '2026-09-04', requestAgency: 'OO지구대', interventionContent: '응급출동', actionResult: '서비스연계', policeIntervention: true, assignee: '이담당' }),
        referral({ name: '최테스트', team: '회복팀', requestDate: '2026-09-28', referralPath: '본인', requestAgency: '', interventionContent: '', actionResult: '치료연계' }),
        referral({ name: '시월', team: '회복팀', requestDate: '2026-10-02' }),
        referral({ name: '남부', team: '남부분소', subTeam: '청년', requestDate: '2026-01-05' }),
        referral({ name: '미분류', team: '남부분소', subTeam: '', requestDate: '2026-09-05' }),
        referral({ name: '작년', team: '회복팀', requestDate: '2025-09-05' }),
    ];
    const suicideAttempters = [
        { uid: 'S-1', receiptDate: '2026-09-02', processingStatus: '서비스동의' },
        { uid: 'S-2', receiptDate: '2026-09-12', processingStatus: '거부' },
        { uid: 'S-3', receiptDate: '2026-09-20', processingStatus: '처리중' },
        { uid: 'S-4', receiptDate: '2026-01-20', processingStatus: '서비스동의' },
        { uid: 'S-5', receiptDate: '2025-09-20', processingStatus: '서비스동의' },
    ];
    const registrations = [
        { assignee: '박담당', name: '박0시', gender: '여성', program: '아동·청소년', birthDate: '2014-03-01', registeredDate: '2026-09-22', diagnosis: '예시진단B' },
        { assignee: '김담당', name: '홍0동', gender: '남성', program: '자살예방', birthDate: '1998-09-02', registeredDate: '2026-09-01', diagnosis: '예시진단A' },
        { assignee: '김담당', name: '팔0월', gender: '남성', program: '자살예방', birthDate: '1990-01-01', registeredDate: '2026-08-31', diagnosis: '' },
        { assignee: '김담당', name: '생0없', gender: '남성', program: '청년', birthDate: '', registeredDate: '2026-09-30', diagnosis: '' },
    ];
    const report = buildCaseMeetingReport({ referrals, suicideAttempters, registrations, excelEmergencies: [], month: '2026-09', grouping: ICHEON });

    it('lists the month\'s registrations from the ledger in date order, with age on the registration date', () => {
        assert.deepEqual(report.registrants, [
            { assignee: '김담당', name: '홍0동', gender: '남성', program: '자살예방', age: 27, registeredDate: '2026-09-01', diagnosis: '예시진단A' },
            { assignee: '박담당', name: '박0시', gender: '여성', program: '아동·청소년', age: 12, registeredDate: '2026-09-22', diagnosis: '예시진단B' },
            { assignee: '김담당', name: '생0없', gender: '남성', program: '청년', age: null, registeredDate: '2026-09-30', diagnosis: '' },
        ]);
    });

    it('counts referrals of the year by programme and month, up to the report month', () => {
        const row = (label) => report.monthlyReferrals.find(r => r.label === label).counts;
        assert.deepEqual(report.monthlyReferrals.map(r => r.label), ['회복', '청년', '아동/청소년', '자살', '총']);
        assert.deepEqual(row('회복'), [0, 0, 0, 0, 0, 0, 0, 1, 2, null, null, null]);
        assert.deepEqual(row('청년'), [1, 0, 0, 0, 0, 0, 0, 0, 0, null, null, null]);
        assert.deepEqual(row('아동/청소년'), [0, 0, 0, 0, 0, 0, 0, 1, 0, null, null, null]);
        assert.deepEqual(row('자살'), [0, 0, 0, 0, 0, 0, 0, 0, 2, null, null, null]);
        assert.deepEqual(row('총'), [1, 0, 0, 0, 0, 0, 0, 2, 4, null, null, null]);
        assert.equal(report.unclassifiedReferrals, 1);
    });

    it('counts suicide attempter referrals, consents and the consent rate by month', () => {
        const row = (label) => report.attempterConsent.find(r => r.label === label).counts;
        assert.deepEqual(row('의뢰자'), [1, 0, 0, 0, 0, 0, 0, 0, 3, null, null, null]);
        assert.deepEqual(row('동의자'), [1, 0, 0, 0, 0, 0, 0, 0, 1, null, null, null]);
        assert.deepEqual(row('동의율'), ['100%', '-', '-', '-', '-', '-', '-', '-', '33%', null, null, null]);
    });

    it('offers every referral of the month as an emergency-intervention candidate, in date order', () => {
        assert.deepEqual(report.emergencyCandidates.map(c => c.name), ['이0성', '미0류', '홍0동', '등0전', '최0스트']);
        assert.deepEqual(report.emergencyCandidates[0], { key: referrals[4].refNo, origin: '의뢰대장', suggested: false, date: '2026-09-04', name: '이0성', agency: 'OO지구대', intervention: '응급출동', police: true, action: '서비스연계', assignee: '이담당' });
        assert.deepEqual(report.emergencyCandidates[4], { key: referrals[5].refNo, origin: '의뢰대장', suggested: false, date: '2026-09-28', name: '최0스트', agency: '본인', intervention: '', police: false, action: '치료연계', assignee: '김담당' });
    });
});

describe('caseManagementTotals', () => {
    it('adds up head counts by age and contacts by method, leaving treatment support out of the subtotal', () => {
        const totals = caseManagementTotals({ ages: [0, 62, 65, 67, 128, 62], registered: 89, discharged: 61, male: 174, female: 210, phone: 2794, online: 56, visit: 1662, walkIn: 791, treatmentSupport: 193 });
        assert.deepEqual(totals, { headCount: 384, contacts: 5303 });
    });

    it('treats blanks as zero', () => {
        assert.deepEqual(caseManagementTotals({ ages: [null, 5, null, null, null, null], phone: null, online: 3, visit: null, walkIn: null }), { headCount: 5, contacts: 3 });
    });
});

describe('caseGroupOf', () => {
    it('puts suicide-prevention work in the suicide table, whoever the member is', () => {
        assert.equal(caseGroupOf({ department: '자살예방센터', division: '성인' }), 'suicide');
        assert.equal(caseGroupOf({ department: '자살팀', division: '아동청소년' }), 'suicide');
        assert.equal(caseGroupOf({ program: '자살예방' }), 'suicide');
    });

    it('puts child and adolescent work in the youth table', () => {
        assert.equal(caseGroupOf({ department: '증진팀', division: '아동청소년' }), 'youth');
        assert.equal(caseGroupOf({ department: '아청팀', division: '' }), 'youth');
        assert.equal(caseGroupOf({ program: '아동·청소년' }), 'youth');
    });

    it('counts everything else as adult', () => {
        assert.equal(caseGroupOf({ department: '회복팀', division: '성인' }), 'adult');
        assert.equal(caseGroupOf({ program: '청년' }), 'adult');
        assert.equal(caseGroupOf({}), 'adult');
    });
});

describe('parseMemberSheet', () => {
    it('reads a discharge list with its date column', () => {
        const rows = [
            ['No', '기관명', '퇴록처리자', '회원등록번호', '신규사업구분', '회원명', '생년월일', '성별', '1순위 진단코드', '1순위 진단명', '연락처(자택)', '연락처(HP)', '퇴록일', '퇴록형태'],
            [1, 'x', '김담당', '1', '자살예방', '김예시', '19900101', '여성', 'F00.2', '예시진단D', '', '', '20260901', '서비스종결'],
        ];
        assert.deepEqual(parseMemberSheet(rows, '퇴록일'), [
            { assignee: '김담당', name: '김0시', gender: '여성', program: '자살예방', birthDate: '1990-01-01', date: '2026-09-01', diagnosis: '예시진단D' },
        ]);
    });

    it('reads a member roster that has no date column', () => {
        const rows = [['No', '기관명', '회원등록번호', '회원명', '생년월일', '성별', '신규사업구분'], [1, 'x', '1', '홍길동', '1960-05-05', '남성', '중증정신질환'], [2, 'x', '2', '', '', '', '']];
        assert.deepEqual(parseMemberSheet(rows, null), [
            { assignee: '', name: '홍0동', gender: '남성', program: '중증정신질환', birthDate: '1960-05-05', date: '', diagnosis: '' },
        ]);
    });
});

describe('buildCaseManagementAuto', () => {
    const contacts = {};
    const add = (date, group, method, times = 1) => { for (let i = 0; i < times; i += 1) addContact(contacts, { date, group, method }); };
    add('2026-06-30', 'adult', 'phone', 9);
    add('2026-07-01', 'adult', 'phone', 3);
    add('2026-09-30', 'adult', 'visit', 2);
    add('2026-09-15', 'adult', 'walkIn', 1);
    add('2026-08-15', 'adult', 'online', 4);
    add('2026-10-01', 'adult', 'phone', 7);
    add('2026-09-10', 'suicide', 'phone', 5);
    const member = (program, birthDate, gender) => ({ assignee: '', name: '', gender, program, birthDate, date: '', diagnosis: '' });
    const source = {
        contacts,
        roster: [
            member('중증정신질환', '2008-01-01', '남성'), member('청년', '1998-10-01', '여성'), member('청년', '1996-10-01', '남성'),
            member('중증정신질환', '1980-01-01', '여성'), member('중증정신질환', '1961-10-01', '남'), member('중증정신질환', '1961-09-30', '여'),
            member('아동·청소년', '2015-01-01', '남성'), member('자살예방', '', '여성'),
        ],
        discharges: [
            { ...member('중증정신질환', '', ''), date: '2026-08-01' }, { ...member('중증정신질환', '', ''), date: '2026-06-30' }, { ...member('자살예방', '', ''), date: '2026-09-30' },
        ],
        emergencies: [],
    };
    const registrations = [
        { program: '청년', registeredDate: '2026-07-01' }, { program: '청년', registeredDate: '2026-09-30' }, { program: '청년', registeredDate: '2026-10-01' },
        { program: '아동·청소년', registeredDate: '2026-09-22' },
    ];
    const auto = buildCaseManagementAuto({ source, registrations, month: '2026-09' });

    it('covers exactly the report month', () => {
        assert.deepEqual(auto.period, { from: '2026-09-01', to: '2026-09-30' });
        assert.deepEqual(buildCaseManagementAuto({ source, registrations, month: '2026-03' }).period, { from: '2026-03-01', to: '2026-03-31' });
        assert.deepEqual(buildCaseManagementAuto({ source, registrations, month: '2028-02' }).period, { from: '2028-02-01', to: '2028-02-29' });
    });

    it('adds up only the contacts of the report month, by method', () => {
        const { phone, online, visit, walkIn } = auto.numbers.adult;
        assert.deepEqual({ phone, online, visit, walkIn }, { phone: 0, online: 0, visit: 2, walkIn: 1 });
        assert.equal(auto.numbers.suicide.phone, 5);
        assert.equal(auto.numbers.youth.phone, 0);
    });

    it('bands the roster by age at the end of the month, and counts men and women', () => {
        assert.deepEqual(auto.numbers.adult.ages, [1, 2, 0, 1, 1, 1]);
        assert.deepEqual([auto.numbers.adult.male, auto.numbers.adult.female], [3, 3]);
        assert.deepEqual(auto.numbers.youth.ages, [1, 0, 0, 0, 0, 0]);
    });

    it('leaves age bands blank when the roster has no birth dates for the group', () => {
        assert.deepEqual(auto.numbers.suicide.ages, [null, null, null, null, null, null]);
        assert.equal(auto.numbers.suicide.female, 1);
    });

    it('counts only the registrations and discharges of the report month', () => {
        assert.deepEqual([auto.numbers.adult.registered, auto.numbers.adult.discharged], [1, 0]);
        assert.deepEqual([auto.numbers.youth.registered, auto.numbers.youth.discharged], [1, 0]);
        assert.deepEqual([auto.numbers.suicide.registered, auto.numbers.suicide.discharged], [0, 1]);
    });

    it('never guesses treatment support, and returns nothing without source data', () => {
        assert.equal(auto.numbers.adult.treatmentSupport, null);
        assert.equal(buildCaseManagementAuto({ source: null, registrations: [], month: '2026-09' }), null);
    });
});

describe('emergency candidates', () => {
    const referrals = [
        { refNo: 'R-1', name: '김의뢰', requestDate: '2026-09-04', requestAgency: 'OO지구대', interventionContent: '', actionResult: '서비스연계', policeIntervention: true, assignee: '이담당' },
        { refNo: 'R-2', name: '박시월', requestDate: '2026-10-04' },
    ];
    const excel = [
        { source: '접수상담', date: '2026-09-11', name: '김0시', agency: '행정복지센터', intervention: '응급출동', action: '지속상담', assignee: '박담당' },
        { source: '개별상담', date: '2026-09-28', name: '최0스트', agency: '', intervention: '내소상담', action: '', assignee: '정담당' },
        { source: '개별상담', date: '2026-09-28', name: '최0스트', agency: '', intervention: '내소상담', action: '', assignee: '정담당' },
        { source: '접수상담', date: '2026-08-30', name: '팔0월', agency: '', intervention: '', action: '', assignee: '' },
    ];
    const candidates = emergencyCandidatesOf({ referrals, excelEmergencies: excel, month: '2026-09' });

    it('lists the month\'s Excel emergencies and referrals in date order, each with its own key', () => {
        assert.deepEqual(candidates.map(c => [c.date, c.name, c.origin, c.suggested]), [
            ['2026-09-04', '김0뢰', '의뢰대장', false],
            ['2026-09-11', '김0시', '접수상담', true],
            ['2026-09-28', '최0스트', '개별상담', true],
            ['2026-09-28', '최0스트', '개별상담', true],
        ]);
        assert.equal(new Set(candidates.map(c => c.key)).size, 4);
        assert.equal(candidates[0].key, 'R-1');
        assert.equal(candidates[0].police, true);
        assert.equal(candidates[1].police, false);
    });

    it('includes Excel emergencies unless excluded, and referrals only when picked', () => {
        const keys = candidates.map(c => c.key);
        assert.deepEqual(selectedEmergencyKeys(candidates, { emergencyRefNos: [], emergencyExcluded: [] }), keys.slice(1));
        assert.deepEqual(selectedEmergencyKeys(candidates, { emergencyRefNos: ['R-1'], emergencyExcluded: [keys[2]] }), [keys[0], keys[1], keys[3]]);
    });
});

describe('buildTeamCaseManagementSummary', () => {
    const defaultTeams = ['증진팀', '회복팀', '자살예방센터', '아동청소년'];
    const users = [
        { name: '김증진', team: '증진팀', status: 'active' },
        { name: '이회복', team: '회복팀', status: 'suspended' },
        { name: '이회복', team: '증진팀', status: 'active' },
        { name: '박회복', team: '회복팀', status: 'active' },
        { name: '최자살', team: '자살예방센터', status: 'active' },
        { name: '정아청', team: '아동청소년', status: 'active' },
        { name: '한옛팀', team: '폐지된팀', status: 'active' },
    ];
    const extraStaff = [
        { name: '강파견', team: '회복팀' },
    ];

    it('matches team totals plus unassigned exactly to the 4·5·6 center-wide totals', () => {
        const contacts = {};
        const contactsByAssignee = {};
        const recordSession = (date, assignee, group, method, count = 1) => {
            for (let i = 0; i < count; i += 1) {
                addContact(contacts, { date, group, method });
                addAssigneeContact(contactsByAssignee, { date, assignee, method });
            }
        };

        recordSession('2026-11-03', '김증진', 'adult', 'phone', 5);
        recordSession('2026-11-04', '이회복', 'adult', 'visit', 2);
        recordSession('2026-11-08', '박회복', 'adult', 'walkIn', 4);
        recordSession('2026-11-10', '강파견', 'adult', 'online', 3);
        recordSession('2026-11-12', '최자살', 'suicide', 'phone', 7);
        recordSession('2026-11-15', '정아청', 'youth', 'visit', 6);
        recordSession('2026-11-18', '', 'adult', 'phone', 2);
        recordSession('2026-11-20', '미등록담당', 'suicide', 'walkIn', 1);
        recordSession('2026-11-22', '한옛팀', 'adult', 'online', 1);
        recordSession('2026-10-31', '김증진', 'adult', 'phone', 9);

        const registrations = [
            { assignee: '김증진', name: '가0가', gender: '남성', program: '청년', birthDate: '1999-01-01', registeredDate: '2026-11-02', diagnosis: '' },
            { assignee: '박회복', name: '나0나', gender: '여성', program: '중증정신질환', birthDate: '1985-05-05', registeredDate: '2026-11-05', diagnosis: '' },
            { assignee: '최자살', name: '다0다', gender: '여성', program: '자살예방', birthDate: '1992-03-03', registeredDate: '2026-11-11', diagnosis: '' },
            { assignee: '정아청', name: '라0라', gender: '남', program: '아동·청소년', birthDate: '2013-07-07', registeredDate: '2026-11-14', diagnosis: '' },
            { assignee: '', name: '마0마', gender: '남성', program: '중증정신질환', birthDate: '1970-01-01', registeredDate: '2026-11-19', diagnosis: '' },
            { assignee: '없는직원', name: '바0바', gender: '여', program: '자살예방', birthDate: '1988-08-08', registeredDate: '2026-11-25', diagnosis: '' },
            { assignee: '김증진', name: '사0사', gender: '남성', program: '청년', birthDate: '1999-01-01', registeredDate: '2026-10-30', diagnosis: '' },
        ];

        const source = {
            contacts,
            contactsByAssignee,
            roster: [
                { program: '중증정신질환', birthDate: '1980-01-01', gender: '남성' },
                { program: '자살예방', birthDate: '1990-01-01', gender: '여성' },
            ],
            discharges: [
                { assignee: '박회복', program: '중증정신질환', date: '2026-11-09' },
                { assignee: '최자살', program: '자살예방', date: '2026-11-16' },
                { assignee: '', program: '청년', date: '2026-11-27' },
                { assignee: '박회복', program: '중증정신질환', date: '2026-10-15' },
            ],
            emergencies: [],
        };

        const auto = buildCaseManagementAuto({ source, registrations, month: '2026-11' });
        const summary = buildTeamCaseManagementSummary({
            source,
            registrations,
            month: '2026-11',
            teams: defaultTeams,
            users,
            extraStaff,
        });

        assert.deepEqual(summary.rows.map(r => r.team), ['증진팀', '회복팀', '자살예방센터', '아동청소년', UNASSIGNED_TEAM]);

        const rowOf = (team) => summary.rows.find(r => r.team === team);
        assert.deepEqual(rowOf('증진팀'), {
            team: '증진팀',
            registered: 1,
            registeredMale: 1,
            registeredFemale: 0,
            discharged: 0,
            contacts: 7,
            phone: 5,
            online: 0,
            visit: 2,
            walkIn: 0,
        });
        assert.deepEqual(rowOf('회복팀'), {
            team: '회복팀',
            registered: 1,
            registeredMale: 0,
            registeredFemale: 1,
            discharged: 1,
            contacts: 7,
            phone: 0,
            online: 3,
            visit: 0,
            walkIn: 4,
        });
        assert.deepEqual(rowOf('자살예방센터'), {
            team: '자살예방센터',
            registered: 1,
            registeredMale: 0,
            registeredFemale: 1,
            discharged: 1,
            contacts: 7,
            phone: 7,
            online: 0,
            visit: 0,
            walkIn: 0,
        });
        assert.deepEqual(rowOf('아동청소년'), {
            team: '아동청소년',
            registered: 1,
            registeredMale: 1,
            registeredFemale: 0,
            discharged: 0,
            contacts: 6,
            phone: 0,
            online: 0,
            visit: 6,
            walkIn: 0,
        });
        assert.deepEqual(rowOf(UNASSIGNED_TEAM), {
            team: UNASSIGNED_TEAM,
            isUnassigned: true,
            registered: 2,
            registeredMale: 1,
            registeredFemale: 1,
            discharged: 1,
            contacts: 4,
            phone: 2,
            online: 1,
            visit: 0,
            walkIn: 1,
        });

        const groups = ['adult', 'youth', 'suicide'];
        const centerSum = (field) => groups.reduce((sum, g) => sum + (auto.numbers[g][field] ?? 0), 0);
        const centerContacts = groups.reduce((sum, g) => sum + caseManagementTotals(auto.numbers[g]).contacts, 0);

        for (const field of ['registered', 'registeredMale', 'registeredFemale', 'discharged', 'contacts', 'phone', 'online', 'visit', 'walkIn']) {
            const sumAcrossRows = summary.rows.reduce((sum, r) => sum + r[field], 0);
            assert.equal(sumAcrossRows, summary.total[field], `sum of rows must equal total for ${field}`);
        }

        assert.equal(summary.total.registered, centerSum('registered'));
        assert.equal(summary.total.discharged, centerSum('discharged'));
        assert.equal(summary.total.contacts, centerContacts);
        assert.equal(summary.total.phone, centerSum('phone'));
        assert.equal(summary.total.online, centerSum('online'));
        assert.equal(summary.total.visit, centerSum('visit'));
        assert.equal(summary.total.walkIn, centerSum('walkIn'));
    });

    it('uses whatever team list another centre configured without hardcoding default team names', () => {
        const customTeams = ['정신건강증진팀', '만성사례관리팀', '생명존중팀'];
        const customUsers = [
            { name: '오사상', team: '만성사례관리팀', status: 'active' },
            { name: '유생명', team: '생명존중팀', status: 'active' },
        ];
        const registrations = [
            { assignee: '오사상', gender: '남성', registeredDate: '2026-11-03' },
            { assignee: '유생명', gender: '여성', registeredDate: '2026-11-10' },
            { assignee: '   ', gender: '남성', registeredDate: '2026-11-12' },
        ];
        const summary = buildTeamCaseManagementSummary({
            source: null,
            registrations,
            month: '2026-11',
            teams: customTeams,
            users: customUsers,
        });

        assert.deepEqual(summary.rows.map(r => r.team), ['정신건강증진팀', '만성사례관리팀', '생명존중팀', UNASSIGNED_TEAM]);
        assert.equal(summary.rows.some(r => defaultTeams.includes(r.team)), false);
        assert.equal(summary.rows.find(r => r.team === '정신건강증진팀').registered, 0);
        assert.equal(summary.rows.find(r => r.team === '만성사례관리팀').registered, 1);
        assert.equal(summary.rows.find(r => r.team === '생명존중팀').registered, 1);
        assert.equal(summary.rows.find(r => r.team === UNASSIGNED_TEAM).registered, 1);
        assert.equal(summary.total.registered, 3);
        assert.equal(summary.total.discharged, null);
        assert.equal(summary.total.contacts, null);
    });

    it('recovers contacts from counselorPerformance for legacy snapshots only when totals match center contacts', () => {
        const contacts = {};
        addContact(contacts, { date: '2026-11-05', group: 'adult', method: 'phone' });
        addContact(contacts, { date: '2026-11-06', group: 'suicide', method: 'visit' });
        const legacySource = {
            contacts,
            roster: [],
            discharges: [{ program: '청년', date: '2026-11-07' }],
            emergencies: [],
        };
        const counselorPerformance = [
            {
                counselorName: '김증진',
                allSessions: [
                    { date: '2026-11-05', type: 'phone', category: 'individual' },
                    { date: '2026-11-05', type: 'phone', category: 'general' },
                ],
            },
            {
                counselorName: '최자살',
                allSessions: [{ date: '2026-11-06', type: 'visit', category: 'resource' }],
            },
        ];

        const matched = buildTeamCaseManagementSummary({
            source: legacySource,
            registrations: [],
            counselorPerformance,
            month: '2026-11',
            teams: defaultTeams,
            users,
        });
        assert.equal(matched.rows.find(r => r.team === '증진팀').phone, 1);
        assert.equal(matched.rows.find(r => r.team === '자살예방센터').visit, 1);
        assert.equal(matched.total.contacts, 2);
        assert.equal(matched.total.discharged, null);

        const mismatchedPerf = [
            {
                counselorName: '김증진',
                allSessions: [{ date: '2026-11-05', type: 'emergency', category: 'individual' }],
            },
        ];
        const mismatched = buildTeamCaseManagementSummary({
            source: legacySource,
            registrations: [],
            counselorPerformance: mismatchedPerf,
            month: '2026-11',
            teams: defaultTeams,
            users,
        });
        assert.equal(mismatched.total.contacts, null);
        assert.equal(mismatched.rows[0].phone, null);
    });

    it('maps sub-team staff entries to subTeamParent when configured', () => {
        assert.equal(
            resolveTeamForAssignee('남부담당', {
                teams: ['증진팀', '남부분소'],
                users: [{ name: '남부담당', team: '청년', status: 'active' }],
                subTeamParent: '남부분소',
                subTeams: ['회복', '청년'],
            }),
            '남부분소',
        );
    });

    it('renders the team summary table after table 6 and before table 7 with configured teams and unassigned row', () => {
        const customTeams = ['정신건강증진팀', '만성사례관리팀', '생명존중팀'];
        const registrations = [
            { assignee: '오사상', name: '홍0동', gender: '남성', program: '중증정신질환', birthDate: '1990-01-01', registeredDate: '2026-11-05', diagnosis: '' },
            { assignee: '', name: '김0정', gender: '여성', program: '자살예방', birthDate: '1995-02-02', registeredDate: '2026-11-12', diagnosis: '' },
        ];
        const summary = buildTeamCaseManagementSummary({
            source: null,
            registrations,
            month: '2026-11',
            teams: customTeams,
            users: [{ name: '오사상', team: '만성사례관리팀', status: 'active' }],
        });
        const computed = buildCaseMeetingReport({
            referrals: [],
            suicideAttempters: [],
            registrations,
            excelEmergencies: [],
            month: '2026-11',
            grouping: { teams: customTeams.map(name => ({ name, report: '' })), subTeamParent: '', subTeamReports: {} },
        });
        const html = renderToStaticMarkup(React.createElement(CaseMeetingDocument, {
            centerName: '가상센터',
            computed,
            teamSummary: summary,
            input: {
                overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                caseManagement: {
                    adult: emptyCaseManagementNumbers(),
                    youth: emptyCaseManagementNumbers(),
                    suicide: emptyCaseManagementNumbers(),
                },
                emergencyRefNos: [],
                emergencyExcluded: [],
                emergencyNotes: {},
            },
            photos: [],
            editable: false,
            onInput: () => {},
            onPhoto: () => {},
        }));

        const idx4 = html.indexOf('4. 치료비 지원 현황');
        const idxSummary = html.indexOf('팀별 사례관리 현황 요약 (11월)');
        const idx5 = html.indexOf('5. 응급개입 현황');
        assert.ok(idx4 > 0 && idxSummary > idx4 && idx5 > idxSummary);
        assert.equal(html.includes('성인 등록대상자 사례관리 현황'), false);
        assert.equal(html.includes('아동/청소년 등록대상자 사례관리 현황'), false);
        assert.equal(html.includes('자살 등록대상자 사례관리 현황'), false);
        assert.ok(html.includes('담당자 소속팀 기준'));
        for (const team of [...customTeams, UNASSIGNED_TEAM, '합계']) {
            assert.ok(html.includes(team), `expected rendered summary to include ${team}`);
        }
    });
});

describe('registrant program auto-fill by assignee team', () => {
    it('maps each team family to the expected registrant program label', () => {
        assert.equal(registrantProgramForTeam('회복팀'), '회복지원사업');
        assert.equal(registrantProgramForTeam('회복지원팀'), '회복지원사업');
        assert.equal(registrantProgramForTeam('자살예방센터'), '자살예방팀');
        assert.equal(registrantProgramForTeam('자살예방팀'), '자살예방팀');
        assert.equal(registrantProgramForTeam('자살팀'), '자살예방팀');
        assert.equal(registrantProgramForTeam('증진팀'), '청년정신건강');
        assert.equal(registrantProgramForTeam('정신건강증진팀'), '청년정신건강');
        assert.equal(registrantProgramForTeam('아동청소년'), '아동청소년');
        assert.equal(registrantProgramForTeam('아동청소년팀'), '아동청소년');
        assert.equal(registrantProgramForTeam('아청팀'), '아동청소년');
        assert.equal(registrantProgramForTeam(UNASSIGNED_TEAM), '');
        assert.equal(registrantProgramForTeam('남부분소'), '');
        assert.equal(registrantProgramForTeam(''), '');
    });

    it('auto-fills empty registrant programs from assignee team, keeps existing values, and matches preview/print markup', () => {
        const staffLookup = {
            teams: ['회복팀', '자살예방센터', '증진팀', '아동청소년팀', '남부분소'],
            users: [
                { name: '김○○', team: '회복팀', status: 'active' },
                { name: '이○○', team: '자살예방센터', status: 'active' },
                { name: '박○○', team: '증진팀', status: 'active' },
                { name: '최○○', team: '아동청소년팀', status: 'active' },
            ],
            extraStaff: [
                { name: '정○○', team: '회복팀' },
            ],
            subTeamParent: '남부분소',
            subTeams: ['회복', '청년'],
        };

        assert.equal(resolveRegistrantProgram('기존사업', '김○○', staffLookup), '기존사업');
        assert.equal(resolveRegistrantProgram('   ', '김○○', staffLookup), '회복지원사업');
        assert.equal(resolveRegistrantProgram('', '미등록담당', staffLookup), '');

        const registrations = [
            { assignee: '김○○', name: '강0호', gender: '남성', program: '', birthDate: '1988-03-10', registeredDate: '2026-11-02', diagnosis: '예시진단A' },
            { assignee: '이○○', name: '윤0아', gender: '여성', program: '  ', birthDate: '1994-05-12', registeredDate: '2026-11-04', diagnosis: '예시진단B' },
            { assignee: '박○○', name: '조0민', gender: '남성', program: '', birthDate: '1999-07-20', registeredDate: '2026-11-06', diagnosis: '예시진단C' },
            { assignee: '최○○', name: '한0서', gender: '여성', program: '', birthDate: '2012-01-15', registeredDate: '2026-11-08', diagnosis: '예시진단D' },
            { assignee: '정○○', name: '임0수', gender: '남성', program: '', birthDate: '1985-09-01', registeredDate: '2026-11-10', diagnosis: '예시진단E' },
            { assignee: '김○○', name: '서0진', gender: '여성', program: '기존입력사업', birthDate: '1990-11-03', registeredDate: '2026-11-12', diagnosis: '예시진단F' },
            { assignee: '외부담당', name: '오0석', gender: '남성', program: '', birthDate: '1992-04-04', registeredDate: '2026-11-14', diagnosis: '예시진단G' },
        ];

        const computed = buildCaseMeetingReport({
            referrals: [],
            suicideAttempters: [],
            registrations,
            excelEmergencies: [],
            month: '2026-11',
            grouping: ICHEON,
            staffLookup,
        });

        assert.deepEqual(
            computed.registrants.map(r => [r.assignee, r.program]),
            [
                ['김○○', '회복지원사업'],
                ['이○○', '자살예방팀'],
                ['박○○', '청년정신건강'],
                ['최○○', '아동청소년'],
                ['정○○', '회복지원사업'],
                ['김○○', '기존입력사업'],
                ['외부담당', ''],
            ],
        );

        const baseProps = {
            centerName: '가상센터',
            computed,
            input: {
                overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                caseManagement: {
                    adult: emptyCaseManagementNumbers(),
                    youth: emptyCaseManagementNumbers(),
                    suicide: emptyCaseManagementNumbers(),
                },
                emergencyRefNos: [],
                emergencyExcluded: [],
                emergencyNotes: {},
            },
            photos: [],
            onInput: () => {},
            onPhoto: () => {},
        };

        const previewHtml = renderToStaticMarkup(React.createElement(CaseMeetingDocument, { ...baseProps, editable: true }));
        const printHtml = renderToStaticMarkup(React.createElement(CaseMeetingDocument, { ...baseProps, editable: false }));

        for (const html of [previewHtml, printHtml]) {
            assert.ok(html.includes('1.11월 등록자 현황'));
            assert.ok(html.includes('>회복지원사업<'));
            assert.ok(html.includes('>자살예방팀<'));
            assert.ok(html.includes('>청년정신건강<'));
            assert.ok(html.includes('>아동청소년<'));
            assert.ok(html.includes('>기존입력사업<'));
        }
    });
});

describe('removed 4·5·6 case management tables and standalone 4-field treatment support section', () => {
    it('removes the three legacy case-management tables, keeps sequential numbering 1..5, inherits legacy treatmentSupport, and renders all four fields in preview and print', () => {
        assert.deepEqual(
            TREATMENT_SUPPORT_FIELDS.map(f => f.label),
            ['치료비 지원 (국도비)', '아동 치료비', '청년 치료비', '자살시도자 치료비 지원'],
        );
        assert.deepEqual(emptyTreatmentSupport(), {
            national: null,
            child: null,
            youngAdult: null,
            suicideAttempter: null,
        });

        const legacyInput = {
            overview: { regularMeetings: '정기회의', advisoryMeetings: '자문회의', place: '회의실', attendees: '김○○ 외 5명', method: '사례논의' },
            caseManagement: {
                adult: { ...emptyCaseManagementNumbers(), ages: [1, 2, 3, 4, 5, 6], treatmentSupport: 1240 },
                youth: { ...emptyCaseManagementNumbers(), treatmentSupport: 35 },
                suicide: { ...emptyCaseManagementNumbers(), treatmentSupport: 19 },
            },
            emergencyRefNos: [],
            emergencyExcluded: [],
            emergencyNotes: {},
        };
        assert.deepEqual(resolveTreatmentSupport(legacyInput), {
            national: 1240,
            child: 35,
            youngAdult: null,
            suicideAttempter: 19,
        });

        const computed = buildCaseMeetingReport({
            referrals: [referral({ name: '김○○', requestDate: '2026-11-10', team: '회복팀' })],
            suicideAttempters: [],
            registrations: [{ assignee: '이○○', name: '박0수', gender: '남성', program: '회복지원사업', birthDate: '1990-01-01', registeredDate: '2026-11-03', diagnosis: '우울증' }],
            excelEmergencies: [{ source: '접수상담', date: '2026-11-15', name: '최0영', agency: '경찰서', intervention: '응급개입', action: '연계', assignee: '이○○' }],
            month: '2026-11',
            grouping: ICHEON,
        });

        const legacyPreviewHtml = renderToStaticMarkup(React.createElement(CaseMeetingDocument, {
            centerName: '가상정신건강복지센터',
            computed,
            input: legacyInput,
            photos: [{ url: 'blob:fake-photo', caption: '11월 회의' }],
            editable: true,
            onInput: () => {},
            onPhoto: () => {},
        }));
        const legacyPrintHtml = renderToStaticMarkup(React.createElement(CaseMeetingDocument, {
            centerName: '가상정신건강복지센터',
            computed,
            input: legacyInput,
            photos: [{ url: 'blob:fake-photo', caption: '11월 회의' }],
            editable: false,
            onInput: () => {},
            onPhoto: () => {},
        }));

        for (const html of [legacyPreviewHtml, legacyPrintHtml]) {
            assert.equal(html.includes('성인 등록대상자 사례관리 현황'), false);
            assert.equal(html.includes('아동/청소년 등록대상자 사례관리 현황'), false);
            assert.equal(html.includes('자살 등록대상자 사례관리 현황'), false);
            assert.equal(html.includes('7. 응급개입 현황'), false);

            const idxRoman1 = html.indexOf('>목적<');
            const idxRoman2 = html.indexOf('>개요<');
            const idxRoman3 = html.indexOf('>내용<');
            const idx1 = html.indexOf('1.11월 등록자 현황');
            const idx2 = html.indexOf('2. 의뢰대상자 현황');
            const idx3 = html.indexOf('3. 자살 시도자 개인정보의뢰');
            const idx4 = html.indexOf('4. 치료비 지원 현황');
            const idxTeam = html.indexOf('팀별 사례관리 현황 요약 (11월)');
            const idx5 = html.indexOf('5. 응급개입 현황 (1건)');
            const idxDept = html.indexOf('부서별 등록 · 퇴록 · 당반기말 현원 실적 (11월)');
            const idxRoman4 = html.indexOf('>분포 그래프<');
            const idxRoman5 = html.indexOf('>관련사진<');

            assert.ok(
                idxRoman1 > 0
                && idxRoman2 > idxRoman1
                && idxRoman3 > idxRoman2
                && idx1 > idxRoman3
                && idx2 > idx1
                && idx3 > idx2
                && idx4 > idx3
                && idxTeam > idx4
                && idx5 > idxTeam
                && idxDept > idx5
                && idxRoman4 > idxDept
                && idxRoman5 > idxRoman4,
            );
        }

        assert.match(legacyPreviewHtml, /aria-label="치료비 지원 \(국도비\)"[^>]*value="1240"/);
        assert.match(legacyPreviewHtml, /aria-label="아동 치료비"[^>]*value="35"/);
        assert.match(legacyPreviewHtml, /aria-label="청년 치료비"[^>]*value=""/);
        assert.match(legacyPreviewHtml, /aria-label="자살시도자 치료비 지원"[^>]*value="19"/);

        assert.equal(legacyPrintHtml.includes('>1,240<'), true);
        assert.equal(legacyPrintHtml.includes('>35<'), true);
        assert.equal(legacyPrintHtml.includes('>19<'), true);

        const explicitInput = {
            ...legacyInput,
            treatmentSupport: {
                national: null,
                child: 42,
                youngAdult: 1105,
                suicideAttempter: 8,
            },
        };
        const explicitPrintHtml = renderToStaticMarkup(React.createElement(CaseMeetingDocument, {
            centerName: '가상정신건강복지센터',
            computed,
            input: explicitInput,
            photos: [],
            editable: false,
            onInput: () => {},
            onPhoto: () => {},
        }));
        assert.equal(explicitPrintHtml.includes('>1,240<'), false);
        assert.equal(explicitPrintHtml.includes('>42<'), true);
        assert.equal(explicitPrintHtml.includes('>1,105<'), true);
        assert.equal(explicitPrintHtml.includes('>8<'), true);
    });
});
