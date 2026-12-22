/**
 * server/survey/surveyReportGenerator.js
 * Server-side screening report generator producing institutional multi-scale PDF attachments
 * using jsPDF with Korean font support, multi-page layout, and privacy guardrails.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { jsPDF } from 'jspdf';
import { readCape15 } from './capeScoring.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================
// KST Date Formatter (Asia/Seoul) — reuses kstUtils pattern
// Avoids system TZ dependency; explicit Intl.DateTimeFormat
// ============================================================
function formatPdfTimestamp(isoOrDate) {
    if (!isoOrDate) return '-';
    const d = (isoOrDate instanceof Date) ? isoOrDate : new Date(isoOrDate);
    if (isNaN(d.getTime())) return '-';
    try {
        const fmt = new Intl.DateTimeFormat('ko-KR', {
            timeZone: 'Asia/Seoul',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        });
        const parts = fmt.formatToParts(d);
        const get = (type) => (parts.find(p => p.type === type) || {}).value || '';
        return `${get('year')}. ${get('month')}. ${get('day')}. ${get('hour')}:${get('minute')}`;
    } catch { return '-'; }
}

function formatPdfDateOnly(dateStr) {
    if (!dateStr) return '-';
    // Date-only string (YYYY-MM-DD): preserve as-is, no timezone conversion
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
        const [y, m, dd] = String(dateStr).trim().split('-');
        return `${y}. ${m}. ${dd}.`;
    }
    // If it's a full timestamp, convert to KST date-only
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '-';
    try {
        const fmt = new Intl.DateTimeFormat('ko-KR', {
            timeZone: 'Asia/Seoul',
            year: 'numeric', month: '2-digit', day: '2-digit'
        });
        const parts = fmt.formatToParts(d);
        const get = (type) => (parts.find(p => p.type === type) || {}).value || '';
        return `${get('year')}. ${get('month')}. ${get('day')}.`;
    } catch { return '-'; }
}

export function resolveCanonicalGender(payload) {
    const contact = payload?.contact;
    const identity = payload?.identity;

    if (contact && contact.gender !== undefined && contact.gender !== null) {
        const val = String(contact.gender).trim();
        if (val !== '') {
            return val;
        }
    }
    if (identity && identity.gender !== undefined && identity.gender !== null) {
        const val = String(identity.gender).trim();
        if (val !== '') {
            return val;
        }
    }
    return null;
}

export function formatPdfGender(genderRaw) {
    if (!genderRaw || typeof genderRaw !== 'string') return '-';
    const trimmed = genderRaw.trim();
    if (!trimmed) return '-';
    const upper = trimmed.toUpperCase();

    // Canonical Track A English codes
    if (upper === 'MALE' || trimmed === '남성' || trimmed === '남자') return '남성';
    if (upper === 'FEMALE' || trimmed === '여성' || trimmed === '여자') return '여성';
    if (upper === 'OTHER' || trimmed === '기타') return '기타';
    if (upper === 'PREFER_NOT_TO_SAY' || trimmed === '응답하지 않음' || trimmed === '응답 안 함' || trimmed === '응답안함') {
        return '응답하지 않음';
    }

    return '-';
}

export const ALLOWED_TRACK_A_AGE_BANDS = Object.freeze([
    '10대 미만',
    '10대',
    '20대',
    '30대',
    '40대',
    '50대',
    '60대',
    '70대 이상',
    '70대이상',
    '70대',
    '80대 이상',
    '80대이상'
]);

const ALLOWED_AGE_SET = new Set(ALLOWED_TRACK_A_AGE_BANDS);

export function resolveCanonicalAge(payload) {
    const contactDemo = payload?.contact?.demographics;
    const identityDemo = payload?.identity?.demographics;

    if (contactDemo && contactDemo.age !== undefined && contactDemo.age !== null) {
        if (typeof contactDemo.age === 'number') {
            return contactDemo.age;
        }
        const val = String(contactDemo.age).trim();
        if (val !== '') {
            return val;
        }
    }
    if (identityDemo && identityDemo.age !== undefined && identityDemo.age !== null) {
        if (typeof identityDemo.age === 'number') {
            return identityDemo.age;
        }
        const val = String(identityDemo.age).trim();
        if (val !== '') {
            return val;
        }
    }
    return null;
}

export function formatPdfDemographicsAge(ageRaw) {
    if (ageRaw === undefined || ageRaw === null) return '-';

    // 1. Integer actual age (safe range 0 ~ 120)
    if (typeof ageRaw === 'number') {
        if (Number.isInteger(ageRaw) && ageRaw >= 0 && ageRaw <= 120) {
            return `${ageRaw}세`;
        }
        return '-';
    }

    // 2. Legacy official age-band string
    if (typeof ageRaw === 'string') {
        const trimmed = ageRaw.trim();
        if (!trimmed) return '-';

        if (ALLOWED_AGE_SET.has(trimmed)) {
            if (trimmed === '70대이상') return '70대 이상';
            if (trimmed === '80대이상') return '80대 이상';
            return trimmed;
        }

        return '-';
    }

    return '-';
}

// Project-local official Noto Sans KR font asset (SIL Open Font License 1.1)
// Bundled in server/survey/assets/fonts/ and included in Docker via COPY server/ ./server/
const PROJECT_FONT_TTF = path.join(__dirname, 'assets', 'fonts', 'NotoSansKR[wght].ttf');

let cachedFontBase64 = null;
let fontLoadAttempted = false;

function loadKoreanFont() {
    if (fontLoadAttempted) {
        return { fontData: cachedFontBase64 };
    }
    fontLoadAttempted = true;

    try {
        if (fs.existsSync(PROJECT_FONT_TTF)) {
            const buf = fs.readFileSync(PROJECT_FONT_TTF);
            if (buf && buf.length > 10000) {
                cachedFontBase64 = buf.toString('base64');
            }
        }
    } catch (ignore) {}

    // FAIL-CLOSED: If official Korean font not found, block PDF generation
    if (!cachedFontBase64) {
        throw new Error(
            'KOREAN_FONT_LOAD_FAILED: Official Korean font (NotoSansKR[wght].ttf) not found. ' +
            'PDF generation is blocked to prevent mojibake. ' +
            `Searched: ${PROJECT_FONT_TTF}`
        );
    }

    return { fontData: cachedFontBase64 };
}

const SCALE_ALIASES = {
    'phq-9': ['phq-9', 'phq9'],
    'gad-7': ['gad-7', 'gad7'],
    'isi-k': ['isi-k', 'isik'],
    'bepsi-k': ['bepsi-k', 'bepsik', 'bepsi'],
    'sbq-r': ['sbq-r', 'sbqr'],
    'cape-15': ['cape-15', 'cape15', 'cape'],
    'ces-d': ['ces-d', 'cesd'],
};

function hasFiniteScore(value) {
    if (value === undefined || value === null) return false;
    const str = String(value).trim();
    if (!str) return false;
    return Number.isFinite(Number(str));
}

function formatBepsiReportStatus(d) {
    const rawSum = d.responseSum ?? d.totalScore;
    const hasSum = hasFiniteScore(rawSum);
    const sumVal = hasSum ? Number(rawSum) : '-';
    const rawMean = d.meanScore ?? d.averageScore ?? d.displayMean;
    const hasMean = rawMean !== undefined && rawMean !== null && String(rawMean).trim() !== '';
    const meanVal = hasMean
        ? (typeof rawMean === 'number' && Number.isFinite(rawMean) ? rawMean.toFixed(2) : String(rawMean).trim())
        : (hasSum ? (Number(rawSum) / 5).toFixed(2) : '-');
    const meanNum = Number.isFinite(parseFloat(meanVal)) ? parseFloat(meanVal) : null;
    const derivedCode = meanNum === null ? null : (meanNum < 1.6 ? 'LOW' : meanNum < 2.2 ? 'MODERATE' : 'HIGH');
    const resultCode = d.resultCode || derivedCode || 'EVALUATED';
    const resultLabel = d.resultLabel || d.severity || (
        resultCode === 'LOW'
            ? '저스트레스군'
            : resultCode === 'MODERATE'
                ? '중등도 스트레스군'
                : resultCode === 'HIGH'
                    ? '고스트레스군'
                    : '분류완료'
    );
    return { meanVal, sumVal, resultCode, resultLabel };
}

function formatSbqrReportStatus(d) {
    const hasTotal = hasFiniteScore(d.totalScore);
    const totalNum = hasTotal ? Number(d.totalScore) : null;
    const scoreText = hasTotal ? `${totalNum}점` : '미전송';
    const explicit = (typeof d.resultLabel === 'string' && d.resultLabel.trim())
        || (typeof d.severity === 'string' && d.severity.trim())
        || null;
    const isHigh = d.riskFlag === true || d.isAboveCutoff === true || (totalNum !== null && totalNum >= 7);
    const summaryResult = explicit || (isHigh ? '추가 확인 권장' : (totalNum !== null ? '선별 기준점 미만' : '총점 미산출'));
    const detailResult = isHigh
        ? '추가적인 전문 확인 권장 (선별 기준점 7점 이상)'
        : (totalNum !== null ? '선별 기준점 미만 (7점 미만)' : (explicit || '총점 미산출'));
    return { hasTotal, totalNum, scoreText, isHigh, summaryResult, detailResult };
}

function formatCesdReportStatus(d) {
    const hasTotal = hasFiniteScore(d.totalScore);
    const totalNum = hasTotal ? Number(d.totalScore) : null;
    const stringRisk = typeof d.riskFlag === 'string' && d.riskFlag.trim() ? d.riskFlag.trim() : null;
    const isUncomputed = Boolean(stringRisk && stringRisk.includes('미산출'));
    const explicitLabel = (typeof d.resultLabel === 'string' && d.resultLabel.trim())
        || (typeof d.severity === 'string' && d.severity.trim())
        || null;
    const isRisk = !isUncomputed && Boolean(
        d.riskFlag === true
        || d.isAboveCutoff === true
        || (stringRisk && stringRisk.includes('추가 확인'))
        || (totalNum !== null && totalNum >= 16)
    );
    const resultText = stringRisk
        || explicitLabel
        || (isRisk ? '추가 확인 권장' : (totalNum !== null ? '선별 기준점 미만' : '총점 미산출'));
    const scoreText = (isUncomputed && (totalNum === null || totalNum === 0))
        ? '총점 미산출'
        : (hasTotal ? `${d.totalScore}점` : '미전송');
    return { scoreText, resultText, isRisk };
}

function extractScaleData(payload, scaleId) {
    if (!payload) return null;
    const sId = String(scaleId).toLowerCase();
    const aliases = SCALE_ALIASES[sId] || [sId];

    const lookupInContainer = (container) => {
        if (!container) return null;
        if (Array.isArray(container)) {
            return container.find((a) => a && aliases.includes(String(a.assessmentId || a.id || '').toLowerCase())) || null;
        }
        if (typeof container === 'object') {
            for (const key of aliases) {
                if (container[key]) return container[key];
            }
        }
        return null;
    };

    const containers = [
        payload.assessment?.scaleScores,
        payload.scaleScores,
        payload.assessment?.scales,
        payload.scales,
        payload.assessments,
    ];
    for (const container of containers) {
        const match = lookupInContainer(container);
        if (match) return match;
    }

    if (aliases.includes(String(payload.assessmentId || '').toLowerCase())) {
        return payload.assessment || null;
    }
    if (payload.assessment && aliases.includes(String(payload.assessment.assessmentId || '').toLowerCase())) {
        return payload.assessment;
    }
    return null;
}

export class SurveyReportGenerator {
    constructor(options = {}) {
        this.getInstitutionName = typeof options.getInstitutionName === 'function' ? options.getInstitutionName : null;
        this.institutionName = typeof options.institutionName === 'string' ? options.institutionName.trim() : '';
        this.centerEnglish = typeof options.centerEnglish === 'string' ? options.centerEnglish.trim() : '';
        this.systemName = options.systemName || 'Mind-ERP OS';
    }

    _resolveInstitutionName(overrideName) {
        if (typeof overrideName === 'string' && overrideName.trim()) {
            return overrideName.trim();
        }
        if (this.getInstitutionName) {
            const dynamicName = this.getInstitutionName();
            if (typeof dynamicName === 'string' && dynamicName.trim()) {
                return dynamicName.trim();
            }
        }
        return typeof this.institutionName === 'string' ? this.institutionName.trim() : '';
    }

    _formatHeaderTitle(institutionName, subtitle) {
        return institutionName ? `${institutionName} | ${subtitle}` : subtitle;
    }

    _formatIssuerLabel(institutionName, centerEnglish) {
        if (institutionName && centerEnglish) {
            return `발급기관: ${institutionName} (${centerEnglish})`;
        }
        if (institutionName) {
            return `발급기관: ${institutionName}`;
        }
        if (centerEnglish) {
            return `발급기관: ${centerEnglish}`;
        }
        return '발급기관: 미설정';
    }

    /**
     * Generate an institutional screening result PDF Buffer.
     * Multi-page architecture:
     * - Page 1: Header, RefNo, Contact Info, Consent Verification, 5-Scale Summary Table
     * - Page 2: PHQ-9 Detail, GAD-7 Detail, ISI-K Detail
     * - Page 3: BEPSI-K Detail, SBQ-R Detail, Legal & Clinical Safety Disclaimer
     */
    generateScreeningReportPdf(params = {}) {
        const {
            refNo = '미채번',
            referralId = '',
            payload = {},
            consentEvidence = {},
            actorId = 'system',
            institutionName: overrideInstitutionName,
            centerEnglish: overrideCenterEnglish
        } = params;

        const institutionName = this._resolveInstitutionName(overrideInstitutionName);
        const centerEnglish = typeof overrideCenterEnglish === 'string'
            ? overrideCenterEnglish.trim()
            : (typeof this.centerEnglish === 'string' ? this.centerEnglish.trim() : '');
        const issuerLabel = this._formatIssuerLabel(institutionName, centerEnglish);

        const doc = new jsPDF({
            orientation: 'portrait',
            unit: 'mm',
            format: 'a4'
        });

        // FAIL-CLOSED Korean font registration (Noto Sans KR TTF)
        const { fontData } = loadKoreanFont();
        doc.addFileToVFS('NotoSansKR.ttf', fontData);
        doc.addFont('NotoSansKR.ttf', 'NotoSansKR', 'normal');
        doc.addFont('NotoSansKR.ttf', 'NotoSansKR', 'bold');
        doc.setFont('NotoSansKR', 'normal');

        // Date formatting: explicit Asia/Seoul, no system TZ dependency
        const now = new Date();
        const generatedAt = now.toISOString();
        const generatedDateStr = formatPdfTimestamp(now);
        const submittedDateStr = payload.submittedAt
            ? (/^\d{4}-\d{2}-\d{2}$/.test(String(payload.submittedAt).trim())
                ? formatPdfDateOnly(payload.submittedAt)
                : formatPdfTimestamp(payload.submittedAt))
            : generatedDateStr;

        const contact = payload.contact || {};
        const hasSensitiveConsent = Boolean(payload.consentEvidence?.sensitiveInfoConsent ?? consentEvidence.sensitiveInfoConsent);

        // Extract each of the 5 completed scales
        const phqData = extractScaleData(payload, 'phq-9');
        const gadData = extractScaleData(payload, 'gad-7');
        const isiData = extractScaleData(payload, 'isi-k');
        const bepsiData = extractScaleData(payload, 'bepsi-k');
        const sbqData = extractScaleData(payload, 'sbq-r');
        const capeData = extractScaleData(payload, 'cape-15');
        const cesdData = extractScaleData(payload, 'ces-d');

        // =========================================================================
        // PAGE 1: 표지 및 종합 선별 요약
        // =========================================================================
        doc.setDrawColor(44, 62, 80);
        doc.setLineWidth(0.8);
        doc.rect(12, 12, 186, 273);

        // Top Banner
        doc.setFillColor(30, 58, 138);
        doc.rect(13, 13, 184, 18, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(13);
        doc.text(this._formatHeaderTitle(institutionName, '온라인 마음건강 선별검진 및 상담접수 결과지'), 18, 24);

        // Subtitle & Header Meta (Strictly excludes internalSurveyId / surveyId)
        doc.setTextColor(51, 65, 85);
        doc.setFontSize(9);
        doc.text(`의뢰접수번호: ${refNo}`, 18, 38);
        doc.text(`접수일자: ${submittedDateStr}`, 90, 38);
        doc.text(`리포트 생성일자: ${generatedDateStr}`, 142, 38);

        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.4);
        doc.line(18, 42, 192, 42);

        // Section 1: 내담자 인적사항 및 접수정보
        doc.setFillColor(248, 250, 252);
        doc.rect(18, 46, 174, 38, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.rect(18, 46, 174, 38, 'S');

        doc.setFontSize(10);
        doc.setTextColor(15, 23, 42);
        doc.text('■ 내담자 인적사항 및 접수정보', 22, 53);

        doc.setFontSize(9);
        doc.setTextColor(71, 85, 105);
        const genderText = formatPdfGender(resolveCanonicalGender(payload));
        const ageText = formatPdfDemographicsAge(resolveCanonicalAge(payload));
        const clientNameText = contact.clientName || payload.identity?.clientName || payload.identity?.name || '-';
        const phoneText = contact.phone || payload.identity?.phone || '-';
        doc.text(`성 명: ${clientNameText}`, 24, 61);
        doc.text(`연 락 처: ${phoneText}`, 68, 61);
        doc.text(`성별: ${genderText}`, 118, 61);
        doc.text(`연령: ${ageText}`, 156, 61);

        doc.text(`생년월일: ${contact.birthDate || '-'}`, 24, 69);
        doc.text(`거주지역: ${contact.region || '-'}`, 80, 69);
        doc.text(`접수일자: ${submittedDateStr}`, 135, 69);

        const requestNote = contact.counselingRequestText ? String(contact.counselingRequestText).substring(0, 70) : '기재 내용 없음';
        doc.text(`신청사유: ${requestNote}`, 24, 77);

        // Section 2: 개인정보 및 민감정보 수집·이용 동의 확인 (Strictly excludes VERIFIED / VALIDATED)
        doc.setFillColor(248, 250, 252);
        doc.rect(18, 88, 174, 22, 'F');
        doc.rect(18, 88, 174, 22, 'S');

        doc.setFontSize(10);
        doc.setTextColor(15, 23, 42);
        doc.text('■ 개인정보 및 민감정보 수집·이용 동의 확인', 22, 95);

        doc.setFontSize(8.5);
        doc.setTextColor(71, 85, 105);
        const pConsentText = payload.consentEvidence?.personalInfoConsent ? '동의 완료' : '미동의';
        const sConsentText = hasSensitiveConsent ? '동의 완료' : '미동의 (검사결과 미전송)';
        doc.text(`개인정보 수집·이용 동의: ${pConsentText}`, 24, 103);
        doc.text(`민감정보 및 검사결과 수집·이용 동의: ${sConsentText}`, 98, 103);

        // Section 3: 7개 척도 종합 선별 결과 요약표
        doc.setFillColor(248, 250, 252);
        doc.rect(18, 114, 174, 150, 'F');
        doc.rect(18, 114, 174, 150, 'S');

        doc.setFontSize(10);
        doc.setTextColor(15, 23, 42);
        doc.text('■ 마음건강 7개 척도 종합 선별 결과 요약', 22, 121);

        // Table Header
        doc.setFillColor(226, 232, 240);
        doc.rect(22, 126, 166, 8, 'F');
        doc.setFontSize(8.5);
        doc.setTextColor(51, 65, 85);
        doc.text('선별 도구 (척도명)', 26, 131.5);
        doc.text('평가 지표 / 점수', 78, 131.5);
        doc.text('선별 판정 결과', 122, 131.5);
        doc.text('기준 안내', 162, 131.5);

        // Helper to format scale summary row
        const summaryRows = [
            {
                name: '1. 우울 선별 (PHQ-9)',
                scale: phqData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '0~27점' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '0~27점' };
                    const sc = d.totalScore !== undefined && d.totalScore !== null ? `${d.totalScore}점` : '미전송';
                    const res = d.severity || d.resultLabel || '분류완료';
                    return { score: sc, result: res, note: '0~27점' };
                }
            },
            {
                name: '2. 불안 선별 (GAD-7)',
                scale: gadData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '0~21점' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '0~21점' };
                    const sc = d.totalScore !== undefined && d.totalScore !== null ? `${d.totalScore}점` : '미전송';
                    const res = d.severity || d.resultLabel || '분류완료';
                    return { score: sc, result: res, note: '0~21점' };
                }
            },
            {
                name: '3. 수면 위생 (ISI-K)',
                scale: isiData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '0~28점' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '0~28점' };
                    const sc = d.totalScore !== undefined && d.totalScore !== null ? `${d.totalScore}점` : '미전송';
                    const res = d.severity || d.resultLabel || '분류완료';
                    return { score: sc, result: res, note: '0~28점' };
                }
            },
            {
                name: '4. 스트레스 (BEPSI-K)',
                scale: bepsiData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '1.6 / 2.2' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '1.6 / 2.2' };
                    const bepsi = formatBepsiReportStatus(d);
                    return { score: `평균 ${bepsi.meanVal}점 (합계 ${bepsi.sumVal})`, result: bepsi.resultLabel, note: '평균 1.6/2.2' };
                }
            },
            {
                name: '5. 자살 관련 선별 (SBQ-R)',
                scale: sbqData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '기준점 7점' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '기준점 7점' };
                    const sbq = formatSbqrReportStatus(d);
                    return { score: sbq.scoreText, result: sbq.summaryResult, note: '기준점 7점' };
                }
            },
            {
                name: '6. 정신병리 선별 (CAPE-15)',
                scale: capeData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '평균 1.47' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '평균 1.47' };
                    const cape = readCape15(d);
                    const capeResult = d.resultLabel || (cape.hasResult ? (cape.isAboveCutoff ? '추가 확인 권장' : '선별 기준점 미만') : '총점 미산출');
                    return {
                        score: `빈도 평균 ${cape.frequencyMeanText} / 고통 평균 ${cape.distressMeanText}`,
                        result: capeResult,
                        note: '빈도 평균 1.47',
                    };
                }
            },
            {
                name: '7. 우울 역학 척도 (CES-D)',
                scale: cesdData,
                format: (d) => {
                    if (!hasSensitiveConsent) return { score: '검사결과 미전송', result: '민감정보 미동의', note: '기준점 16점' };
                    if (!d) return { score: '검사 미실시', result: '해당 없음', note: '기준점 16점' };
                    const cesd = formatCesdReportStatus(d);
                    return { score: cesd.scoreText, result: cesd.resultText, note: '기준점 16점' };
                }
            }
        ];

        let summaryY = 142;
        summaryRows.forEach((row, idx) => {
            const parsed = row.format(row.scale);
            doc.setDrawColor(241, 245, 249);
            doc.line(22, summaryY + 4, 188, summaryY + 4);

            doc.setFontSize(8.5);
            doc.setTextColor(30, 41, 59);
            doc.text(row.name, 26, summaryY);
            doc.setTextColor(71, 85, 105);
            doc.text(parsed.score, 78, summaryY);

            // Highlight SBQ-R, CAPE-15, CES-D or high stress
            if ((row.name.includes('SBQ-R') || row.name.includes('CAPE-15') || row.name.includes('CES-D')) && parsed.result.includes('추가 확인')) {
                doc.setTextColor(190, 24, 93);
            } else if (parsed.result.includes('고스트레스') || parsed.result.includes('심한') || parsed.result.includes('중증')) {
                doc.setTextColor(185, 28, 28);
            } else {
                doc.setTextColor(51, 65, 85);
            }
            doc.text(parsed.result, 122, summaryY);

            doc.setTextColor(100, 116, 139);
            doc.setFontSize(8);
            doc.text(parsed.note, 162, summaryY);

            summaryY += 12;
        });

        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text('※ 민감정보 수집에 미동의한 경우 문항 응답 및 점수를 출력하지 않고 기초 상담으로 전환됩니다.', 24, 236);
        doc.text('※ 검사하지 않은 척도는 0점으로 왜곡하지 않고 [검사 미실시]로 정확히 기록 관리합니다.', 24, 242);
        doc.text('※ 본 선별 결과지는 의학적 진단이 아니며 전문 인력의 초기 상담 및 면담용 보조자료로 활용됩니다.', 24, 248);

        const CONTENT_MAX_Y = 258;
        const ROW_STEP = 4.6;
        const SECTION_GAP = 4;

        const addDetailPage = (pageSubtitle) => {
            doc.addPage();
            doc.setFont('NotoSansKR', 'normal');
            doc.setDrawColor(44, 62, 80);
            doc.setLineWidth(0.8);
            doc.rect(12, 12, 186, 273);

            doc.setFillColor(30, 58, 138);
            doc.rect(13, 13, 184, 14, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(11);
            doc.text(this._formatHeaderTitle(institutionName, pageSubtitle), 18, 22);

            doc.setTextColor(71, 85, 105);
            doc.setFontSize(8.5);
            doc.text(`의뢰접수번호: ${refNo}   |   접수일자: ${submittedDateStr}   |   내담자: ${contact.clientName || '-'}`, 18, 33);
            doc.setDrawColor(226, 232, 240);
            doc.line(18, 36, 192, 36);
            return 40;
        };

        const renderPaginatedScaleBox = ({
            startY,
            pageSubtitle,
            title,
            data,
            minBoxHeight = 64,
            hasPolicyLine = false,
            drawSummary,
            tableCol2Title,
            tableCol3Title,
            renderRow,
            emptyResponseMessage = null,
        }) => {
            let curY = startY;
            if (curY + 34 > CONTENT_MAX_Y) {
                curY = addDetailPage(pageSubtitle);
            }

            const drawBoxFrame = (y, h, boxTitle) => {
                doc.setFillColor(248, 250, 252);
                doc.rect(18, y, 174, h, 'F');
                doc.setDrawColor(203, 213, 225);
                doc.rect(18, y, 174, h, 'S');
                doc.setFontSize(9.5);
                doc.setTextColor(15, 23, 42);
                doc.text(`■ ${boxTitle}`, 22, y + 7);
            };

            const drawMiniTableHeader = (headerY) => {
                doc.setFillColor(226, 232, 240);
                doc.rect(22, headerY, 166, 6, 'F');
                doc.setFontSize(8);
                doc.setTextColor(51, 65, 85);
                doc.text('문항', 25, headerY + 4.5);
                doc.text(tableCol2Title, 42, headerY + 4.5);
                doc.text(tableCol3Title, 145, headerY + 4.5);
            };

            if (!hasSensitiveConsent) {
                const h = Math.min(minBoxHeight, Math.max(26, CONTENT_MAX_Y - curY));
                drawBoxFrame(curY, h, title);
                doc.setFontSize(8.5);
                doc.setTextColor(185, 28, 28);
                doc.text('검사결과 미전송 (민감정보 수집·이용 미동의로 인해 점수와 응답이 비공개 처리되었습니다)', 24, curY + 16);
                return curY + h + SECTION_GAP;
            }

            if (!data) {
                const h = Math.min(minBoxHeight, Math.max(26, CONTENT_MAX_Y - curY));
                drawBoxFrame(curY, h, title);
                doc.setFontSize(8.5);
                doc.setTextColor(100, 116, 139);
                doc.text('검사 미실시 (해당 척도 설문이 진행되지 않았습니다)', 24, curY + 16);
                return curY + h + SECTION_GAP;
            }

            const responses = Array.isArray(data.responses) ? data.responses : [];
            const firstHeaderOffset = hasPolicyLine ? 36 : 30;
            const firstTableHeaderOffset = hasPolicyLine ? 25 : 19;

            if (responses.length === 0) {
                if (curY + firstHeaderOffset + 10 > CONTENT_MAX_Y) {
                    curY = addDetailPage(pageSubtitle);
                }
                const h = Math.min(minBoxHeight, Math.max(firstHeaderOffset + 10, CONTENT_MAX_Y - curY));
                drawBoxFrame(curY, h, title);
                drawSummary(curY);
                drawMiniTableHeader(curY + firstTableHeaderOffset);
                if (emptyResponseMessage) {
                    doc.setFontSize(8);
                    doc.setTextColor(100, 116, 139);
                    doc.text(emptyResponseMessage, 26, curY + firstHeaderOffset + 2);
                }
                return curY + h + SECTION_GAP;
            }

            let cursor = 0;
            let isContinuation = false;
            while (cursor < responses.length) {
                const rowStartOffset = isContinuation ? 22 : firstHeaderOffset;
                const tableHeaderOffset = isContinuation ? 11 : firstTableHeaderOffset;
                if (curY + rowStartOffset + 6 > CONTENT_MAX_Y) {
                    curY = addDetailPage(isContinuation ? `${pageSubtitle} - 계속` : pageSubtitle);
                }

                const maxRowsHere = Math.max(
                    1,
                    Math.floor((CONTENT_MAX_Y - curY - rowStartOffset - 5) / ROW_STEP) + 1,
                );
                const chunk = responses.slice(cursor, cursor + maxRowsHere);
                const naturalHeight = rowStartOffset + (chunk.length - 1) * ROW_STEP + 5;
                const useMinHeight = !isContinuation && chunk.length === responses.length && (curY + minBoxHeight <= CONTENT_MAX_Y);
                const boxHeight = useMinHeight ? Math.max(minBoxHeight, naturalHeight) : naturalHeight;

                drawBoxFrame(curY, boxHeight, isContinuation ? `${title} (계속)` : title);
                if (!isContinuation) {
                    drawSummary(curY);
                }
                drawMiniTableHeader(curY + tableHeaderOffset);

                let itemY = curY + rowStartOffset;
                chunk.forEach((resp, idx) => {
                    const globalIdx = cursor + idx;
                    renderRow(resp, globalIdx, itemY);
                    itemY += ROW_STEP;
                });

                cursor += chunk.length;
                curY += boxHeight + SECTION_GAP;
                if (cursor < responses.length) {
                    isContinuation = true;
                    curY = addDetailPage(`${pageSubtitle} - 계속`);
                }
            }

            return curY;
        };

        const renderStandardScale = (startY, pageSubtitle, title, data, maxScore) => renderPaginatedScaleBox({
            startY,
            pageSubtitle,
            title,
            data,
            minBoxHeight: 62,
            hasPolicyLine: false,
            tableCol2Title: '검진 항목 내용',
            tableCol3Title: '선택 응답 / 점수',
            emptyResponseMessage: '문항별 상세 응답은 총점 요약 정책에 따라 승인된 분류 결과로 보존 관리됩니다.',
            drawSummary: (y) => {
                const totalStr = hasFiniteScore(data.totalScore) ? `${data.totalScore}점` : '미전송';
                const sevStr = data.severity || data.resultLabel || '분류완료';
                doc.setFontSize(9);
                doc.setTextColor(30, 41, 59);
                doc.text(`검진 총점: ${totalStr} (최대 ${maxScore}점)`, 24, y + 15);
                doc.text(`승인된 분류 결과: ${sevStr}`, 95, y + 15);
            },
            renderRow: (resp, globalIdx, itemY) => {
                doc.setFontSize(7.5);
                doc.setTextColor(71, 85, 105);
                doc.text(`Q${resp.questionNumber || globalIdx + 1}`, 25, itemY);
                const qText = resp.questionLabel ? String(resp.questionLabel).substring(0, 36) : `문항 ${globalIdx + 1}`;
                doc.text(qText, 42, itemY);
                const scStr = resp.score !== undefined ? `${resp.score}점` : '-';
                const aText = resp.answerLabel ? String(resp.answerLabel).substring(0, 12) : scStr;
                doc.text(`${aText} (${scStr})`, 145, itemY);
            },
        });

        const page2Subtitle = '온라인 선별검진 세부 결과 (우울·불안·수면)';
        let nextY = addDetailPage(page2Subtitle);
        nextY = renderStandardScale(nextY, page2Subtitle, '우울 건강선별도구 (PHQ-9)', phqData, 27);
        nextY = renderStandardScale(nextY, page2Subtitle, '불안 선별도구 (GAD-7)', gadData, 21);
        renderStandardScale(nextY, page2Subtitle, '불면증 심각도 척도 (ISI-K)', isiData, 28);

        const page3Subtitle = '온라인 선별검진 세부 결과 (정신병리·우울역학)';
        let page3Y = addDetailPage(page3Subtitle);
        page3Y = renderPaginatedScaleBox({
            startY: page3Y,
            pageSubtitle: page3Subtitle,
            title: '정신병리 선별 척도 (CAPE-15)',
            data: capeData,
            minBoxHeight: 70,
            hasPolicyLine: true,
            tableCol2Title: '정신병리 선별 문항 내용',
            tableCol3Title: '빈도/고통 점수',
            drawSummary: (y) => {
                const cape = readCape15(capeData);
                const capeJudgment = capeData.resultLabel || (cape.hasResult ? (cape.isAboveCutoff ? '추가 확인 권장' : '선별 기준점 미만') : '총점 미산출');
                doc.setFontSize(9);
                doc.setTextColor(30, 41, 59);
                doc.text(`빈도 평균 점수: ${cape.frequencyMeanText}점`, 24, y + 15);
                doc.text(`고통 평균 점수: ${cape.distressMeanText}${cape.distressMean === null ? '' : '점'}`, 95, y + 15);
                doc.text(`판정: ${capeJudgment}`, 138, y + 15);
                doc.setFontSize(7.5);
                doc.setTextColor(100, 116, 139);
                doc.text('채점: 문항 1~4점, 빈도 평균 ≥ 1.47 시 추가 확인 권장. 고통 평균은 경험한 문항만 평균 (Capra 2013, Bukenaite 2017)', 24, y + 21);
            },
            renderRow: (resp, globalIdx, itemY) => {
                doc.setFontSize(7.5);
                doc.setTextColor(71, 85, 105);
                doc.text(`Q${resp.questionNumber || globalIdx + 1}`, 25, itemY);
                const qText = resp.questionLabel ? String(resp.questionLabel).substring(0, 36) : `문항 ${globalIdx + 1}`;
                doc.text(qText, 42, itemY);
                const freqVal = resp.frequency ?? resp.freqScore;
                const distVal = resp.distress ?? resp.distressScore;
                const freqStr = freqVal !== undefined && freqVal !== null ? `빈도 ${freqVal}` : '-';
                const distressStr = distVal !== undefined && distVal !== null ? `고통 ${distVal}` : '-';
                doc.text(`${freqStr} / ${distressStr}`, 145, itemY);
            },
        });

        const reverseItems = new Set([4, 8, 12, 16]);
        renderPaginatedScaleBox({
            startY: page3Y,
            pageSubtitle: page3Subtitle,
            title: '우울 역학 척도 (CES-D)',
            data: cesdData,
            minBoxHeight: 70,
            hasPolicyLine: true,
            tableCol2Title: '우울 역학 문항 내용',
            tableCol3Title: '선택 응답 / 점수',
            drawSummary: (y) => {
                const cesd = formatCesdReportStatus(cesdData);
                doc.setFontSize(9);
                doc.setTextColor(30, 41, 59);
                doc.text(`선별 총점: ${cesd.scoreText} (범위: 0~60점)`, 24, y + 15);
                doc.text(`판정: ${cesd.resultText}`, 95, y + 15);
                doc.setFontSize(7.5);
                doc.setTextColor(100, 116, 139);
                doc.text('채점 정책: CES_D_REVERSE_4_8_12_16 (문항 4,8,12,16 역채점, 총점 ≥ 16 시 추가 확인 권장)', 24, y + 21);
            },
            renderRow: (resp, globalIdx, itemY) => {
                const qNum = Number(resp.questionNumber) || (globalIdx + 1);
                doc.setFontSize(7.5);
                doc.setTextColor(71, 85, 105);
                doc.text(`Q${qNum}`, 25, itemY);
                const qText = resp.questionLabel ? String(resp.questionLabel).substring(0, 36) : `문항 ${qNum}`;
                doc.text(qText, 42, itemY);
                const scStr = resp.score !== undefined ? `${resp.score}점` : '-';
                const aText = resp.answerLabel ? String(resp.answerLabel).substring(0, 12) : scStr;
                const isReversed = reverseItems.has(qNum) ? ' (역채점)' : '';
                doc.text(`${aText} (${scStr})${isReversed}`, 145, itemY);
            },
        });

        const page4Subtitle = '온라인 선별검진 세부 결과 (스트레스·자살행동선별)';
        let lastSectionY = addDetailPage(page4Subtitle);
        lastSectionY = renderPaginatedScaleBox({
            startY: lastSectionY,
            pageSubtitle: page4Subtitle,
            title: '한국형 스트레스 척도 (BEPSI-K) 세부 결과',
            data: bepsiData,
            minBoxHeight: 66,
            hasPolicyLine: true,
            tableCol2Title: '스트레스 문항 내용',
            tableCol3Title: '선택 응답 / 점수',
            drawSummary: (y) => {
                const bepsi = formatBepsiReportStatus(bepsiData);
                const bepsiPolicy = bepsiData.scoringPolicyId || 'BEPSI_K_REVISED_QUARTILE_1_6_2_2';
                doc.setFontSize(9);
                doc.setTextColor(30, 41, 59);
                doc.text(`평균 점수(주요지표): ${bepsi.meanVal}점`, 24, y + 15);
                doc.text(`문항합계(responseSum): ${bepsi.sumVal}점`, 82, y + 15);
                doc.text(`판정: ${bepsi.resultCode} (${bepsi.resultLabel})`, 138, y + 15);
                doc.setFontSize(7.5);
                doc.setTextColor(100, 116, 139);
                doc.text(`채점 정책: ${bepsiPolicy} (사분위수 기준: < 1.6 LOW / 1.6~2.2 MODERATE / >= 2.2 HIGH)`, 24, y + 21);
            },
            renderRow: (resp, globalIdx, itemY) => {
                doc.setFontSize(7.5);
                doc.setTextColor(71, 85, 105);
                doc.text(`Q${resp.questionNumber || globalIdx + 1}`, 25, itemY);
                const qText = resp.questionLabel ? String(resp.questionLabel).substring(0, 36) : `스트레스 문항 ${globalIdx + 1}`;
                doc.text(qText, 42, itemY);
                const scStr = resp.score !== undefined ? `${resp.score}점` : '-';
                const aText = resp.answerLabel ? String(resp.answerLabel).substring(0, 12) : scStr;
                doc.text(`${aText} (${scStr})`, 145, itemY);
            },
        });

        lastSectionY = renderPaginatedScaleBox({
            startY: lastSectionY,
            pageSubtitle: page4Subtitle,
            title: '자살 관련 행동 선별질문지 (SBQ-R) 세부 결과',
            data: sbqData,
            minBoxHeight: 66,
            hasPolicyLine: true,
            tableCol2Title: '선별 문항 내용',
            tableCol3Title: '선택 응답 / 점수',
            drawSummary: (y) => {
                const sbq = formatSbqrReportStatus(sbqData);
                const sbqPolicy = sbqData.scoringPolicyId || 'SBQR_GENERAL_POPULATION_CUTOFF_7';
                doc.setFontSize(9);
                doc.setTextColor(sbq.isHigh ? 190 : 30, sbq.isHigh ? 24 : 41, sbq.isHigh ? 93 : 59);
                doc.text(`선별 총점: ${sbq.scoreText} (범위: 3~18점)`, 24, y + 15);
                doc.text(`선별 결과: ${sbq.detailResult}`, 82, y + 15);
                doc.setFontSize(7.5);
                doc.setTextColor(100, 116, 139);
                doc.text(`채점 정책: ${sbqPolicy} (일반 인구 집단 기준 컷오프: 7점 이상 시 전문 상담 및 면담 확인 권장)`, 24, y + 21);
            },
            renderRow: (resp, globalIdx, itemY) => {
                doc.setFontSize(7.5);
                doc.setTextColor(71, 85, 105);
                doc.text(`Q${resp.questionNumber || globalIdx + 1}`, 25, itemY);
                const qText = resp.questionLabel ? String(resp.questionLabel).substring(0, 36) : `선별 문항 ${globalIdx + 1}`;
                doc.text(qText, 42, itemY);
                const scStr = resp.score !== undefined ? `${resp.score}점` : '-';
                const aText = resp.answerLabel ? String(resp.answerLabel).substring(0, 14) : scStr;
                doc.text(`${aText} (${scStr})`, 145, itemY);
            },
        });

        let disclaimerY = Math.max(184, lastSectionY + 2);
        if (disclaimerY + 58 > 252) {
            disclaimerY = addDetailPage(`${page4Subtitle} - 안내`);
        }

        doc.setFillColor(254, 242, 242);
        doc.rect(18, disclaimerY, 174, 58, 'F');
        doc.setDrawColor(254, 202, 202);
        doc.rect(18, disclaimerY, 174, 58, 'S');

        doc.setFontSize(9);
        doc.setTextColor(185, 28, 28);
        doc.text('【선별검사 안내 문구 및 법적·임상적 안전 고지문】', 22, disclaimerY + 8);

        doc.setFontSize(8);
        doc.setTextColor(153, 27, 27);
        doc.text('1. 본 선별검진 결과는 의학적 진단(Diagnosis)이 아니며, 상담 조기 개입 및 심층 면담을 위한 참고자료입니다.', 24, disclaimerY + 16);
        doc.text('2. 정신의학적 진단이나 약물 치료 필요 여부는 정신건강의학과 전문의의 정밀 임상 평가를 거쳐야 합니다.', 24, disclaimerY + 23);
        doc.text('3. 선별 척도 점수가 기준점 미만이라 하더라도 주관적 고통이나 위기 가능성이 배제되지 않으므로,', 24, disclaimerY + 30);
        doc.text('   내담자가 상담을 요청한 경우 정신건강 전문요원의 조기 면담 및 확인 절차가 필수적으로 진행됩니다.', 24, disclaimerY + 37);
        doc.text('4. 본 문서는 개인정보보호법에 의거하여 비밀이 엄격히 보장되며, 승인된 목적 외 무단 열람·유출·복제를 엄금합니다.', 24, disclaimerY + 44);
        doc.text('5. 자살 위험 신호(SBQ-R 기준점 이상 등)가 관찰되는 경우 기관 긴급위기대응 매뉴얼에 따라 즉시 연계 조치합니다.', 24, disclaimerY + 51);

        const reportUuid = crypto.randomUUID();
        const filename = `survey-report_${reportUuid}.pdf`;
        const totalPages = doc.getNumberOfPages();

        doc.setPage(1);
        doc.setFont('NotoSansKR', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text(`※ 세부 문항 응답 및 척도별 상세 분석 결과는 2~${totalPages}페이지에 수록되어 있습니다.`, 24, 230);

        for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
            doc.setPage(pageNum);
            doc.setFont('NotoSansKR', 'normal');
            doc.setFontSize(7.5);
            doc.setTextColor(148, 163, 184);
            if (pageNum === totalPages) {
                doc.text(`${issuerLabel} | [${pageNum} / ${totalPages} 페이지]`, 18, 260);
                doc.text(`발급자 ID: ${actorId} | 처리엔진: ${this.systemName} v3.1 | 문서식별자: ${reportUuid}`, 18, 265);
            } else {
                doc.text(`${issuerLabel} | [${pageNum} / ${totalPages} 페이지]`, 18, 275);
            }
        }

        // Output Buffer
        const arrayBuf = doc.output('arraybuffer');
        const buffer = Buffer.from(arrayBuf);

        // Verification: ensure font was successfully embedded (OTF/TTF embedding produces >50KB)
        if (!buffer || buffer.length < 50000) {
            throw new Error(`KOREAN_FONT_LOAD_FAILED: PDF buffer verification failed (size: ${buffer?.length} bytes). Font embedding or rendering failed.`);
        }

        const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');

        return {
            buffer,
            filename,
            fileHash,
            size: buffer.length,
            mimeType: 'application/pdf',
            generatedAt
        };
    }
}
