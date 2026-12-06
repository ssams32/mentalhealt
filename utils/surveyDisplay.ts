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

export function formatBepsiKScoreDisplay(
    item?: { totalScore?: number | string | null; meanScore?: number | string | null } | null,
    detailAssessment?: { totalScore?: number | string | null; meanScore?: number | string | null } | null,
): BepsiKScoreDisplay {
    const rawTotal = item?.totalScore ?? detailAssessment?.totalScore;
    const hasTotal = rawTotal != null && String(rawTotal).trim() !== '' && !Number.isNaN(Number(rawTotal));
    const totalNum = hasTotal ? Number(rawTotal) : null;

    const rawMean = item?.meanScore ?? detailAssessment?.meanScore;
    const hasMean = rawMean != null && String(rawMean).trim() !== '';
    const meanStr = hasMean
        ? String(rawMean).trim()
        : totalNum != null
            ? (totalNum / 5).toFixed(2)
            : null;

    return {
        totalValueOnly: totalNum != null ? String(totalNum) : '-',
        totalLabel: totalNum != null ? `${totalNum}점` : '-',
        meanValueOnly: meanStr != null ? meanStr : '-',
        meanLabel: meanStr != null ? `${meanStr}점` : '-',
    };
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
