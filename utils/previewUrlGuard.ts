export function safeDecodeURIComponent(value: unknown, fallback?: string): string {
    if (value === null || value === undefined) {
        return fallback !== undefined ? fallback : '';
    }
    const raw = String(value);
    try {
        return decodeURIComponent(raw);
    } catch {
        return fallback !== undefined ? fallback : raw;
    }
}

export function isAllowedPreviewUrl(rawUrl: unknown): boolean {
    if (typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;

    if (trimmed.startsWith('/attachments/') || trimmed.startsWith('/api/')) {
        if (trimmed.startsWith('//')) return false;
        const cleanPath = trimmed.split('?')[0].split('#')[0];
        if (cleanPath.includes('..') || cleanPath.includes('\\')) return false;
        try {
            const decoded = decodeURIComponent(cleanPath);
            if (decoded.includes('..') || decoded.includes('\\')) return false;
        } catch {
            return false;
        }
        return true;
    }

    if (trimmed.startsWith('blob:')) {
        return trimmed.length > 5;
    }

    if (/^data:application\/pdf;base64,/i.test(trimmed)) {
        return true;
    }

    if (/^data:image\/(?!svg)/i.test(trimmed)) {
        return true;
    }

    return false;
}
