import net from 'net';
import dns from 'dns';

export function stripIpv6Brackets(rawHost) {
    if (!rawHost || typeof rawHost !== 'string') return '';
    let h = rawHost.trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) {
        h = h.slice(1, -1);
    }
    const zoneIdx = h.indexOf('%');
    if (zoneIdx !== -1) {
        h = h.slice(0, zoneIdx);
    }
    return h;
}

function parseIpv4Octets(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const nums = parts.map(p => (/^\d+$/.test(p) ? Number(p) : NaN));
    if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return nums;
}

function expandIpv6Words(ip) {
    const lower = stripIpv6Brackets(ip);
    let working = lower;
    let ipv4TailWords = null;

    const lastColon = working.lastIndexOf(':');
    if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
        const octets = parseIpv4Octets(working.slice(lastColon + 1));
        if (!octets) return null;
        ipv4TailWords = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
        working = `${working.slice(0, lastColon)}:0:0`;
    }

    const halves = working.split('::');
    if (halves.length > 2) return null;

    const parseGroups = (seg) => {
        if (!seg) return [];
        return seg.split(':').map(g => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
    };

    let words;
    if (halves.length === 2) {
        const left = parseGroups(halves[0]);
        const right = parseGroups(halves[1]);
        if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
        const missing = 8 - (left.length + right.length);
        if (missing < 1) return null;
        words = [...left, ...Array(missing).fill(0), ...right];
    } else {
        words = parseGroups(working);
        if (words.length !== 8 || words.some(Number.isNaN)) return null;
    }

    if (ipv4TailWords) {
        words[6] = ipv4TailWords[0];
        words[7] = ipv4TailWords[1];
    }

    return words;
}

export function classifyIpAddress(rawIp) {
    const ip = stripIpv6Brackets(rawIp);
    const family = net.isIP(ip);
    if (family === 4) {
        const octets = parseIpv4Octets(ip);
        if (!octets) return { valid: false, reason: 'invalid' };
        const [a, b] = octets;
        if (a === 127) return { valid: true, blocked: true, reason: 'loopback' };
        if (a === 0) return { valid: true, blocked: true, reason: 'unspecified' };
        if (a === 10) return { valid: true, blocked: true, reason: 'private' };
        if (a === 172 && b >= 16 && b <= 31) return { valid: true, blocked: true, reason: 'private' };
        if (a === 192 && b === 168) return { valid: true, blocked: true, reason: 'private' };
        if (a === 169 && b === 254) return { valid: true, blocked: true, reason: 'link-local' };
        if (a === 100 && b >= 64 && b <= 127) return { valid: true, blocked: true, reason: 'cgnat' };
        if (a === 192 && b === 0 && octets[2] === 0) return { valid: true, blocked: true, reason: 'reserved' };
        if (a >= 224) return { valid: true, blocked: true, reason: 'multicast-or-reserved' };
        return { valid: true, blocked: false, reason: 'public' };
    }

    if (family === 6) {
        const w = expandIpv6Words(ip);
        if (!w) return { valid: false, reason: 'invalid' };
        const first6Zero = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
        if (first6Zero && w[6] === 0 && w[7] === 0) return { valid: true, blocked: true, reason: 'unspecified' };
        if (first6Zero && w[6] === 0 && w[7] === 1) return { valid: true, blocked: true, reason: 'loopback' };

        const isMappedIpv4 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff;
        const isCompatIpv4 = first6Zero && (w[6] !== 0 || w[7] > 1);
        if (isMappedIpv4 || isCompatIpv4) {
            const mappedV4 = `${w[6] >> 8}.${w[6] & 0xff}.${w[7] >> 8}.${w[7] & 0xff}`;
            return classifyIpAddress(mappedV4);
        }

        if ((w[0] & 0xffc0) === 0xfe80) return { valid: true, blocked: true, reason: 'link-local' };
        if ((w[0] & 0xfe00) === 0xfc00) return { valid: true, blocked: true, reason: 'private' };
        if ((w[0] & 0xffc0) === 0xfec0) return { valid: true, blocked: true, reason: 'private' };
        if ((w[0] & 0xff00) === 0xff00) return { valid: true, blocked: true, reason: 'multicast-or-reserved' };
        if (w[0] === 0x2001 && w[1] === 0x0db8) return { valid: true, blocked: true, reason: 'documentation' };
        return { valid: true, blocked: false, reason: 'public' };
    }

    return { valid: false, reason: 'not-ip' };
}

export function isPrivateOrReservedIp(rawIp) {
    const info = classifyIpAddress(rawIp);
    return Boolean(info.valid && info.blocked);
}

function isLocalHostname(hostname) {
    const bare = stripIpv6Brackets(hostname);
    return (
        bare === 'localhost' ||
        bare.endsWith('.localhost') ||
        bare.endsWith('.local') ||
        bare.endsWith('.internal')
    );
}

export function validateOutboundBaseUrl(rawUrl, mode = 'mock', { label = 'BASE_URL' } = {}) {
    if (!rawUrl || typeof rawUrl !== 'string') {
        throw new Error(`${label}은 필수이며 유효한 문자열이어야 합니다`);
    }

    const trimmed = rawUrl.trim();
    if (!trimmed) {
        throw new Error(`${label}은 비어 있을 수 없습니다`);
    }

    if (trimmed.includes('..') || trimmed.includes('\\')) {
        throw new Error(`${label}에 금지된 경로 순회 문자가 포함되어 있습니다`);
    }

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`${label}이 유효한 URL이 아닙니다: "${trimmed}"`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`${label}은 HTTP 또는 HTTPS 프로토콜만 사용할 수 있습니다: "${parsed.protocol}"`);
    }

    if (parsed.username || parsed.password) {
        throw new Error(`${label}에는 내장 자격증명을 포함할 수 없습니다`);
    }

    if ((mode === 'staging' || mode === 'production') && parsed.protocol !== 'https:') {
        throw new Error(`${label}은 ${mode} 모드에서 HTTPS 프로토콜을 사용해야 합니다 (수신: ${parsed.protocol})`);
    }

    const hostname = parsed.hostname.toLowerCase();
    const bareHost = stripIpv6Brackets(hostname);
    const ipCheck = classifyIpAddress(bareHost);

    if (ipCheck.valid && ipCheck.reason === 'link-local') {
        throw new Error(`${label}에 링크로컬(메타데이터) IP 대역은 사용할 수 없습니다: ${hostname}`);
    }

    if (mode === 'staging' || mode === 'production') {
        if (isLocalHostname(hostname) || (ipCheck.valid && (ipCheck.reason === 'loopback' || ipCheck.reason === 'unspecified'))) {
            throw new Error(`${label}이 ${mode} 모드에서 localhost 또는 루프백/.local 주소를 사용할 수 없습니다: ${hostname}`);
        }
        if (ipCheck.valid && ipCheck.blocked) {
            throw new Error(`${label}이 ${mode} 모드에서 사설 또는 예약된 IP 대역을 사용할 수 없습니다: ${hostname}`);
        }
    }

    const normalizedPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${normalizedPath}`;
}

export async function resolveSafeOutboundUrl(rawUrl, { mode = 'production', lookup = dns.promises.lookup, label = 'OUTBOUND_URL' } = {}) {
    const validated = validateOutboundBaseUrl(rawUrl, mode, { label });
    const parsed = new URL(rawUrl);
    const bareHost = stripIpv6Brackets(parsed.hostname);
    const ipCheck = classifyIpAddress(bareHost);

    if (ipCheck.valid) {
        if (mode !== 'mock' && ipCheck.blocked) {
            throw new Error(`${label} 차단된 IP 대역입니다: ${parsed.hostname}`);
        }
        if (ipCheck.reason === 'link-local') {
            throw new Error(`${label} 링크로컬 IP 대역은 허용되지 않습니다: ${parsed.hostname}`);
        }
        return validated;
    }

    if (mode === 'mock' && (bareHost === 'localhost' || bareHost.endsWith('.localhost'))) {
        return validated;
    }

    const records = await lookup(bareHost, { all: true, verbatim: true });
    const list = Array.isArray(records) ? records : (records ? [records] : []);
    if (list.length === 0) {
        throw new Error(`${label} DNS 해석 결과가 비어 있습니다: ${bareHost}`);
    }

    for (const entry of list) {
        const addr = typeof entry === 'string' ? entry : entry?.address;
        const resolvedCheck = classifyIpAddress(addr);
        if (!resolvedCheck.valid || resolvedCheck.blocked) {
            if (mode === 'mock' && resolvedCheck.reason === 'loopback') {
                continue;
            }
            throw new Error(`${label} DNS 해석 결과가 차단된 내부/예약 IP(${addr})를 가리킵니다: ${bareHost}`);
        }
    }

    return validated;
}
