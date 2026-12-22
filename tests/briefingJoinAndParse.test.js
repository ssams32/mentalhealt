import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { filterAnalysisForUser, mergeAnalysisComments } from '../server/caseAnalysisFilter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefing-fix-'));

const fileSaverStubPath = path.join(tmpDir, 'fileSaverStub.mjs');
fs.writeFileSync(fileSaverStubPath, 'export const saveAs = () => {};\n');

const compileTs = (relPath) => {
    const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    const { outputText } = ts.transpileModule(src, {
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2020,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
        },
    });
    const outPath = path.join(tmpDir, relPath.replace(/\.ts$/, '.mjs'));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    // Rewrite relative TS imports to .mjs and bare package imports to resolved paths
    const rewritten = outputText
        .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, p) => `from '${p.endsWith('.mjs') ? p : `${p}.mjs`}'`)
        .replace(/from\s+['"]xlsx['"]/g, `from '${pathToFileURL(path.join(rootDir, 'node_modules/xlsx/xlsx.mjs')).href}'`)
        .replace(/from\s+['"]file-saver['"]/g, `from '${pathToFileURL(fileSaverStubPath).href}'`);
    fs.writeFileSync(outPath, rewritten);
    return outPath;
};

compileTs('types.ts');
const dateModPath = compileTs('utils/date.ts');
compileTs('utils/excelSanitize.ts');
const briefingModPath = compileTs('utils/briefingUtils.ts');
compileTs('utils/sessionColumns.ts');
compileTs('utils/crossFileDuplicates.ts');
compileTs('utils/caseMeetingReport.ts');
const excelModPath = compileTs('services/excelAnalysisService.ts');

if (typeof globalThis.FileReader === 'undefined') {
    globalThis.FileReader = class FileReader {
        readAsArrayBuffer(blob) {
            blob.arrayBuffer().then(
                (buf) => {
                    this.result = buf;
                    if (typeof this.onload === 'function') this.onload({ target: { result: buf } });
                },
                (err) => {
                    this.error = err;
                    if (typeof this.onerror === 'function') this.onerror();
                }
            );
        }
    };
}

const { parseExcelDateKey } = await import(pathToFileURL(dateModPath).href);
const { joinBriefingData, countDeregisteredExclusions } = await import(pathToFileURL(briefingModPath).href);
const { analyzeAllFiles } = await import(pathToFileURL(excelModPath).href);

const makeXlsxFile = (fileName, sheets) => {
    const wb = XLSX.utils.book_new();
    for (const [sheetName, aoa] of Object.entries(sheets)) {
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
    }
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return new File([buf], fileName, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
};

const NEW_INDIVIDUAL_HEADER = [
    'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
    '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상',
    '상담형태', '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역',
    '욕구항목', '상담주제', '상담내용', '상담자',
];

const OLD_INDIVIDUAL_HEADER = [
    'No', '기관', '상담자', '일자', '', '등록번호', '성명', '성별', '나이', '응급개입', '상담유형', '상담일자2',
];

const ISP_HEADER = [
    'No', '기관명', '회원등록번호', '이름', '성별', '나이', '수립일자', '등록자', '관리구분',
    '자살위험여부', '자살생각점수', '자살생각사유', '자살계획여부', '자살계획방법', '자살관련내용',
    'ISP결과', '장단기목표수립',
];

const GENERAL_EMPTY = () => makeXlsxFile('3.일반상담.xlsx', {
    접수상담대장: [['No', '기관', '구분', '상담일자']],
});

const RESOURCE_EMPTY = () => makeXlsxFile('2.자원조정.xlsx', {
    자원조정내역: [NEW_INDIVIDUAL_HEADER],
});

describe('briefingJoinAndParse regression suite', () => {
    it('(1) 동명이인 2명 분리 및 1명 퇴록 시 현존 회원 유지', () => {
        const ispPlans = [
            {
                registrationNo: '202400000001',
                normalizedRegistrationNo: '202400000001',
                memberName: '가짜동명',
                normalizedName: '가짜동명',
                managementCategory: '집중관리',
                establishedDate: '2026-03-10',
                registrant: '가짜상담사A',
                gender: '남',
                age: 35,
            },
            {
                registrationNo: '202600000099',
                normalizedRegistrationNo: '202600000099',
                memberName: '가짜동명',
                normalizedName: '가짜동명',
                managementCategory: '유지관리',
                establishedDate: '2026-07-20',
                registrant: '가짜상담사B',
                gender: '여',
                age: 42,
            },
        ];
        const briefingMembers = [
            {
                memberName: '가짜동명',
                normalizedName: '가짜동명',
                gender: '남',
                age: 35,
                mainCounselor: '가짜상담사A',
                department: '회복팀',
                sessions: [{ date: '2026-08-05', category: 'individual', type: 'inOffice', counselor: '가짜상담사A', emergency: false, absent: false, topic: '면담A' }],
            },
            {
                memberName: '가짜동명',
                normalizedName: '가짜동명',
                gender: '여',
                age: 42,
                mainCounselor: '가짜상담사B',
                department: '증진팀',
                sessions: [{ date: '2026-08-06', category: 'individual', type: 'phone', counselor: '가짜상담사B', emergency: false, absent: false, topic: '면담B' }],
            },
        ];

        const joinedAll = joinBriefingData({
            ispPlans,
            briefingMembers,
            counselorMap: { 가짜상담사A: '회복팀', 가짜상담사B: '증진팀' },
            dateRange: { start: '2026-01-01', end: '2026-12-31' },
            today: new Date(2026, 7, 10),
        });
        assert.equal(joinedAll.length, 2);
        const itemA = joinedAll.find(m => m.registrationNo === '202400000001');
        const itemB = joinedAll.find(m => m.registrationNo === '202600000099');
        assert.ok(itemA && itemB);
        assert.equal(itemA.sessions.length, 1);
        assert.equal(itemB.sessions.length, 1);

        const dereg = ['202600000099'];
        assert.equal(countDeregisteredExclusions(ispPlans, dereg), 1);
        const joinedAfterDereg = joinBriefingData({
            ispPlans,
            briefingMembers,
            counselorMap: { 가짜상담사A: '회복팀', 가짜상담사B: '증진팀' },
            dateRange: { start: '2026-01-01', end: '2026-12-31' },
            today: new Date(2026, 7, 10),
            deregisteredRegNos: dereg,
        });
        assert.equal(joinedAfterDereg.length, 1);
        assert.equal(joinedAfterDereg[0].registrationNo, '202400000001');
    });

    it('(2) 퇴록 후 재등록 회원 유지', async () => {
        const ispFile = makeXlsxFile('5.ISP수립.xlsx', {
            ISP: [
                ISP_HEADER,
                [1, '가짜센터', '202500000010', '가짜재등록', '남', 30, '2026-06-01', '가짜상담사A', '집중관리'],
                [2, '가짜센터', '202500000020', '가짜순수퇴록', '여', 40, '2026-01-10', '가짜상담사A', '유지관리'],
            ],
        });
        const ledgerFile = makeXlsxFile('4.등퇴록대장.xlsx', {
            퇴록_리스트: [
                ['No', '회원명', '퇴록일', '회원등록번호'],
                [1, '가짜재등록', '2026-02-01', '202500000010'],
                [2, '가짜순수퇴록', '2026-03-01', '202500000020'],
            ],
            '기준일 회원수_리스트': [
                ['No', '회원등록번호', '회원명', '성별'],
                [1, '202500000010', '가짜재등록', '남'],
            ],
        });
        const indivFile = makeXlsxFile('1.개별상담.xlsx', {
            개별상담내역: [NEW_INDIVIDUAL_HEADER],
        });

        const result = await analyzeAllFiles([indivFile, RESOURCE_EMPTY(), GENERAL_EMPTY(), ispFile, ledgerFile]);
        assert.equal(result.deregisteredRegNos.includes('202500000010'), false);
        assert.equal(result.deregisteredRegNos.includes('202500000020'), true);
    });

    it('(3) TZ=Asia/Seoul에서 엑셀 직렬 날짜 2026-08-01(46235) 파싱 시 2026-08-01 유지', async () => {
        assert.equal(parseExcelDateKey(46235), '2026-08-01');

        const ispFile = makeXlsxFile('5.ISP수립.xlsx', {
            ISP: [
                ISP_HEADER,
                [1, '가짜센터', '202600000001', '가짜날짜', '남', 28, 46235, '가짜상담사A', '집중관리'],
            ],
        });
        const indivRow = new Array(24).fill('');
        indivRow[0] = 1;
        indivRow[3] = '가짜날짜';
        indivRow[8] = 46235;
        indivRow[14] = '내소';
        indivRow[23] = '가짜상담사A';
        const indivFile = makeXlsxFile('1.개별상담.xlsx', {
            개별상담내역: [NEW_INDIVIDUAL_HEADER, indivRow],
        });

        const result = await analyzeAllFiles([indivFile, RESOURCE_EMPTY(), GENERAL_EMPTY(), ispFile]);
        assert.equal(result.ispPlans[0].establishedDate, '2026-08-01');
        assert.equal(result.briefingMembers[0].sessions[0].date, '2026-08-01');
    });

    it('(4) 구양식(유선, 성명) + 신양식(전화, 회원명) 기간 중복 1회 집계', async () => {
        const oldIndiv = makeXlsxFile('1.개별상담_구양식.xlsx', {
            개별상담: [
                OLD_INDIVIDUAL_HEADER,
                [1, '가짜센터', '가짜상담사A', '2026-08-01', '', '202600000001', '가짜중복', '남', 31, '비응급', '유선', '2026-08-01'],
            ],
        });
        const newRow = new Array(24).fill('');
        newRow[0] = 1;
        newRow[3] = '가짜중복';
        newRow[8] = '2026-08-01';
        newRow[14] = '전화';
        newRow[23] = '가짜상담사A';
        const newIndiv = makeXlsxFile('1.개별상담_신양식.xlsx', {
            개별상담내역: [NEW_INDIVIDUAL_HEADER, newRow],
        });
        const ispFile = makeXlsxFile('5.ISP수립.xlsx', {
            ISP: [
                ISP_HEADER,
                [1, '가짜센터', '202600000001', '가짜중복', '남', 31, '2026-01-15', '가짜상담사A', '집중관리'],
            ],
        });

        const result = await analyzeAllFiles([oldIndiv, newIndiv, RESOURCE_EMPTY(), GENERAL_EMPTY(), ispFile]);
        const indivDiag = result.diagnostics.files.find(f => f.fileLabel === '1.개별상담');
        assert.equal(indivDiag.counted, 1);
        assert.equal(indivDiag.dropDuplicate, 1);
        assert.equal(result.briefingMembers[0].sessions.length, 1);
    });

    it('(5) role: user 조회 시 협진 세션 유지 및 재업로드 시 briefingComments 보존', () => {
        const rawData = {
            counselorPerformance: [
                { counselorName: '가짜우리팀', department: '회복팀' },
                { counselorName: '가짜타팀', department: '증진팀' },
            ],
            memberPerformance: [],
            ispExpiringMembers: [],
            ispPlans: [
                { registrationNo: '202600000001', normalizedRegistrationNo: '202600000001', memberName: '가짜협진회원', registrant: '가짜우리팀' },
                { registrationNo: '202600000002', normalizedRegistrationNo: '202600000002', memberName: '가짜타팀회원', registrant: '가짜타팀' },
            ],
            briefingMembers: [
                {
                    memberName: '가짜협진회원',
                    normalizedName: '가짜협진회원',
                    mainCounselor: '가짜타팀',
                    department: '증진팀',
                    sessions: [
                        { date: '2026-08-01', counselor: '가짜타팀', category: 'individual', type: 'inOffice', emergency: false, absent: false, topic: '협진' },
                        { date: '2026-08-02', counselor: '가짜우리팀', category: 'individual', type: 'phone', counselor2: '', emergency: false, absent: false, topic: '본팀' },
                    ],
                },
                {
                    memberName: '가짜타팀회원',
                    normalizedName: '가짜타팀회원',
                    mainCounselor: '가짜타팀',
                    department: '증진팀',
                    sessions: [
                        { date: '2026-08-03', counselor: '가짜타팀', category: 'individual', type: 'inOffice', emergency: false, absent: false, topic: '타팀전용' },
                    ],
                },
            ],
        };

        const filtered = filterAnalysisForUser(rawData, {
            role: 'user',
            userTeam: '회복팀',
            users: [{ name: '가짜우리팀', team: '회복팀' }, { name: '가짜타팀', team: '증진팀' }],
            settings: { teams: [{ name: '회복팀' }, { name: '증진팀' }], subTeamParent: '', subTeams: [] },
        });
        assert.equal(filtered.ispPlans.length, 1);
        assert.equal(filtered.ispPlans[0].memberName, '가짜협진회원');
        assert.equal(filtered.briefingMembers.length, 1);
        assert.equal(filtered.briefingMembers[0].memberName, '가짜협진회원');
        assert.equal(filtered.briefingMembers[0].sessions.length, 2);

        const existingWithComments = {
            ...rawData,
            briefingComments: {
                'reg:202600000001': [{ id: 'c1', text: '가짜 수퍼비전 코멘트', author: '가짜우리팀', createdAt: '2026-08-01', updatedAt: '2026-08-01' }],
            },
        };
        const merged = mergeAnalysisComments(existingWithComments, { ...rawData });
        assert.equal(merged.briefingComments['reg:202600000001'].length, 1);
        assert.equal(merged.briefingComments['reg:202600000001'][0].text, '가짜 수퍼비전 코멘트');
    });

    it('(6) 풀브리핑 대상자 정렬: 최근 ISP가 위, 횟수 많은 옛 ISP는 아래, ISP 없음은 맨 뒤, 동률은 안정 정렬', () => {
        const ispPlans = [
            {
                registrationNo: '202400000101',
                normalizedRegistrationNo: '202400000101',
                memberName: '박○○',
                normalizedName: '박○○',
                managementCategory: '집중관리',
                establishedDate: '2024-03-01',
                registrant: '윤○○',
            },
            {
                registrationNo: '202400000101',
                normalizedRegistrationNo: '202400000101',
                memberName: '박○○',
                normalizedName: '박○○',
                managementCategory: '집중관리',
                establishedDate: '2024-09-01',
                registrant: '윤○○',
            },
            {
                registrationNo: '202400000101',
                normalizedRegistrationNo: '202400000101',
                memberName: '박○○',
                normalizedName: '박○○',
                managementCategory: '집중관리',
                establishedDate: '2025-04-01',
                registrant: '윤○○',
            },
            {
                registrationNo: '202400000101',
                normalizedRegistrationNo: '202400000101',
                memberName: '박○○',
                normalizedName: '박○○',
                managementCategory: '집중관리',
                establishedDate: '2026-04-10',
                registrant: '윤○○',
            },
            {
                registrationNo: '202600000102',
                normalizedRegistrationNo: '202600000102',
                memberName: '정○○',
                normalizedName: '정○○',
                managementCategory: '유지관리',
                establishedDate: '2026-10-15',
                registrant: '윤○○',
            },
            {
                registrationNo: '202600000103',
                normalizedRegistrationNo: '202600000103',
                memberName: '강○○',
                normalizedName: '강○○',
                managementCategory: '집중관리',
                establishedDate: '2026-10-15',
                registrant: '윤○○',
            },
            {
                registrationNo: '202600000104',
                normalizedRegistrationNo: '202600000104',
                memberName: '김○○',
                normalizedName: '김○○',
                managementCategory: '유지관리',
                establishedDate: '2026-12-05',
                registrant: '윤○○',
            },
        ];

        const briefingMembers = [
            {
                registrationNo: '202600000104',
                normalizedRegistrationNo: '202600000104',
                memberName: '김○○',
                normalizedName: '김○○',
                mainCounselor: '윤○○',
                department: '회복팀',
                sessions: [
                    { date: '2026-12-06', category: 'individual', type: 'inOffice', counselor: '윤○○', emergency: false, absent: false, topic: '면담' },
                ],
            },
            {
                registrationNo: '202600000105',
                normalizedRegistrationNo: '202600000105',
                memberName: '최○○',
                normalizedName: '최○○',
                mainCounselor: '윤○○',
                department: '회복팀',
                sessions: [
                    { date: '2026-12-10', category: 'individual', type: 'phone', counselor: '윤○○', emergency: false, absent: false, topic: '전화' },
                ],
            },
            {
                registrationNo: '202600000106',
                normalizedRegistrationNo: '202600000106',
                memberName: '한○○',
                normalizedName: '한○○',
                mainCounselor: '윤○○',
                department: '회복팀',
                sessions: [
                    { date: '2026-12-11', category: 'individual', type: 'phone', counselor: '윤○○', emergency: false, absent: false, topic: '전화' },
                ],
            },
        ];

        const joined = joinBriefingData({
            ispPlans,
            briefingMembers,
            counselorMap: { '윤○○': '회복팀' },
            dateRange: { start: '2026-01-01', end: '2026-12-31' },
            today: new Date(2026, 11, 15),
        });

        assert.deepEqual(
            joined.map(m => m.memberName),
            ['김○○', '정○○', '강○○', '박○○', '최○○', '한○○']
        );
        assert.equal(joined[0].establishedDate, '2026-12-05');
        assert.equal(joined[3].planHistory.length, 4);
        assert.equal(joined[3].establishedDate, '2026-04-10');
        assert.equal(joined[4].establishedDate, '');
        assert.equal(joined[5].establishedDate, '');
    });
});
