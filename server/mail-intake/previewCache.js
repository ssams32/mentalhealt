export const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 64;
export const DEFAULT_MAX_PREVIEW_CACHE_TOTAL_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_PREVIEW_CACHE_ENTRY_BYTES = 8 * 1024 * 1024;

function measurePreviewBytes(value) {
    try {
        return Buffer.byteLength(JSON.stringify(value), 'utf8');
    } catch {
        return Infinity;
    }
}

export function createBoundedPreviewCache({
    maxEntries = DEFAULT_MAX_PREVIEW_CACHE_ENTRIES,
    maxTotalBytes = DEFAULT_MAX_PREVIEW_CACHE_TOTAL_BYTES,
    maxEntryBytes = Math.min(DEFAULT_MAX_PREVIEW_CACHE_ENTRY_BYTES, maxTotalBytes),
} = {}) {
    const entries = new Map();
    let currentBytes = 0;

    const deleteKey = (key) => {
        const existing = entries.get(key);
        if (!existing) return false;
        entries.delete(key);
        currentBytes = Math.max(0, currentBytes - existing.bytes);
        return true;
    };

    return {
        get size() {
            return entries.size;
        },
        get totalBytes() {
            return currentBytes;
        },
        has(key) {
            return entries.has(key);
        },
        get(key) {
            const record = entries.get(key);
            if (!record) return undefined;
            entries.delete(key);
            entries.set(key, record);
            return record.value;
        },
        delete(key) {
            return deleteKey(key);
        },
        invalidatePrefix(prefix) {
            for (const key of [...entries.keys()]) {
                if (key.startsWith(prefix)) {
                    deleteKey(key);
                }
            }
        },
        set(key, value) {
            deleteKey(key);
            const bytes = measurePreviewBytes(value);
            if (!Number.isFinite(bytes) || bytes > maxEntryBytes || bytes > maxTotalBytes) {
                return false;
            }
            while (entries.size > 0 && (entries.size >= maxEntries || currentBytes + bytes > maxTotalBytes)) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey === undefined) break;
                deleteKey(oldestKey);
            }
            entries.set(key, { value, bytes });
            currentBytes += bytes;
            return true;
        },
        clear() {
            entries.clear();
            currentBytes = 0;
        },
    };
}
