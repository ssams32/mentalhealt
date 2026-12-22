import * as XLSXNamespace from 'xlsx-js-style';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
    filterSuicideAssigneeUsers,
    maskDestroyedSuicideRecordForExport,
    migrateLegacySuicidePicFields,
    normalizeSuicideAccessScope,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
} from './suicideAccess.js';
import {
    SUICIDE_DEFAULT_HIDDEN_COLUMNS,
    SUICIDE_EXCEL_AGENCIES,
    SUICIDE_OFFICIAL_EXCEL_COLUMNS,
    SUICIDE_EXCEL_DEFAULT_REGIONS,
    SUICIDE_EXCEL_DISPOSAL_REASONS,
    SUICIDE_EXCEL_GENDERS,
    SUICIDE_EXCEL_INTERVENTIONS,
    SUICIDE_EXCEL_PROCESSES,
    SUICIDE_EXCEL_REGISTRATIONS,
    SUICIDE_EXCEL_TARGETS,
    buildRegionOptionList,
    computeSuicideMonthlyStats,
    deriveAgeFromBirthDate,
    deriveMonthFromDate,
    deriveYearFromDate,
    formatSuicideNotesForExcel,
    getExcelCellDisplayValue,
    getTodayKstDateString,
    resolveVisibleSuicideColumns,
    toExcelGenderDisplay,
    toExcelInfoTargetDisplay,
    toExcelInterventionDisplay,
    toExcelProcessingDisplay,
} from './suicideExcelDomain.js';

const XLSX = XLSXNamespace.default || XLSXNamespace;

function sanitizeExcelString(value) {
    if (value === null || value === undefined) return '';
    const text = String(value);
    if (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(text.trimStart())) {
        return `'${text}`;
    }
    return text;
}

function escapeXmlAttr(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function colLetter(colIdx) {
    return XLSX.utils.encode_col(colIdx);
}

function cellAddr(rowIdx0, colIdx0) {
    return XLSX.utils.encode_cell({ r: rowIdx0, c: colIdx0 });
}

const THIN_BORDER = {
    top: { style: 'thin', color: { rgb: 'CBD5E1' } },
    bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
    left: { style: 'thin', color: { rgb: 'CBD5E1' } },
    right: { style: 'thin', color: { rgb: 'CBD5E1' } },
};

const STYLE_TITLE = {
    font: { name: '맑은 고딕', sz: 13, bold: true, color: { rgb: '182230' } },
    fill: { fgColor: { rgb: 'EEF2F6' } },
    alignment: { vertical: 'center', horizontal: 'left' },
    border: THIN_BORDER,
};

const STYLE_CONSENT_LABEL = {
    font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: '1D5C4B' } },
    fill: { fgColor: { rgb: 'E7F4EE' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    border: THIN_BORDER,
};

const STYLE_CONSENT_RATE = {
    font: { name: '맑은 고딕', sz: 11, bold: true, color: { rgb: '14533E' } },
    fill: { fgColor: { rgb: 'E7F4EE' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    numFmt: '0.0%',
    border: THIN_BORDER,
};

const STYLE_LEDGER_HEADER = {
    font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: '182230' } },
    fill: { fgColor: { rgb: 'DCE5DF' } },
    alignment: { vertical: 'center', horizontal: 'center', wrapText: true },
    border: THIN_BORDER,
};

const STYLE_LEDGER_CELL = {
    font: { name: '맑은 고딕', sz: 10, color: { rgb: '182230' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    border: THIN_BORDER,
};

const STYLE_NOTE_CELL = {
    font: { name: '맑은 고딕', sz: 10, color: { rgb: '182230' } },
    alignment: { vertical: 'center', horizontal: 'left', wrapText: true },
    border: THIN_BORDER,
};

const STYLE_STAT_GROUP = {
    font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '1D5C4B' } },
    alignment: { vertical: 'center', horizontal: 'center', wrapText: true },
    border: THIN_BORDER,
};

const STYLE_STAT_SUBHEADER = {
    font: { name: '맑은 고딕', sz: 9, bold: true, color: { rgb: '182230' } },
    fill: { fgColor: { rgb: 'E7EFEA' } },
    alignment: { vertical: 'center', horizontal: 'center', wrapText: true },
    border: THIN_BORDER,
};

const STYLE_STAT_CELL = {
    font: { name: '맑은 고딕', sz: 10, color: { rgb: '182230' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    border: THIN_BORDER,
};

const STYLE_STAT_TOTAL = {
    font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: '182230' } },
    fill: { fgColor: { rgb: 'F1F5F3' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    border: THIN_BORDER,
};

const STYLE_STAT_RATE = {
    font: { name: '맑은 고딕', sz: 10, bold: true, color: { rgb: '14533E' } },
    fill: { fgColor: { rgb: 'E7F4EE' } },
    alignment: { vertical: 'center', horizontal: 'center' },
    numFmt: '0.0%',
    border: THIN_BORDER,
};

function joinValidationList(items, maxChars = 245) {
    const out = [];
    let len = 0;
    for (const raw of items) {
        const cleaned = String(raw ?? '').replace(/[",]/g, '').trim();
        if (!cleaned) continue;
        const nextLen = len === 0 ? cleaned.length : len + 1 + cleaned.length;
        if (nextLen > maxChars) break;
        out.push(cleaned);
        len = nextLen;
    }
    return out.join(',');
}

function injectWorksheetFreezeAndValidations(xlsxBytes, validations) {
    const archive = unzipSync(xlsxBytes);
    const sheetKey = 'xl/worksheets/sheet1.xml';
    if (!archive[sheetKey]) return xlsxBytes;

    let xml = strFromU8(archive[sheetKey]);

    const paneXml =
        '<pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft" activeCell="A3" sqref="A3"/>';

    xml = xml.replace(
        /<sheetView([^>]*)\/>/,
        `<sheetView$1>${paneXml}</sheetView>`,
    );

    const validEntries = validations.filter((v) => v && v.list && v.sqref);
    if (validEntries.length > 0) {
        const itemsXml = validEntries
            .map(
                (v) =>
                    `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="0" sqref="${escapeXmlAttr(v.sqref)}">` +
                    `<formula1>&quot;${escapeXmlAttr(v.list)}&quot;</formula1>` +
                    `</dataValidation>`,
            )
            .join('');
        const blockXml = `<dataValidations count="${validEntries.length}">${itemsXml}</dataValidations>`;
        if (xml.includes('<ignoredErrors')) {
            xml = xml.replace('<ignoredErrors', `${blockXml}<ignoredErrors`);
        } else {
            xml = xml.replace('</worksheet>', `${blockXml}</worksheet>`);
        }
    }

    archive[sheetKey] = strToU8(xml);

    const wbKey = 'xl/workbook.xml';
    if (archive[wbKey]) {
        let wbXml = strFromU8(archive[wbKey]);
        if (wbXml.includes('<calcPr')) {
            wbXml = wbXml.replace(/<calcPr[^>]*\/>/, '<calcPr calcId="124519" fullCalcOnLoad="1"/>');
        } else {
            wbXml = wbXml.replace('</workbook>', '<calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>');
        }
        archive[wbKey] = strToU8(wbXml);
    }

    return zipSync(archive);
}

export function buildSuicideExcelSheetName(year = '2026') {
    const safeYear = String(year || '2026').trim() || '2026';
    return `${safeYear}년 경찰, 소방 의뢰자`;
}

export function buildSuicideExcelBuffer({
    records = [],
    year = '2026',
    regions = SUICIDE_EXCEL_DEFAULT_REGIONS,
    users = [],
    suicideAccessScope = 'suicide_team',
    anonymizeDestroyed = true,
    includeNotes = false,
    includeRequesterInfo,
    referenceDate = getTodayKstDateString(),
} = {}) {
    const safeYear = String(year || '2026').trim() || '2026';
    const sheetName = buildSuicideExcelSheetName(safeYear);
    const regionOptions = buildRegionOptionList(regions);

    const yearFiltered = (Array.isArray(records) ? records : [])
        .map((r) => migrateLegacySuicidePicFields(r))
        .filter((r) => {
            if (!r || typeof r !== 'object') return false;
            const recYear = deriveYearFromDate(r.receiptDate || r.privacyAcquisitionDate);
            return !recYear || recYear === safeYear;
        });

    const stats = computeSuicideMonthlyStats({
        records: yearFiltered,
        year: safeYear,
        regions: regionOptions,
        users,
        suicideAccessScope,
        anonymizeDestroyed,
        referenceDate,
    });

    const ws = {};
    const merges = [];
    const setCell = (r, c, cellObj) => {
        ws[cellAddr(r, c)] = cellObj;
    };

    const maxRangeRow = Math.max(yearFiltered.length + 100, 300);

    setCell(0, 0, {
        t: 's',
        v: `${safeYear}년 경찰·소방 의뢰자 대장 (제12조 2 자살시도자 등 정보제공 현황)`,
        s: STYLE_TITLE,
    });
    for (let c = 1; c <= 13; c++) {
        setCell(0, c, { t: 's', v: '', s: STYLE_TITLE });
    }
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 13 } });

    SUICIDE_OFFICIAL_EXCEL_COLUMNS.forEach((col, idx) => {
        setCell(1, idx, { t: 's', v: col.label, s: STYLE_LEDGER_HEADER });
    });

    yearFiltered.forEach((rawRecord, idx) => {
        const r = idx + 2;
        const excelRow = idx + 3;
        const rec = maskDestroyedSuicideRecordForExport(rawRecord, anonymizeDestroyed);
        const monthVal = deriveMonthFromDate(rec.receiptDate || rec.privacyAcquisitionDate);

        setCell(r, 0, { t: 'n', f: 'ROW()-2', v: idx + 1, s: STYLE_LEDGER_CELL });
        setCell(r, 1, { t: 's', v: sanitizeExcelString(resolveSuicideDisplayCode(rec)), s: STYLE_LEDGER_CELL });
        setCell(r, 2, { t: 's', v: sanitizeExcelString(rec.requestAgency || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 3, { t: 's', v: sanitizeExcelString(rec.privacyAcquisitionDate || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 4, { t: 's', v: sanitizeExcelString(rec.receiptDate || ''), s: STYLE_LEDGER_CELL });

        const monthFormula = `IF(AND(E${excelRow}="",D${excelRow}=""),"",IF(E${excelRow}<>"",IF(ISNUMBER(E${excelRow}),MONTH(E${excelRow}),IFERROR(VALUE(MID(E${excelRow},6,2)),"")),IF(ISNUMBER(D${excelRow}),MONTH(D${excelRow}),IFERROR(VALUE(MID(D${excelRow},6,2)),""))))`;
        if (monthVal !== null) {
            setCell(r, 5, { t: 'n', f: monthFormula, v: monthVal, s: STYLE_LEDGER_CELL });
        } else {
            setCell(r, 5, { t: 's', f: monthFormula, v: '', s: STYLE_LEDGER_CELL });
        }

        setCell(r, 6, { t: 's', v: sanitizeExcelString(rec.pic || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 7, { t: 's', v: sanitizeExcelString(rec.name || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 8, { t: 's', v: sanitizeExcelString(toExcelGenderDisplay(rec.gender)), s: STYLE_LEDGER_CELL });
        setCell(r, 9, { t: 's', v: sanitizeExcelString(rec.birthDate || ''), s: STYLE_LEDGER_CELL });

        const ageFormula = `IF($J${excelRow}="","",IFERROR(DATEDIF($J${excelRow},TODAY(),"Y"),""))`;
        const manAge = deriveAgeFromBirthDate(rec.birthDate, referenceDate);
        if (manAge !== null) {
            setCell(r, 10, { t: 'n', f: ageFormula, v: manAge, s: STYLE_LEDGER_CELL });
        } else {
            setCell(r, 10, { t: 's', f: ageFormula, v: '', s: STYLE_LEDGER_CELL });
        }

        setCell(r, 11, {
            t: 's',
            v: sanitizeExcelString(toExcelInfoTargetDisplay(rec.infoTarget)),
            s: STYLE_LEDGER_CELL,
        });
        setCell(r, 12, {
            t: 's',
            v: sanitizeExcelString(toExcelProcessingDisplay(rec.processingStatus)),
            s: STYLE_LEDGER_CELL,
        });
        setCell(r, 13, { t: 's', v: sanitizeExcelString(rec.disposalReason || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 14, {
            t: 's',
            v: sanitizeExcelString(toExcelInterventionDisplay(rec.interventionStatus)),
            s: STYLE_LEDGER_CELL,
        });
        setCell(r, 15, { t: 's', v: sanitizeExcelString(rec.registrationStatus || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 16, { t: 's', v: sanitizeExcelString(rec.region || ''), s: STYLE_LEDGER_CELL });
        setCell(r, 17, { t: 's', v: sanitizeExcelString(rec.assignee || ''), s: STYLE_LEDGER_CELL });
    });

    let cursor = 18;
    const colMonthLabel = cursor++;

    const allocateGroup = (groupTitle, subLabels) => {
        const start = cursor;
        for (let i = 0; i < subLabels.length; i++) {
            const c = cursor++;
            setCell(0, c, { t: 's', v: i === 0 ? groupTitle : '', s: STYLE_STAT_GROUP });
            setCell(1, c, { t: 's', v: subLabels[i], s: STYLE_STAT_SUBHEADER });
        }
        if (subLabels.length > 1) {
            merges.push({ s: { r: 0, c: start }, e: { r: 0, c: cursor - 1 } });
        }
        return start;
    };

    setCell(0, colMonthLabel, {
        t: 's',
        v: '제12조 2 통계',
        s: STYLE_STAT_GROUP,
    });
    setCell(1, colMonthLabel, { t: 's', v: '구분(월)', s: STYLE_STAT_SUBHEADER });

    const cAgency = allocateGroup('1. 기관현황', ['계', '경찰', '소방', '경찰소방', '기타']);
    const cGender = allocateGroup('2. 정보제공(건) 및 성별 현황', ['정보제공(계)', '남', '여', '미상']);
    const cTarget = allocateGroup('3. 정보제공 대상(건)', ['계', '자살시도자', '자살시도자가족', '자살유족', '미상']);
    const cAge = allocateGroup('4. 연령대(건)', [
        '계',
        '10세 미만',
        '10대',
        '20대',
        '30대',
        '40대',
        '50대',
        '60대',
        '70대',
        '80세 이상',
        '미상',
    ]);
    const cProcess = allocateGroup('5. 처리 현황(건)', ['계', '개인정보파기', '서비스동의', '처리중']);
    const cIntervention = allocateGroup('6. 개입·사후관리 진행현황', [
        '계',
        '일반상담',
        '등록(자살위기지원서비스)',
        '기타/미기재',
    ]);
    const cDisposal = allocateGroup('7. 개인정보 파기 사유', [
        '계',
        '서비스거부',
        '개인정보파기요청',
        '연락처오류',
        '부재',
        '기타',
    ]);

    const nonEtcRegions = stats.regionColumns.filter((reg) => reg !== '기타');
    const cRegion = allocateGroup('8. 읍/면/동 지역별 현황', ['계', ...nonEtcRegions, '기타']);
    const cConsentRate = allocateGroup('서비스동의율', ['동의율']);

    const staffColumns = stats.assigneeColumns;
    const cAssignee = allocateGroup('담당자별 의뢰수', ['계', ...staffColumns, '미배정']);
    const lastStatColIdx = cursor - 1;
    const shouldIncludeRequesterInfo = Boolean(includeRequesterInfo);
    let colRequesterInfo = null;
    if (shouldIncludeRequesterInfo) {
        colRequesterInfo = cursor++;
        setCell(0, colRequesterInfo, { t: 's', v: '의뢰자 정보 (재단 보고 제외)', s: STYLE_STAT_GROUP });
        setCell(1, colRequesterInfo, { t: 's', v: '의뢰자 정보', s: STYLE_LEDGER_HEADER });
        yearFiltered.forEach((rawRecord, idx) => {
            const r = idx + 2;
            const rec = maskDestroyedSuicideRecordForExport(rawRecord, anonymizeDestroyed);
            const infoText = String(rec?.requesterInfo ?? '').trim();
            setCell(r, colRequesterInfo, {
                t: 's',
                v: sanitizeExcelString(infoText),
                s: STYLE_NOTE_CELL,
            });
        });
    }
    let colNotes = null;
    let colRemarks = null;
    if (includeNotes) {
        colNotes = cursor++;
        setCell(0, colNotes, { t: 's', v: '상담 메모 (참고)', s: STYLE_STAT_GROUP });
        setCell(1, colNotes, { t: 's', v: '상담 메모', s: STYLE_LEDGER_HEADER });
        colRemarks = cursor++;
        setCell(0, colRemarks, { t: 's', v: '비고 (참고)', s: STYLE_STAT_GROUP });
        setCell(1, colRemarks, { t: 's', v: '비고', s: STYLE_LEDGER_HEADER });
        yearFiltered.forEach((rawRecord, idx) => {
            const r = idx + 2;
            const rec = maskDestroyedSuicideRecordForExport(rawRecord, anonymizeDestroyed);
            const memoText = formatSuicideNotesForExcel(rawRecord, anonymizeDestroyed);
            setCell(r, colNotes, {
                t: 's',
                v: sanitizeExcelString(memoText),
                s: STYLE_NOTE_CELL,
            });
            const remarksText = String(rec?.remarks ?? '').trim();
            setCell(r, colRemarks, {
                t: 's',
                v: sanitizeExcelString(remarksText),
                s: STYLE_NOTE_CELL,
            });
        });
    }
    const lastColIdx = cursor - 1;

    const totalInfoColLetter = colLetter(cGender);
    const consentedColLetter = colLetter(cProcess + 2);
    const totalSummaryExcelRow = 15;

    setCell(0, 14, { t: 's', v: '총 의뢰(건)', s: STYLE_CONSENT_LABEL });
    setCell(0, 15, {
        t: 'n',
        f: `${totalInfoColLetter}${totalSummaryExcelRow}`,
        v: stats.total.total,
        s: STYLE_CONSENT_LABEL,
    });
    setCell(0, 16, { t: 's', v: '서비스동의율', s: STYLE_CONSENT_LABEL });
    setCell(0, 17, {
        t: 'n',
        f: `IF(${totalInfoColLetter}${totalSummaryExcelRow}=0,0,${consentedColLetter}${totalSummaryExcelRow}/${totalInfoColLetter}${totalSummaryExcelRow})`,
        v: stats.total.total > 0 ? stats.total.process.consented / stats.total.total : 0,
        s: STYLE_CONSENT_RATE,
    });

    const fRange = `$F$3:$F$${maxRangeRow}`;
    const cRange = `$C$3:$C$${maxRangeRow}`;
    const iRange = `$I$3:$I$${maxRangeRow}`;
    const kRange = `$K$3:$K$${maxRangeRow}`;
    const lRange = `$L$3:$L$${maxRangeRow}`;
    const mRange = `$M$3:$M$${maxRangeRow}`;
    const nRange = `$N$3:$N$${maxRangeRow}`;
    const oRange = `$O$3:$O$${maxRangeRow}`;
    const qRange = `$Q$3:$Q$${maxRangeRow}`;
    const rRange = `$R$3:$R$${maxRangeRow}`;

    for (let m = 1; m <= 12; m++) {
        const row0 = m + 1;
        const exRow = m + 2;
        const mStat = stats.months[m - 1];
        const totalRef = `${totalInfoColLetter}${exRow}`;

        setCell(row0, colMonthLabel, { t: 's', v: `${m}월`, s: STYLE_STAT_SUBHEADER });

        setCell(row0, cAgency + 1, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${cRange},"경찰")`,
            v: mStat.agency.police,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAgency + 2, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${cRange},"소방")`,
            v: mStat.agency.fire,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAgency + 3, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${cRange},"경찰소방")`,
            v: mStat.agency.policeFire,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAgency + 4, {
            t: 'n',
            f: `${totalRef}-SUM(${colLetter(cAgency + 1)}${exRow}:${colLetter(cAgency + 3)}${exRow})`,
            v: mStat.agency.other,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAgency, {
            t: 'n',
            f: `SUM(${colLetter(cAgency + 1)}${exRow}:${colLetter(cAgency + 4)}${exRow})`,
            v: mStat.agency.total,
            s: STYLE_STAT_TOTAL,
        });

        setCell(row0, cGender, {
            t: 'n',
            f: `COUNTIF(${fRange},${m})`,
            v: mStat.gender.total,
            s: STYLE_STAT_TOTAL,
        });
        setCell(row0, cGender + 1, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${iRange},"남")`,
            v: mStat.gender.male,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cGender + 2, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${iRange},"여")`,
            v: mStat.gender.female,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cGender + 3, {
            t: 'n',
            f: `${totalRef}-${colLetter(cGender + 1)}${exRow}-${colLetter(cGender + 2)}${exRow}`,
            v: mStat.gender.unknown,
            s: STYLE_STAT_CELL,
        });

        setCell(row0, cTarget + 1, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${lRange},"자살시도자")`,
            v: mStat.target.self,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cTarget + 2, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${lRange},"자살시도자가족")`,
            v: mStat.target.family,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cTarget + 3, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${lRange},"자살유족")`,
            v: mStat.target.bereaved,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cTarget + 4, {
            t: 'n',
            f: `${totalRef}-SUM(${colLetter(cTarget + 1)}${exRow}:${colLetter(cTarget + 3)}${exRow})`,
            v: mStat.target.unknown,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cTarget, {
            t: 'n',
            f: `SUM(${colLetter(cTarget + 1)}${exRow}:${colLetter(cTarget + 4)}${exRow})`,
            v: mStat.target.total,
            s: STYLE_STAT_TOTAL,
        });

        const ageBands = [
            ['>=0', '<=9', mStat.age.underTen],
            ['>=10', '<=19', mStat.age.tens],
            ['>=20', '<=29', mStat.age.twenties],
            ['>=30', '<=39', mStat.age.thirties],
            ['>=40', '<=49', mStat.age.forties],
            ['>=50', '<=59', mStat.age.fifties],
            ['>=60', '<=69', mStat.age.sixties],
            ['>=70', '<=79', mStat.age.seventies],
        ];
        ageBands.forEach(([minCond, maxCond, val], idx) => {
            setCell(row0, cAge + 1 + idx, {
                t: 'n',
                f: `COUNTIFS(${fRange},${m},${kRange},"${minCond}",${kRange},"${maxCond}")`,
                v: val,
                s: STYLE_STAT_CELL,
            });
        });
        setCell(row0, cAge + 9, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${kRange},">=80")`,
            v: mStat.age.eightiesOver,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAge + 10, {
            t: 'n',
            f: `${totalRef}-SUM(${colLetter(cAge + 1)}${exRow}:${colLetter(cAge + 9)}${exRow})`,
            v: mStat.age.unknown,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cAge, {
            t: 'n',
            f: `SUM(${colLetter(cAge + 1)}${exRow}:${colLetter(cAge + 10)}${exRow})`,
            v: mStat.age.total,
            s: STYLE_STAT_TOTAL,
        });

        setCell(row0, cProcess + 1, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${mRange},"개인정보파기")`,
            v: mStat.process.destroyed,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cProcess + 2, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${mRange},"서비스동의")`,
            v: mStat.process.consented,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cProcess + 3, {
            t: 'n',
            f: `${totalRef}-${colLetter(cProcess + 1)}${exRow}-${colLetter(cProcess + 2)}${exRow}`,
            v: mStat.process.processing,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cProcess, {
            t: 'n',
            f: `SUM(${colLetter(cProcess + 1)}${exRow}:${colLetter(cProcess + 3)}${exRow})`,
            v: mStat.process.total,
            s: STYLE_STAT_TOTAL,
        });

        setCell(row0, cIntervention + 1, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${oRange},"일반상담")`,
            v: mStat.intervention.general,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cIntervention + 2, {
            t: 'n',
            f: `COUNTIFS(${fRange},${m},${oRange},"등록(자살위기지원서비스)")`,
            v: mStat.intervention.crisis,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cIntervention + 3, {
            t: 'n',
            f: `${totalRef}-${colLetter(cIntervention + 1)}${exRow}-${colLetter(cIntervention + 2)}${exRow}`,
            v: mStat.intervention.other,
            s: STYLE_STAT_CELL,
        });
        setCell(row0, cIntervention, {
            t: 'n',
            f: `SUM(${colLetter(cIntervention + 1)}${exRow}:${colLetter(cIntervention + 3)}${exRow})`,
            v: mStat.intervention.total,
            s: STYLE_STAT_TOTAL,
        });

        const disposalMap = [
            ['서비스거부', mStat.disposal.reject],
            ['개인정보파기요청', mStat.disposal.request],
            ['연락처오류', mStat.disposal.contactError],
            ['부재', mStat.disposal.absence],
            ['기타', mStat.disposal.other],
        ];
        disposalMap.forEach(([reasonLabel, val], idx) => {
            setCell(row0, cDisposal + 1 + idx, {
                t: 'n',
                f: `COUNTIFS(${fRange},${m},${mRange},"개인정보파기",${nRange},"${reasonLabel}")`,
                v: val,
                s: STYLE_STAT_CELL,
            });
        });
        setCell(row0, cDisposal, {
            t: 'n',
            f: `SUM(${colLetter(cDisposal + 1)}${exRow}:${colLetter(cDisposal + 5)}${exRow})`,
            v: mStat.disposal.total,
            s: STYLE_STAT_TOTAL,
        });

        nonEtcRegions.forEach((regName, idx) => {
            setCell(row0, cRegion + 1 + idx, {
                t: 'n',
                f: `COUNTIFS(${fRange},${m},${qRange},"${regName}")`,
                v: mStat.regions[regName] || 0,
                s: STYLE_STAT_CELL,
            });
        });
        const etcRegionCol = cRegion + 1 + nonEtcRegions.length;
        if (nonEtcRegions.length > 0) {
            setCell(row0, etcRegionCol, {
                t: 'n',
                f: `${totalRef}-SUM(${colLetter(cRegion + 1)}${exRow}:${colLetter(etcRegionCol - 1)}${exRow})`,
                v: mStat.regions['기타'] || 0,
                s: STYLE_STAT_CELL,
            });
        } else {
            setCell(row0, etcRegionCol, {
                t: 'n',
                f: totalRef,
                v: mStat.regions['기타'] || 0,
                s: STYLE_STAT_CELL,
            });
        }
        setCell(row0, cRegion, {
            t: 'n',
            f: `SUM(${colLetter(cRegion + 1)}${exRow}:${colLetter(etcRegionCol)}${exRow})`,
            v: mStat.regionTotal,
            s: STYLE_STAT_TOTAL,
        });

        setCell(row0, cConsentRate, {
            t: 'n',
            f: `IF(${totalRef}=0,0,${consentedColLetter}${exRow}/${totalRef})`,
            v: mStat.total > 0 ? mStat.process.consented / mStat.total : 0,
            s: STYLE_STAT_RATE,
        });

        staffColumns.forEach((staffName, idx) => {
            setCell(row0, cAssignee + 1 + idx, {
                t: 'n',
                f: `COUNTIFS(${fRange},${m},${rRange},"${staffName.replace(/"/g, '')}")`,
                v: mStat.assignees[staffName] || 0,
                s: STYLE_STAT_CELL,
            });
        });
        const unassignedCol = cAssignee + 1 + staffColumns.length;
        if (staffColumns.length > 0) {
            setCell(row0, unassignedCol, {
                t: 'n',
                f: `${totalRef}-SUM(${colLetter(cAssignee + 1)}${exRow}:${colLetter(unassignedCol - 1)}${exRow})`,
                v: mStat.assignees['미배정'] || 0,
                s: STYLE_STAT_CELL,
            });
        } else {
            setCell(row0, unassignedCol, {
                t: 'n',
                f: totalRef,
                v: mStat.assignees['미배정'] || 0,
                s: STYLE_STAT_CELL,
            });
        }
        setCell(row0, cAssignee, {
            t: 'n',
            f: `SUM(${colLetter(cAssignee + 1)}${exRow}:${colLetter(unassignedCol)}${exRow})`,
            v: mStat.assigneeTotal,
            s: STYLE_STAT_TOTAL,
        });
    }

    const totalRow0 = 14;
    setCell(totalRow0, colMonthLabel, { t: 's', v: '합계', s: STYLE_STAT_TOTAL });

    const sumValuesByCol = (c) => {
        let sum = 0;
        for (let r = 2; r <= 13; r++) {
            const cell = ws[cellAddr(r, c)];
            if (cell && typeof cell.v === 'number') sum += cell.v;
        }
        return sum;
    };

    for (let c = colMonthLabel + 1; c <= lastStatColIdx; c++) {
        if (c === cConsentRate) {
            setCell(totalRow0, c, {
                t: 'n',
                f: `IF(${totalInfoColLetter}${totalSummaryExcelRow}=0,0,${consentedColLetter}${totalSummaryExcelRow}/${totalInfoColLetter}${totalSummaryExcelRow})`,
                v: stats.total.total > 0 ? stats.total.process.consented / stats.total.total : 0,
                s: STYLE_STAT_RATE,
            });
        } else {
            const cLet = colLetter(c);
            setCell(totalRow0, c, {
                t: 'n',
                f: `SUM(${cLet}3:${cLet}14)`,
                v: sumValuesByCol(c),
                s: STYLE_STAT_TOTAL,
            });
        }
    }

    const lastRow0 = Math.max(totalRow0, yearFiltered.length + 1);
    ws['!ref'] = `A1:${colLetter(lastColIdx)}${lastRow0 + 1}`;
    ws['!merges'] = merges;

    const cols = SUICIDE_OFFICIAL_EXCEL_COLUMNS.map((col) => ({ wch: col.widthCh }));
    cols.push({ wch: 9.5 });
    for (let c = colMonthLabel + 1; c <= lastStatColIdx; c++) {
        cols.push({ wch: c === cIntervention + 2 ? 18 : 9.2 });
    }
    if (colRequesterInfo !== null) {
        cols.push({ wch: 24 });
    }
    if (colNotes !== null) {
        cols.push({ wch: 44 });
    }
    if (colRemarks !== null) {
        cols.push({ wch: 32 });
    }
    ws['!cols'] = cols;
    ws['!rows'] = [{ hpt: 28 }, { hpt: 26 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    const rawArrayBuf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });

    const validations = [
        { sqref: `C3:C${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_AGENCIES) },
        { sqref: `I3:I${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_GENDERS) },
        { sqref: `L3:L${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_TARGETS) },
        { sqref: `M3:M${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_PROCESSES) },
        { sqref: `N3:N${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_DISPOSAL_REASONS) },
        { sqref: `O3:O${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_INTERVENTIONS) },
        { sqref: `P3:P${maxRangeRow}`, list: joinValidationList(SUICIDE_EXCEL_REGISTRATIONS) },
        { sqref: `Q3:Q${maxRangeRow}`, list: joinValidationList(regionOptions) },
    ];
    const eligibleValidationStaff = filterSuicideAssigneeUsers(
        users,
        normalizeSuicideAccessScope(suicideAccessScope),
    ).map((u) => String(u.name ?? '').trim());
    const validationStaffList = Array.from(new Set([...eligibleValidationStaff, ...staffColumns].filter(Boolean)));
    if (validationStaffList.length > 0) {
        const staffListStr = joinValidationList(validationStaffList);
        if (staffListStr) {
            validations.push({ sqref: `R3:R${maxRangeRow}`, list: staffListStr });
        }
    }

    return injectWorksheetFreezeAndValidations(new Uint8Array(rawArrayBuf), validations);
}

export function buildSuicideSelectedColumnsExcelBuffer({
    records = [],
    year = '2026',
    hiddenColumns = SUICIDE_DEFAULT_HIDDEN_COLUMNS,
    anonymizeDestroyed = true,
    includeNotes = false,
    referenceDate = getTodayKstDateString(),
} = {}) {
    const safeYear = String(year || '2026').trim() || '2026';
    const sheetName = `${safeYear}년 자살시도자 선택열`;
    const visibleCols = resolveVisibleSuicideColumns(hiddenColumns);
    const normalizedRecords = (Array.isArray(records) ? records : [])
        .filter((r) => r && typeof r === 'object')
        .map((r) => migrateLegacySuicidePicFields(r));

    const exportCols = [
        ...visibleCols.map((c) => ({ key: c.key, label: c.label, widthCh: c.widthCh })),
        ...(includeNotes ? [{ key: '__notes__', label: '상담 메모', widthCh: 44 }] : []),
    ];

    const ws = {};
    const merges = [];
    const setCell = (r, c, cellObj) => {
        ws[cellAddr(r, c)] = cellObj;
    };

    const totalColCount = Math.max(1, exportCols.length);
    setCell(0, 0, {
        t: 's',
        v: `${safeYear}년 자살시도자 의뢰대장 (선택 열 출력 · ${normalizedRecords.length}건)`,
        s: STYLE_TITLE,
    });
    for (let c = 1; c < totalColCount; c++) {
        setCell(0, c, { t: 's', v: '', s: STYLE_TITLE });
    }
    if (totalColCount > 1) {
        merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: totalColCount - 1 } });
    }

    exportCols.forEach((col, cIdx) => {
        setCell(1, cIdx, { t: 's', v: col.label, s: STYLE_LEDGER_HEADER });
    });

    normalizedRecords.forEach((rawRecord, rowIdx) => {
        const r = rowIdx + 2;
        const isMasked = shouldMaskDestroyedSuicideRecord(rawRecord, anonymizeDestroyed);
        const effectiveRec = maskDestroyedSuicideRecordForExport(rawRecord, anonymizeDestroyed);
        exportCols.forEach((col, cIdx) => {
            if (col.key === '__notes__') {
                const memoText = formatSuicideNotesForExcel(rawRecord, anonymizeDestroyed);
                setCell(r, cIdx, {
                    t: 's',
                    v: sanitizeExcelString(memoText),
                    s: STYLE_NOTE_CELL,
                });
                return;
            }
            if (isMasked && col.key === 'name') {
                setCell(r, cIdx, { t: 's', v: '', s: STYLE_LEDGER_CELL });
                return;
            }
            const rawVal = getExcelCellDisplayValue(
                effectiveRec,
                col.key,
                rowIdx,
                anonymizeDestroyed,
                referenceDate,
            );
            const cellStyle =
                col.key === 'remarks' ||
                col.key === 'requesterInfo' ||
                col.key === 'absenceIntervention' ||
                col.key === 'disposalProof'
                    ? STYLE_NOTE_CELL
                    : STYLE_LEDGER_CELL;
            if ((col.key === 'age' || col.key === 'month') && rawVal !== '' && Number.isFinite(Number(rawVal))) {
                setCell(r, cIdx, { t: 'n', v: Number(rawVal), s: STYLE_LEDGER_CELL });
            } else {
                setCell(r, cIdx, { t: 's', v: sanitizeExcelString(rawVal), s: cellStyle });
            }
        });
    });

    const lastRow0 = Math.max(1, normalizedRecords.length + 1);
    ws['!ref'] = `A1:${colLetter(totalColCount - 1)}${lastRow0 + 1}`;
    ws['!merges'] = merges;
    ws['!cols'] = exportCols.map((c) => ({ wch: c.widthCh }));
    ws['!rows'] = [{ hpt: 28 }, { hpt: 26 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    const rawArrayBuf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    return injectWorksheetFreezeAndValidations(new Uint8Array(rawArrayBuf), []);
}
