import { parseAllowedOrigins } from './corsPolicy.js';

const SAFE_HOST_PATTERN = /^([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:]+\])(:\d{1,5})?$/;

function normalizeValidatedOrigin(candidate) {
    if (!candidate || typeof candidate !== 'string') return null;
    const trimmed = candidate.trim().replace(/\/+$/, '');
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    if (!SAFE_HOST_PATTERN.test(parsed.host)) return null;
    if (parsed.port) {
        const p = Number(parsed.port);
        if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
    }
    return parsed.origin;
}

export function resolveVerifiedServerOrigin(req) {
    if (req?.query && req.query.base !== undefined) {
        return null;
    }

    const configuredBase = process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || '';
    if (configuredBase.trim()) {
        return normalizeValidatedOrigin(configuredBase);
    }

    const rawHost = typeof req?.get === 'function' ? req.get('host') : req?.headers?.host;
    if (!rawHost || typeof rawHost !== 'string' || !SAFE_HOST_PATTERN.test(rawHost.trim())) {
        return null;
    }

    const proto = req?.secure || req?.protocol === 'https' ? 'https' : 'http';
    const derived = normalizeValidatedOrigin(`${proto}://${rawHost.trim()}`);
    if (!derived) return null;

    const allowedOrigins = parseAllowedOrigins();
    if (allowedOrigins.length > 0 && !allowedOrigins.includes(derived)) {
        return null;
    }

    return derived;
}
