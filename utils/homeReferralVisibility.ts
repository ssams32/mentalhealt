export function resolveMailIntakeEnabled(status?: { enabled?: boolean } | null): boolean {
    return status?.enabled !== false;
}

export function filterHomeWebsiteItems<T extends { source?: string }>(
    items: readonly T[] | null | undefined,
    mailIntakeEnabled: boolean,
): T[] {
    if (!Array.isArray(items)) return [];
    if (mailIntakeEnabled) return items as T[];
    return items.filter(item => item?.source !== 'mail');
}
