export interface ClientLike {
    name?: string | null;
    age?: string | number | null;
    phone?: string | null;
    requestDate?: string | null;
    registrationDate?: string | null;
    createdAt?: Date | string | number | null;
    registeredAt?: Date | string | number | null;
    created_at?: Date | string | number | null;
}

export function normalizeName(name: unknown): string {
    return String(name ?? '').replace(/\s+/g, '');
}

export function normalizeAge(age: unknown): number | null {
    if (age === null || age === undefined) return null;
    if (typeof age === 'number') {
        return Number.isFinite(age) && age >= 0 && age <= 130 ? Math.trunc(age) : null;
    }
    const text = String(age).trim();
    if (!text) return null;
    const match = text.match(/-?\d+/);
    if (!match) return null;
    const n = Number(match[0]);
    return Number.isFinite(n) && n >= 0 && n <= 130 ? n : null;
}

export function normalizePhone(phone: unknown): string {
    return String(phone ?? '').replace(/[^0-9]/g, '');
}

export function normalizeDate(value: unknown): string {
    const m = String(value ?? '').trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (!m) return '';
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

export function getClientCompositeKey(client: ClientLike): string | null {
    const name = normalizeName(client.name);
    const age = normalizeAge(client.age);
    const phone = normalizePhone(client.phone);
    if (!name || age === null || !phone) return null;
    return `${name}|${age}|${phone}`;
}

export type ReferralMatchKind = 'new' | 'duplicate' | 're-referral';

export interface ReferralMatchResult<T> {
    kind: ReferralMatchKind;
    match?: T;
}

export type ReferralCompositeIndex<T extends ClientLike> = Map<string, T[]>;

export function buildReferralCompositeIndex<T extends ClientLike>(
    existing: T[] | null | undefined,
): ReferralCompositeIndex<T> {
    const index: ReferralCompositeIndex<T> = new Map();
    if (!Array.isArray(existing)) return index;
    for (const record of existing) {
        if (!record) continue;
        const key = getClientCompositeKey(record);
        if (!key) continue;
        const bucket = index.get(key);
        if (bucket) {
            bucket.push(record);
        } else {
            index.set(key, [record]);
        }
    }
    return index;
}

export function classifyIncomingReferral<T extends ClientLike>(
    incoming: ClientLike,
    existingOrIndex: T[] | ReferralCompositeIndex<T>,
): ReferralMatchResult<T> {
    const key = getClientCompositeKey(incoming);
    if (!key) return { kind: 'new' };

    const sameClient = existingOrIndex instanceof Map
        ? (existingOrIndex.get(key) || [])
        : existingOrIndex.filter(r => r && getClientCompositeKey(r) === key);
    if (sameClient.length === 0) return { kind: 'new' };

    const incomingDate = normalizeDate(incoming.requestDate || incoming.registrationDate);
    const sameDate = incomingDate
        ? sameClient.find(r => normalizeDate(r.requestDate || r.registrationDate) === incomingDate)
        : undefined;
    if (sameDate) return { kind: 'duplicate', match: sameDate };

    return { kind: 're-referral', match: sameClient[0] };
}

export interface ReferralKeyTarget {
    referralId?: string | null;
    refNo?: string | null;
    clientId?: string | null;
    name?: string | null;
    requestDate?: string | null;
    registrationDate?: string | null;
    requestAgency?: string | null;
}

export function isPlaceholderRefNo(value: unknown): boolean {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return true;
    const upper = trimmed.toUpperCase();
    return upper === 'NOID' || upper.startsWith('NO ID');
}

export function getReferralKey(r: ReferralKeyTarget | null | undefined): string {
    if (!r) return '';
    const referralId = String(r.referralId ?? '').trim();
    if (referralId) return referralId;

    const refNo = String(r.refNo ?? '').trim();
    if (!isPlaceholderRefNo(refNo)) return refNo;

    const clientId = String(r.clientId ?? '').trim();
    const date = normalizeDate(r.requestDate || r.registrationDate) || String(r.requestDate ?? r.registrationDate ?? '').trim();
    if (clientId && !isPlaceholderRefNo(clientId)) {
        return `${clientId}_${date}`;
    }

    const name = String(r.name ?? '').trim();
    const agency = String(r.requestAgency ?? '').trim();
    if (name || date || agency) {
        return `${refNo || 'NOID'}_${name || 'NONAME'}_${date}_${agency}`;
    }
    return '';
}

export function deduplicateReferrals<T extends ReferralKeyTarget>(records: T[] | null | undefined): T[] {
    if (!Array.isArray(records)) return [];
    const seen = new Set<string>();
    return records.filter(r => {
        if (!r) return false;
        const referralId = String(r.referralId ?? '').trim();
        const refNo = String(r.refNo ?? '').trim();
        const clientId = String(r.clientId ?? '').trim();
        const hasReliableId = Boolean(
            referralId ||
            !isPlaceholderRefNo(refNo) ||
            (clientId && !isPlaceholderRefNo(clientId))
        );
        if (!hasReliableId) {
            const name = String(r.name ?? '').trim();
            const date = normalizeDate(r.requestDate || r.registrationDate) || String(r.requestDate ?? '').trim();
            if (!name && !date) return true;
        }
        const key = getReferralKey(r);
        if (!key) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export function getSuspectedDuplicateGroupKey(record: ClientLike | null | undefined): string | null {
    if (!record) return null;
    const clientKey = getClientCompositeKey(record);
    const date = normalizeDate(record.requestDate || record.registrationDate);
    if (!clientKey || !date) return null;
    return `${clientKey}|${date}`;
}

function parseTimestampMs(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        const ms = Date.parse(trimmed);
        return Number.isFinite(ms) ? ms : null;
    }
    return null;
}

function getRegistrationTimestampMs(record: ClientLike): number | null {
    return (
        parseTimestampMs(record.createdAt) ??
        parseTimestampMs(record.registeredAt) ??
        parseTimestampMs(record.created_at)
    );
}

function isRegisteredLater(
    candidate: ClientLike,
    candidateIndex: number,
    incumbent: ClientLike,
    incumbentIndex: number,
): boolean {
    const candidateTs = getRegistrationTimestampMs(candidate);
    const incumbentTs = getRegistrationTimestampMs(incumbent);
    if (candidateTs !== null && incumbentTs !== null) {
        if (candidateTs !== incumbentTs) return candidateTs > incumbentTs;
        return candidateIndex > incumbentIndex;
    }
    if (candidateTs !== null && incumbentTs === null) return true;
    if (candidateTs === null && incumbentTs !== null) return false;
    return candidateIndex > incumbentIndex;
}

export function findSuspectedDuplicates<T extends ClientLike>(records: T[]): Set<T> {
    const groups = new Map<string, T[]>();
    records.forEach(record => {
        const key = getSuspectedDuplicateGroupKey(record);
        if (!key) return;
        groups.set(key, [...(groups.get(key) || []), record]);
    });
    return new Set([...groups.values()].filter(group => group.length > 1).flat());
}

export function collapseSuspectedDuplicates<T extends ClientLike>(records: readonly T[] | null | undefined): T[] {
    if (!Array.isArray(records)) return [];
    const winnerIndexByGroup = new Map<string, number>();
    records.forEach((record, index) => {
        const key = getSuspectedDuplicateGroupKey(record);
        if (!key) return;
        const incumbentIndex = winnerIndexByGroup.get(key);
        if (incumbentIndex === undefined || isRegisteredLater(record, index, records[incumbentIndex], incumbentIndex)) {
            winnerIndexByGroup.set(key, index);
        }
    });
    return records.filter((record, index) => {
        if (!record) return false;
        const key = getSuspectedDuplicateGroupKey(record);
        if (!key) return true;
        return winnerIndexByGroup.get(key) === index;
    });
}

export function findSuspectedDuplicateMatches<T extends ClientLike>(
    candidate: ClientLike | null | undefined,
    existingRecords: readonly T[] | null | undefined,
): T[] {
    const targetKey = getSuspectedDuplicateGroupKey(candidate);
    if (!targetKey || !Array.isArray(existingRecords)) return [];
    return existingRecords.filter(record => getSuspectedDuplicateGroupKey(record) === targetKey);
}

const NO_REPLY_MAIL_TOKEN_RE = /(?:^|[^a-z])(?:no[-_.]?reply|do[-_.]?not[-_.]?reply)(?:$|[^a-z])/i;
const MAIL_SUBJECT_PREFIX_RE =
    /^(?:(?:re|fw|fwd|전달(?:\s*메일)?|답장|회신)\s*[:：]|\[(?:re|fw|fwd|전달(?:\s*메일)?|답장|회신)\])\s*/i;
export const MAIL_REFERRAL_SIGNAL_RE = /의뢰|협진|연계|팩스|fax/i;
export const ADMIN_MAIL_SUBJECT_RE =
    /제출\s*요청|자료\s*제출|현황|명단|교육\s*이수|교육\s*신청|회의|간담회|워크숍|세미나|안내|공지|협조\s*요청|조사|실적|보고|공문\s*전달|지침|예산|정산/i;
const DOCUMENT_ATTACHMENT_FORMAT_RE = /^(?:hwpx?|pdf|png|jpe?g|gif|webp|bmp|tiff?)$/i;
const DOCUMENT_ATTACHMENT_EXT_RE = /\.(?:hwpx?|pdf|png|jpe?g|gif|webp|bmp|tiff?)(?:$|[?#])/i;
const DOCUMENT_ATTACHMENT_MIME_RE =
    /^(?:application\/(?:pdf|x-hwp|haansofthwp|vnd\.hancom\.hwp|vnd\.hancom\.hwpx|hwp\+zip|x-hwpx)|image\/(?:jpe?g|png|gif|webp|bmp|x-?tiff?))$/i;

export function normalizeMailSubject(subject: unknown): string {
    let text = String(subject ?? '').trim();
    while (MAIL_SUBJECT_PREFIX_RE.test(text)) {
        text = text.replace(MAIL_SUBJECT_PREFIX_RE, '').trim();
    }
    return text;
}

export function isAdministrativeMailSubject(subject: unknown): boolean {
    const normalized = normalizeMailSubject(subject);
    if (!normalized) return false;
    return ADMIN_MAIL_SUBJECT_RE.test(normalized);
}

export function isNoReplyMailSender(from: unknown): boolean {
    if (typeof from !== 'string' || from.length === 0) return false;
    const addresses = from.match(/[^\s<>,"'();:]+@[^\s<>,"'();:]+/g);
    if (!addresses) return false;
    return addresses.some((address) => {
        const [local, domain = ''] = address.split('@');
        return NO_REPLY_MAIL_TOKEN_RE.test(local) || NO_REPLY_MAIL_TOKEN_RE.test(domain);
    });
}

export function shouldDisplayUnnamedMailReferral(incoming: any): boolean {
    if (!incoming || typeof incoming !== 'object') return false;
    if (incoming.source !== 'mail') return false;
    if (incoming.dismissedAt || incoming.status === 'completed' || incoming.registeredAt || incoming.registeredReferralId) {
        return false;
    }
    if (incoming.restoredAt || incoming.restoredBy) {
        return true;
    }

    const mailFiles: any[] = Array.isArray(incoming.mail?.files) ? incoming.mail.files : [];
    const attachments: any[] = Array.isArray(incoming.attachments) ? incoming.attachments : [];

    const hasNameOrBirthDate =
        String(incoming.name ?? '').trim().length > 0 ||
        String(incoming.birthDate ?? '').trim().length > 0;
    const hasPhoneOrBirthDate =
        String(incoming.phone ?? '').trim().length > 0 ||
        String(incoming.birthDate ?? '').trim().length > 0;

    const subject = String(incoming.mail?.subject ?? incoming.subject ?? '');
    const normalizedSubject = normalizeMailSubject(subject);
    const hasReferralSignal =
        MAIL_REFERRAL_SIGNAL_RE.test(normalizedSubject) ||
        MAIL_REFERRAL_SIGNAL_RE.test(subject) ||
        mailFiles.some((f) => MAIL_REFERRAL_SIGNAL_RE.test(String(f?.name ?? f?.fileName ?? ''))) ||
        attachments.some((a) => MAIL_REFERRAL_SIGNAL_RE.test(String(a?.name ?? a?.fileName ?? '')));

    if (isNoReplyMailSender(incoming.mail?.from ?? incoming.from) && !hasReferralSignal && !hasPhoneOrBirthDate) {
        return false;
    }

    const hasLockedAttachment =
        incoming.locked === true ||
        mailFiles.some((f) => f?.locked === true) ||
        attachments.some((a) => a?.locked === true);

    const isSuicideCandidate = Boolean(
        incoming.isSuicideCandidate === true ||
        incoming.intakeTarget === 'suicide_attempter' ||
        incoming.mail?.suicideCandidate === true,
    );

    if (
        !isSuicideCandidate &&
        incoming.mail?.failed !== true &&
        !hasLockedAttachment &&
        !hasNameOrBirthDate &&
        !hasReferralSignal &&
        isAdministrativeMailSubject(subject)
    ) {
        return false;
    }

    const attachmentTypeByName = new Map<string, string>();
    for (const att of attachments) {
        const attName = String(att?.name ?? att?.fileName ?? '').trim();
        const attType = String(att?.type ?? att?.contentType ?? '').trim();
        if (attName && attType && !attachmentTypeByName.has(attName)) {
            attachmentTypeByName.set(attName, attType);
        }
    }

    const isDocumentEntry = (entry: any): boolean => {
        if (!entry || typeof entry !== 'object') return false;
        const format = String(entry.format ?? '').trim();
        const name = String(entry.name ?? entry.fileName ?? '').trim();
        const url = String(entry.url ?? '').trim();
        const mime = String(entry.type ?? entry.contentType ?? (name ? attachmentTypeByName.get(name) ?? '' : '')).trim();
        return (
            DOCUMENT_ATTACHMENT_FORMAT_RE.test(format) ||
            DOCUMENT_ATTACHMENT_EXT_RE.test(name) ||
            DOCUMENT_ATTACHMENT_EXT_RE.test(url) ||
            DOCUMENT_ATTACHMENT_MIME_RE.test(mime)
        );
    };

    const isManualReviewEntry = (entry: any): boolean =>
        Boolean(entry && typeof entry === 'object') &&
        (entry.needsManualReview === true || entry.analysed === false || Boolean(entry.error));

    const hasDocumentAttachment = mailFiles.some(isDocumentEntry) || attachments.some(isDocumentEntry);
    const hasTopLevelManualReview =
        incoming.needsManualReview === true ||
        incoming.mail?.needsManualReview === true ||
        incoming.mail?.failed === true;

    const requiresDocumentManualReview =
        mailFiles.some((f) => isDocumentEntry(f) && isManualReviewEntry(f)) ||
        attachments.some((a) => isDocumentEntry(a) && isManualReviewEntry(a)) ||
        (hasTopLevelManualReview && hasDocumentAttachment);

    return hasLockedAttachment || requiresDocumentManualReview || hasPhoneOrBirthDate;
}

export interface SummaryAwareReferralLike {
    referralId?: string;
    refNo?: string;
    clientId?: string;
    notes?: any[];
    attachments?: any[];
    officialDoc?: any;
    latestNote?: string;
    latestNoteDate?: string;
    noteCount?: number;
    attachmentCount?: number;
    _isSummary?: boolean;
}

export function isSummaryReferral(referral?: SummaryAwareReferralLike | null): boolean {
    return Boolean(referral && referral._isSummary === true);
}

export function getReferralLookupId(referral?: SummaryAwareReferralLike | null): string {
    if (!referral) return '';
    if (referral.referralId && String(referral.referralId).trim()) return String(referral.referralId).trim();
    if (!isPlaceholderRefNo(referral.refNo)) return String(referral.refNo).trim();
    if (referral.clientId && String(referral.clientId).trim()) return String(referral.clientId).trim();
    return '';
}

export function isSameReferralIdentity(a?: SummaryAwareReferralLike | null, b?: SummaryAwareReferralLike | null): boolean {
    if (!a || !b) return false;
    if (a.referralId && b.referralId) return a.referralId === b.referralId;
    if (!isPlaceholderRefNo(a.refNo) && !isPlaceholderRefNo(b.refNo)) return a.refNo === b.refNo;
    if (a.clientId && b.clientId) return a.clientId === b.clientId;
    return false;
}

export function normalizeFullReferral<T extends SummaryAwareReferralLike>(referral: T): T {
    const { _isSummary, noteCount, attachmentCount, ...rest } = referral as T & {
        _isSummary?: boolean;
        noteCount?: number;
        attachmentCount?: number;
    };
    return {
        ...rest,
        notes: Array.isArray(rest.notes) ? rest.notes : [],
        attachments: Array.isArray(rest.attachments) ? rest.attachments : [],
    } as unknown as T;
}

export function mergeFullReferralIntoList<T extends SummaryAwareReferralLike>(list: T[], fullReferral: T): T[] {
    const normalized = normalizeFullReferral(fullReferral);
    let matched = false;
    const next = list.map((item) => {
        if (isSameReferralIdentity(item, normalized)) {
            matched = true;
            return normalized;
        }
        return item;
    });
    return matched ? next : list;
}

export function mergeFullReferralsIntoList<T extends SummaryAwareReferralLike>(list: T[], fullReferrals: T[]): T[] {
    if (!Array.isArray(fullReferrals) || fullReferrals.length === 0) return list;
    const normalizedList = fullReferrals.map(normalizeFullReferral);
    return list.map((item) => {
        const found = normalizedList.find((candidate) => isSameReferralIdentity(item, candidate));
        return found || item;
    });
}

export function prepareReferralForUpdate<T extends SummaryAwareReferralLike>(referral: T): Partial<T> {
    if (!isSummaryReferral(referral)) {
        return referral;
    }
    const { notes, attachments, officialDoc, latestNote, latestNoteDate, noteCount, attachmentCount, ...scalarFields } = referral as T & {
        noteCount?: number;
        attachmentCount?: number;
    };
    return {
        ...scalarFields,
        _isSummary: true,
    } as unknown as Partial<T>;
}

export interface SummaryAwareSuicideReferralLike {
    uid: string;
    notes?: any[];
    attachments?: any[];
    latestNote?: string;
    latestNoteAuthor?: string;
    latestNoteDate?: string;
    noteCount?: number;
    attachmentCount?: number;
    _isSummary?: boolean;
}

export function isSummarySuicideReferral(record?: SummaryAwareSuicideReferralLike | null): boolean {
    return Boolean(record && record._isSummary === true);
}

export function normalizeFullSuicideReferral<T extends SummaryAwareSuicideReferralLike>(record: T): T {
    const { _isSummary, noteCount, attachmentCount, latestNote, latestNoteAuthor, latestNoteDate, ...rest } = record as T & SummaryAwareSuicideReferralLike;
    return {
        ...rest,
        notes: Array.isArray(rest.notes) ? rest.notes : [],
        attachments: Array.isArray(rest.attachments) ? rest.attachments : [],
    } as unknown as T;
}

export function mergeFullSuicideReferralIntoList<T extends SummaryAwareSuicideReferralLike>(list: T[], fullRecord: T): T[] {
    const normalized = normalizeFullSuicideReferral(fullRecord);
    let matched = false;
    const next = list.map((item) => {
        if (item && normalized && item.uid === normalized.uid) {
            matched = true;
            return normalized;
        }
        return item;
    });
    return matched ? next : list;
}

export function prepareSuicideReferralForUpdate<T extends SummaryAwareSuicideReferralLike>(record: Partial<T>): Partial<T> {
    if (!record || !isSummarySuicideReferral(record as SummaryAwareSuicideReferralLike)) {
        return record;
    }
    const { notes, attachments, latestNote, latestNoteAuthor, latestNoteDate, noteCount, attachmentCount, ...scalarFields } = record as Partial<T> & SummaryAwareSuicideReferralLike;
    return {
        ...scalarFields,
        _isSummary: true,
    } as unknown as Partial<T>;
}

