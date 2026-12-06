export function firstNonEmpty(...values: unknown[]): string {
    for (const value of values) {
        if (value === null || value === undefined) continue;
        const trimmed = String(value).trim();
        if (trimmed !== '') return trimmed;
    }
    return '';
}

export function getRecordKey(record: any): string {
    const primaryId = firstNonEmpty(
        record?.id,
        record?.memberId,
        record?.memberRegistrationNo,
        record?.registrationNo,
        record?.memberNo,
    );
    if (primaryId) return primaryId;

    const memberName = firstNonEmpty(
        record?.memberName,
        record?.name,
        record?.clientName,
        record?.targetName,
    );
    const mainCounselor = firstNonEmpty(
        record?.mainCounselor,
        record?.counselorName,
        record?.counselor,
        record?.registrant,
    );
    const stableIndex = firstNonEmpty(
        record?._stableIndex,
        record?._originalIndex,
    );
    return `${memberName}::${mainCounselor}::${stableIndex}`;
}
