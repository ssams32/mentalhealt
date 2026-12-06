export interface ClientLike {
    name?: string | null;
    age?: string | number | null;
    phone?: string | null;
    requestDate?: string | null;
    registrationDate?: string | null;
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

export function findSuspectedDuplicates<T extends ClientLike>(records: T[]): Set<T> {
    const groups = new Map<string, T[]>();
    records.forEach(record => {
        const clientKey = getClientCompositeKey(record);
        const date = normalizeDate(record.requestDate || record.registrationDate);
        if (!clientKey || !date) return;
        const key = `${clientKey}|${date}`;
        groups.set(key, [...(groups.get(key) || []), record]);
    });
    return new Set([...groups.values()].filter(group => group.length > 1).flat());
}
