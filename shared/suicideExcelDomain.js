import {
    SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    buildReferralTransferPrefillFromSuicide,
    canReverseDestroyedSuicideStatus,
    computeSuicideAbsenceStatus,
    deriveAgeFromBirthDate,
    filterSuicideAssigneeUsers,
    formatSuicideDisposalProof,
    fromExcelGenderInput,
    getTodayKstDateString,
    isLegacyPicNameRecord,
    maskDestroyedSuicideRecordForExport,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    normalizeSuicideAccessScope,
    normalizeSuicideDisposalProofMethods,
    parseStrictBirthDateYMD,
    resolveSuicideDisplayCode,
    shouldMaskDestroyedSuicideRecord,
} from './suicideAccess.js';

export {
    SUICIDE_DEFAULT_ABSENCE_PERIOD_DAYS,
    SUICIDE_DEFAULT_ABSENCE_TARGET_COUNT,
    SUICIDE_DISPOSAL_PROOF_OPTIONS,
    buildReferralTransferPrefillFromSuicide,
    canReverseDestroyedSuicideStatus,
    computeSuicideAbsenceStatus,
    deriveAgeFromBirthDate,
    formatSuicideDisposalProof,
    fromExcelGenderInput,
    getTodayKstDateString,
    isLegacyPicNameRecord,
    migrateLegacySuicidePicFields,
    normalizeSuicideDisposalProofMethods,
    parseStrictBirthDateYMD,
    resolveSuicideDisplayCode,
};

export const SUICIDE_EXCEL_AGENCIES = ['경찰', '소방'];
export const SUICIDE_EXCEL_GENDERS = ['남', '여', '미상'];
export const SUICIDE_EXCEL_TARGETS = ['자살시도자', '자살시도자가족', '자살유족'];
export const SUICIDE_EXCEL_PROCESSES = ['개인정보파기', '서비스동의', '처리중'];
export const SUICIDE_EXCEL_DISPOSAL_REASONS = ['서비스거부', '연락처오류', '부재', '기타', '개인정보파기요청'];
export const SUICIDE_EXCEL_INTERVENTIONS = ['일반상담', '등록(자살위기지원서비스)'];
export const SUICIDE_EXCEL_REGISTRATIONS = ['등록', '미등록', '확인중', '기등록', '종결'];
export const SUICIDE_MASKED_NAME_LABEL = '개인정보파기 · 익명 처리됨';
export const SUICIDE_EXCEL_DEFAULT_REGIONS = ['기타'];
export const SUICIDE_EXCEL_AGE_BANDS = [
    { key: 'underTen', label: '10세 미만', min: 0, max: 9 },
    { key: 'tens', label: '10대', min: 10, max: 19 },
    { key: 'twenties', label: '20대', min: 20, max: 29 },
    { key: 'thirties', label: '30대', min: 30, max: 39 },
    { key: 'forties', label: '40대', min: 40, max: 49 },
    { key: 'fifties', label: '50대', min: 50, max: 59 },
    { key: 'sixties', label: '60대', min: 60, max: 69 },
    { key: 'seventies', label: '70대', min: 70, max: 79 },
    { key: 'eightiesOver', label: '80세 이상', min: 80, max: 200 },
];
export const SUICIDE_UNKNOWN_AGE_BAND = { key: 'unknown', label: '미상' };
export const SUICIDE_AGE_FILTER_LABELS = [
    ...SUICIDE_EXCEL_AGE_BANDS.map((band) => band.label),
    SUICIDE_UNKNOWN_AGE_BAND.label,
];

export const SUICIDE_EXCEL_COLUMNS = [
    { key: 'code', excelCol: 'B', label: '고유번호', widthCh: 14.8, px: 88, kind: 'text', stickyLeft: 0, placeholder: '예: 2026-001' },
    { key: 'pic', excelCol: 'G', label: 'PIC', widthCh: 13.3, px: 94, kind: 'text', stickyLeft: 88, placeholder: 'PIC 고유번호' },
    { key: 'requestAgency', excelCol: 'C', label: '의뢰기관', widthCh: 11.3, px: 76, kind: 'select', options: SUICIDE_EXCEL_AGENCIES },
    {
        key: 'requesterInfo',
        excelCol: '',
        label: '의뢰자 정보',
        subLabel: '재단 보고 제외',
        reportExcluded: true,
        widthCh: 18.0,
        px: 148,
        kind: 'text',
        placeholder: '담당자명/연락처',
    },
    { key: 'privacyAcquisitionDate', excelCol: 'D', label: '정보취득일', widthCh: 13.4, px: 96, kind: 'date_text', placeholder: 'YYYYMMDD' },
    { key: 'receiptDate', excelCol: 'E', label: '접수일자', widthCh: 13.4, px: 96, kind: 'date_text', placeholder: 'YYYYMMDD' },
    { key: 'month', excelCol: 'F', label: '월', widthCh: 7.4, px: 48, kind: 'readonly' },
    { key: 'name', excelCol: 'H', label: '이름', widthCh: 8.9, px: 162, kind: 'text', stickyLeft: 182, pii: true, placeholder: '성명 입력' },
    { key: 'gender', excelCol: 'I', label: '성별', widthCh: 9.9, px: 60, kind: 'select', options: SUICIDE_EXCEL_GENDERS, pii: true },
    { key: 'birthDate', excelCol: 'J', label: '생년월일', widthCh: 13.5, px: 96, kind: 'date_text', pii: true, placeholder: 'YYYYMMDD' },
    { key: 'age', excelCol: 'K', label: '연령', widthCh: 10.8, px: 56, kind: 'readonly', pii: true },
    { key: 'infoTarget', excelCol: 'L', label: '정보제공대상', widthCh: 17.3, px: 112, kind: 'select', options: SUICIDE_EXCEL_TARGETS },
    { key: 'processingStatus', excelCol: 'M', label: '처리구분', widthCh: 15.0, px: 98, kind: 'select', options: SUICIDE_EXCEL_PROCESSES },
    { key: 'disposalReason', excelCol: 'N', label: '파기사유', widthCh: 19.0, px: 108, kind: 'select', options: SUICIDE_EXCEL_DISPOSAL_REASONS },
    { key: 'interventionStatus', excelCol: 'O', label: '개입현황', widthCh: 30.0, px: 152, kind: 'select', options: SUICIDE_EXCEL_INTERVENTIONS },
    { key: 'registrationStatus', excelCol: 'P', label: '등록여부', widthCh: 16.3, px: 82, kind: 'select', options: SUICIDE_EXCEL_REGISTRATIONS },
    { key: 'region', excelCol: 'Q', label: '지역', widthCh: 12.8, px: 80, kind: 'select', options: [] },
    { key: 'assignee', excelCol: 'R', label: '담당자', widthCh: 12.8, px: 80, kind: 'select', options: [] },
    {
        key: 'absenceIntervention',
        excelCol: '',
        label: '부재 개입',
        subLabel: '재단 보고 제외',
        reportExcluded: true,
        widthCh: 26.0,
        px: 196,
        kind: 'readonly',
    },
    {
        key: 'disposalProof',
        excelCol: '',
        label: '파기 증빙자료',
        subLabel: '재단 보고 제외',
        reportExcluded: true,
        widthCh: 24.0,
        px: 168,
        kind: 'multiselect',
        options: [...SUICIDE_DISPOSAL_PROOF_OPTIONS],
    },
    { key: 'remarks', excelCol: '', label: '비고', widthCh: 28.0, px: 152, kind: 'text', placeholder: '예: 정신과 입원, 주소 오류' },
];

export const SUICIDE_HIDDEN_COLUMNS_STORAGE_KEY = 'imhc_sa_hidden_columns_v1';
export const SUICIDE_DEFAULT_HIDDEN_COLUMNS = ['requestAgency', 'requesterInfo'];
export const SUICIDE_LOCKED_VISIBLE_COLUMNS = ['code', 'name'];

export function normalizeSuicideHiddenColumns(rawHidden) {
    if (!Array.isArray(rawHidden)) {
        return [...SUICIDE_DEFAULT_HIDDEN_COLUMNS];
    }
    const validKeys = new Set(SUICIDE_EXCEL_COLUMNS.map((c) => c.key));
    const locked = new Set(SUICIDE_LOCKED_VISIBLE_COLUMNS);
    const seen = new Set();
    const result = [];
    for (const entry of rawHidden) {
        const key = String(entry ?? '').trim();
        if (validKeys.has(key) && !locked.has(key) && !seen.has(key)) {
            seen.add(key);
            result.push(key);
        }
    }
    return result;
}

export function parseStoredSuicideHiddenColumns(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
        return [...SUICIDE_DEFAULT_HIDDEN_COLUMNS];
    }
    try {
        const parsed = JSON.parse(rawJson);
        if (!Array.isArray(parsed)) {
            return [...SUICIDE_DEFAULT_HIDDEN_COLUMNS];
        }
        return normalizeSuicideHiddenColumns(parsed);
    } catch {
        return [...SUICIDE_DEFAULT_HIDDEN_COLUMNS];
    }
}

export function resolveVisibleSuicideColumns(hiddenColumns = SUICIDE_DEFAULT_HIDDEN_COLUMNS) {
    const hiddenSet = new Set(normalizeSuicideHiddenColumns(hiddenColumns));
    let stickyOffset = 0;
    const visible = [];
    for (const col of SUICIDE_EXCEL_COLUMNS) {
        if (hiddenSet.has(col.key)) continue;
        if (col.stickyLeft !== undefined) {
            visible.push({ ...col, stickyLeft: stickyOffset });
            stickyOffset += col.px;
        } else {
            visible.push(col);
        }
    }
    return visible;
}

export const SUICIDE_OFFICIAL_EXCEL_COLUMNS = [
    { key: 'rowNumber', excelCol: 'A', label: '번호', widthCh: 7.9, px: 62, kind: 'readonly' },
    { key: 'code', excelCol: 'B', label: '고유번호', widthCh: 14.8, px: 100, kind: 'text' },
    { key: 'requestAgency', excelCol: 'C', label: '의뢰기관', widthCh: 11.3, px: 88, kind: 'select', options: SUICIDE_EXCEL_AGENCIES },
    { key: 'privacyAcquisitionDate', excelCol: 'D', label: '정보취득일', widthCh: 13.4, px: 104, kind: 'date_text' },
    { key: 'receiptDate', excelCol: 'E', label: '접수일자', widthCh: 13.4, px: 104, kind: 'date_text' },
    { key: 'month', excelCol: 'F', label: '월', widthCh: 7.4, px: 54, kind: 'readonly' },
    { key: 'pic', excelCol: 'G', label: 'PIC', widthCh: 13.3, px: 108, kind: 'text' },
    { key: 'name', excelCol: 'H', label: '이름', widthCh: 8.9, px: 102, kind: 'text', pii: true },
    { key: 'gender', excelCol: 'I', label: '성별', widthCh: 9.9, px: 68, kind: 'select', options: SUICIDE_EXCEL_GENDERS, pii: true },
    { key: 'birthDate', excelCol: 'J', label: '생년월일', widthCh: 13.5, px: 104, kind: 'date_text', pii: true },
    { key: 'age', excelCol: 'K', label: '연령', widthCh: 10.8, px: 64, kind: 'readonly', pii: true },
    { key: 'infoTarget', excelCol: 'L', label: '정보제공대상', widthCh: 17.3, px: 122, kind: 'select', options: SUICIDE_EXCEL_TARGETS },
    { key: 'processingStatus', excelCol: 'M', label: '처리구분', widthCh: 15.0, px: 112, kind: 'select', options: SUICIDE_EXCEL_PROCESSES },
    { key: 'disposalReason', excelCol: 'N', label: '파기사유', widthCh: 19.0, px: 124, kind: 'select', options: SUICIDE_EXCEL_DISPOSAL_REASONS },
    { key: 'interventionStatus', excelCol: 'O', label: '개입현황', widthCh: 30.0, px: 182, kind: 'select', options: SUICIDE_EXCEL_INTERVENTIONS },
    { key: 'registrationStatus', excelCol: 'P', label: '등록여부', widthCh: 16.3, px: 96, kind: 'select', options: SUICIDE_EXCEL_REGISTRATIONS },
    { key: 'region', excelCol: 'Q', label: '지역', widthCh: 12.8, px: 90, kind: 'select', options: SUICIDE_EXCEL_DEFAULT_REGIONS },
    { key: 'assignee', excelCol: 'R', label: '담당자', widthCh: 12.8, px: 92, kind: 'select', options: [] },
];

export function deriveMonthFromDate(dateText) {
    const text = String(dateText ?? '').trim();
    if (!text) return null;
    const match = text.match(/^(\d{4})[-./](\d{1,2})(?:[-./](\d{1,2}))?/);
    if (!match) return null;
    const month = Number(match[2]);
    return month >= 1 && month <= 12 ? month : null;
}

export function deriveYearFromDate(dateText) {
    const text = String(dateText ?? '').trim();
    if (!text) return '';
    const match = text.match(/^(\d{4})[-./]\d{1,2}/);
    return match ? match[1] : '';
}

export function deriveYearMonthFromDate(dateText) {
    const text = String(dateText ?? '').trim();
    if (!text) return '';
    const match = text.match(/^(\d{4})[-./](\d{1,2})(?:[-./](\d{1,2}))?/);
    if (match) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12) {
            return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
        }
        return '';
    }
    const digits = text.replace(/[^0-9]/g, '');
    if ((digits.length === 6 || digits.length === 8) && /^[\d\s./-]+$/.test(text)) {
        const year = Number(digits.slice(0, 4));
        const month = Number(digits.slice(4, 6));
        if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12) {
            return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
        }
    }
    return '';
}

export function deriveSuicideAgeBandFromNumber(ageNum) {
    if (typeof ageNum !== 'number' || !Number.isFinite(ageNum) || ageNum < 0) {
        return SUICIDE_UNKNOWN_AGE_BAND;
    }
    for (const band of SUICIDE_EXCEL_AGE_BANDS) {
        if (ageNum >= band.min && ageNum <= band.max) {
            return { key: band.key, label: band.label };
        }
    }
    if (ageNum >= 80) {
        return { key: 'eightiesOver', label: '80세 이상' };
    }
    return SUICIDE_UNKNOWN_AGE_BAND;
}

export function classifySuicideAgeBand(
    rawRecord,
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
) {
    if (!rawRecord || typeof rawRecord !== 'object') {
        return SUICIDE_UNKNOWN_AGE_BAND;
    }
    if (shouldMaskDestroyedSuicideRecord(rawRecord, anonymizeDestroyed)) {
        return SUICIDE_UNKNOWN_AGE_BAND;
    }
    const ageNum = deriveAgeFromBirthDate(rawRecord.birthDate, referenceDate);
    return deriveSuicideAgeBandFromNumber(ageNum);
}

export function validateAndFormatExcelDateInput(rawValue, { fieldLabel = '날짜', disallowFutureDate = '' } = {}) {
    const text = String(rawValue ?? '').trim();
    if (!text) {
        return { formatted: '' };
    }
    let parsed = parseStrictBirthDateYMD(text);
    if (!parsed) {
        const digits = text.replace(/[^0-9]/g, '');
        if (digits.length === 8 && /^[\d\s./-]+$/.test(text)) {
            parsed = parseStrictBirthDateYMD(digits);
        }
    }
    if (!parsed) {
        return {
            error: `${fieldLabel} 형식이 올바르지 않습니다. 8자리 숫자(예: 19900101) 또는 YYYY-MM-DD 형식으로 유효한 날짜를 입력해 주세요.`,
        };
    }
    if (disallowFutureDate) {
        const ref = parseStrictBirthDateYMD(disallowFutureDate);
        if (ref && parsed.formatted > ref.formatted) {
            return {
                error: `${fieldLabel}은(는) 오늘(${ref.formatted}) 이후 날짜로 입력할 수 없습니다.`,
            };
        }
    }
    return { formatted: parsed.formatted };
}

export function normalizeExcelDateInput(rawValue) {
    const text = String(rawValue ?? '').trim();
    if (!text) return '';
    const checked = validateAndFormatExcelDateInput(text);
    return checked.formatted !== undefined ? checked.formatted : text;
}

export function toExcelGenderDisplay(rawGender) {
    const v = String(rawGender ?? '').trim();
    if (!v) return '';
    if (v === '남' || v === '남성') return '남';
    if (v === '여' || v === '여성') return '여';
    if (v === '기타' || v === '미상') return '미상';
    return v;
}

export function toExcelInfoTargetDisplay(rawTarget) {
    const v = String(rawTarget ?? '').trim();
    if (!v) return '';
    if (v === '자살시도자' || v === '본인') return '자살시도자';
    if (v === '자살시도자 가족' || v === '자살시도자가족' || v === '가족') return '자살시도자가족';
    if (v === '자살유족' || v === '유족') return '자살유족';
    if (v === '미상') return '미상';
    return v;
}

export function fromExcelInfoTargetInput(input) {
    const v = String(input ?? '').trim();
    if (!v) return '';
    if (v === '자살시도자' || v === '본인') return '자살시도자';
    if (v === '자살시도자가족' || v === '자살시도자 가족' || v === '가족') return '자살시도자 가족';
    if (v === '자살유족' || v === '유족') return '자살유족';
    if (v === '미상') return '미상';
    return v;
}

export function toExcelInterventionDisplay(rawIntervention) {
    const v = String(rawIntervention ?? '').trim();
    if (!v) return '';
    if (v === '일반상담' || v === '일반상담(미등록)') return '일반상담';
    if (v === '등록(자살위기지원서비스)' || v === '자살위기지원서비스(등록_미등록)') return '등록(자살위기지원서비스)';
    return v;
}

export function fromExcelInterventionInput(input) {
    const v = String(input ?? '').trim();
    if (!v) return '';
    if (v === '일반상담' || v === '일반상담(미등록)') return '일반상담(미등록)';
    if (
        v === '등록(자살위기지원서비스)' ||
        v === '자살위기지원서비스(등록_미등록)' ||
        v === '자살위기지원서비스'
    ) {
        return '자살위기지원서비스(등록_미등록)';
    }
    return v;
}

export function toExcelProcessingDisplay(rawStatus) {
    const v = String(rawStatus ?? '').trim();
    if (!v) return '';
    if (v === '거부') return '개인정보파기';
    return v;
}

export function buildRegionOptionList(configuredRegions = []) {
    const merged = [];
    const seen = new Set();
    if (Array.isArray(configuredRegions)) {
        for (const region of configuredRegions) {
            const trimmed = String(region ?? '').trim();
            if (trimmed && trimmed !== '기타' && !seen.has(trimmed)) {
                seen.add(trimmed);
                merged.push(trimmed);
            }
        }
    }
    merged.push('기타');
    return merged;
}

export function getExcelCellDisplayValue(
    rawRecord,
    columnKey,
    rowIndex = 0,
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
) {
    if (!rawRecord) return '';
    const record = migrateLegacySuicidePicFields(rawRecord);
    const masked = shouldMaskDestroyedSuicideRecord(record, anonymizeDestroyed);
    switch (columnKey) {
        case 'rowNumber':
            return String(rowIndex + 1);
        case 'code':
            return resolveSuicideDisplayCode(record);
        case 'requestAgency':
            return String(record.requestAgency || '');
        case 'requesterInfo':
            return masked ? '' : String(record.requesterInfo || '');
        case 'privacyAcquisitionDate':
            return String(record.privacyAcquisitionDate || '');
        case 'receiptDate':
            return String(record.receiptDate || '');
        case 'month': {
            const m = deriveMonthFromDate(record.receiptDate || record.privacyAcquisitionDate);
            return m ? String(m) : '';
        }
        case 'pic':
            return String(record.pic || '');
        case 'name':
            return masked ? SUICIDE_MASKED_NAME_LABEL : String(record.name || '');
        case 'gender':
            return masked ? '' : toExcelGenderDisplay(record.gender);
        case 'birthDate':
            return masked ? '' : String(record.birthDate || '');
        case 'age': {
            if (masked) return '';
            const manAge = deriveAgeFromBirthDate(record.birthDate, referenceDate);
            return manAge === null ? '' : String(manAge);
        }
        case 'infoTarget':
            return toExcelInfoTargetDisplay(record.infoTarget);
        case 'processingStatus':
            return String(record.processingStatus || '');
        case 'disposalReason':
            return String(record.disposalReason || '');
        case 'interventionStatus':
            return toExcelInterventionDisplay(record.interventionStatus);
        case 'registrationStatus':
            return String(record.registrationStatus || '');
        case 'region':
            return String(record.region || '');
        case 'assignee':
            return String(record.assignee || '');
        case 'absenceIntervention':
            return computeSuicideAbsenceStatus(record, referenceDate).summaryText;
        case 'disposalProof':
            return formatSuicideDisposalProof(record);
        case 'remarks':
            return masked ? '' : String(record.remarks || '');
        default:
            return '';
    }
}

export function isCellEditable(record, columnKey, anonymizeDestroyed = false, options = {}) {
    if (
        columnKey === 'rowNumber' ||
        columnKey === 'month' ||
        columnKey === 'age' ||
        columnKey === 'absenceIntervention'
    ) {
        return false;
    }
    if (columnKey === 'disposalProof') {
        return String(record?.processingStatus ?? '').trim() === '개인정보파기';
    }
    if (
        columnKey === 'processingStatus' &&
        !canReverseDestroyedSuicideStatus(record, '', { isAdmin: options?.isAdmin === true })
    ) {
        return false;
    }
    const masked = shouldMaskDestroyedSuicideRecord(record, anonymizeDestroyed);
    if (
        masked &&
        (columnKey === 'name' ||
            columnKey === 'gender' ||
            columnKey === 'birthDate' ||
            columnKey === 'age' ||
            columnKey === 'requesterInfo' ||
            columnKey === 'remarks')
    ) {
        return false;
    }
    return true;
}

export function parseExcelCellInputToPatch(rawRecord, columnKey, rawInput, options = {}) {
    const record = migrateLegacySuicidePicFields(rawRecord);
    const hadLegacyPic = Boolean(rawRecord && isLegacyPicNameRecord(rawRecord.pic));
    const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(options.anonymizeDestroyed);
    if (!isCellEditable(record, columnKey, anonymizeDestroyed, options)) {
        return null;
    }
    const text = String(rawInput ?? '').trim();
    const referenceDate =
        options.referenceDate ||
        (typeof options.referenceYear === 'number' && Number.isFinite(options.referenceYear)
            ? `${Math.trunc(options.referenceYear)}-12-31`
            : getTodayKstDateString());

    switch (columnKey) {
        case 'code': {
            const currentCode = String(record?.sn || '');
            if (text === currentCode || (!currentCode && text === String(record?.uid || ''))) return null;
            return { sn: text };
        }
        case 'requestAgency':
            return text === String(record?.requestAgency || '') ? null : { requestAgency: text };
        case 'requesterInfo':
            if (text === String(record?.requesterInfo || '') && !hadLegacyPic) return null;
            return hadLegacyPic ? { requesterInfo: text, pic: '' } : { requesterInfo: text };
        case 'privacyAcquisitionDate': {
            const checked = validateAndFormatExcelDateInput(text, { fieldLabel: '정보취득일' });
            if (checked.error) return { error: checked.error };
            return checked.formatted === String(record?.privacyAcquisitionDate || '')
                ? null
                : { privacyAcquisitionDate: checked.formatted };
        }
        case 'receiptDate': {
            const checked = validateAndFormatExcelDateInput(text, { fieldLabel: '접수일자' });
            if (checked.error) return { error: checked.error };
            return checked.formatted === String(record?.receiptDate || '')
                ? null
                : { receiptDate: checked.formatted };
        }
        case 'pic':
            if (text === String(record?.pic || '') && !hadLegacyPic) return null;
            return hadLegacyPic
                ? { pic: text, requesterInfo: String(record?.requesterInfo || '') }
                : { pic: text };
        case 'name':
            return text === String(record?.name || '') ? null : { name: text };
        case 'gender': {
            const mapped = fromExcelGenderInput(text);
            return mapped === String(record?.gender || '') ? null : { gender: mapped };
        }
        case 'birthDate': {
            const checked = validateAndFormatExcelDateInput(text, {
                fieldLabel: '생년월일',
                disallowFutureDate: String(referenceDate),
            });
            if (checked.error) return { error: checked.error };
            const normalized = checked.formatted;
            const derivedAge = deriveAgeFromBirthDate(normalized, referenceDate);
            const nextStoredAge = derivedAge !== null ? derivedAge : 0;
            if (normalized === String(record?.birthDate || '') && Number(record?.age ?? 0) === nextStoredAge) {
                return null;
            }
            return { birthDate: normalized, age: nextStoredAge };
        }
        case 'infoTarget': {
            const mapped = fromExcelInfoTargetInput(text);
            return mapped === String(record?.infoTarget || '') ? null : { infoTarget: mapped };
        }
        case 'processingStatus': {
            if (!text) return null;
            if (text === String(record?.processingStatus || '')) return null;
            const patch = { processingStatus: text };
            if (text === '서비스동의' && !record?.interventionStatus) {
                patch.interventionStatus = '자살위기지원서비스(등록_미등록)';
            }
            if (text !== '개인정보파기' && text !== '거부' && String(record?.disposalReason || '').trim()) {
                patch.disposalReason = '';
            }
            if (text !== '개인정보파기') {
                if (Array.isArray(record?.disposalProofMethods) && record.disposalProofMethods.length > 0) {
                    patch.disposalProofMethods = [];
                }
                if (String(record?.disposalProofOther || '').trim()) {
                    patch.disposalProofOther = '';
                }
            }
            return patch;
        }
        case 'disposalProof': {
            if (String(record?.processingStatus || '') !== '개인정보파기') return null;
            if (!text) {
                const hadMethods = Array.isArray(record?.disposalProofMethods) && record.disposalProofMethods.length > 0;
                const hadOther = Boolean(String(record?.disposalProofOther || '').trim());
                if (!hadMethods && !hadOther) return null;
                return {
                    disposalProofMethods: [],
                    ...(hadOther ? { disposalProofOther: '' } : {}),
                };
            }
            const tokens = text
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
            let nextOther = String(record?.disposalProofOther || '').trim();
            const parsedMethods = [];
            for (const tok of tokens) {
                const otherMatch = tok.match(/^기타\s*\((.*)\)$/);
                if (otherMatch) {
                    parsedMethods.push('기타');
                    nextOther = otherMatch[1].trim();
                } else {
                    parsedMethods.push(tok);
                }
            }
            const normalizedMethods = normalizeSuicideDisposalProofMethods(parsedMethods);
            if (!normalizedMethods.includes('기타')) {
                nextOther = '';
            }
            const prevMethods = normalizeSuicideDisposalProofMethods(record?.disposalProofMethods);
            const prevOther = String(record?.disposalProofOther || '').trim();
            if (
                JSON.stringify(prevMethods) === JSON.stringify(normalizedMethods) &&
                prevOther === nextOther
            ) {
                return null;
            }
            return {
                disposalProofMethods: normalizedMethods,
                disposalProofOther: nextOther,
            };
        }
        case 'disposalReason':
            return text === String(record?.disposalReason || '') ? null : { disposalReason: text };
        case 'interventionStatus': {
            const mapped = fromExcelInterventionInput(text);
            return mapped === String(record?.interventionStatus || '') ? null : { interventionStatus: mapped };
        }
        case 'registrationStatus':
            return text === String(record?.registrationStatus || '') ? null : { registrationStatus: text };
        case 'region':
            return text === String(record?.region || '') ? null : { region: text };
        case 'assignee': {
            if (text === String(record?.assignee || '')) return null;
            if (text && Array.isArray(options.eligibleAssignees) && options.eligibleAssignees.length > 0) {
                const allowed = options.eligibleAssignees.some((u) => {
                    const name = typeof u === 'string' ? u.trim() : String(u?.name ?? '').trim();
                    return name === text;
                });
                const preserved = String(record?.assignee ?? '').trim();
                if (!allowed && text !== preserved) {
                    return { error: `담당 범위 밖 직원(${text})은 지정할 수 없습니다.` };
                }
            }
            return { assignee: text };
        }
        case 'remarks':
            return text === String(record?.remarks || '') ? null : { remarks: text };
        default:
            return null;
    }
}

export function parseTsvClipboard(clipboardText) {
    const raw = String(clipboardText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!raw) return [];
    const trimmedTrailing = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    if (!trimmedTrailing) return [];
    return trimmedTrailing.split('\n').map((line) => line.split('\t'));
}

function isStrictDateCell(val) {
    const text = String(val ?? '').trim();
    if (!text) return false;
    if (parseStrictBirthDateYMD(text)) return true;
    const digits = text.replace(/[^0-9]/g, '');
    return digits.length === 8 && /^[\d\s./-]+$/.test(text) && Boolean(parseStrictBirthDateYMD(digits));
}

function isMonthLikeCell(val) {
    const text = String(val ?? '').trim();
    if (text === '') return true;
    if (isStrictDateCell(text)) return false;
    return /^\d{1,2}$/.test(text) && Number(text) >= 1 && Number(text) <= 12;
}

function resolvePasteColumnSequence(matrix, startColumnIndex, activeColumns = SUICIDE_EXCEL_COLUMNS) {
    if (!Array.isArray(activeColumns) || startColumnIndex < 0 || startColumnIndex >= activeColumns.length) {
        return [];
    }
    const startCol = activeColumns[startColumnIndex];
    for (const rowCells of matrix) {
        if (!Array.isArray(rowCells) || rowCells.length < 4) continue;
        if (startCol.key === 'code') {
            const firstTrimmed = String(rowCells[0] ?? '').trim();
            if (
                rowCells.length >= 6 &&
                /^\d+$/.test(firstTrimmed) &&
                (isStrictDateCell(rowCells[3]) || isStrictDateCell(rowCells[4])) &&
                isMonthLikeCell(rowCells[5]) &&
                rowCells.length <= SUICIDE_OFFICIAL_EXCEL_COLUMNS.length
            ) {
                return SUICIDE_OFFICIAL_EXCEL_COLUMNS;
            }
            if (
                rowCells.length >= 5 &&
                (isStrictDateCell(rowCells[2]) || isStrictDateCell(rowCells[3])) &&
                isMonthLikeCell(rowCells[4]) &&
                rowCells.length <= SUICIDE_OFFICIAL_EXCEL_COLUMNS.length - 1
            ) {
                return SUICIDE_OFFICIAL_EXCEL_COLUMNS.slice(1);
            }
        } else if (startCol.key === 'requestAgency') {
            if (
                rowCells.length >= 4 &&
                (isStrictDateCell(rowCells[1]) || isStrictDateCell(rowCells[2])) &&
                isMonthLikeCell(rowCells[3]) &&
                rowCells.length <= SUICIDE_OFFICIAL_EXCEL_COLUMNS.length - 2
            ) {
                return SUICIDE_OFFICIAL_EXCEL_COLUMNS.slice(2);
            }
        }
    }
    return activeColumns.slice(startColumnIndex);
}

export function buildMultiCellPastePatches({
    records,
    startRowIndex,
    startColumnIndex,
    matrix,
    columns = SUICIDE_EXCEL_COLUMNS,
    anonymizeDestroyed = false,
    isAdmin = false,
    eligibleAssignees = [],
    referenceDate = getTodayKstDateString(),
}) {
    if (!Array.isArray(matrix) || matrix.length === 0) {
        return { rowPatches: [], newRows: [], errors: [] };
    }
    const rowPatches = [];
    const newRows = [];
    const errors = [];
    const targetColumns = resolvePasteColumnSequence(matrix, startColumnIndex, columns);
    if (targetColumns.length === 0) {
        return { rowPatches: [], newRows: [], errors: [] };
    }

    for (let rOffset = 0; rOffset < matrix.length; rOffset++) {
        const rowCells = matrix[rOffset];
        if (!Array.isArray(rowCells)) continue;
        const targetRowIdx = startRowIndex + rOffset;
        const isExisting = targetRowIdx >= 0 && targetRowIdx < records.length;
        const baseRecord = isExisting
            ? records[targetRowIdx]
            : {
                  uid: '',
                  sn: '',
                  requestAgency: '경찰',
                  requesterInfo: '',
                  privacyAcquisitionDate: '',
                  receiptDate: '',
                  pic: '',
                  name: '',
                  gender: '기타',
                  birthDate: '',
                  age: 0,
                  infoTarget: '자살시도자',
                  processingStatus: '처리중',
                  disposalReason: '',
                  interventionStatus: '일반상담(미등록)',
                  registrationStatus: '미등록',
                  region: '',
                  assignee: '',
                  remarks: '',
              };

        let workingRecord = { ...baseRecord };
        let combinedPatch = {};
        let hasAnyChange = false;

        for (let cOffset = 0; cOffset < rowCells.length; cOffset++) {
            if (cOffset >= targetColumns.length) continue;
            const col = targetColumns[cOffset];
            if (!col || col.kind === 'readonly') continue;
            const cellVal = rowCells[cOffset];
            const result = parseExcelCellInputToPatch(workingRecord, col.key, cellVal, {
                anonymizeDestroyed: isExisting ? anonymizeDestroyed : false,
                isAdmin: isExisting ? Boolean(isAdmin) : true,
                eligibleAssignees,
                referenceDate,
            });
            if (!result) continue;
            if (result.error) {
                errors.push(`${targetRowIdx + 1}행 ${col.label}: ${result.error}`);
                continue;
            }
            combinedPatch = { ...combinedPatch, ...result };
            workingRecord = { ...workingRecord, ...result };
            hasAnyChange = true;
        }

        if (!hasAnyChange) continue;
        if (isExisting) {
            rowPatches.push({
                uid: baseRecord.uid,
                rowIndex: targetRowIdx,
                patch: combinedPatch,
            });
        } else {
            newRows.push(workingRecord);
        }
    }

    return { rowPatches, newRows, errors };
}

export const SUICIDE_EMPTY_FILTER_LABEL = '(빈 값)';

export function isSuicideColumnFilterActive(rule) {
    if (!rule || typeof rule !== 'object') return false;
    const hasQuery = typeof rule.query === 'string' && rule.query.trim().length > 0;
    const hasSelected = Array.isArray(rule.selectedValues);
    return hasQuery || hasSelected;
}

export function getActiveSuicideFilterColumns(columnFilters = {}) {
    if (!columnFilters || typeof columnFilters !== 'object') return [];
    const active = [];
    for (const col of SUICIDE_EXCEL_COLUMNS) {
        if (isSuicideColumnFilterActive(columnFilters[col.key])) {
            active.push(col.key);
        }
    }
    return active;
}

export const SUICIDE_YEAR_MONTH_FILTER_COLUMNS = ['privacyAcquisitionDate', 'receiptDate', 'month'];

export function getSuicideColumnFilterGroupMeta(columnKey) {
    if (SUICIDE_YEAR_MONTH_FILTER_COLUMNS.includes(columnKey)) {
        return { grouped: true, kind: 'year-month', badge: '연-월 묶음' };
    }
    if (columnKey === 'age') {
        return { grouped: true, kind: 'age-band', badge: '연령대 묶음' };
    }
    if (columnKey === 'absenceIntervention') {
        return { grouped: true, kind: 'absence-status', badge: '상태 묶음' };
    }
    return { grouped: false, kind: 'exact', badge: '' };
}

export function getSuicideColumnFilterValue(
    rawRecord,
    columnKey,
    rowIndex = 0,
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
) {
    if (!rawRecord) return '';
    if (columnKey === 'privacyAcquisitionDate') {
        return deriveYearMonthFromDate(rawRecord.privacyAcquisitionDate);
    }
    if (columnKey === 'receiptDate') {
        return deriveYearMonthFromDate(rawRecord.receiptDate);
    }
    if (columnKey === 'month') {
        return deriveYearMonthFromDate(rawRecord.receiptDate || rawRecord.privacyAcquisitionDate);
    }
    if (columnKey === 'age') {
        return classifySuicideAgeBand(rawRecord, anonymizeDestroyed, referenceDate).label;
    }
    if (columnKey === 'absenceIntervention') {
        return computeSuicideAbsenceStatus(rawRecord, referenceDate).statusLabel;
    }
    return getExcelCellDisplayValue(rawRecord, columnKey, rowIndex, anonymizeDestroyed, referenceDate);
}

function buildFilterSearchableHaystack(columnKey, filterValue, displayValue) {
    const parts = [String(filterValue ?? ''), String(displayValue ?? '')];
    if (SUICIDE_YEAR_MONTH_FILTER_COLUMNS.includes(columnKey) && filterValue) {
        const ymMatch = String(filterValue).match(/^(\d{4})-(\d{2})$/);
        if (ymMatch) {
            const yearText = ymMatch[1];
            const paddedMonth = ymMatch[2];
            const plainMonth = String(Number(paddedMonth));
            parts.push(`${yearText}년 ${plainMonth}월`, `${yearText}년 ${paddedMonth}월`, `${yearText}.${paddedMonth}`, `${plainMonth}월`);
        }
    }
    return parts.join(' ').toLowerCase();
}

function matchesSingleSuicideColumnFilter(columnKey, filterValue, displayValue, rule) {
    if (!isSuicideColumnFilterActive(rule)) return true;
    const bucketText = String(filterValue ?? '');
    if (typeof rule.query === 'string' && rule.query.trim().length > 0) {
        const needle = rule.query.trim().toLowerCase();
        const haystack = buildFilterSearchableHaystack(columnKey, bucketText, displayValue);
        if (!haystack.includes(needle)) {
            return false;
        }
    }
    if (Array.isArray(rule.selectedValues)) {
        if (!rule.selectedValues.includes(bucketText)) {
            return false;
        }
    }
    return true;
}

export function filterSuicideExcelRecords(
    records,
    columnFilters = {},
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
) {
    const safeRecords = Array.isArray(records) ? records : [];
    const activeCols = getActiveSuicideFilterColumns(columnFilters);
    if (activeCols.length === 0) {
        return safeRecords.map((record, baseIndex) => ({ record, baseIndex }));
    }
    const result = [];
    for (let baseIndex = 0; baseIndex < safeRecords.length; baseIndex++) {
        const record = safeRecords[baseIndex];
        let matched = true;
        for (const colKey of activeCols) {
            const filterVal = getSuicideColumnFilterValue(
                record,
                colKey,
                baseIndex,
                anonymizeDestroyed,
                referenceDate,
            );
            const displayVal = getExcelCellDisplayValue(
                record,
                colKey,
                baseIndex,
                anonymizeDestroyed,
                referenceDate,
            );
            if (!matchesSingleSuicideColumnFilter(colKey, filterVal, displayVal, columnFilters[colKey])) {
                matched = false;
                break;
            }
        }
        if (matched) {
            result.push({ record, baseIndex });
        }
    }
    return result;
}

export function collectSuicideColumnFilterOptions(
    records,
    columnKey,
    columnFilters = {},
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
) {
    const safeRecords = Array.isArray(records) ? records : [];
    const otherFilters = {};
    if (columnFilters && typeof columnFilters === 'object') {
        for (const [k, rule] of Object.entries(columnFilters)) {
            if (k !== columnKey && isSuicideColumnFilterActive(rule)) {
                otherFilters[k] = rule;
            }
        }
    }
    const baseEntries = filterSuicideExcelRecords(safeRecords, otherFilters, anonymizeDestroyed, referenceDate);
    const counts = new Map();
    if (columnKey === 'age') {
        for (const bandLabel of SUICIDE_AGE_FILTER_LABELS) {
            counts.set(bandLabel, 0);
        }
    }
    for (const { record, baseIndex } of baseEntries) {
        const val = getSuicideColumnFilterValue(record, columnKey, baseIndex, anonymizeDestroyed, referenceDate);
        counts.set(val, (counts.get(val) || 0) + 1);
    }
    const currentRule = columnFilters?.[columnKey];
    if (Array.isArray(currentRule?.selectedValues)) {
        for (const selectedVal of currentRule.selectedValues) {
            const key = String(selectedVal ?? '');
            if (!counts.has(key)) {
                counts.set(key, 0);
            }
        }
    }

    const colDef = SUICIDE_EXCEL_COLUMNS.find((c) => c.key === columnKey);
    const predefinedOrder =
        columnKey === 'age'
            ? SUICIDE_AGE_FILTER_LABELS
            : Array.isArray(colDef?.options) && colDef.options.length > 0
              ? colDef.options
              : null;
    const isNumericCol = columnKey === 'rowNumber';

    const distinctValues = Array.from(counts.keys());
    distinctValues.sort((a, b) => {
        if (a === '' && b === '') return 0;
        if (a === '') return 1;
        if (b === '') return -1;
        if (isNumericCol) {
            const na = Number(a);
            const nb = Number(b);
            if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        }
        if (predefinedOrder) {
            const ia = predefinedOrder.indexOf(a);
            const ib = predefinedOrder.indexOf(b);
            if (ia !== -1 && ib !== -1) return ia - ib;
            if (ia !== -1) return -1;
            if (ib !== -1) return 1;
        }
        return a.localeCompare(b, 'ko', { numeric: true });
    });

    return distinctValues.map((value) => ({
        value,
        label: value === '' ? SUICIDE_EMPTY_FILTER_LABEL : value,
        count: counts.get(value) || 0,
    }));
}

export function resolveSuicideGridEscapeAction({
    hasOpenFilter = false,
    isEditingCell = false,
    hasConflict = false,
    hasBlockingModal = false,
    isFullscreen = false,
} = {}) {
    if (hasOpenFilter) return 'close-filter';
    if (isEditingCell || hasConflict || hasBlockingModal) return 'none';
    if (isFullscreen) return 'exit-fullscreen';
    return 'none';
}

export function computeConsentSummary(records, year = '') {
    const safeRecords = Array.isArray(records) ? records : [];
    const targetRecords = year
        ? safeRecords.filter((r) => {
              const y = deriveYearFromDate(r?.receiptDate || r?.privacyAcquisitionDate);
              return y === String(year);
          })
        : safeRecords;
    const total = targetRecords.length;
    const consented = targetRecords.filter((r) => r?.processingStatus === '서비스동의').length;
    const processing = targetRecords.filter((r) => r?.processingStatus === '처리중').length;
    const destroyed = targetRecords.filter(
        (r) => r?.processingStatus === '개인정보파기' || r?.processingStatus === '거부',
    ).length;
    const rate = total > 0 ? Number(((consented / total) * 100).toFixed(1)) : 0;
    return { total, consented, processing, destroyed, rate };
}

export function resolveAvailableSuicideYears(records, fallbackYear = '2026') {
    const years = new Set();
    if (Array.isArray(records)) {
        for (const r of records) {
            const y = deriveYearFromDate(r?.receiptDate || r?.privacyAcquisitionDate);
            if (y) years.add(y);
        }
    }
    if (years.size === 0 && fallbackYear) {
        years.add(String(fallbackYear));
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
}

export function computeSuicideMonthlyStats({
    records = [],
    year = '2026',
    regions = SUICIDE_EXCEL_DEFAULT_REGIONS,
    users = [],
    suicideAccessScope = 'suicide_team',
    anonymizeDestroyed = false,
    referenceDate = getTodayKstDateString(),
} = {}) {
    const regionList = buildRegionOptionList(regions);
    const nonEtcRegions = regionList.filter((r) => r !== '기타');

    const normalizedScope = normalizeSuicideAccessScope(suicideAccessScope);
    const eligibleStaffNames = filterSuicideAssigneeUsers(users, normalizedScope).map((u) => u.name.trim());
    const actualAssigneeNamesSet = new Set();

    const safeRecords = Array.isArray(records) ? records : [];
    const yearStr = year ? String(year) : '';
    const yearRecords = [];

    for (const raw of safeRecords) {
        if (!raw || typeof raw !== 'object') continue;
        const migrated = migrateLegacySuicidePicFields(raw);
        const recYear = deriveYearFromDate(migrated.receiptDate || migrated.privacyAcquisitionDate);
        if (yearStr && recYear !== yearStr) continue;
        const month = deriveMonthFromDate(migrated.receiptDate || migrated.privacyAcquisitionDate);
        if (!month) continue;
        const effective = maskDestroyedSuicideRecordForExport(migrated, anonymizeDestroyed);
        const assignee = String(effective.assignee ?? '').trim();
        if (assignee) actualAssigneeNamesSet.add(assignee);
        yearRecords.push({ record: effective, month });
    }

    const assigneeList = [];
    const seenAssigneeNames = new Set();
    for (const staffName of eligibleStaffNames) {
        if (actualAssigneeNamesSet.has(staffName) && !seenAssigneeNames.has(staffName)) {
            seenAssigneeNames.add(staffName);
            assigneeList.push(staffName);
        }
    }
    for (const staffName of actualAssigneeNamesSet) {
        if (!seenAssigneeNames.has(staffName)) {
            seenAssigneeNames.add(staffName);
            assigneeList.push(staffName);
        }
    }

    const createEmptyRow = (label, monthNum = null) => ({
        label,
        month: monthNum,
        total: 0,
        agency: { total: 0, police: 0, fire: 0, policeFire: 0, other: 0 },
        gender: { total: 0, male: 0, female: 0, unknown: 0 },
        target: { total: 0, self: 0, family: 0, bereaved: 0, unknown: 0 },
        age: {
            total: 0,
            underTen: 0,
            tens: 0,
            twenties: 0,
            thirties: 0,
            forties: 0,
            fifties: 0,
            sixties: 0,
            seventies: 0,
            eightiesOver: 0,
            unknown: 0,
        },
        process: { total: 0, destroyed: 0, consented: 0, processing: 0 },
        intervention: { total: 0, general: 0, crisis: 0, other: 0 },
        registration: { registered: 0, unregistered: 0, other: 0 },
        disposal: { total: 0, reject: 0, request: 0, contactError: 0, absence: 0, other: 0 },
        regions: Object.fromEntries([...nonEtcRegions, '기타'].map((reg) => [reg, 0])),
        regionTotal: 0,
        consentRate: 0,
        assignees: Object.fromEntries([...assigneeList.map((n) => [n, 0]), ['미배정', 0]]),
        assigneeTotal: 0,
    });

    const months = Array.from({ length: 12 }, (_, idx) => createEmptyRow(`${idx + 1}월`, idx + 1));

    for (const { record, month } of yearRecords) {
        const row = months[month - 1];
        row.total += 1;

        const agency = String(record.requestAgency ?? '').trim();
        row.agency.total += 1;
        if (agency === '경찰') row.agency.police += 1;
        else if (agency === '소방') row.agency.fire += 1;
        else if (agency === '경찰소방') row.agency.policeFire += 1;
        else row.agency.other += 1;

        const gender = toExcelGenderDisplay(record.gender);
        row.gender.total += 1;
        if (gender === '남') row.gender.male += 1;
        else if (gender === '여') row.gender.female += 1;
        else row.gender.unknown += 1;

        const target = toExcelInfoTargetDisplay(record.infoTarget);
        row.target.total += 1;
        if (target === '자살시도자') row.target.self += 1;
        else if (target === '자살시도자가족') row.target.family += 1;
        else if (target === '자살유족') row.target.bereaved += 1;
        else row.target.unknown += 1;

        row.age.total += 1;
        const ageNum = deriveAgeFromBirthDate(record.birthDate, referenceDate);
        const ageBand = deriveSuicideAgeBandFromNumber(ageNum);
        row.age[ageBand.key] += 1;

        const proc = toExcelProcessingDisplay(record.processingStatus);
        row.process.total += 1;
        if (proc === '개인정보파기') row.process.destroyed += 1;
        else if (proc === '서비스동의') row.process.consented += 1;
        else row.process.processing += 1;

        const intv = toExcelInterventionDisplay(record.interventionStatus);
        row.intervention.total += 1;
        if (intv === '일반상담') row.intervention.general += 1;
        else if (intv === '등록(자살위기지원서비스)') row.intervention.crisis += 1;
        else row.intervention.other += 1;

        const reg = String(record.registrationStatus ?? '').trim();
        if (reg === '등록' || reg === '기등록' || reg === '기등록자') row.registration.registered += 1;
        else if (reg === '미등록') row.registration.unregistered += 1;
        else row.registration.other += 1;

        const reason = proc === '개인정보파기' ? String(record.disposalReason ?? '').trim() : '';
        if (reason) {
            row.disposal.total += 1;
            if (reason === '서비스거부') row.disposal.reject += 1;
            else if (reason === '개인정보파기요청') row.disposal.request += 1;
            else if (reason === '연락처오류') row.disposal.contactError += 1;
            else if (reason === '부재') row.disposal.absence += 1;
            else row.disposal.other += 1;
        }

        const regionVal = String(record.region ?? '').trim();
        row.regionTotal += 1;
        if (regionVal && nonEtcRegions.includes(regionVal)) {
            row.regions[regionVal] += 1;
        } else {
            row.regions['기타'] += 1;
        }

        const assignee = String(record.assignee ?? '').trim();
        row.assigneeTotal += 1;
        if (assignee && Object.prototype.hasOwnProperty.call(row.assignees, assignee)) {
            row.assignees[assignee] += 1;
        } else {
            row.assignees['미배정'] += 1;
        }
    }

    const totalRow = createEmptyRow('합계', null);
    for (const mRow of months) {
        mRow.consentRate = mRow.total > 0 ? Number(((mRow.process.consented / mRow.total) * 100).toFixed(1)) : 0;

        totalRow.total += mRow.total;
        for (const k of Object.keys(totalRow.agency)) totalRow.agency[k] += mRow.agency[k];
        for (const k of Object.keys(totalRow.gender)) totalRow.gender[k] += mRow.gender[k];
        for (const k of Object.keys(totalRow.target)) totalRow.target[k] += mRow.target[k];
        for (const k of Object.keys(totalRow.age)) totalRow.age[k] += mRow.age[k];
        for (const k of Object.keys(totalRow.process)) totalRow.process[k] += mRow.process[k];
        for (const k of Object.keys(totalRow.intervention)) totalRow.intervention[k] += mRow.intervention[k];
        for (const k of Object.keys(totalRow.registration)) totalRow.registration[k] += mRow.registration[k];
        for (const k of Object.keys(totalRow.disposal)) totalRow.disposal[k] += mRow.disposal[k];
        for (const k of Object.keys(totalRow.regions)) totalRow.regions[k] += mRow.regions[k];
        totalRow.regionTotal += mRow.regionTotal;
        for (const k of Object.keys(totalRow.assignees)) totalRow.assignees[k] += mRow.assignees[k];
        totalRow.assigneeTotal += mRow.assigneeTotal;
    }
    totalRow.consentRate =
        totalRow.total > 0 ? Number(((totalRow.process.consented / totalRow.total) * 100).toFixed(1)) : 0;

    return {
        year: yearStr,
        regionColumns: [...nonEtcRegions, '기타'],
        assigneeColumns: assigneeList,
        months,
        total: totalRow,
    };
}

export function formatSuicideNotesForExcel(record, anonymizeDestroyed = false) {
    if (!record || typeof record !== 'object') return '';
    if (shouldMaskDestroyedSuicideRecord(record, anonymizeDestroyed)) {
        return '';
    }
    if (Array.isArray(record.notes) && record.notes.length > 0) {
        const lines = record.notes
            .filter((n) => n && typeof n.content === 'string' && n.content.trim().length > 0)
            .map((n) => {
                const meta = [String(n.createdAt || '').trim(), String(n.author || '').trim()]
                    .filter(Boolean)
                    .join(' ');
                const body = n.content.trim();
                return meta ? `[${meta}] ${body}` : body;
            });
        if (lines.length > 0) {
            return lines.join('\n');
        }
    }
    if (typeof record.latestNote === 'string' && record.latestNote.trim().length > 0) {
        const meta = [String(record.latestNoteDate || '').trim(), String(record.latestNoteAuthor || '').trim()]
            .filter(Boolean)
            .join(' ');
        const body = record.latestNote.trim();
        return meta ? `[${meta}] ${body}` : body;
    }
    return '';
}
