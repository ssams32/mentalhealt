import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/caseMeetingReport.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'case-meeting-'));
const tmpFile = path.join(tmpDir, 'caseMeetingReport.mjs');
fs.writeFileSync(tmpFile, outputText);
const {
    programOf, maskName, buildCaseMeetingReport, caseManagementTotals, parseRegistrationSheet,
    caseGroupOf, parseMemberSheet, addContact, buildCaseManagementAuto, emergencyCandidatesOf, selectedEmergencyKeys,
} = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });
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
        assert.equal(maskName('조민재'), '조0재');
        assert.equal(maskName('남궁민수'), '남0민수');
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
            [1, '00시정신건강복지센터', '이혜민', '2026-0001', '자살예방', '조민재', '19980315', '남성', 'F32.9', '우울증 에피소드, 특정불능', '010-0000-0000', '20260901'],
            [2, '00시정신건강복지센터', '김영주', '2026-0002', '청년', '조하원', new Date(Date.UTC(1993, 4, 1, 15)), '여성', 'F31', '양극성 정동장애', '', new Date(Date.UTC(2026, 8, 0, 15))],
            ['', '', '', '', '', '', '', '', '', '', '', ''],
        ];
        assert.deepEqual(parseRegistrationSheet(rows), [
            { assignee: '이혜민', name: '조0재', gender: '남성', program: '자살예방', birthDate: '1998-03-15', registeredDate: '2026-09-01', diagnosis: '우울증 에피소드, 특정불능' },
            { assignee: '김영주', name: '조0원', gender: '여성', program: '청년', birthDate: '1993-05-02', registeredDate: '2026-09-01', diagnosis: '양극성 정동장애' },
        ]);
    });

    it('finds columns wherever they are and tolerates other title wording', () => {
        const rows = [['등록일자', '회원명', '담당자', '사업구분', '성별', '진단명', '생년월일'], ['2026.9.3', '김영애', '한승용', '자살예방', '여성', '중등도 우울증 에피소드', '1949-01-02']];
        assert.deepEqual(parseRegistrationSheet(rows), [
            { assignee: '한승용', name: '김0애', gender: '여성', program: '자살예방', birthDate: '1949-01-02', registeredDate: '2026-09-03', diagnosis: '중등도 우울증 에피소드' },
        ]);
    });

    it('returns nothing when the sheet has no member name and registration date columns', () => {
        assert.deepEqual(parseRegistrationSheet([['No', '기관명', '회원등록번호', '회원명'], [1, 'x', '1', '홍길동']]), []);
        assert.deepEqual(parseRegistrationSheet([]), []);
    });
});

describe('buildCaseMeetingReport', () => {
    const referrals = [
        referral({ name: '조민재', team: '자살예방센터', age: 28 }),
        referral({ name: '박하은', team: '증진팀', age: 12, requestDate: '2026-08-30' }),
        referral({ name: '등록전', team: '회복팀' }),
        referral({ name: '지난달', team: '회복팀', requestDate: '2026-08-15' }),
        referral({ name: '살영존', team: '자살예방센터', age: 16, requestDate: '2026-09-04', requestAgency: '창전지구대', interventionContent: '응급출동', actionResult: '서비스연계', policeIntervention: true, assignee: '이담당' }),
        referral({ name: '최영식', team: '회복팀', requestDate: '2026-09-28', referralPath: '본인', requestAgency: '', interventionContent: '', actionResult: '치료연계' }),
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
        { assignee: '김혜화', name: '박0은', gender: '여성', program: '아동·청소년', birthDate: '2014-03-01', registeredDate: '2026-09-22', diagnosis: 'ADHD' },
        { assignee: '이혜민', name: '조0재', gender: '남성', program: '자살예방', birthDate: '1998-09-02', registeredDate: '2026-09-01', diagnosis: '우울증 에피소드' },
        { assignee: '이혜민', name: '팔0월', gender: '남성', program: '자살예방', birthDate: '1990-01-01', registeredDate: '2026-08-31', diagnosis: '' },
        { assignee: '이혜민', name: '생0없', gender: '남성', program: '청년', birthDate: '', registeredDate: '2026-09-30', diagnosis: '' },
    ];
    const report = buildCaseMeetingReport({ referrals, suicideAttempters, registrations, excelEmergencies: [], month: '2026-09', grouping: ICHEON });

    it('lists the month\'s registrations from the ledger in date order, with age on the registration date', () => {
        assert.deepEqual(report.registrants, [
            { assignee: '이혜민', name: '조0재', gender: '남성', program: '자살예방', age: 27, registeredDate: '2026-09-01', diagnosis: '우울증 에피소드' },
            { assignee: '김혜화', name: '박0은', gender: '여성', program: '아동·청소년', age: 12, registeredDate: '2026-09-22', diagnosis: 'ADHD' },
            { assignee: '이혜민', name: '생0없', gender: '남성', program: '청년', age: null, registeredDate: '2026-09-30', diagnosis: '' },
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
        assert.deepEqual(report.emergencyCandidates.map(c => c.name), ['살0존', '미0류', '조0재', '등0전', '최0식']);
        assert.deepEqual(report.emergencyCandidates[0], { key: referrals[4].refNo, origin: '의뢰대장', suggested: false, date: '2026-09-04', name: '살0존', agency: '창전지구대', intervention: '응급출동', police: true, action: '서비스연계', assignee: '이담당' });
        assert.deepEqual(report.emergencyCandidates[4], { key: referrals[5].refNo, origin: '의뢰대장', suggested: false, date: '2026-09-28', name: '최0식', agency: '본인', intervention: '', police: false, action: '치료연계', assignee: '김담당' });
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
            [1, 'x', '이혜민', '1', '자살예방', '한미래', '19900101', '여성', 'F41.9', '불안장애', '', '', '20260901', '서비스종결'],
        ];
        assert.deepEqual(parseMemberSheet(rows, '퇴록일'), [
            { assignee: '이혜민', name: '한0래', gender: '여성', program: '자살예방', birthDate: '1990-01-01', date: '2026-09-01', diagnosis: '불안장애' },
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
        { refNo: 'R-1', name: '김의뢰', requestDate: '2026-09-04', requestAgency: '창전지구대', interventionContent: '', actionResult: '서비스연계', policeIntervention: true, assignee: '이담당' },
        { refNo: 'R-2', name: '박시월', requestDate: '2026-10-04' },
    ];
    const excel = [
        { source: '접수상담', date: '2026-09-11', name: '조0희', agency: '행정복지센터', intervention: '응급출동', action: '지속상담', assignee: '성지원' },
        { source: '개별상담', date: '2026-09-28', name: '최0식', agency: '', intervention: '내소상담', action: '', assignee: '손창호' },
        { source: '개별상담', date: '2026-09-28', name: '최0식', agency: '', intervention: '내소상담', action: '', assignee: '손창호' },
        { source: '접수상담', date: '2026-08-30', name: '팔0월', agency: '', intervention: '', action: '', assignee: '' },
    ];
    const candidates = emergencyCandidatesOf({ referrals, excelEmergencies: excel, month: '2026-09' });

    it('lists the month\'s Excel emergencies and referrals in date order, each with its own key', () => {
        assert.deepEqual(candidates.map(c => [c.date, c.name, c.origin, c.suggested]), [
            ['2026-09-04', '김0뢰', '의뢰대장', false],
            ['2026-09-11', '조0희', '접수상담', true],
            ['2026-09-28', '최0식', '개별상담', true],
            ['2026-09-28', '최0식', '개별상담', true],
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
