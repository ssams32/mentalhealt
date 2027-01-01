export function toKstDateString(value?: Date | string | number | null): string;
export function todayKst(now?: Date | string | number): string;
export function resolveReferralRefNoYearYY(rawRequestDate: unknown, now?: Date): string;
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

export const MAIL_REFERRAL_SIGNAL_PATTERN: RegExp;
export const ADMIN_MAIL_SUBJECT_PATTERN: RegExp;

export function isNoReplyMailAddress(from: unknown): boolean;
export function normalizeMailSubject(subject: unknown): string;
export function hasMailReferralSignal(input?: { subject?: unknown; fileNames?: unknown[] }): boolean;
export function isAdministrativeMailSubject(subject: unknown): boolean;
export function hasIdentifiedReferralPerson(fields: unknown): boolean;
export function hasLockedMailAttachment(entries?: unknown[]): boolean;

export interface AdministrativeNonReferralCheckInput {
    subject?: unknown;
    fileNames?: unknown[];
    fields?: unknown;
    attachments?: unknown[];
    locked?: boolean;
    isSuicideCandidate?: boolean;
    failed?: boolean;
}
export function isAdministrativeNonReferralMail(input?: AdministrativeNonReferralCheckInput): boolean;
