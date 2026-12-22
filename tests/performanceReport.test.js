import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/performanceReport.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-'));
const tmpFile = path.join(tmpDir, 'performanceReport.mjs');
fs.writeFileSync(tmpFile, outputText);
const { buildPerformanceReport, performanceReportToRows, previousMonthRange } = await import(pathToFileURL(tmpFile).href);
fs.rmSync(tmpDir, { recursive: true, force: true });

const note = (createdAt, author = '김담당') => ({ id: createdAt, content: '상담', author, createdAt });
const referrals = [
    { refNo: 'R-1', name: '가', requestDate: '2026-11-01', referralPath: '경찰서', team: '증진팀', criLevel: 'a', actionResult: '치료연계', diagnosisName: '우울증', region: '부발읍', age: 34, gender: '남성', assignee: '김담당', closureStatus: '종결', reply: true, writtenRequest: true, policeIntervention: true, notes: [note('2026-11-02T01:00:00.000Z'), note('2026-11-30T16:00:00.000Z')] },
    { refNo: 'R-2', name: '나', requestDate: '2026-11-30', referralPath: '경찰서', team: '증진팀', criLevel: 'c', actionResult: '처리중', diagnosisName: '조현병', region: '부발읍', age: 71, gender: '여성', assignee: '김담당', closureStatus: '미종결', reply: false, phoneRequest: true, isWebsiteReferral: true, notes: [] },
    { refNo: 'R-3', name: '다', requestDate: '2026.11.15', referralPath: '보건소', team: '회복팀', criLevel: 'c', actionResult: '', diagnosisName: '', region: '', age: 0, gender: '여성', assignee: '이담당', closureStatus: '미종결', reply: false, source: 'mail', notes: [note('2026-11-16T02:00:00.000Z', '이담당')] },
    { refNo: 'R-0', name: '라', requestDate: '2026-10-31', referralPath: '가족', team: '증진팀', criLevel: 'e', actionResult: '종결', diagnosisName: '우울증', region: '신둔면', age: 8, gender: '남성', assignee: '이담당', closureStatus: '종결', reply: false, notes: [note('2026-11-10T02:00:00.000Z', '이담당'), note('2026-10-31T02:00:00.000Z', '이담당')] },
    { refNo: 'R-9', name: '마', requestDate: '2026-12-01', referralPath: '소방', team: '증진팀', criLevel: 'b', actionResult: '', diagnosisName: '', region: '', age: 20, gender: '남성', assignee: '김담당', closureStatus: '미종결', reply: false, notes: [] },
];
const suicideAttempters = [
    { uid: 'S-1', name: '바', receiptDate: '2026-11-05', processingStatus: '서비스동의', registrationStatus: '등록', notes: [note('2026-11-06T02:00:00.000Z')] },
    { uid: 'S-2', name: '사', receiptDate: '2026-11-20', processingStatus: '처리중', registrationStatus: '확인중', notes: [] },
    { uid: 'S-3', name: '아', receiptDate: '2026-10-01', processingStatus: '거부', registrationStatus: '미등록', notes: [] },
];
const report = buildPerformanceReport({ referrals, suicideAttempters, from: '2026-11-01', to: '2026-11-30' });
const summary = Object.fromEntries(report.summary.map(item => [item.label, item.value]));
const section = (title) => report.sections.find(s => s.title === title);

describe('buildPerformanceReport: summary', () => {
    it('counts referrals received in the period, both ends included', () => {
        assert.equal(summary['신규 접수'], 3);
        assert.equal(summary['종결'], 1);
        assert.equal(summary['미종결'], 2);
        assert.equal(summary['회신 완료'], 1);
    });

    it('counts how referrals arrived', () => {
        assert.equal(summary['공문 접수'], 1);
        assert.equal(summary['전화 접수'], 1);
        assert.equal(summary['경찰 동행'], 1);
        assert.equal(summary['홈페이지 접수'], 1);
        assert.equal(summary['메일 접수'], 1);
    });

    it('counts counselling records written in the period in Korean time, whenever the referral came in', () => {
        assert.equal(summary['상담·개입 기록'], 3);
        assert.equal(summary['기록이 있었던 대상자'], 3);
    });

    it('counts suicide attempters received in the period', () => {
        assert.equal(summary['자살시도자 신규 접수'], 2);
    });
});

describe('buildPerformanceReport: breakdowns', () => {
    it('breaks new referrals down by path, largest first, with a total', () => {
        assert.deepEqual(section('의뢰경로별').columns, ['의뢰경로', '건수', '비율']);
        assert.deepEqual(section('의뢰경로별').rows, [['경찰서', 2, '66.7%'], ['보건소', 1, '33.3%'], ['합계', 3, '100%']]);
    });

    it('labels blanks as 미입력 and uses grade names for crisis levels', () => {
        assert.deepEqual(section('조치결과별').rows.map(r => r[0]), ['치료연계', '처리중', '미입력', '합계']);
        assert.deepEqual(section('위기등급별').rows.slice(0, 2), [['C등급(중위험)', 2, '66.7%'], ['A등급(위기)', 1, '33.3%']]);
    });

    it('tabulates age group by gender', () => {
        const table = section('연령대·성별');
        assert.deepEqual(table.columns, ['연령대', '남성', '여성', '기타', '계']);
        assert.deepEqual(table.rows, [['30대', 1, 0, 0, 1], ['70대', 0, 1, 0, 1], ['미상', 0, 1, 0, 1], ['합계', 1, 2, 0, 3]]);
    });

    it('shows each staff member with referrals received and closed as assignee, and records they wrote', () => {
        assert.deepEqual(section('담당자별').columns, ['담당자', '신규 접수', '종결', '상담·개입 기록']);
        assert.deepEqual(section('담당자별').rows, [['김담당', 2, 1, 1], ['이담당', 1, 0, 2], ['합계', 3, 1, 3]]);
    });

    it('summarises suicide attempters by handling status and registration', () => {
        assert.deepEqual(section('자살시도자 처리구분별').rows, [['서비스동의', 1, '50%'], ['처리중', 1, '50%'], ['합계', 2, '100%']]);
        assert.deepEqual(section('자살시도자 등록 여부별').rows.map(r => r[0]), ['등록', '확인중', '합계']);
    });

    it('has every section a monthly report needs', () => {
        assert.deepEqual(report.sections.map(s => s.title), [
            '의뢰경로별', '팀별', '위기등급별', '조치결과별', '진단명별', '지역별', '연령대·성별', '담당자별', '자살시도자 처리구분별', '자살시도자 등록 여부별',
        ]);
    });
});

describe('performanceReportToRows', () => {
    it('lays the report out as spreadsheet rows with the period on top', () => {
        const rows = performanceReportToRows(report, '이천시정신건강복지센터');
        assert.deepEqual(rows[0], ['이천시정신건강복지센터 실적 보고서']);
        assert.deepEqual(rows[1], ['기간', '2026-11-01 ~ 2026-11-30']);
        assert.ok(rows.some(r => r[0] === '신규 접수' && r[1] === 3));
        const pathHeader = rows.findIndex(r => r[0] === '의뢰경로' && r[1] === '건수');
        assert.deepEqual(rows[pathHeader - 1], ['의뢰경로별']);
        assert.deepEqual(rows[pathHeader + 1], ['경찰서', 2, '66.7%']);
    });
});

describe('previousMonthRange', () => {
    it('returns the first and last day of the month before the given date', () => {
        assert.deepEqual(previousMonthRange('2026-12-01'), { from: '2026-11-01', to: '2026-11-30' });
        assert.deepEqual(previousMonthRange('2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
        assert.deepEqual(previousMonthRange('2028-03-31'), { from: '2028-02-01', to: '2028-02-29' });
    });
});
