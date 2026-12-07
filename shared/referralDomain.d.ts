export function toKstDateString(value?: Date | string | number | null): string;
export function todayKst(now?: Date | string | number): string;
export function toKstMinuteString(value?: Date | string | number | null): string;

export const REFERRAL_PATH_OPTIONS: string[];

export interface NormalizeReferralPathOptions {
    allowWebsiteLabel?: boolean;
}
export function normalizeReferralPath(value: unknown, options?: NormalizeReferralPathOptions): string | null;
export function classifyReferralPath(agency: unknown): string | undefined;

export function isSpamReferralProbe(item: unknown): boolean;
export function isSuicideMailCandidateItem(item: unknown): boolean;

export interface WebsiteReferralCheckOptions {
    allowSummarySource?: boolean;
    rejectSpam?: boolean;
}
export function isWebsiteReferralItem(item: unknown, options?: WebsiteReferralCheckOptions): boolean;
export function normalizeSurveyGender(input: unknown): '남성' | '여성' | '기타' | '미상';
