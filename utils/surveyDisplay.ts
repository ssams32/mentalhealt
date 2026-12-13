export interface BepsiKScoreDisplay {
    totalValueOnly: string;
    totalLabel: string;
    meanValueOnly: string;
    meanLabel: string;
}

export interface SurveyReportStage3View {
    state: 'ready' | 'quarantined' | 'failed' | 'pending';
    badgeClass: string;
    symbol: string;
    title: string;
    subtitle: string;
}

export interface BepsiKInput {
    totalScore?: number | string | null;
    responseSum?: number | string | null;
    meanScore?: number | string | null;
    averageScore?: number | string | null;
    displayMean?: number | string | null;
    resultLabel?: string | null;
    severity?: string | null;
    label?: string | null;
    resultCode?: string | null;
}

export interface ScaleEvaluationView {
    scaleId: string;
    scoreValueText: string;
    scoreUnitText: string;
    subScoreText: string | null;
    judgmentPrefix: '판정' | '선별';
    judgmentLabel: string;
    footnote: string;
    isHighRisk: boolean;
}

function parseFiniteNumber(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null;
    const str = String(raw).trim();
    if (!str) return null;
    const num = Number(str);
    return Number.isFinite(num) ? num : null;
}

function firstNonEmptyText(...values: unknown[]): string | null {
    for (const val of values) {
        if (typeof val === 'string' && val.trim()) {
            return val.trim();
        }
    }
    return null;
}

export function formatBepsiKScoreDisplay(
    item?: BepsiKInput | null,
    detailAssessment?: BepsiKInput | null,
): BepsiKScoreDisplay {
    const rawTotal = item?.responseSum ?? item?.totalScore ?? detailAssessment?.responseSum ?? detailAssessment?.totalScore;
    const totalNum = parseFiniteNumber(rawTotal);

    const rawMean =
        item?.meanScore
        ?? item?.averageScore
        ?? item?.displayMean
        ?? detailAssessment?.meanScore
        ?? detailAssessment?.averageScore
        ?? detailAssessment?.displayMean;
    const hasMean = rawMean !== null && rawMean !== undefined && String(rawMean).trim() !== '';
    let meanStr: string | null = null;
    if (hasMean) {
        if (typeof rawMean === 'number' && Number.isFinite(rawMean)) {
            meanStr = rawMean.toFixed(2);
        } else {
            meanStr = String(rawMean).trim();
        }
    } else if (totalNum !== null) {
        meanStr = (totalNum / 5).toFixed(2);
    }

    return {
        totalValueOnly: totalNum !== null ? String(totalNum) : '-',
        totalLabel: totalNum !== null ? `${totalNum}점` : '-',
        meanValueOnly: meanStr !== null ? meanStr : '-',
        meanLabel: meanStr !== null ? `${meanStr}점` : '-',
    };
}

export function resolveBepsiKJudgment(
    item?: BepsiKInput | null,
    detailAssessment?: BepsiKInput | null,
): { label: string; isHighRisk: boolean } {
    const explicit = firstNonEmptyText(
        item?.resultLabel,
        item?.severity,
        item?.label,
        detailAssessment?.resultLabel,
        detailAssessment?.severity,
        detailAssessment?.label,
    );
    if (explicit) {
        return {
            label: explicit,
            isHighRisk: explicit.includes('고스트레스') || explicit.includes('고위험') || explicit.includes('심각'),
        };
    }

    const code = firstNonEmptyText(item?.resultCode, detailAssessment?.resultCode)?.toUpperCase();
    if (code === 'HIGH') return { label: '고스트레스군', isHighRisk: true };
    if (code === 'MODERATE') return { label: '중등도 스트레스군', isHighRisk: false };
    if (code === 'LOW') return { label: '저스트레스군', isHighRisk: false };

    const display = formatBepsiKScoreDisplay(item, detailAssessment);
    const meanNum = parseFiniteNumber(display.meanValueOnly);
    const totalNum = parseFiniteNumber(display.totalValueOnly);
    const hasDirectMean =
        parseFiniteNumber(
            item?.meanScore
            ?? item?.averageScore
            ?? item?.displayMean
            ?? detailAssessment?.meanScore
            ?? detailAssessment?.averageScore
            ?? detailAssessment?.displayMean,
        ) !== null;
    if (meanNum !== null && (hasDirectMean || (totalNum !== null && totalNum >= 5))) {
        if (meanNum >= 2.2) return { label: '고스트레스군', isHighRisk: true };
        if (meanNum >= 1.6) return { label: '중등도 스트레스군', isHighRisk: false };
        return { label: '저스트레스군', isHighRisk: false };
    }

    return { label: '평가 완료', isHighRisk: false };
}

export function resolveSbqrEvaluation(
    primary?: Record<string, any> | null,
    secondary?: Record<string, any> | null,
): ScaleEvaluationView {
    const scoreNum = parseFiniteNumber(
        primary?.totalScore ?? primary?.score ?? secondary?.totalScore ?? secondary?.score,
    );
    const riskFlag = primary?.riskFlag ?? secondary?.riskFlag;
    const isAboveCutoff = primary?.isAboveCutoff ?? secondary?.isAboveCutoff;
    const resultCode = firstNonEmptyText(primary?.resultCode, secondary?.resultCode)?.toUpperCase();
    const explicitLabel = firstNonEmptyText(
        primary?.resultLabel,
        primary?.severity,
        primary?.label,
        secondary?.resultLabel,
        secondary?.severity,
        secondary?.label,
    );

    const riskFlagHigh =
        riskFlag === true
        || (typeof riskFlag === 'string' && (
            riskFlag.toUpperCase() === 'HIGH'
            || riskFlag.includes('고위험')
            || riskFlag.includes('확인')
            || riskFlag.includes('요망')
        ));
    const explicitHigh = Boolean(
        explicitLabel && (
            explicitLabel.includes('추가 확인')
            || explicitLabel.includes('임상 확인')
            || explicitLabel.includes('고위험')
            || explicitLabel.includes('요망')
        ),
    );
    const isHighRisk = Boolean(
        riskFlagHigh
        || isAboveCutoff === true
        || resultCode === 'ADDITIONAL_REVIEW_RECOMMENDED'
        || explicitHigh
        || (scoreNum !== null && scoreNum >= 7),
    );

    let judgmentLabel: string;
    if (explicitLabel) {
        judgmentLabel = explicitLabel;
    } else if (isHighRisk) {
        judgmentLabel = '추가 확인 권장';
    } else if (
        riskFlag === false
        || isAboveCutoff === false
        || resultCode === 'BELOW_SCREENING_CUTOFF'
        || (scoreNum !== null && scoreNum < 7)
    ) {
        judgmentLabel = '선별 기준점 미만';
    } else {
        judgmentLabel = '선별 점수 미산출';
    }

    return {
        scaleId: 'sbq-r',
        scoreValueText: scoreNum !== null ? String(scoreNum) : '-',
        scoreUnitText: '점 (범위: 3~18)',
        subScoreText: null,
        judgmentPrefix: '선별',
        judgmentLabel,
        footnote: '선별 참고정보 (진단 아님)',
        isHighRisk,
    };
}

export function resolveCape15Evaluation(
    primary?: Record<string, any> | null,
    secondary?: Record<string, any> | null,
): ScaleEvaluationView {
    const src = { ...(secondary || {}), ...(primary || {}) };
    const freqSum = parseFiniteNumber(src.freqSum ?? src.frequencySum);
    const freqMean = parseFiniteNumber(src.freqMean ?? src.frequencyMean ?? src.displayFreqMean)
        ?? (freqSum !== null ? freqSum / 15 : null);
    const distressMean = parseFiniteNumber(src.distressMean ?? src.displayDistressMean);
    const recorded = typeof src.isAboveCutoff === 'boolean'
        ? src.isAboveCutoff
        : (typeof src.riskFlag === 'boolean' ? src.riskFlag : null);
    const isHighRisk = recorded ?? (freqMean !== null && freqMean >= 1.47);
    const explicitLabel = firstNonEmptyText(src.resultLabel, src.severity, src.label);
    const hasResult = recorded !== null || freqMean !== null;

    const judgmentLabel = explicitLabel || (hasResult ? (isHighRisk ? '추가 확인 권장' : '선별 기준점 미만') : '선별 점수 미산출');
    const freqText = freqMean !== null ? freqMean.toFixed(2) : '-';
    const distressText = distressMean !== null ? `${distressMean.toFixed(2)}점` : '해당 없음';

    return {
        scaleId: 'cape-15',
        scoreValueText: freqText,
        scoreUnitText: '점 (빈도 평균)',
        subScoreText: `[고통 평균: ${distressText}]`,
        judgmentPrefix: '선별',
        judgmentLabel,
        footnote: '선별 참고정보 (기준 1.47)',
        isHighRisk: Boolean(isHighRisk),
    };
}

export function resolveCesdEvaluation(
    primary?: Record<string, any> | null,
    secondary?: Record<string, any> | null,
): ScaleEvaluationView {
    const scoreNum = parseFiniteNumber(
        primary?.totalScore ?? primary?.score ?? secondary?.totalScore ?? secondary?.score,
    );
    const riskFlag = primary?.riskFlag ?? secondary?.riskFlag;
    const isAboveCutoff = primary?.isAboveCutoff ?? secondary?.isAboveCutoff;
    const explicitLabel = firstNonEmptyText(
        primary?.resultLabel,
        primary?.severity,
        primary?.label,
        secondary?.resultLabel,
        secondary?.severity,
        secondary?.label,
    );
    const stringRiskFlag = typeof riskFlag === 'string' && riskFlag.trim() ? riskFlag.trim() : null;
    const isUncomputed = Boolean(stringRiskFlag && stringRiskFlag.includes('미산출'));

    const isHighRisk = !isUncomputed && Boolean(
        riskFlag === true
        || isAboveCutoff === true
        || (stringRiskFlag && stringRiskFlag.includes('추가 확인'))
        || (explicitLabel && (explicitLabel.includes('추가 확인') || explicitLabel.includes('고위험')))
        || (scoreNum !== null && scoreNum >= 16),
    );

    let judgmentLabel: string;
    if (stringRiskFlag) {
        judgmentLabel = stringRiskFlag;
    } else if (explicitLabel) {
        judgmentLabel = explicitLabel;
    } else if (isHighRisk) {
        judgmentLabel = '추가 확인 권장';
    } else if (scoreNum !== null) {
        judgmentLabel = '선별 기준점 미만';
    } else {
        judgmentLabel = '총점 미산출';
    }

    const showUncomputedScore = isUncomputed && (scoreNum === null || scoreNum === 0);

    return {
        scaleId: 'ces-d',
        scoreValueText: showUncomputedScore ? '-' : (scoreNum !== null ? String(scoreNum) : '-'),
        scoreUnitText: '점 (범위: 0~60)',
        subScoreText: null,
        judgmentPrefix: '판정',
        judgmentLabel,
        footnote: '선별 참고정보 (기준 16점)',
        isHighRisk,
    };
}

export function resolveSingleScaleEvaluation(
    assessmentId?: string | null,
    item?: Record<string, any> | null,
    detailAssessment?: Record<string, any> | null,
): ScaleEvaluationView {
    const normalizedId = String(assessmentId || detailAssessment?.assessmentId || '').trim().toLowerCase();
    const nestedMap = extractNestedScaleMap(detailAssessment);
    const scaleSpecific = normalizedId ? nestedMap[normalizedId] : null;
    const mergedDetail = scaleSpecific ? { ...(detailAssessment || {}), ...scaleSpecific } : detailAssessment;

    if (normalizedId === 'sbq-r' || normalizedId === 'sbqr') {
        return resolveSbqrEvaluation(mergedDetail, item);
    }
    if (normalizedId === 'bepsi-k' || normalizedId === 'bepsik' || normalizedId === 'bepsi') {
        const display = formatBepsiKScoreDisplay(item, mergedDetail);
        const judgment = resolveBepsiKJudgment(mergedDetail, item);
        return {
            scaleId: 'bepsi-k',
            scoreValueText: display.meanValueOnly,
            scoreUnitText: '점 (평균 점수)',
            subScoreText: `[문항 합계: ${display.totalLabel}]`,
            judgmentPrefix: '판정',
            judgmentLabel: judgment.label,
            footnote: '공식 평가 정책 준수',
            isHighRisk: judgment.isHighRisk,
        };
    }
    if (normalizedId === 'cape-15' || normalizedId === 'cape15' || normalizedId === 'cape') {
        return resolveCape15Evaluation(mergedDetail, item);
    }
    if (normalizedId === 'ces-d' || normalizedId === 'cesd') {
        return resolveCesdEvaluation(mergedDetail, item);
    }

    const scoreNum = parseFiniteNumber(item?.totalScore ?? mergedDetail?.totalScore ?? mergedDetail?.score);
    const explicitLabel = firstNonEmptyText(
        item?.severity,
        item?.resultLabel,
        mergedDetail?.severity,
        mergedDetail?.resultLabel,
        mergedDetail?.label,
    );
    const judgmentLabel = explicitLabel || (scoreNum !== null ? '점검 완료' : '판정 정보 없음');
    const lowerLabel = judgmentLabel.toLowerCase();
    const isHighRisk =
        lowerLabel.includes('심각')
        || lowerLabel.includes('고위험')
        || lowerLabel.includes('중증')
        || lowerLabel.includes('심한')
        || lowerLabel.includes('고스트레스')
        || lowerLabel.includes('추가 확인');

    return {
        scaleId: normalizedId || 'unknown',
        scoreValueText: scoreNum !== null ? String(scoreNum) : '-',
        scoreUnitText: '점',
        subScoreText: null,
        judgmentPrefix: '판정',
        judgmentLabel,
        footnote: '공식 평가 정책 준수',
        isHighRisk,
    };
}

export function extractNestedScaleMap(assessment?: Record<string, any> | null): Record<string, Record<string, any>> {
    if (!assessment || typeof assessment !== 'object') return {};
    const result: Record<string, Record<string, any>> = {};
    const aliasMap: Record<string, string> = {
        'phq-9': 'phq-9',
        phq9: 'phq-9',
        'gad-7': 'gad-7',
        gad7: 'gad-7',
        'isi-k': 'isi-k',
        isik: 'isi-k',
        'bepsi-k': 'bepsi-k',
        bepsik: 'bepsi-k',
        bepsi: 'bepsi-k',
        'sbq-r': 'sbq-r',
        sbqr: 'sbq-r',
        'cape-15': 'cape-15',
        cape15: 'cape-15',
        cape: 'cape-15',
        'ces-d': 'ces-d',
        cesd: 'ces-d',
    };

    const candidates = [assessment.scaleScores, assessment.scales];
    for (const src of candidates) {
        if (!src) continue;
        if (Array.isArray(src)) {
            for (const entry of src) {
                if (!entry || typeof entry !== 'object') continue;
                const rawKey = String(entry.assessmentId || entry.id || '').trim().toLowerCase();
                const canonical = aliasMap[rawKey];
                if (canonical && !result[canonical]) {
                    result[canonical] = entry;
                }
            }
        } else if (typeof src === 'object') {
            for (const [rawKey, entry] of Object.entries(src)) {
                if (!entry || typeof entry !== 'object') continue;
                const canonical = aliasMap[rawKey.trim().toLowerCase()];
                if (canonical && !result[canonical]) {
                    result[canonical] = entry as Record<string, any>;
                }
            }
        }
    }
    return result;
}

export function resolveSurveyReportStage3(item?: {
    hasReport?: boolean | null;
    isSbqrQuarantined?: boolean | null;
    processingStatus?: string | null;
    internalStatus?: string | null;
    lastErrorCode?: string | null;
} | null): SurveyReportStage3View {
    const isQuarantined = Boolean(
        item?.isSbqrQuarantined ||
        item?.processingStatus === 'QUARANTINED' ||
        item?.internalStatus === 'QUARANTINED'
    );

    if (isQuarantined) {
        return {
            state: 'quarantined',
            badgeClass: 'bg-amber-500',
            symbol: '!',
            title: '검증 보류(격리)로 리포트 생성 보류',
            subtitle: '격리 사유 점검 후 리포트 생성 여부를 결정합니다',
        };
    }

    if (!item?.hasReport && (item?.internalStatus === 'IMPORT_FAILED' || Boolean(item?.lastErrorCode))) {
        return {
            state: 'failed',
            badgeClass: 'bg-rose-500',
            symbol: '!',
            title: '선별결과지 PDF 생성 실패',
            subtitle: '리포트 생성 중 오류가 발생하여 재생성이 필요합니다',
        };
    }

    if (item?.hasReport) {
        return {
            state: 'ready',
            badgeClass: 'bg-emerald-500',
            symbol: '✓',
            title: 'A4 공문 서식 선별결과지 PDF 생성 및 첨부 완료',
            subtitle: 'SHA-256 해시 검증 통과 및 내부 뷰어 링크 연결',
        };
    }

    return {
        state: 'pending',
        badgeClass: 'bg-slate-300',
        symbol: '•',
        title: '선별결과지 PDF 미생성',
        subtitle: '생성된 리포트 첨부파일이 없습니다',
    };
}
