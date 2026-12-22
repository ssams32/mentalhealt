import type { WebsiteReferralSummary } from '../types';

export interface WebsiteReferralCounts {
    totalCount: number;
    unseenCount: number;
    unregisteredCount: number;
    registeredCount: number;
}

export function isValidWebsiteReferralItem(item: any): boolean {
    if (!item || typeof item !== 'object') return false;
    if (item.isSuicideCandidate === true || item.intakeTarget === 'suicide_attempter' || item.mail?.suicideCandidate === true) return false;
    if (item.source === 'online_survey' || item.surveySubmissionId || item.submissionId || item.sourceSurveyId || item.sourceSubmissionId) return false;
    if (item.referralPath === '온라인설문' || item.requestAgency === '온라인 자가검진') return false;
    if (item.source === 'voice_call' || item.source === 'voiceCalls' || item.voiceCallId || item.referralPath === '음성통화' || item.referralPath === '음성접수') return false;
    if (item.isSbqrQuarantined || item.quarantinedAt) return false;
    if (/sparrow|dast|<script|onload\s*=|javascript:|alert\(/i.test(`${item.name ?? ''} ${item.phone ?? ''} ${item.problem ?? ''} ${item.reason ?? ''} ${item.requesterName ?? ''}`)) return false;

    return (
        item.source === 'website' ||
        item.source === 'homepage' ||
        item.source === 'web' ||
        item.source === 'homepage-api' ||
        item.source === 'pending' ||
        item.source === 'registered' ||
        item.sourceType === 'website' ||
        item.sourceType === 'homepage' ||
        item.referralPath === '홈페이지' ||
        item.referralPath === '홈페이지 의뢰' ||
        item.referralPath === '홈페이지 상담신청' ||
        item.requestAgency === '홈페이지' ||
        item.isWebsiteReferral === true
    );
}

export function computeWebsiteReferralCounts(
    pendingReferrals: any[],
    summary: WebsiteReferralSummary | null,
    mailIntakeEnabled: boolean = true
): WebsiteReferralCounts {
    const rawSummaryItems = Array.isArray(summary?.items) ? summary!.items : [];
    const filteredSummaryItems = mailIntakeEnabled
        ? rawSummaryItems
        : rawSummaryItems.filter((item: any) => item?.source !== 'mail');
    const filteredPending = mailIntakeEnabled
        ? (pendingReferrals || [])
        : (pendingReferrals || []).filter((item: any) => item?.source !== 'mail');

    const rawList = [
        ...filteredPending,
        ...filteredSummaryItems
    ];

    const uniqueMap = new Map<string, any>();
    rawList.filter(isValidWebsiteReferralItem).forEach((item, index) => {
        const canonicalKey = item.id || item.externalIdx || item.refNo || item.referralId || `${item.name}_${item.phone || ''}_${index}`;
        const existing = uniqueMap.get(canonicalKey);
        if (!existing) {
            uniqueMap.set(canonicalKey, item);
        } else if ((item.isSeen || item.websiteReferralSeenAt) && !(existing.isSeen || existing.websiteReferralSeenAt)) {
            uniqueMap.set(canonicalKey, { ...existing, isSeen: true });
        }
    });

    const isItemSeen = (item: any): boolean => Boolean(item?.isSeen || item?.websiteReferralSeenAt);
    const cleanItems = Array.from(uniqueMap.values());
    const excludedSummaryMailCount = mailIntakeEnabled
        ? 0
        : (rawSummaryItems.length - filteredSummaryItems.length);
    const adjustedSummaryTotal = summary?.total !== undefined
        ? Math.max(0, summary.total - excludedSummaryMailCount)
        : undefined;
    const totalCount = adjustedSummaryTotal !== undefined && adjustedSummaryTotal > cleanItems.length
        ? adjustedSummaryTotal
        : cleanItems.length;
    const unseenCount = mailIntakeEnabled
        ? (summary?.unseen ?? cleanItems.filter(i => !isItemSeen(i)).length)
        : cleanItems.filter(i => !isItemSeen(i)).length;
    const registeredCount = cleanItems.filter(i => Boolean(
        i.source === 'registered' || i.refNo || i.referralId || i.status === 'completed'
    )).length;
    const unregisteredCount = cleanItems.length - registeredCount;

    return {
        totalCount,
        unseenCount,
        unregisteredCount,
        registeredCount
    };
}

export function formatWebsiteReferralSummary(counts: WebsiteReferralCounts): string {
    return `신규 의뢰 ${counts.totalCount}건 (미확인 ${counts.unseenCount} · 미등록 ${counts.unregisteredCount} · 등록 완료 ${counts.registeredCount})`;
}

export function getUnseenSignature(
    summary: WebsiteReferralSummary | null,
    mailIntakeEnabled: boolean = true
): string | null {
    if (!summary || !summary.unseen || summary.unseen <= 0) return null;
    const visibleItems = mailIntakeEnabled
        ? (summary.items || [])
        : (summary.items || []).filter((item: any) => item?.source !== 'mail');
    const unseenKeys = visibleItems
        .filter(item => !item.isSeen)
        .map(item => item.externalIdx || item.id)
        .filter(Boolean)
        .sort();
    if (!mailIntakeEnabled) {
        return unseenKeys.length > 0 ? unseenKeys.join(',') : null;
    }
    return unseenKeys.length > 0 ? unseenKeys.join(',') : `${summary.unseen}:${summary.total}`;
}
