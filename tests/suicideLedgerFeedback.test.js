import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as XLSXNamespace from 'xlsx-js-style';
import { hashPassword } from '../server/auth/passwordHash.js';
import {
    SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    SUICIDE_DEFAULT_HIDDEN_COLUMNS,
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    SUICIDE_EXCEL_COLUMNS,
    SUICIDE_EXCEL_DEFAULT_REGIONS,
    SUICIDE_OFFICIAL_EXCEL_COLUMNS,
    buildMultiCellPastePatches,
    buildRegionOptionList,
    collectSuicideColumnFilterOptions,
    computeSuicideAbsenceStatus,
    filterSuicideExcelRecords,
    formatSuicideDisposalProof,
    getExcelCellDisplayValue,
    isCellEditable,
    normalizeSuicideDisposalProofMethods,
    normalizeSuicideHiddenColumns,
    parseExcelCellInputToPatch,
    parseStoredSuicideHiddenColumns,
    parseTsvClipboard,
    resolveSuicideDisplayCode,
    resolveVisibleSuicideColumns,
} from '../shared/suicideExcelDomain.js';
import {
    buildSuicideExcelBuffer,
    buildSuicideSelectedColumnsExcelBuffer,
} from '../shared/suicideExcelWorkbook.js';

const XLSX = XLSXNamespace.default || XLSXNamespace;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const ICHEON_TOWN_NAMES = [
    '호법',
    '마장',
    '중리',
    '관고',
    '대월',
    '백사',
    '창전',
    '신둔',
    '부발',
    '모가',
    '증포',
    '아미(부발)',
    '장호원',
    '율면',
    '설성',
];

async function buildModalAndTableHarness(stubRegions = ['창전동', '중리동']) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-feedback-ui-'));
    const reactUrl = import.meta.resolve('react');
    const lucideUrl = import.meta.resolve('lucide-react');
    const lodashUrl = import.meta.resolve('lodash');

    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true });
    for (const sharedFile of fs.readdirSync(path.join(repoRoot, 'shared'))) {
        if (sharedFile.endsWith('.js')) {
            fs.copyFileSync(
                path.join(repoRoot, 'shared', sharedFile),
                path.join(tmpDir, 'shared', sharedFile.replace(/\.js$/, '.mjs')),
            );
        }
    }

    const stubs = {
        'services/orgConfig.mjs': `
            export const getRegions = () => ${JSON.stringify(stubRegions)};
            export const getTeams = () => ['증진팀', '회복팀', '자살예방센터'];
            export const getOrgConfig = () => ({ suicideAccessScope: 'suicide_team', anonymizeDestroyedSuicide: false });
        `,
        'components/common/document-modal/DocumentAttachmentModal.mjs': `
            export default function DocumentAttachmentModal() { return null; }
        `,
    };
    for (const [relStub, code] of Object.entries(stubs)) {
        const stubPath = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(stubPath), { recursive: true });
        fs.writeFileSync(stubPath, code);
    }

    const compileTs = (relPath) => {
        const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
        const { outputText } = ts.transpileModule(src, {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React,
            },
        });
        const rewritten = outputText
            .replace(/from\s+['"]react['"]/g, `from '${reactUrl}'`)
            .replace(/from\s+['"]lucide-react['"]/g, `from '${lucideUrl}'`)
            .replace(/from\s+['"]lodash['"]/g, `from '${lodashUrl}'`)
            .replace(/from\s+['"](\.[^'"]+)['"]/g, (_, spec) => `from '${spec.endsWith('.mjs') ? spec : `${spec}.mjs`}'`);
        const outPath = path.join(tmpDir, relPath.replace(/\.(ts|tsx)$/, '.mjs'));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, rewritten);
        return outPath;
    };

    compileTs('types.ts');
    compileTs('constants.ts');
    compileTs('utils/date.ts');
    compileTs('utils/clientIdentity.ts');
    compileTs('utils/suicideAttempterNoteDraft.ts');
    const formModalPath = compileTs('components/suicideAttempters/SuicideAttempterFormModal.tsx');
    const tablePath = compileTs('components/suicideAttempters/SuicideAttempterTable.tsx');

    const [formModalMod, tableMod] = await Promise.all([
        import(pathToFileURL(formModalPath).href),
        import(pathToFileURL(tablePath).href),
    ]);

    return {
        SuicideAttempterFormModal: formModalMod.default,
        SuicideAttempterTable: tableMod.default,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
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

describe('자살시도자 관리 직원 요청 5건 회귀 검증', () => {
    it('1) 번호 하나로: 표는 고유번호 열 하나만 기본 표시하고 sn이 비거나 공백이면 uid(의뢰번호)로 폴백하며 공식 엑셀 A~R은 유지한다', () => {
        assert.equal(SUICIDE_EXCEL_COLUMNS.some((c) => c.key === 'rowNumber'), false);
        assert.equal(SUICIDE_EXCEL_COLUMNS[0].key, 'code');
        assert.equal(SUICIDE_EXCEL_COLUMNS[0].label, '고유번호');

        const withCustomSn = { uid: '2026-001', sn: '2026-A77' };
        const withEmptySn = { uid: '2026-002', sn: '' };
        const withSpacesSn = { uid: '2026-003', sn: '   ' };
        const withMissingSn = { uid: '2026-004' };

        assert.equal(resolveSuicideDisplayCode(withCustomSn), '2026-A77');
        assert.equal(resolveSuicideDisplayCode(withEmptySn), '2026-002');
        assert.equal(resolveSuicideDisplayCode(withSpacesSn), '2026-003');
        assert.equal(resolveSuicideDisplayCode(withMissingSn), '2026-004');

        assert.equal(getExcelCellDisplayValue(withSpacesSn, 'code'), '2026-003');

        const wbBytes = buildSuicideExcelBuffer({
            records: [
                { ...withCustomSn, receiptDate: '2026-05-01', requestAgency: '경찰', name: '김○○', processingStatus: '처리중' },
                { ...withSpacesSn, receiptDate: '2026-05-02', requestAgency: '소방', name: '박○○', processingStatus: '서비스동의' },
            ],
            year: '2026',
        });
        const wb = XLSX.read(wbBytes, { type: 'array', cellFormula: true });
        const ws = wb.Sheets['2026년 경찰, 소방 의뢰자'];
        const headers = SUICIDE_OFFICIAL_EXCEL_COLUMNS.map((_, idx) => ws[XLSX.utils.encode_cell({ r: 1, c: idx })]?.v);
        assert.deepEqual(headers, [
            '번호', '고유번호', '의뢰기관', '정보취득일', '접수일자', '월', 'PIC', '이름', '성별',
            '생년월일', '연령', '정보제공대상', '처리구분', '파기사유', '개입현황', '등록여부', '지역', '담당자',
        ]);
        assert.equal(ws.B3?.v, '2026-A77');
        assert.equal(ws.B4?.v, '2026-003');
    });

    it('2) 의뢰자 정보 선택 표시·출력: 의뢰기관·의뢰자정보는 기본 숨김이고 저장값 복원 및 선택 열 엑셀 출력에 동일하게 반영된다', () => {
        assert.deepEqual(SUICIDE_DEFAULT_HIDDEN_COLUMNS, ['requestAgency', 'requesterInfo']);
        assert.deepEqual(parseStoredSuicideHiddenColumns(null), ['requestAgency', 'requesterInfo']);
        assert.deepEqual(parseStoredSuicideHiddenColumns('broken-json'), ['requestAgency', 'requesterInfo']);
        assert.deepEqual(parseStoredSuicideHiddenColumns(JSON.stringify([])), []);
        assert.deepEqual(
            normalizeSuicideHiddenColumns(['code', 'name', 'requesterInfo', 'unknownCol']),
            ['requesterInfo'],
        );

        const defaultVisible = resolveVisibleSuicideColumns();
        assert.equal(defaultVisible.some((c) => c.key === 'requestAgency'), false);
        assert.equal(defaultVisible.some((c) => c.key === 'requesterInfo'), false);

        const withoutPic = resolveVisibleSuicideColumns(['requestAgency', 'requesterInfo', 'pic']);
        const codeCol = withoutPic.find((c) => c.key === 'code');
        const nameCol = withoutPic.find((c) => c.key === 'name');
        assert.equal(codeCol?.stickyLeft, 0);
        assert.equal(nameCol?.stickyLeft, codeCol?.px);

        const sampleRows = [
            {
                uid: '2026-011',
                sn: '',
                requestAgency: '경찰',
                requesterInfo: '최○○ 경사 010-0000-1111',
                receiptDate: '2026-06-10',
                privacyAcquisitionDate: '2026-06-10',
                pic: '26-61001',
                name: '김○○',
                gender: '여성',
                birthDate: '1992-04-10',
                infoTarget: '자살시도자',
                processingStatus: '서비스동의',
                region: '타지역',
                assignee: '상담○○',
                absenceStartDate: '2026-06-01',
                absenceCompletedCount: 4,
            },
            {
                uid: '2026-012',
                sn: '2026-012',
                requestAgency: '소방',
                requesterInfo: '이○○ 대원',
                receiptDate: '2026-06-12',
                privacyAcquisitionDate: '2026-06-12',
                pic: '26-61002',
                name: '정○○',
                gender: '남성',
                birthDate: '1985-01-20',
                infoTarget: '자살시도자',
                processingStatus: '개인정보파기',
                disposalReason: '서비스거부',
                disposalProofMethods: ['전화 확인', '기타'],
                disposalProofOther: '녹취록 확인',
                region: '',
                assignee: '상담○○',
            },
        ];

        const hiddenExportBytes = buildSuicideSelectedColumnsExcelBuffer({
            records: sampleRows,
            year: '2026',
            hiddenColumns: SUICIDE_DEFAULT_HIDDEN_COLUMNS,
            anonymizeDestroyed: true,
            referenceDate: '2026-06-11',
        });
        const hiddenWb = XLSX.read(hiddenExportBytes, { type: 'array' });
        const hiddenWs = hiddenWb.Sheets['2026년 자살시도자 선택열'];
        const hiddenRange = XLSX.utils.decode_range(hiddenWs['!ref']);
        const hiddenHeaders = [];
        for (let c = 0; c <= hiddenRange.e.c; c++) {
            hiddenHeaders.push(hiddenWs[XLSX.utils.encode_cell({ r: 1, c })]?.v);
        }
        assert.equal(hiddenHeaders.includes('의뢰기관'), false);
        assert.equal(hiddenHeaders.includes('의뢰자 정보'), false);
        assert.equal(hiddenHeaders.includes('고유번호'), true);
        assert.equal(hiddenHeaders.includes('부재 개입'), true);
        assert.equal(hiddenHeaders.includes('파기 증빙자료'), true);

        const nameColIdx = hiddenHeaders.indexOf('이름');
        const codeColIdx = hiddenHeaders.indexOf('고유번호');
        const proofColIdx = hiddenHeaders.indexOf('파기 증빙자료');
        assert.equal(hiddenWs[XLSX.utils.encode_cell({ r: 2, c: codeColIdx })]?.v, '2026-011');
        assert.equal(hiddenWs[XLSX.utils.encode_cell({ r: 2, c: nameColIdx })]?.v, '김○○');
        assert.equal(hiddenWs[XLSX.utils.encode_cell({ r: 3, c: nameColIdx })]?.v, '');
        assert.equal(
            hiddenWs[XLSX.utils.encode_cell({ r: 3, c: proofColIdx })]?.v,
            '전화 확인, 기타(녹취록 확인)',
        );

        const shownExportBytes = buildSuicideSelectedColumnsExcelBuffer({
            records: sampleRows,
            year: '2026',
            hiddenColumns: [],
            anonymizeDestroyed: false,
            referenceDate: '2026-06-11',
        });
        const shownWb = XLSX.read(shownExportBytes, { type: 'array' });
        const shownWs = shownWb.Sheets['2026년 자살시도자 선택열'];
        const shownRange = XLSX.utils.decode_range(shownWs['!ref']);
        const shownHeaders = [];
        for (let c = 0; c <= shownRange.e.c; c++) {
            shownHeaders.push(shownWs[XLSX.utils.encode_cell({ r: 1, c })]?.v);
        }
        assert.equal(shownHeaders.includes('의뢰기관'), true);
        assert.equal(shownHeaders.includes('의뢰자 정보'), true);
        const requesterColIdx = shownHeaders.indexOf('의뢰자 정보');
        assert.equal(
            shownWs[XLSX.utils.encode_cell({ r: 2, c: requesterColIdx })]?.v,
            '최○○ 경사 010-0000-1111',
        );
    });

    it('3) 부재자 개입 관리: 기본 12회·30일 기준으로 회차·경과일·남은일(D-day)·기간 지남·완료 상태를 계산하고 옛 데이터와 호환된다', () => {
        assert.equal(SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT, 12);
        assert.equal(SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS, 30);

        const legacyRow = { uid: '2026-100', name: '김○○', processingStatus: '처리중' };
        const legacyStatus = computeSuicideAbsenceStatus(legacyRow, '2026-12-18');
        assert.equal(legacyStatus.hasAbsenceTracking, false);
        assert.equal(legacyStatus.status, 'none');
        assert.equal(legacyStatus.summaryText, '');

        const activeRow = {
            uid: '2026-101',
            name: '박○○',
            absenceStartDate: '2026-12-08',
            absenceCompletedCount: 5,
        };
        const activeStatus = computeSuicideAbsenceStatus(activeRow, '2026-12-18');
        assert.equal(activeStatus.hasAbsenceTracking, true);
        assert.equal(activeStatus.progressText, '5/12');
        assert.equal(activeStatus.elapsedDays, 10);
        assert.equal(activeStatus.remainingDays, 20);
        assert.equal(activeStatus.dDayText, 'D-20');
        assert.equal(activeStatus.status, 'active');
        assert.match(activeStatus.summaryText, /5\/12/);
        assert.match(activeStatus.summaryText, /10일 경과/);
        assert.match(activeStatus.summaryText, /D-20 \(20일 남음\)/);

        const overdueRow = {
            uid: '2026-102',
            name: '이○○',
            absenceStartDate: '2026-11-15',
            absenceCompletedCount: 7,
        };
        const overdueStatus = computeSuicideAbsenceStatus(overdueRow, '2026-12-18');
        assert.equal(overdueStatus.elapsedDays, 33);
        assert.equal(overdueStatus.remainingDays, -3);
        assert.equal(overdueStatus.dDayText, 'D+3');
        assert.equal(overdueStatus.status, 'overdue');
        assert.equal(overdueStatus.statusLabel, '기간 지남');
        assert.match(overdueStatus.summaryText, /기간 지남/);

        const completedRow = {
            uid: '2026-103',
            name: '최○○',
            absenceStartDate: '2026-11-10',
            absenceTargetCount: 12,
            absenceCompletedCount: 12,
            absencePeriodDays: 30,
        };
        const completedStatus = computeSuicideAbsenceStatus(completedRow, '2026-12-18');
        assert.equal(completedStatus.status, 'completed');
        assert.equal(completedStatus.statusLabel, '완료');
        assert.match(completedStatus.summaryText, /12\/12 · 완료/);

        const rows = [legacyRow, activeRow, overdueRow, completedRow];
        const filterOpts = collectSuicideColumnFilterOptions(rows, 'absenceIntervention', {}, false, '2026-12-18');
        assert.ok(filterOpts.some((o) => o.value === '진행중' && o.count === 1));
        assert.ok(filterOpts.some((o) => o.value === '기간 지남' && o.count === 1));
        assert.ok(filterOpts.some((o) => o.value === '완료' && o.count === 1));

        const overdueFiltered = filterSuicideExcelRecords(
            rows,
            { absenceIntervention: { selectedValues: ['기간 지남'] } },
            false,
            '2026-12-18',
        );
        assert.deepEqual(
            overdueFiltered.map((e) => e.record.uid),
            ['2026-102'],
        );
    });

    it('4) 파기 증빙자료: 개인정보파기 행에서만 6종 상수 다중 선택과 기타 자유 입력이 활성·표시되고 파기가 아닌 행에서는 숨김·비활성화된다', async () => {
        assert.deepEqual(SUICIDE_DISPOSAL_PROOF_OPTIONS, [
            '전화 확인',
            '문자·메신저',
            '우편',
            '방문',
            '공문',
            '기타',
        ]);
        assert.deepEqual(
            normalizeSuicideDisposalProofMethods(['기타', '전화 확인', '전화 확인', '']),
            ['전화 확인', '기타'],
        );

        const destroyedRow = {
            uid: '2026-201',
            sn: '2026-201',
            name: '김○○',
            age: 40,
            gender: '남성',
            receiptDate: '2026-12-01',
            privacyAcquisitionDate: '2026-12-01',
            requestAgency: '경찰',
            processingStatus: '개인정보파기',
            disposalReason: '서비스거부',
            interventionStatus: '일반상담(미등록)',
            disposalProofMethods: ['전화 확인', '문자·메신저', '기타'],
            disposalProofOther: '본인 문자 회신 캡처',
            assignee: '박○○',
            team: '자살예방센터',
            notes: [],
            attachments: [],
        };
        const activeRow = {
            ...destroyedRow,
            uid: '2026-202',
            processingStatus: '처리중',
        };

        assert.equal(isCellEditable(destroyedRow, 'disposalProof', true), true);
        assert.equal(isCellEditable(activeRow, 'disposalProof', false), false);
        assert.equal(
            formatSuicideDisposalProof(destroyedRow),
            '전화 확인, 문자·메신저, 기타(본인 문자 회신 캡처)',
        );
        assert.equal(formatSuicideDisposalProof(activeRow), '');

        assert.equal(parseExcelCellInputToPatch(destroyedRow, 'processingStatus', '서비스동의'), null);
        const undoPatch = parseExcelCellInputToPatch(destroyedRow, 'processingStatus', '서비스동의', {
            isAdmin: true,
        });
        assert.deepEqual(undoPatch, {
            processingStatus: '서비스동의',
            disposalReason: '',
            disposalProofMethods: [],
            disposalProofOther: '',
        });

        const harness = await buildModalAndTableHarness();
        try {
            const staff = { id: 'u1', name: '박○○', team: '자살예방센터', role: 'user', status: 'active' };
            const destroyedModalHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: destroyedRow,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [destroyedRow],
                    currentUser: staff,
                    showToast: () => {},
                    users: [staff],
                }),
            );
            assert.match(destroyedModalHtml, /data-testid="modal-disposal-proof-section"/);
            for (const opt of SUICIDE_DISPOSAL_PROOF_OPTIONS) {
                assert.ok(destroyedModalHtml.includes(opt), `Expected proof option ${opt} in modal`);
            }
            assert.match(destroyedModalHtml, /data-testid="modal-proof-other-input"/);
            assert.match(destroyedModalHtml, /본인 문자 회신 캡처/);
            assert.match(destroyedModalHtml, /미동의\/미연계 사유/);

            const nonDestroyedModalHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: activeRow,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [activeRow],
                    currentUser: staff,
                    showToast: () => {},
                    users: [staff],
                }),
            );
            assert.doesNotMatch(nonDestroyedModalHtml, /data-testid="modal-disposal-proof-section"/);
        } finally {
            harness.cleanup();
        }
    });

    it('5) 이천시 지역 버그 방지: 기본 지역 목록·신규 입력·붙여넣기·편집 폴백 어디에서도 이천시 지역이 자동 주입되지 않고 빈 지역과 타지역 값을 그대로 유지한다', async () => {
        for (const town of ICHEON_TOWN_NAMES) {
            assert.equal(
                SUICIDE_EXCEL_DEFAULT_REGIONS.includes(town),
                false,
                `SUICIDE_EXCEL_DEFAULT_REGIONS must not hardcode Icheon town ${town}`,
            );
            assert.equal(
                buildRegionOptionList([]).includes(town),
                false,
                `buildRegionOptionList([]) must not inject Icheon town ${town}`,
            );
            assert.equal(
                buildRegionOptionList(['영통구', '팔달구']).includes(town),
                false,
                `buildRegionOptionList for non-Icheon center must not inject Icheon town ${town}`,
            );
        }
        assert.deepEqual(buildRegionOptionList(['영통구', '팔달구']), ['영통구', '팔달구', '기타']);

        const picIdx = SUICIDE_EXCEL_COLUMNS.findIndex((c) => c.key === 'pic');
        const pastePlan = buildMultiCellPastePatches({
            records: [],
            startRowIndex: 0,
            startColumnIndex: picIdx,
            matrix: parseTsvClipboard('26-90001\n26-90002'),
        });
        assert.equal(pastePlan.newRows.length, 2);
        assert.equal(pastePlan.newRows[0].region, '');
        assert.equal(pastePlan.newRows[1].region, '');

        const harness = await buildModalAndTableHarness(['창전동', '중리동']);
        try {
            const staff = { id: 'u1', name: '박○○', team: '자살예방센터', role: 'user', status: 'active' };

            const blankNewHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: false,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [],
                    currentUser: staff,
                    showToast: () => {},
                    users: [staff],
                }),
            );
            const regionSelectMatch = blankNewHtml.match(
                /<select[^>]*name="region"[^>]*>([\s\S]*?)<\/select>/,
            );
            assert.ok(regionSelectMatch, 'Expected region select in modal');
            assert.match(regionSelectMatch[1], /<option value="" selected=""/);
            assert.doesNotMatch(regionSelectMatch[1], /<option value="창전동" selected=""/);

            const emptyRegionRecord = {
                uid: '2026-301',
                sn: '',
                name: '이○○',
                age: 29,
                gender: '여성',
                receiptDate: '2026-12-10',
                privacyAcquisitionDate: '2026-12-10',
                requestAgency: '경찰',
                region: '',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                assignee: '박○○',
                team: '자살예방센터',
                notes: [],
                attachments: [],
            };
            const outOfAreaRecord = {
                ...emptyRegionRecord,
                uid: '2026-302',
                name: '윤○○',
                region: '타지역(수원시)',
            };

            const editEmptyHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: emptyRegionRecord,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [emptyRegionRecord],
                    currentUser: staff,
                    showToast: () => {},
                    users: [staff],
                }),
            );
            const emptySelectMatch = editEmptyHtml.match(
                /<select[^>]*name="region"[^>]*>([\s\S]*?)<\/select>/,
            );
            assert.ok(emptySelectMatch);
            assert.match(emptySelectMatch[1], /<option value="" selected=""/);
            assert.doesNotMatch(emptySelectMatch[1], /<option value="창전동" selected=""/);

            const editOutOfAreaHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterFormModal, {
                    isOpen: true,
                    isEditing: true,
                    referralData: outOfAreaRecord,
                    onClose: () => {},
                    onSubmit: () => {},
                    allReferrals: [outOfAreaRecord],
                    currentUser: staff,
                    showToast: () => {},
                    users: [staff],
                }),
            );
            const outSelectMatch = editOutOfAreaHtml.match(
                /<select[^>]*name="region"[^>]*>([\s\S]*?)<\/select>/,
            );
            assert.ok(outSelectMatch);
            assert.match(outSelectMatch[1], /<option value="타지역\(수원시\)" selected="">타지역\(수원시\)<\/option>/);

            const tableHtml = renderToStaticMarkup(
                React.createElement(harness.SuicideAttempterTable, {
                    data: [emptyRegionRecord, outOfAreaRecord],
                    onEdit: () => {},
                    onOpenNotes: () => {},
                    selectedIds: new Set(),
                    onToggleSelect: () => {},
                    onToggleSelectAll: () => {},
                    onOpenAttachments: () => {},
                    users: [staff],
                }),
            );
            assert.doesNotMatch(tableHtml, /지역미상/);
            assert.doesNotMatch(tableHtml, /창전동/);
            assert.match(tableHtml, /타지역\(수원시\)/);
        } finally {
            harness.cleanup();
        }
    });

    it('6) API 서버 왕복 호환: 부재 개입 필드·파기 증빙 배열·빈 지역/타지역 값이 등록·패치·요약 조회에서 손실 없이 유지된다', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-feedback-api-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const adminPass = 'TestPass!2026';
        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify([
                {
                    id: 'sa_admin',
                    username: 'sa_admin',
                    name: '박○○',
                    password: hashPassword(adminPass),
                    role: 'admin',
                    status: 'active',
                    team: '자살예방센터',
                },
            ]),
        );
        fs.writeFileSync(
            path.join(dataDir, 'OrgSettings.json'),
            JSON.stringify({
                orgName: '테스트센터',
                orgShortName: '테스트',
                setupCompleted: true,
                teams: [{ name: '자살예방센터', code: 'JY' }],
                regions: ['팔달구', '영통구'],
                suicideAccessScope: 'suicide_team',
                anonymizeDestroyedSuicide: false,
            }),
        );
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), '[]');
        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify([
                {
                    uid: '2026-001',
                    name: '김○○',
                    age: 35,
                    gender: '여성',
                    birthDate: '1991-03-04',
                    receiptDate: '2026-12-01',
                    privacyAcquisitionDate: '2026-12-01',
                    requestAgency: '경찰',
                    processingStatus: '처리중',
                    registrationStatus: '미등록',
                    region: '',
                    assignee: '박○○',
                    notes: [],
                    attachments: [],
                },
            ]),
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
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const baseUrl = `http://127.0.0.1:${port}`;
            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'sa_admin', password: adminPass }),
            });
            assert.equal(loginRes.status, 200);
            const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

            const patchAbsence = await fetch(`${baseUrl}/api/suicideattempters/2026-001`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({
                    absenceStartDate: '2026-12-05',
                    absenceTargetCount: 12,
                    absenceCompletedCount: 4,
                    absencePeriodDays: 30,
                    processingStatus: '개인정보파기',
                    disposalReason: '부재',
                    disposalProofMethods: ['전화 확인', '우편', '기타'],
                    disposalProofOther: '등기 반송 확인',
                    version: 1,
                }),
            });
            assert.equal(patchAbsence.status, 200);
            const patchedBody = await patchAbsence.json();
            assert.equal(patchedBody.record.absenceCompletedCount, 4);
            assert.deepEqual(patchedBody.record.disposalProofMethods, ['전화 확인', '우편', '기타']);
            assert.equal(patchedBody.record.region, '');

            const summaryRes = await fetch(`${baseUrl}/api/suicideattempters?view=summary`, {
                headers: { Cookie: cookie },
            });
            assert.equal(summaryRes.status, 200);
            const summaryList = await summaryRes.json();
            assert.equal(summaryList.length, 1);
            assert.equal(summaryList[0].absenceStartDate, '2026-12-05');
            assert.equal(summaryList[0].absenceCompletedCount, 4);
            assert.deepEqual(summaryList[0].disposalProofMethods, ['전화 확인', '우편', '기타']);
            assert.equal(summaryList[0].disposalProofOther, '등기 반송 확인');
            assert.equal(summaryList[0].region, '');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
