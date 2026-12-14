import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as XLSXNamespace from 'xlsx-js-style';
import { strFromU8, unzipSync } from 'fflate';
import { hashPassword, isPasswordHash } from '../server/auth/passwordHash.js';
import {
    SUICIDE_EMPTY_FILTER_LABEL,
    SUICIDE_EXCEL_AGENCIES,
    SUICIDE_EXCEL_COLUMNS,
    SUICIDE_EXCEL_TARGETS,
    SUICIDE_MASKED_NAME_LABEL,
    SUICIDE_OFFICIAL_EXCEL_COLUMNS,
    buildMultiCellPastePatches,
    buildReferralTransferPrefillFromSuicide,
    collectSuicideColumnFilterOptions,
    computeSuicideMonthlyStats,
    deriveAgeFromBirthDate,
    filterSuicideExcelRecords,
    getActiveSuicideFilterColumns,
    getExcelCellDisplayValue,
    parseExcelCellInputToPatch,
    parseTsvClipboard,
    resolveSuicideGridEscapeAction,
} from '../shared/suicideExcelDomain.js';
import { suicideShareTokenFromSearch } from '../shared/suicideAccess.js';
import {
    buildSuicideExcelBuffer,
    buildSuicideExcelSheetName,
} from '../shared/suicideExcelWorkbook.js';

const XLSX = XLSXNamespace.default || XLSXNamespace;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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

async function loginCookie(baseUrl, username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];
    assert.ok(cookie, 'Expected session cookie');
    return cookie;
}

describe('Suicide Excel Grid Domain, Monthly Stats, and Excel Formula Workbook', () => {
    it('supports PIC editing/overwriting, multi-cell TSV paste, and matches monthly stats with Excel workbook formulas', () => {
        const existingRow = {
            uid: '2026-001',
            sn: '2026-001',
            requestAgency: '경찰',
            privacyAcquisitionDate: '2026-03-02',
            receiptDate: '2026-03-02',
            pic: 'PIC-260300',
            name: '김○○',
            gender: '남성',
            birthDate: '1990-05-10',
            age: 36,
            infoTarget: '자살시도자',
            processingStatus: '처리중',
            disposalReason: '',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '창전',
            assignee: '박○○',
        };

        const picColDef = SUICIDE_EXCEL_COLUMNS.find((c) => c.key === 'pic');
        assert.ok(picColDef && picColDef.placeholder && picColDef.placeholder.includes('고유번호'));

        const picPatch = parseExcelCellInputToPatch(existingRow, 'pic', '26-10302', {
            anonymizeDestroyed: false,
            eligibleAssignees: ['박○○', '최○○'],
        });
        assert.deepEqual(picPatch, { pic: '26-10302' });

        const birthPatch = parseExcelCellInputToPatch(existingRow, 'birthDate', '19860415', {
            referenceDate: '2026-12-14',
        });
        assert.deepEqual(birthPatch, { birthDate: '1986-04-15', age: 40 });

        const invalidAssignee = parseExcelCellInputToPatch(existingRow, 'assignee', '외부인○○', {
            eligibleAssignees: ['박○○', '최○○'],
        });
        assert.ok(invalidAssignee && invalidAssignee.error);

        const tsv = [
            '소방\t2026-03-05\t2026-03-05\t3\t26-10305\t김○○\t여\t1992-08-10\t34\t자살시도자가족\t서비스동의\t\t등록(자살위기지원서비스)\t등록\t중리\t박○○',
            '경찰\t2026-04-12\t2026-04-12\t4\t26-10412\t윤○○\t남\t1975-11-20\t51\t자살유족\t개인정보파기\t서비스거부\t일반상담\t미등록\t부발\t최○○',
        ].join('\n');
        const matrix = parseTsvClipboard(tsv);
        assert.equal(matrix.length, 2);

        const pastePlan = buildMultiCellPastePatches({
            records: [existingRow],
            startRowIndex: 0,
            startColumnIndex: 2,
            matrix,
            anonymizeDestroyed: false,
            eligibleAssignees: ['박○○', '최○○'],
        });
        assert.equal(pastePlan.errors.length, 0);
        assert.equal(pastePlan.rowPatches.length, 1);
        assert.equal(pastePlan.rowPatches[0].patch.requestAgency, '소방');
        assert.equal(pastePlan.rowPatches[0].patch.pic, '26-10305');
        assert.equal(pastePlan.rowPatches[0].patch.gender, '여성');
        assert.equal(pastePlan.rowPatches[0].patch.infoTarget, '자살시도자 가족');
        assert.equal(pastePlan.rowPatches[0].patch.interventionStatus, '자살위기지원서비스(등록_미등록)');
        assert.equal(pastePlan.newRows.length, 1);
        assert.equal(pastePlan.newRows[0].requestAgency, '경찰');
        assert.equal(pastePlan.newRows[0].name, '윤○○');
        assert.equal(pastePlan.newRows[0].disposalReason, '서비스거부');

        const updatedFirst = { ...existingRow, ...pastePlan.rowPatches[0].patch };
        const addedSecond = { uid: '2026-002', sn: '2026-002', ...pastePlan.newRows[0] };
        const recordsForStats = [updatedFirst, addedSecond];
        const staffUsers = [
            { name: '박○○', team: '자살예방센터', role: 'user', status: 'active' },
            { name: '최○○', team: '자살예방센터', role: 'user', status: 'active' },
        ];

        const stats = computeSuicideMonthlyStats({
            records: recordsForStats,
            year: '2026',
            users: staffUsers,
            suicideAccessScope: 'suicide_team',
            anonymizeDestroyed: false,
        });
        assert.equal(stats.total.total, 2);
        assert.equal(stats.months[2].agency.fire, 1);
        assert.equal(stats.months[3].agency.police, 1);
        assert.equal(stats.total.process.consented, 1);
        assert.equal(stats.total.process.destroyed, 1);
        assert.equal(stats.total.consentRate, 50.0);
        assert.equal(stats.total.assignees['박○○'], 1);
        assert.equal(stats.total.assignees['최○○'], 1);

        const xlsxBytes = buildSuicideExcelBuffer({
            records: recordsForStats,
            year: '2026',
            users: staffUsers,
            suicideAccessScope: 'suicide_team',
            anonymizeDestroyed: false,
        });
        const wb = XLSX.read(xlsxBytes, { type: 'array', cellFormula: true });
        assert.deepEqual(wb.SheetNames, [buildSuicideExcelSheetName('2026')]);
        const ws = wb.Sheets['2026년 경찰, 소방 의뢰자'];

        const actualHeaders = SUICIDE_OFFICIAL_EXCEL_COLUMNS.map((_, idx) => {
            const addr = XLSX.utils.encode_cell({ r: 1, c: idx });
            return ws[addr]?.v;
        });
        assert.deepEqual(actualHeaders, [
            '번호', '고유번호', '의뢰기관', '정보취득일', '접수일자', '월', 'PIC', '이름', '성별',
            '생년월일', '연령', '정보제공대상', '처리구분', '파기사유', '개입현황', '등록여부', '지역', '담당자',
        ]);
        assert.ok(ws.R1.f.includes('IF('), 'Title row consent rate must be an Excel formula');
        assert.equal(ws.R1.v, 0.5);
        assert.ok(ws.F3.f.includes('MONTH('), 'Month column F must have automatic month formula');
        assert.equal(ws.F3.v, 3);
        assert.ok(ws.K3.f.includes('DATEDIF($J3,TODAY(),"Y")'), 'Age column K must have DATEDIF formula');

        const archive = unzipSync(xlsxBytes);
        const sheetXml = strFromU8(archive['xl/worksheets/sheet1.xml']);
        assert.ok(sheetXml.includes('topLeftCell="A3"'), 'Freeze pane must be set at A3');
        assert.ok(sheetXml.includes('state="frozen"'), 'Worksheet pane must be frozen');
        assert.ok(sheetXml.includes('<dataValidations count="9">'), 'All 9 dropdown columns must have dataValidation');
        assert.ok(sheetXml.includes('&quot;경찰,소방&quot;'), 'Agency dropdown validation must only allow 경찰,소방');
        assert.ok(
            sheetXml.includes('&quot;자살시도자,자살시도자가족,자살유족&quot;'),
            'InfoTarget dropdown validation must exclude 미상',
        );
        assert.ok(sheetXml.includes('개인정보파기,서비스동의,처리중'));

        const anonymizedBytes = buildSuicideExcelBuffer({
            records: recordsForStats,
            year: '2026',
            users: staffUsers,
            suicideAccessScope: 'suicide_team',
            anonymizeDestroyed: true,
        });
        const anonWb = XLSX.read(anonymizedBytes, { type: 'array', cellFormula: true });
        const anonWs = anonWb.Sheets['2026년 경찰, 소방 의뢰자'];
        assert.equal(anonWs.H3.v, '김○○');
        assert.equal(anonWs.H4.v, '');
        assert.equal(anonWs.I4.v, '');
        assert.equal(anonWs.J4.v, '');
        assert.equal(anonWs.K4.v, '');
    });

    it('supports Excel-style multi-column header filtering by value list and keyword without mutating data or monthly stats, while preserving destroyed PII masking', () => {
        const ledger = [
            {
                uid: '2026-004',
                sn: '2026-004',
                requestAgency: '경찰',
                privacyAcquisitionDate: '2026-06-10',
                receiptDate: '2026-06-10',
                pic: '26-10610',
                name: '김○○',
                gender: '남성',
                birthDate: '1990-04-12',
                age: 36,
                infoTarget: '자살시도자',
                processingStatus: '서비스동의',
                disposalReason: '',
                interventionStatus: '자살위기지원서비스(등록_미등록)',
                registrationStatus: '등록',
                region: '부발',
                assignee: '박○○',
            },
            {
                uid: '2026-003',
                sn: '2026-003',
                requestAgency: '경찰',
                privacyAcquisitionDate: '2026-05-02',
                receiptDate: '2026-05-02',
                pic: '26-10502',
                name: '이○○',
                gender: '여성',
                birthDate: '1988-09-01',
                age: 38,
                infoTarget: '자살시도자',
                processingStatus: '개인정보파기',
                disposalReason: '서비스거부',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                region: '아미(부발)',
                assignee: '최○○',
            },
            {
                uid: '2026-002',
                sn: '2026-002',
                requestAgency: '소방',
                privacyAcquisitionDate: '2026-04-18',
                receiptDate: '2026-04-18',
                pic: '26-20418',
                name: '오○○',
                gender: '남성',
                birthDate: '1979-11-23',
                age: 47,
                infoTarget: '자살유족',
                processingStatus: '서비스동의',
                disposalReason: '',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                region: '창전',
                assignee: '박○○',
            },
            {
                uid: '2026-001',
                sn: '2026-001',
                requestAgency: '경찰소방',
                privacyAcquisitionDate: '2026-01-15',
                receiptDate: '2026-01-15',
                pic: '',
                name: '서○○',
                gender: '여성',
                birthDate: '2001-03-07',
                age: 25,
                infoTarget: '자살시도자 가족',
                processingStatus: '처리중',
                disposalReason: '',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '확인중',
                region: '중리',
                assignee: '박○○',
            },
        ];
        const snapshotBefore = JSON.stringify(ledger);
        const baselineStats = computeSuicideMonthlyStats({
            records: ledger,
            year: '2026',
            anonymizeDestroyed: true,
        });

        const nameOptsMasked = collectSuicideColumnFilterOptions(ledger, 'name', {}, true);
        assert.ok(
            !nameOptsMasked.some((o) => o.value === '이○○'),
            'Destroyed record PII name must never appear in header filter value list when anonymizeDestroyed is true',
        );
        assert.ok(nameOptsMasked.some((o) => o.value === SUICIDE_MASKED_NAME_LABEL && o.count === 1));

        const picOpts = collectSuicideColumnFilterOptions(ledger, 'pic', {}, true);
        assert.ok(picOpts.some((o) => o.value === '' && o.label === SUICIDE_EMPTY_FILTER_LABEL && o.count === 1));
        assert.ok(picOpts.some((o) => o.value === '26-10502' && o.count === 1));

        const multiFilters = {
            requestAgency: { selectedValues: ['경찰', '소방'] },
            region: { query: '부발' },
        };
        assert.deepEqual(getActiveSuicideFilterColumns(multiFilters), ['requestAgency', 'region']);

        const filteredEntries = filterSuicideExcelRecords(ledger, multiFilters, true);
        assert.deepEqual(
            filteredEntries.map((e) => ({ uid: e.record.uid, baseIndex: e.baseIndex })),
            [
                { uid: '2026-004', baseIndex: 0 },
                { uid: '2026-003', baseIndex: 1 },
            ],
        );

        const combinedWithStatus = {
            ...multiFilters,
            processingStatus: { selectedValues: ['서비스동의'] },
        };
        const singleMatch = filterSuicideExcelRecords(ledger, combinedWithStatus, true);
        assert.deepEqual(
            singleMatch.map((e) => e.record.uid),
            ['2026-004'],
        );

        const maskedNameAttempt = filterSuicideExcelRecords(
            ledger,
            { name: { query: '이○○' } },
            true,
        );
        assert.equal(maskedNameAttempt.length, 0);

        const clearedEntries = filterSuicideExcelRecords(ledger, {}, true);
        assert.equal(clearedEntries.length, 4);
        assert.equal(JSON.stringify(ledger), snapshotBefore);

        const statsAfterFiltering = computeSuicideMonthlyStats({
            records: ledger,
            year: '2026',
            anonymizeDestroyed: true,
        });
        assert.deepEqual(statsAfterFiltering.total, baselineStats.total);
    });

    it('resolves Escape key precedence cleanly for fullscreen mode and parses share token query without exposing PIC as person name', () => {
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: true,
                hasOpenFilter: true,
                isEditingCell: false,
            }),
            'close-filter',
        );
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: true,
                hasOpenFilter: false,
                isEditingCell: true,
            }),
            'none',
        );
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: true,
                hasOpenFilter: false,
                isEditingCell: false,
                hasBlockingModal: true,
            }),
            'none',
        );
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: true,
                hasOpenFilter: false,
                isEditingCell: false,
                hasConflict: true,
            }),
            'none',
        );
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: true,
                hasOpenFilter: false,
                isEditingCell: false,
                hasConflict: false,
                hasBlockingModal: false,
            }),
            'exit-fullscreen',
        );
        assert.equal(
            resolveSuicideGridEscapeAction({
                isFullscreen: false,
                hasOpenFilter: false,
            }),
            'none',
        );

        assert.equal(suicideShareTokenFromSearch('?suicideShare=tok_abc123_XYZ'), 'tok_abc123_XYZ');
        assert.equal(suicideShareTokenFromSearch('?qr=asset1&suicideShare=tok_only_sa'), 'tok_only_sa');
        assert.equal(suicideShareTokenFromSearch('?suicideShare=%20%20'), null);
        assert.equal(suicideShareTokenFromSearch(''), null);

        const constantsSource = fs.readFileSync(path.join(repoRoot, 'constants.ts'), 'utf8');
        assert.ok(!constantsSource.includes("pic: '기관 담당자'"));
        assert.ok(constantsSource.includes("pic: 'PIC'"));

        const gridSource = fs.readFileSync(
            path.join(repoRoot, 'components/suicideAttempters/SuicideExcelGrid.tsx'),
            'utf8',
        );
        assert.ok(!gridSource.includes('{col.excelCol}'), 'Grid header must not show Excel alphabet letters');
        assert.ok(!gridSource.includes('{colDef.excelCol}열'), 'Filter popover must not show Excel alphabet letters');
        assert.ok(!gridSource.includes("type=\"date\"") && !gridSource.includes("? 'date'"), 'Date cells must use numeric text input without native calendar');
    });

    it('covers international age calculation, numeric date validation, requesterInfo column, PIC vertical bulk paste with row auto-creation, notes Excel option, referral transfer prefill, and disposal undo', () => {
        assert.equal(deriveAgeFromBirthDate('1990-12-20', '2026-12-14'), 35);
        assert.equal(deriveAgeFromBirthDate('1990-12-14', '2026-12-14'), 36);
        assert.equal(deriveAgeFromBirthDate('', '2026-12-14'), null);
        assert.equal(deriveAgeFromBirthDate('1990-02-30', '2026-12-14'), null);

        assert.equal(SUICIDE_EXCEL_COLUMNS.some((c) => c.key === 'rowNumber'), false, 'rowNumber column removed from grid');
        assert.equal(SUICIDE_EXCEL_COLUMNS[0].key, 'code', 'code (고유번호) must be the first column');
        assert.equal(SUICIDE_EXCEL_COLUMNS[1].key, 'pic', 'pic must sit right next to code');
        assert.deepEqual(SUICIDE_EXCEL_AGENCIES, ['경찰', '소방']);
        assert.deepEqual(SUICIDE_EXCEL_TARGETS, ['자살시도자', '자살시도자가족', '자살유족']);

        const agencyIdx = SUICIDE_EXCEL_COLUMNS.findIndex((c) => c.key === 'requestAgency');
        const requesterIdx = SUICIDE_EXCEL_COLUMNS.findIndex((c) => c.key === 'requesterInfo');
        const picIdx = SUICIDE_EXCEL_COLUMNS.findIndex((c) => c.key === 'pic');
        const remarksIdx = SUICIDE_EXCEL_COLUMNS.findIndex((c) => c.key === 'remarks');
        assert.equal(requesterIdx, agencyIdx + 1, 'requesterInfo must sit immediately next to requestAgency');
        assert.equal(SUICIDE_EXCEL_COLUMNS[requesterIdx].subLabel, '재단 보고 제외');
        assert.equal(SUICIDE_EXCEL_COLUMNS[requesterIdx].reportExcluded, true);
        assert.equal(remarksIdx, SUICIDE_EXCEL_COLUMNS.length - 1, 'remarks (비고) must be added at the end of grid');

        const baseRow = {
            uid: '2026-010',
            sn: '2026-010',
            requestAgency: '경찰',
            requesterInfo: '김○○ 010-1111-2222',
            privacyAcquisitionDate: '2026-06-01',
            receiptDate: '2026-06-01',
            pic: '26-10601',
            name: '한○○',
            gender: '여성',
            birthDate: '1990-12-20',
            age: 35,
            infoTarget: '자살시도자',
            processingStatus: '개인정보파기',
            disposalReason: '기타',
            remarks: '정신과 입원',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '창전',
            assignee: '박○○',
            phoneNumber: '010-9999-8888',
            notes: [{ id: 'n10', content: '초기 위기개입 상담 메모', author: '박○○', createdAt: '2026-06-01' }],
        };

        assert.equal(
            getExcelCellDisplayValue(baseRow, 'name', 0, true, '2026-12-14'),
            '개인정보파기 · 익명 처리됨',
        );
        assert.equal(getExcelCellDisplayValue(baseRow, 'age', 0, true, '2026-12-14'), '');
        assert.equal(
            getExcelCellDisplayValue(baseRow, 'remarks', 0, true, '2026-12-14'),
            '정신과 입원',
            'remarks (비고) must stay visible on destroyed rows for 기타 disposal details',
        );
        const remarksOnDestroyedPatch = parseExcelCellInputToPatch(baseRow, 'remarks', '정신과 입원 · 주소 오류', {
            anonymizeDestroyed: true,
            referenceDate: '2026-12-14',
        });
        assert.deepEqual(remarksOnDestroyedPatch, { remarks: '정신과 입원 · 주소 오류' });
        assert.equal(buildReferralTransferPrefillFromSuicide(baseRow, { anonymizeDestroyed: true }), null);

        const undoPatch = parseExcelCellInputToPatch(baseRow, 'processingStatus', '서비스동의', {
            anonymizeDestroyed: true,
            referenceDate: '2026-12-14',
        });
        assert.deepEqual(undoPatch, {
            processingStatus: '서비스동의',
            disposalReason: '',
        });

        const restoredRow = { ...baseRow, ...undoPatch };
        assert.equal(getExcelCellDisplayValue(restoredRow, 'name', 0, true, '2026-12-14'), '한○○');
        assert.equal(getExcelCellDisplayValue(restoredRow, 'gender', 0, true, '2026-12-14'), '여');
        assert.equal(getExcelCellDisplayValue(restoredRow, 'birthDate', 0, true, '2026-12-14'), '1990-12-20');
        assert.equal(getExcelCellDisplayValue(restoredRow, 'age', 0, true, '2026-12-14'), '35');
        assert.equal(getExcelCellDisplayValue(restoredRow, 'requesterInfo', 0, true, '2026-12-14'), '김○○ 010-1111-2222');

        const emptyBirthRow = { ...restoredRow, birthDate: '', age: 42 };
        assert.equal(getExcelCellDisplayValue(emptyBirthRow, 'age', 0, false, '2026-12-14'), '');

        const badBirth = parseExcelCellInputToPatch(restoredRow, 'birthDate', '19901345', {
            referenceDate: '2026-12-14',
        });
        assert.ok(badBirth && 'error' in badBirth);
        const futureBirth = parseExcelCellInputToPatch(restoredRow, 'birthDate', '20270101', {
            referenceDate: '2026-12-14',
        });
        assert.ok(futureBirth && 'error' in futureBirth);
        const validEightDigitReceipt = parseExcelCellInputToPatch(restoredRow, 'receiptDate', '20260615', {
            referenceDate: '2026-12-14',
        });
        assert.deepEqual(validEightDigitReceipt, { receiptDate: '2026-06-15' });
        const invalidReceipt = parseExcelCellInputToPatch(restoredRow, 'receiptDate', '20260230', {
            referenceDate: '2026-12-14',
        });
        assert.ok(invalidReceipt && 'error' in invalidReceipt);

        const picBulkMatrix = parseTsvClipboard('26-70001\r\n26-70002\r\n26-70003\r\n');
        const picBulkPlan = buildMultiCellPastePatches({
            records: [restoredRow],
            startRowIndex: 0,
            startColumnIndex: picIdx,
            matrix: picBulkMatrix,
            anonymizeDestroyed: true,
            referenceDate: '2026-12-14',
        });
        assert.equal(picBulkPlan.errors.length, 0);
        assert.equal(picBulkPlan.rowPatches.length, 1);
        assert.deepEqual(picBulkPlan.rowPatches[0].patch, { pic: '26-70001' });
        assert.equal(picBulkPlan.newRows.length, 2);
        assert.equal(picBulkPlan.newRows[0].pic, '26-70002');
        assert.equal(picBulkPlan.newRows[1].pic, '26-70003');

        const prefill = buildReferralTransferPrefillFromSuicide(restoredRow, {
            anonymizeDestroyed: true,
            today: '2026-12-14',
            authorName: '박○○',
            defaultTeam: '자살예방센터',
        });
        assert.ok(prefill);
        assert.equal(prefill.name, '한○○');
        assert.equal(prefill.birthDate, '1990-12-20');
        assert.equal(prefill.age, 35);
        assert.equal(prefill.phone, '010-9999-8888');
        assert.equal(prefill.requestorName, '김○○ 010-1111-2222');
        assert.ok(prefill.notes[0].content.includes('의뢰자 정보: 김○○ 010-1111-2222'));
        assert.ok(prefill.notes[0].content.includes('비고: 정신과 입원'));
        assert.ok(prefill.notes[0].content.includes('초기 위기개입 상담 메모'));

        const officialARowMatrix = parseTsvClipboard(
            '1\t2026-099\t소방\t2026-07-02\t2026-07-02\t7\t26-90702\t조○○\t여\t1994-03-11\t32\t자살시도자\t서비스동의\t\t일반상담\t미등록\t중리\t박○○',
        );
        const officialAPaste = buildMultiCellPastePatches({
            records: [restoredRow],
            startRowIndex: 0,
            startColumnIndex: 0,
            matrix: officialARowMatrix,
            anonymizeDestroyed: true,
            eligibleAssignees: ['박○○'],
            referenceDate: '2026-12-14',
        });
        assert.equal(officialAPaste.errors.length, 0);
        assert.equal(officialAPaste.rowPatches[0].patch.sn, '2026-099');
        assert.equal(officialAPaste.rowPatches[0].patch.pic, '26-90702');
        assert.equal(officialAPaste.rowPatches[0].patch.requestAgency, '소방');

        const restoredStats = computeSuicideMonthlyStats({
            records: [restoredRow],
            year: '2026',
            anonymizeDestroyed: true,
            referenceDate: '2026-12-14',
        });
        assert.equal(restoredStats.total.process.consented, 1);
        assert.equal(restoredStats.total.process.destroyed, 0);
        assert.equal(restoredStats.total.disposal.total, 0);
        assert.equal(restoredStats.total.gender.female, 1);
        assert.equal(restoredStats.total.age.thirties, 1);

        const defaultBuf = buildSuicideExcelBuffer({
            records: [restoredRow],
            year: '2026',
            anonymizeDestroyed: true,
            includeNotes: false,
            referenceDate: '2026-12-14',
        });
        const defaultWb = XLSX.read(defaultBuf, { type: 'array', cellFormula: true });
        const defaultWs = defaultWb.Sheets['2026년 경찰, 소방 의뢰자'];
        const defaultSheetRange = XLSX.utils.decode_range(defaultWs['!ref']);
        const defaultHeaderRow2 = [];
        for (let c = 0; c <= defaultSheetRange.e.c; c++) {
            defaultHeaderRow2.push(defaultWs[XLSX.utils.encode_cell({ r: 1, c })]?.v || '');
        }
        assert.equal(defaultWs.A2?.v, '번호', 'Official Excel template A column must remain 번호');
        assert.equal(defaultWs.G2?.v, 'PIC', 'Official Excel template G column must remain PIC');
        assert.ok(
            !defaultHeaderRow2.includes('의뢰자 정보'),
            'Default foundation report Excel export excludes requesterInfo (재단 보고 제외)',
        );
        assert.ok(!defaultHeaderRow2.includes('상담 메모'), 'Default Excel export excludes consultation notes');
        assert.ok(!defaultHeaderRow2.includes('비고'), 'Default Excel export excludes remarks');

        const withNotesBuf = buildSuicideExcelBuffer({
            records: [restoredRow, baseRow],
            year: '2026',
            anonymizeDestroyed: true,
            includeNotes: true,
            referenceDate: '2026-12-14',
        });
        const withNotesWb = XLSX.read(withNotesBuf, { type: 'array', cellFormula: true });
        const withNotesWs = withNotesWb.Sheets['2026년 경찰, 소방 의뢰자'];
        const withNotesRange = XLSX.utils.decode_range(withNotesWs['!ref']);
        const remarksColIdx = withNotesRange.e.c;
        const notesColIdx = remarksColIdx - 1;
        assert.equal(withNotesWs[XLSX.utils.encode_cell({ r: 1, c: notesColIdx })]?.v, '상담 메모');
        assert.equal(withNotesWs[XLSX.utils.encode_cell({ r: 1, c: remarksColIdx })]?.v, '비고');
        assert.ok(
            String(withNotesWs[XLSX.utils.encode_cell({ r: 2, c: notesColIdx })]?.v || '').includes('초기 위기개입 상담 메모'),
        );
        assert.equal(
            withNotesWs[XLSX.utils.encode_cell({ r: 3, c: notesColIdx })]?.v,
            '',
            'Destroyed record memo must stay hidden in Excel export even when includeNotes is true',
        );
        assert.equal(
            withNotesWs[XLSX.utils.encode_cell({ r: 3, c: remarksColIdx })]?.v,
            '정신과 입원',
            'Destroyed record remarks (비고) must be exported together when includeNotes is true',
        );
    });
});

describe('Suicide Excel Cell Save, Conflict Prevention, and Teams Share Link Server Boundary', () => {
    it('enforces cell PATCH save, 409 conflict blocking, hashed share password, throttle, instant turn-off/expiry, scope isolation, and destroyed record anonymization', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-excel-share-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const staffPass = 'TestPass!2026';
        const users = [
            {
                id: 'sa_staff',
                username: 'sa_staff',
                name: '박○○',
                password: hashPassword(staffPass),
                role: 'user',
                status: 'active',
                team: '자살예방센터',
                createdDate: '2026-01-01',
                lastLogin: '',
            },
            {
                id: 'other_staff',
                username: 'other_staff',
                name: '최○○',
                password: hashPassword(staffPass),
                role: 'user',
                status: 'active',
                team: '회복팀',
                createdDate: '2026-01-01',
                lastLogin: '',
            },
            {
                id: 'admin_user',
                username: 'admin_user',
                name: '관리○○',
                password: hashPassword(staffPass),
                role: 'admin',
                status: 'active',
                team: '증진팀',
                createdDate: '2026-01-01',
                lastLogin: '',
            },
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify(
                {
                    orgName: '가짜정신건강복지센터',
                    orgShortName: '가짜센터',
                    setupCompleted: true,
                    suicideAccessScope: 'suicide_team',
                    anonymizeDestroyedSuicide: true,
                    teams: [
                        { name: '증진팀', code: 'JJ' },
                        { name: '회복팀', code: 'HB' },
                        { name: '자살예방센터', code: 'JY' },
                    ],
                    regions: ['창전', '중리', '부발', '기타'],
                },
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'Referrals.json'),
            JSON.stringify([{ referralId: 'ref-secret-1', refNo: '2026-R01', name: '강○○', team: '회복팀' }], null, 2),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideAttempters.json'),
            JSON.stringify(
                [
                    {
                        uid: '2026-001',
                        sn: '2026-001',
                        requestAgency: '경찰',
                        privacyAcquisitionDate: '2026-03-01',
                        receiptDate: '2026-03-01',
                        pic: '26-10301',
                        name: '김○○',
                        gender: '남성',
                        birthDate: '1991-02-14',
                        age: 35,
                        infoTarget: '자살시도자',
                        processingStatus: '처리중',
                        disposalReason: '',
                        interventionStatus: '일반상담(미등록)',
                        registrationStatus: '미등록',
                        region: '창전',
                        assignee: '박○○',
                        notes: [{ id: 'n1', content: '보존되어야 하는 상담 메모', author: '박○○', createdAt: '2026-03-01' }],
                        attachments: [],
                        version: 1,
                    },
                    {
                        uid: '2026-002',
                        sn: '2026-002',
                        requestAgency: '소방',
                        privacyAcquisitionDate: '2026-03-04',
                        receiptDate: '2026-03-04',
                        pic: '26-20304',
                        name: '이○○',
                        gender: '여성',
                        birthDate: '1984-07-19',
                        age: 42,
                        infoTarget: '자살시도자 가족',
                        processingStatus: '개인정보파기',
                        disposalReason: '서비스거부',
                        interventionStatus: '일반상담(미등록)',
                        registrationStatus: '미등록',
                        region: '중리',
                        assignee: '박○○',
                        phoneNumber: '010-0000-0000',
                        notes: [{ id: 'n2', content: '비공개 파기 건 메모', author: '박○○', createdAt: '2026-03-04' }],
                        attachments: [],
                        version: 1,
                    },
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

            const saCookie = await loginCookie(baseUrl, 'sa_staff', staffPass);
            const otherCookie = await loginCookie(baseUrl, 'other_staff', staffPass);

            const patchCellRes = await fetch(`${baseUrl}/api/suicideattempters/2026-001`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: saCookie,
                },
                body: JSON.stringify({
                    pic: '26-10399',
                    processingStatus: '서비스동의',
                    version: 1,
                    _isSummary: true,
                }),
            });
            assert.equal(patchCellRes.status, 200);
            const patchCellJson = await patchCellRes.json();
            assert.equal(patchCellJson.record.pic, '26-10399');
            assert.equal(patchCellJson.record.processingStatus, '서비스동의');
            assert.equal(patchCellJson.record.version, 2);
            assert.equal(patchCellJson.record.notes.length, 1);

            const staleConflictRes = await fetch(`${baseUrl}/api/suicideattempters/2026-001`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: saCookie,
                },
                body: JSON.stringify({
                    region: '부발',
                    version: 1,
                }),
            });
            assert.equal(staleConflictRes.status, 409);
            const staleConflictJson = await staleConflictRes.json();
            assert.equal(staleConflictJson.code, 'VERSION_CONFLICT');
            assert.equal(staleConflictJson.currentVersion, 2);
            assert.equal(staleConflictJson.latestRecord.region, '창전');

            const deniedShareAdmin = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                headers: { Cookie: otherCookie },
            });
            assert.equal(deniedShareAdmin.status, 403);

            const sharePlainPw = 'TeamsShare#26';
            const enableRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: saCookie,
                },
                body: JSON.stringify({
                    enabled: true,
                    password: sharePlainPw,
                }),
            });
            assert.equal(enableRes.status, 200);
            const enableJson = await enableRes.json();
            assert.equal(enableJson.enabled, true);
            assert.equal(enableJson.hasPassword, true);
            assert.ok(enableJson.token && enableJson.token.length >= 24);
            const shareToken = enableJson.token;

            const shareDiskRaw = fs.readFileSync(path.join(dataDir, 'SuicideShareLink.json'), 'utf8');
            const shareDisk = JSON.parse(shareDiskRaw);
            assert.ok(!shareDiskRaw.includes(sharePlainPw), 'Plaintext share password must never be stored on disk');
            assert.equal(isPasswordHash(shareDisk.passwordHash), true);

            const wrongVerify = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: 'wrong-password' }),
            });
            assert.equal(wrongVerify.status, 401);

            const okVerify = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: sharePlainPw }),
            });
            assert.equal(okVerify.status, 200);
            const { shareSessionToken } = await okVerify.json();
            assert.ok(shareSessionToken);

            const blockedReferrals = await fetch(`${baseUrl}/api/referrals`, {
                headers: { 'x-suicide-share-session': shareSessionToken },
            });
            assert.equal(blockedReferrals.status, 401);
            const blockedUsers = await fetch(`${baseUrl}/api/users`, {
                headers: { 'x-suicide-share-session': shareSessionToken },
            });
            assert.equal(blockedUsers.status, 401);
            const blockedMainSuicideApi = await fetch(`${baseUrl}/api/suicideattempters`, {
                headers: { 'x-suicide-share-session': shareSessionToken },
            });
            assert.equal(blockedMainSuicideApi.status, 401);
            const blockedDeleteAttempt = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-001`,
                {
                    method: 'DELETE',
                    headers: { 'x-suicide-share-session': shareSessionToken },
                },
            );
            assert.equal(blockedDeleteAttempt.status, 404);

            const bootstrapRes = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/bootstrap`, {
                headers: { 'x-suicide-share-session': shareSessionToken },
            });
            assert.equal(bootstrapRes.status, 200);
            const bootstrapJson = await bootstrapRes.json();
            assert.deepEqual(
                bootstrapJson.eligibleUsers.map((u) => u.name),
                ['박○○', '관리○○'],
            );

            const destroyedInBootstrap = bootstrapJson.records.find((r) => r.uid === '2026-002');
            assert.ok(destroyedInBootstrap);
            assert.equal(destroyedInBootstrap.name, '');
            assert.equal(destroyedInBootstrap.gender, '');
            assert.equal(destroyedInBootstrap.birthDate, '');
            assert.equal(destroyedInBootstrap.age, '');
            assert.deepEqual(destroyedInBootstrap.notes, []);

            const sharePatchDestroyed = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-002`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        region: '부발',
                        disposalReason: '기타',
                        remarks: '정신과 입원',
                        name: '',
                        version: 1,
                    }),
                },
            );
            assert.equal(sharePatchDestroyed.status, 200);
            const sharePatchDestroyedJson = await sharePatchDestroyed.json();
            assert.equal(sharePatchDestroyedJson.record.disposalReason, '기타');
            assert.equal(sharePatchDestroyedJson.record.remarks, '정신과 입원');
            const diskAfterDestroyedPatch = JSON.parse(
                fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'),
            );
            const rawDestroyedOnDisk = diskAfterDestroyedPatch.find((r) => r.uid === '2026-002');
            assert.equal(rawDestroyedOnDisk.region, '부발');
            assert.equal(rawDestroyedOnDisk.remarks, '정신과 입원');
            assert.equal(rawDestroyedOnDisk.name, '이○○');
            assert.equal(rawDestroyedOnDisk.notes.length, 1);

            const shareUndoDestroyRes = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-002`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        processingStatus: '서비스동의',
                        requesterInfo: '정○○ 010-2222-3333',
                        version: 2,
                    }),
                },
            );
            assert.equal(shareUndoDestroyRes.status, 200);
            const shareUndoDestroyJson = await shareUndoDestroyRes.json();
            assert.equal(shareUndoDestroyJson.record.processingStatus, '서비스동의');
            assert.equal(shareUndoDestroyJson.record.disposalReason, '');
            assert.equal(shareUndoDestroyJson.record.name, '이○○');
            assert.equal(shareUndoDestroyJson.record.gender, '여성');
            assert.equal(shareUndoDestroyJson.record.birthDate, '1984-07-19');
            assert.equal(shareUndoDestroyJson.record.requesterInfo, '정○○ 010-2222-3333');
            assert.equal(shareUndoDestroyJson.record.notes.length, 1);
            assert.equal(shareUndoDestroyJson.record.notes[0].content, '비공개 파기 건 메모');

            const shareBadBirthRes = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-002`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        birthDate: '19841399',
                        version: 3,
                    }),
                },
            );
            assert.equal(shareBadBirthRes.status, 400);

            const shareInvalidAssignee = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-001`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        assignee: '최○○',
                        version: 2,
                    }),
                },
            );
            assert.equal(shareInvalidAssignee.status, 400);

            const shareConflict = await fetch(
                `${baseUrl}/api/suicide-share/public/${shareToken}/records/2026-001`,
                {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-suicide-share-session': shareSessionToken,
                    },
                    body: JSON.stringify({
                        pic: '26-99999',
                        version: 1,
                    }),
                },
            );
            assert.equal(shareConflict.status, 409);

            const shareCreate = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/records`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-suicide-share-session': shareSessionToken,
                },
                body: JSON.stringify({
                    requestAgency: '소방',
                    privacyAcquisitionDate: '2026-04-03',
                    receiptDate: '2026-04-03',
                    pic: '26-30403',
                    name: '윤○○',
                    gender: '남성',
                    birthDate: '1995-09-01',
                    age: 31,
                    infoTarget: '자살시도자',
                    processingStatus: '개인정보파기',
                    disposalReason: '기타',
                    remarks: '주소 오류',
                    region: '창전',
                    assignee: '박○○',
                }),
            });
            assert.equal(shareCreate.status, 200);
            const shareCreatedJson = await shareCreate.json();
            assert.equal(shareCreatedJson.record.uid, '2026-003');
            assert.equal(shareCreatedJson.record.pic, '26-30403');
            assert.equal(shareCreatedJson.record.remarks, '주소 오류');

            const adminCookie = await loginCookie(baseUrl, 'admin_user', staffPass);
            const actRes = await fetch(`${baseUrl}/api/activity?q=${encodeURIComponent('링크 접근')}`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(actRes.status, 200);
            const actJson = await actRes.json();
            assert.ok(actJson.entries.some((e) => e.user === '팀즈 공유 링크' && e.action === '등록(링크 접근)'));
            assert.ok(actJson.entries.some((e) => e.user === '팀즈 공유 링크' && e.action === '수정(링크 접근)'));

            let lastStatus = 0;
            for (let attempt = 0; attempt < 5; attempt++) {
                const bad = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: `bad-${attempt}` }),
                });
                lastStatus = bad.status;
            }
            assert.equal(lastStatus, 429);
            const lockedEvenCorrect = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: sharePlainPw }),
            });
            assert.equal(lockedEvenCorrect.status, 429);

            const disableRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: saCookie,
                },
                body: JSON.stringify({ enabled: false }),
            });
            assert.equal(disableRes.status, 200);

            const afterOffStatus = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/status`);
            assert.equal(afterOffStatus.status, 404);

            const afterOffBootstrap = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/bootstrap`, {
                headers: { 'x-suicide-share-session': shareSessionToken },
            });
            assert.equal(afterOffBootstrap.status, 403);

            const regenRes = await fetch(`${baseUrl}/api/suicide-share/admin`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Cookie: saCookie,
                },
                body: JSON.stringify({ enabled: true, regenerateToken: true, expiresInDays: 7 }),
            });
            assert.equal(regenRes.status, 200);
            const regenJson = await regenRes.json();
            assert.notEqual(regenJson.token, shareToken);
            assert.ok(regenJson.expiresAt);

            const oldTokenAfterRegen = await fetch(`${baseUrl}/api/suicide-share/public/${shareToken}/status`);
            assert.equal(oldTokenAfterRegen.status, 404);
            const newTokenStatus = await fetch(`${baseUrl}/api/suicide-share/public/${regenJson.token}/status`);
            assert.equal(newTokenStatus.status, 200);

            const shareFileOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideShareLink.json'), 'utf8'));
            shareFileOnDisk.expiresAt = '2020-01-01T00:00:00.000Z';
            fs.writeFileSync(path.join(dataDir, 'SuicideShareLink.json'), JSON.stringify(shareFileOnDisk, null, 2));
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('rejects expired share links on server boot', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-share-expired-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        fs.writeFileSync(
            path.join(dataDir, 'Users.json'),
            JSON.stringify(
                [
                    {
                        id: 'sa_1',
                        username: 'sa_1',
                        name: '박○○',
                        password: hashPassword('TestPass!2026'),
                        role: 'user',
                        status: 'active',
                        team: '자살예방센터',
                    },
                ],
                null,
                2,
            ),
        );
        fs.writeFileSync(
            path.join(dataDir, 'SuicideShareLink.json'),
            JSON.stringify(
                {
                    enabled: true,
                    token: 'expired_test_token_12345678901234',
                    passwordHash: hashPassword('ValidPass#1'),
                    generation: 1,
                    expiresAt: '2020-01-01T00:00:00.000Z',
                    updatedAt: '2020-01-01T00:00:00.000Z',
                },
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
            const statusRes = await fetch(
                `${baseUrl}/api/suicide-share/public/expired_test_token_12345678901234/status`,
            );
            assert.equal(statusRes.status, 404);
            const verifyRes = await fetch(
                `${baseUrl}/api/suicide-share/public/expired_test_token_12345678901234/verify`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: 'ValidPass#1' }),
                },
            );
            assert.equal(verifyRes.status, 404);
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
