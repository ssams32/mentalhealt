import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { HttpError } from './mhisQueueService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_COLLECTOR_SOURCE_DIR = path.resolve(
    __dirname,
    '../../agent/mhis-stats-collector',
);

export const MHIS_AGENT_CONFIG_STORAGE_KEY = 'MhisAgentConfig';

export const COLLECTOR_PACKAGE_FILES = Object.freeze([
    'MhisStatsCollectorCore.psm1',
    'MhisWindowsPlatform.psm1',
    'mhis-stats-collector.ps1',
    'install-collector.bat',
    'install-collector.ps1',
    'run-collector.bat',
    'check-status.bat',
    'uninstall-collector.bat',
    'uninstall-collector.ps1',
    'config.example.json',
    '설치-및-사용-매뉴얼.md',
]);

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const SAFE_HOST_PATTERN = /^([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:]+\])(:\d{1,5})?$/;

export function stripLeadingUtf8Boms(buf) {
    let offset = 0;
    while (
        offset + 3 <= buf.length &&
        buf[offset] === 0xef &&
        buf[offset + 1] === 0xbb &&
        buf[offset + 2] === 0xbf
    ) {
        offset += 3;
    }
    return buf.subarray(offset);
}

export function toCrlfText(text) {
    const lf = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const withFinal = lf.endsWith('\n') ? lf : `${lf}\n`;
    return withFinal.replace(/\n/g, '\r\n');
}

export function toLfText(text) {
    const lf = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return lf.endsWith('\n') ? lf : `${lf}\n`;
}

export function assertPureAscii(fileName, buf) {
    for (let i = 0; i < buf.length; i += 1) {
        if (buf[i] > 0x7f) {
            throw new Error(
                `${fileName} contains non-ASCII byte 0x${buf[i].toString(16)} at offset ${i}. Windows .bat files must stay pure ASCII.`,
            );
        }
    }
}

export function assertNoPs7OnlySyntax(fileName, text) {
    const ps7Patterns = [
        { regex: /\?\?(?!=)/, label: 'null-coalescing operator (??)' },
        { regex: /\?\.\w/, label: 'null-conditional member access (?.)' },
    ];
    for (const pat of ps7Patterns) {
        if (pat.regex.test(text)) {
            throw new Error(
                `${fileName} contains PowerShell 7-only syntax (${pat.label}), which breaks Windows PowerShell 5.1.`,
            );
        }
    }
}

export function assertSafeConfigExample(text) {
    const parsed = JSON.parse(text);
    if (!String(parsed.agentToken || '').includes('여기에_')) {
        throw new Error('config.example.json agentToken must remain a placeholder.');
    }
    if (!('mhisAccountId' in parsed) || String(parsed.mhisAccountId || '').trim() !== '') {
        throw new Error('config.example.json must include mhisAccountId as an empty string.');
    }
    const forbidden = ['password', 'mhisId', 'mhisPassword', 'certPassword', 'loginId'];
    for (const key of Object.keys(parsed)) {
        if (forbidden.some((f) => f.toLowerCase() === key.toLowerCase())) {
            throw new Error(`config.example.json contains forbidden credential key: ${key}`);
        }
    }
}

function isPlaceholderAgentToken(value) {
    if (typeof value !== 'string') return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    const lower = trimmed.toLowerCase();
    if (
        lower === 'changeme' ||
        lower === 'change_me' ||
        lower === 'your_token' ||
        lower === 'your-token' ||
        lower === 'placeholder' ||
        lower === 'replace_me'
    ) {
        return true;
    }
    if (trimmed.includes('여기에_') || trimmed.includes('입력하세요') || trimmed.includes('붙여넣으세요')) {
        return true;
    }
    if (/^<[^>]+>$/.test(trimmed)) return true;
    return false;
}

function readStoredToken(getData) {
    if (typeof getData !== 'function') return '';
    const stored = getData(MHIS_AGENT_CONFIG_STORAGE_KEY, null);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return '';
    const raw = typeof stored.agentToken === 'string' ? stored.agentToken.trim() : '';
    if (raw.length < 16 || isPlaceholderAgentToken(raw)) return '';
    return raw;
}

export function createMhisAgentTokenProvider({
    getData,
    persistData,
    getAgentToken,
    env = process.env,
} = {}) {
    let inFlightInit = null;

    const readEnvToken = () => {
        const currentEnv = typeof env === 'function' ? env() : env;
        const raw = typeof currentEnv?.MHIS_AGENT_TOKEN === 'string' ? currentEnv.MHIS_AGENT_TOKEN.trim() : '';
        if (!raw || isPlaceholderAgentToken(raw)) return '';
        return raw;
    };

    const ensurePersistedToken = async () => {
        const existing = readStoredToken(getData);
        if (existing) return existing;

        if (typeof persistData !== 'function') {
            return '';
        }

        if (!inFlightInit) {
            inFlightInit = (async () => {
                try {
                    const doubleChecked = readStoredToken(getData);
                    if (doubleChecked) return doubleChecked;

                    const generated = crypto.randomBytes(32).toString('hex');
                    await persistData(MHIS_AGENT_CONFIG_STORAGE_KEY, {
                        agentToken: generated,
                        createdAt: new Date().toISOString(),
                    });
                    return generated;
                } finally {
                    inFlightInit = null;
                }
            })();
        }

        return inFlightInit;
    };

    const resolveToken = async () => {
        if (typeof getAgentToken === 'function') {
            const custom = await getAgentToken();
            return typeof custom === 'string' ? custom.trim() : '';
        }

        const envToken = readEnvToken();
        if (envToken) return envToken;

        return ensurePersistedToken();
    };

    const bootstrap = async () => {
        if (typeof getAgentToken === 'function') return;
        if (readEnvToken()) return;
        await ensurePersistedToken();
    };

    return {
        resolveToken,
        bootstrap,
    };
}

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
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '/api' && parsed.pathname !== '/api/mhis') {
        return null;
    }
    if (!SAFE_HOST_PATTERN.test(parsed.host)) return null;
    if (parsed.port) {
        const portNum = Number(parsed.port);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
    }
    return parsed.origin;
}

function readHeaderValue(req, name) {
    if (typeof req?.get === 'function') {
        const val = req.get(name);
        if (typeof val === 'string') return val;
    }
    const raw = req?.headers?.[name.toLowerCase()];
    if (Array.isArray(raw)) return raw[0] || '';
    return typeof raw === 'string' ? raw : '';
}

export function resolveCollectorServerBaseUrl(req, env = process.env) {
    if (req?.query && (req.query.base !== undefined || req.query.serverBaseUrl !== undefined)) {
        return null;
    }

    const currentEnv = typeof env === 'function' ? env() : env;
    const configuredBase = String(
        currentEnv?.PUBLIC_BASE_URL || currentEnv?.APP_BASE_URL || '',
    ).trim();
    if (configuredBase) {
        const origin = normalizeValidatedOrigin(configuredBase);
        return origin ? `${origin}/api/mhis` : null;
    }

    const forwardedHost = readHeaderValue(req, 'x-forwarded-host')
        .split(',')[0]
        .trim();
    const directHost = readHeaderValue(req, 'host').trim();
    const chosenHost =
        forwardedHost && SAFE_HOST_PATTERN.test(forwardedHost) ? forwardedHost : directHost;
    if (!chosenHost || !SAFE_HOST_PATTERN.test(chosenHost)) {
        return null;
    }

    const forwardedProto = readHeaderValue(req, 'x-forwarded-proto')
        .split(',')[0]
        .trim()
        .toLowerCase();
    let proto;
    if (forwardedProto === 'https' || forwardedProto === 'http') {
        proto = forwardedProto;
    } else {
        proto = req?.secure || req?.protocol === 'https' ? 'https' : 'http';
    }

    const origin = normalizeValidatedOrigin(`${proto}://${chosenHost}`);
    if (!origin) return null;
    return `${origin}/api/mhis`;
}

export function buildCollectorConfigObject({ serverBaseUrl, agentToken }) {
    return {
        serverBaseUrl,
        agentToken,
        mhisAccountId: '',
        downloadReason: '실적 확인',
        downloadReasonDetail: '',
        pollIntervalSeconds: 10,
        excelPopupTimeoutSeconds: 45,
        mhisProcessNames: ['MiPlatform330U', 'MiPlatform330'],
        screenOptions: {
            deregExportMode: 'SINGLE_EXPORT',
            deregBusinessTabs: ['성인', '아동', '자살', '중독'],
            ispBusinessTab: '중증정신질환',
            ispSubTab: 'ISP수립 정보',
        },
    };
}

export function buildPackagedFileBuffer(fileName, rawBuf) {
    const bodyBuf = stripLeadingUtf8Boms(rawBuf);
    const bodyText = bodyBuf.toString('utf8');
    const ext = path.extname(fileName).toLowerCase();

    if (ext === '.ps1' || ext === '.psm1') {
        assertNoPs7OnlySyntax(fileName, bodyText);
        const crlfBody = Buffer.from(toCrlfText(bodyText), 'utf8');
        return Buffer.concat([UTF8_BOM, crlfBody]);
    }
    if (ext === '.bat') {
        assertPureAscii(fileName, bodyBuf);
        return Buffer.from(toCrlfText(bodyText), 'ascii');
    }
    if (fileName === 'config.example.json') {
        assertSafeConfigExample(bodyText);
        return Buffer.from(toCrlfText(bodyText), 'utf8');
    }
    return Buffer.from(toCrlfText(bodyText), 'utf8');
}

export function buildCollectorPackageZipBuffer({
    collectorDir = DEFAULT_COLLECTOR_SOURCE_DIR,
    serverBaseUrl = '',
    agentToken = '',
    includeConfig = true,
} = {}) {
    if (!collectorDir || !fs.existsSync(collectorDir)) {
        throw new HttpError(
            500,
            'COLLECTOR_PACKAGE_SOURCE_MISSING',
            '서버에 수집 프로그램 원본 파일이 준비되지 않았습니다.',
        );
    }

    const zipEntries = {};

    for (const fileName of COLLECTOR_PACKAGE_FILES) {
        const absPath = path.join(collectorDir, fileName);
        if (!fs.existsSync(absPath)) {
            throw new HttpError(
                500,
                'COLLECTOR_PACKAGE_FILE_MISSING',
                '서버에 수집 프로그램 패키지 파일이 누락되었습니다.',
            );
        }
        const rawBuf = fs.readFileSync(absPath);
        const packagedBuf = buildPackagedFileBuffer(fileName, rawBuf);
        zipEntries[`mhis-stats-collector/${fileName}`] = new Uint8Array(packagedBuf);
    }

    if (includeConfig) {
        const trimmedUrl = typeof serverBaseUrl === 'string' ? serverBaseUrl.trim() : '';
        const trimmedToken = typeof agentToken === 'string' ? agentToken.trim() : '';
        if (!trimmedUrl) {
            throw new HttpError(
                400,
                'INVALID_SERVER_HOST',
                '접속 주소를 확인할 수 없어 수집 프로그램 패키지를 생성하지 못했습니다.',
            );
        }
        if (!trimmedToken || trimmedToken.length < 8) {
            throw new HttpError(
                503,
                'AGENT_TOKEN_NOT_CONFIGURED',
                '수집 토큰을 준비하지 못했습니다.',
            );
        }
        const configObj = buildCollectorConfigObject({
            serverBaseUrl: trimmedUrl,
            agentToken: trimmedToken,
        });
        const configJsonCrlf = toCrlfText(JSON.stringify(configObj, null, 2));
        zipEntries['mhis-stats-collector/config.json'] = new Uint8Array(
            Buffer.from(configJsonCrlf, 'utf8'),
        );
    }

    return Buffer.from(zipSync(zipEntries, { level: 6 }));
}
