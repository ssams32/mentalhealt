import crypto from 'node:crypto';
import { createAsyncRouter } from '../http/asyncRouter.js';
import { parseSessionCookie } from './authMiddleware.js';
import { verifyStateChangingOrigin } from './csrfProtection.js';
import { verifyPassword } from './passwordHash.js';
import { isPasswordChangeRecommended } from './passwordPolicy.js';
import { createLoginThrottle, normalizeLoginThrottleKey } from './loginThrottle.js';

/**
 * server/auth/authRouter.js
 * Express router handling login, logout, and session verification.
 */

export function createAuthRouter(authService, requireAuthMiddleware, options = {}) {
    const router = createAsyncRouter();
    // [P0-D2] 최초 관리자 bootstrap 콜백 (server.js에서 주입). Users가 비어있을 때만 동작.
    const {
        ensureInitialAdmin,
        recordAccess = async () => {},
        getUserOcroPrefs = () => ({}),
        persistUserOcroPrefs = async () => {},
        getUsers = () => (typeof authService?.getUsers === 'function' ? authService.getUsers() : []),
    } = options;
    const loginThrottle = createLoginThrottle();
    const ocroPinThrottleMap = new Map();
    const PIN_MAX_FAILS = 5;
    const PIN_COOLDOWN_MS = 30 * 1000;
    const MAX_GENERAL_MEMO_CHARS = 20000;
    const VALID_AUTOLOCK_MINUTES = new Set([0, 3, 5, 10]);

    function hashPinWithSalt(salt, pin) {
        return crypto.createHash('sha256').update(`${salt}:${pin}`).digest('hex');
    }

    function verifyPinHashTimingSafe(salt, storedHashHex, candidatePin) {
        if (!salt || !storedHashHex || !/^\d{4}$/.test(String(candidatePin || ''))) {
            return false;
        }
        const candHex = hashPinWithSalt(salt, String(candidatePin));
        const a = Buffer.from(candHex, 'hex');
        const b = Buffer.from(String(storedHashHex), 'hex');
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
    }

    function getPinCooldownRemainingMs(userId) {
        const entry = ocroPinThrottleMap.get(String(userId));
        if (!entry || !entry.lockedUntil) return 0;
        const rem = entry.lockedUntil - Date.now();
        if (rem <= 0) {
            ocroPinThrottleMap.delete(String(userId));
            return 0;
        }
        return rem;
    }

    function recordPinFailure(userId) {
        const key = String(userId);
        const cur = ocroPinThrottleMap.get(key) || { count: 0, lockedUntil: 0 };
        const nextCount = cur.count + 1;
        if (nextCount >= PIN_MAX_FAILS) {
            const lockedUntil = Date.now() + PIN_COOLDOWN_MS;
            ocroPinThrottleMap.set(key, { count: nextCount, lockedUntil });
            return { locked: true, failCount: nextCount, retryAfterSec: Math.ceil(PIN_COOLDOWN_MS / 1000) };
        }
        ocroPinThrottleMap.set(key, { count: nextCount, lockedUntil: 0 });
        return { locked: false, failCount: nextCount, remainingAttempts: PIN_MAX_FAILS - nextCount };
    }

    function clearPinFailures(userId) {
        ocroPinThrottleMap.delete(String(userId));
    }

    const COOKIE_NAME = 'mind_session';
    const TTL_HOURS = parseInt(process.env.AUTH_SESSION_TTL_HOURS || '12', 10);
    const MAX_AGE_SEC = TTL_HOURS * 3600;
    const IS_PROD = process.env.NODE_ENV === 'production';
    // Only force Secure if explicitly configured or running under HTTPS
    const IS_SECURE = process.env.AUTH_COOKIE_SECURE === 'true';

    function buildCookieHeader(token, maxAgeSec = MAX_AGE_SEC) {
        let cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
        if (IS_SECURE) {
            cookie += '; Secure';
        }
        return cookie;
    }

    // Apply CSRF & Origin verification to all mutating methods (POST, PUT, DELETE)
    router.use(verifyStateChangingOrigin);

    /**
     * POST /api/auth/login
     */
    router.post('/login', async (req, res) => {
        try {
            const { username, password } = req.body || {};

            if (!username || !password) {
                return res.status(400).json({
                    error: {
                        code: 'INVALID_CREDENTIALS',
                        message: '아이디 또는 비밀번호를 입력해 주세요.'
                    }
                });
            }

            // Length limits to defend against DoS
            if (String(username).length > 100 || String(password).length > 200) {
                return res.status(400).json({
                    error: {
                        code: 'INVALID_CREDENTIALS',
                        message: '입력 길이가 허용 범위를 초과했습니다.'
                    }
                });
            }

            const account = normalizeLoginThrottleKey(username);
            const clientIp = req.ip || req.socket?.remoteAddress || '';
            const lockedForMs = loginThrottle.lockedForMs(account, clientIp);
            if (lockedForMs > 0) {
                return res.status(429).json({
                    error: {
                        code: 'LOGIN_LOCKED',
                        message: `로그인에 여러 번 실패해 잠시 잠겼습니다. ${Math.ceil(lockedForMs / 60000)}분 뒤 다시 시도해 주세요.`
                    }
                });
            }

            // Session Fixation Defense: Revoke any existing session before creating a fresh one
            const oldToken = parseSessionCookie(req.headers.cookie);
            if (oldToken) {
                try {
                    await authService.logout(oldToken);
                } catch (ignore) {}
            }

            // [P0-D2] 최초 관리자 bootstrap: Users가 비어있으면 여기서만 생성.
            // ADMIN_INIT_PASSWORD 미설정 시 fail-closed (503, 값 노출 없음).
            if (typeof ensureInitialAdmin === 'function') {
                const boot = await ensureInitialAdmin();
                if (boot && boot.blocked) {
                    if (boot.reason === 'PERSIST_FAILED') {
                        return res.status(503).json({
                            error: {
                                code: 'ADMIN_INIT_FAILED',
                                message: '초기 관리자 생성에 실패했습니다. 관리자에게 문의하세요.'
                            }
                        });
                    }
                    return res.status(503).json({
                        error: {
                            code: 'ADMIN_INIT_NOT_CONFIGURED',
                            message: '초기 관리자 비밀번호가 설정되지 않았습니다. 관리자에게 문의하세요.'
                        }
                    });
                }
            }

            let token, user;
            try {
                ({ token, user } = await authService.login(username, password));
            } catch (err) {
                if (err.status === 401) {
                    const { locked, remaining } = loginThrottle.recordFailure(account, clientIp);
                    await recordAccess(account, '로그인 실패', locked ? '5회 실패로 5분 잠금' : `남은 시도 ${remaining}회`);
                    if (locked) err.message = '로그인에 5회 실패해 5분간 잠겼습니다. 잠시 뒤 다시 시도해 주세요.';
                }
                throw err;
            }
            loginThrottle.recordSuccess(account);
            await recordAccess(user.id, '로그인', '');

            // Set HttpOnly session cookie
            res.setHeader('Set-Cookie', buildCookieHeader(token, MAX_AGE_SEC));

            return res.json({
                success: true,
                user, // Strictly sanitized: password and token excluded
                passwordChangeRecommended: isPasswordChangeRecommended(password)
            });
        } catch (err) {
            const status = err.status || 401;
            return res.status(status).json({
                error: {
                    code: err.code || 'INVALID_CREDENTIALS',
                    message: err.message || '로그인에 실패했습니다.'
                }
            });
        }
    });

    /**
     * POST /api/auth/logout
     */
    router.post('/logout', async (req, res) => {
        try {
            const token = parseSessionCookie(req.headers.cookie);
            if (token) {
                const user = await authService.authenticateSession(token);
                await authService.logout(token);
                if (user) await recordAccess(user.id, '로그아웃', '');
            }
        } catch (ignore) {}

        // Expire cookie with exact matching attributes
        res.setHeader('Set-Cookie', buildCookieHeader('', 0));

        return res.json({
            success: true,
            message: '성공적으로 로그아웃되었습니다.'
        });
    });

    /**
     * GET /api/auth/me
     * Protected endpoint returning the active user's session profile.
     */
    router.get('/me', requireAuthMiddleware, (req, res) => {
        return res.json({
            success: true,
            user: req.auth
        });
    });

    /**
     * GET /api/auth/general-memo
     * Per-user isolated administrative sticky memo (never shared across accounts, never sent to OCRO).
     */
    router.get('/general-memo', requireAuthMiddleware, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const userId = String(req.auth.id);
        const allPrefs = getUserOcroPrefs() || {};
        const userPref = allPrefs[userId] || {};
        return res.json({
            success: true,
            text: typeof userPref.generalMemoText === 'string' ? userPref.generalMemoText : '',
            updatedAt: userPref.generalMemoUpdatedAt || null,
        });
    });

    /**
     * PUT /api/auth/general-memo
     */
    router.put('/general-memo', requireAuthMiddleware, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({
                error: { code: 'INVALID_PAYLOAD', message: '유효하지 않은 메모 요청입니다.' },
            });
        }
        const allowedKeys = new Set(['text']);
        for (const k of Object.keys(body)) {
            if (!allowedKeys.has(k)) {
                return res.status(400).json({
                    error: { code: 'UNEXPECTED_FIELD', message: '허용되지 않은 필드가 포함되어 있습니다.' },
                });
            }
        }
        if (typeof body.text !== 'string') {
            return res.status(400).json({
                error: { code: 'INVALID_MEMO_TEXT', message: '메모 내용은 문자열이어야 합니다.' },
            });
        }
        if (body.text.length > MAX_GENERAL_MEMO_CHARS) {
            return res.status(400).json({
                error: { code: 'MEMO_TOO_LONG', message: `일반 업무 메모는 최대 ${MAX_GENERAL_MEMO_CHARS.toLocaleString()}자까지 저장할 수 있습니다.` },
            });
        }

        const userId = String(req.auth.id);
        const allPrefs = getUserOcroPrefs() || {};
        const prev = allPrefs[userId] || {};
        const updatedAt = new Date().toISOString();
        allPrefs[userId] = {
            ...prev,
            generalMemoText: body.text,
            generalMemoUpdatedAt: updatedAt,
        };
        await persistUserOcroPrefs(allPrefs);
        return res.json({
            success: true,
            text: body.text,
            updatedAt,
        });
    });

    /**
     * GET /api/auth/ocro-pin/status
     * Returns whether user has configured a 4-digit counseling PIN and auto-lock settings (hash/salt never exposed).
     */
    router.get('/ocro-pin/status', requireAuthMiddleware, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const userId = String(req.auth.id);
        const allPrefs = getUserOcroPrefs() || {};
        const userPref = allPrefs[userId] || {};
        const remMs = getPinCooldownRemainingMs(userId);
        const autoLockMinutes = VALID_AUTOLOCK_MINUTES.has(userPref.ocroAutoLockMinutes)
            ? userPref.ocroAutoLockMinutes
            : 5;
        return res.json({
            success: true,
            hasPin: Boolean(userPref.ocroPinHash && userPref.ocroPinSalt),
            autoLockMinutes,
            lockEntireSticky: Boolean(userPref.ocroLockEntireSticky),
            isCoolingDown: remMs > 0,
            cooldownRemainingSec: remMs > 0 ? Math.ceil(remMs / 1000) : 0,
        });
    });

    /**
     * POST /api/auth/ocro-pin/set
     * Sets or updates salted SHA-256 4-digit PIN hash & auto-lock preferences (0 Byte counseling text).
     */
    router.post('/ocro-pin/set', requireAuthMiddleware, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({
                error: { code: 'INVALID_PAYLOAD', message: '유효하지 않은 PIN 설정 요청입니다.' },
            });
        }
        const allowedKeys = new Set(['pin', 'currentPin', 'autoLockMinutes', 'lockEntireSticky']);
        for (const k of Object.keys(body)) {
            if (!allowedKeys.has(k)) {
                return res.status(400).json({
                    error: { code: 'UNEXPECTED_FIELD', message: '상담 원문 등 허용되지 않은 필드는 전송할 수 없습니다.' },
                });
            }
        }

        const userId = String(req.auth.id);
        const remMs = getPinCooldownRemainingMs(userId);
        if (remMs > 0) {
            return res.status(429).json({
                error: {
                    code: 'PIN_COOLDOWN',
                    message: `PIN 입력 오류 횟수 초과로 잠시 잠겼습니다. ${Math.ceil(remMs / 1000)}초 후 다시 시도해 주세요.`,
                },
                retryAfterSec: Math.ceil(remMs / 1000),
            });
        }

        const allPrefs = getUserOcroPrefs() || {};
        const prev = allPrefs[userId] || {};
        const hadExistingPin = Boolean(prev.ocroPinHash && prev.ocroPinSalt);

        let nextSalt = prev.ocroPinSalt || '';
        let nextHash = prev.ocroPinHash || '';

        if (body.pin !== undefined) {
            const nextPin = String(body.pin || '');
            if (!/^\d{4}$/.test(nextPin)) {
                return res.status(400).json({
                    error: { code: 'INVALID_PIN_FORMAT', message: '보안 PIN은 4자리 숫자(0000~9999)여야 합니다.' },
                });
            }
            if (hadExistingPin) {
                if (!verifyPinHashTimingSafe(prev.ocroPinSalt, prev.ocroPinHash, body.currentPin)) {
                    const failInfo = recordPinFailure(userId);
                    if (failInfo.locked) {
                        return res.status(429).json({
                            error: {
                                code: 'PIN_COOLDOWN',
                                message: `PIN 5회 연속 불일치로 ${failInfo.retryAfterSec}초간 잠겼습니다.`,
                            },
                            retryAfterSec: failInfo.retryAfterSec,
                        });
                    }
                    return res.status(401).json({
                        error: { code: 'CURRENT_PIN_MISMATCH', message: '기존 4자리 PIN이 일치하지 않습니다.' },
                        failCount: failInfo.failCount,
                        remainingAttempts: failInfo.remainingAttempts,
                    });
                }
            }
            nextSalt = crypto.randomBytes(16).toString('hex');
            nextHash = hashPinWithSalt(nextSalt, nextPin);
            clearPinFailures(userId);
        }

        let nextAutoLock = VALID_AUTOLOCK_MINUTES.has(prev.ocroAutoLockMinutes) ? prev.ocroAutoLockMinutes : 5;
        if (body.autoLockMinutes !== undefined) {
            const parsedMin = Number(body.autoLockMinutes);
            if (!VALID_AUTOLOCK_MINUTES.has(parsedMin)) {
                return res.status(400).json({
                    error: { code: 'INVALID_AUTOLOCK', message: '자동 잠금 시간은 0, 3, 5, 10분 중 하나여야 합니다.' },
                });
            }
            nextAutoLock = parsedMin;
        }
        const nextLockEntire = body.lockEntireSticky !== undefined
            ? Boolean(body.lockEntireSticky)
            : Boolean(prev.ocroLockEntireSticky);

        allPrefs[userId] = {
            ...prev,
            ocroPinSalt: nextSalt,
            ocroPinHash: nextHash,
            ocroAutoLockMinutes: nextAutoLock,
            ocroLockEntireSticky: nextLockEntire,
            ocroPinUpdatedAt: new Date().toISOString(),
        };
        await persistUserOcroPrefs(allPrefs);

        return res.json({
            success: true,
            hasPin: Boolean(nextHash && nextSalt),
            autoLockMinutes: nextAutoLock,
            lockEntireSticky: nextLockEntire,
        });
    });

    /**
     * POST /api/auth/ocro-pin/verify
     * Verifies 4-digit PIN with 5-failure 30s server-side cooldown.
     */
    router.post('/ocro-pin/verify', requireAuthMiddleware, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'pin')) {
            return res.status(400).json({
                error: { code: 'INVALID_PAYLOAD', message: '4자리 PIN만 전송해야 합니다.' },
            });
        }
        const userId = String(req.auth.id);
        const remMs = getPinCooldownRemainingMs(userId);
        if (remMs > 0) {
            return res.status(429).json({
                error: {
                    code: 'PIN_COOLDOWN',
                    message: `PIN 5회 연속 오류로 잠시 잠겼습니다. ${Math.ceil(remMs / 1000)}초 후 다시 시도해 주세요.`,
                },
                retryAfterSec: Math.ceil(remMs / 1000),
            });
        }

        const pin = String(body.pin || '');
        if (!/^\d{4}$/.test(pin)) {
            return res.status(400).json({
                error: { code: 'INVALID_PIN_FORMAT', message: '4자리 숫자 PIN을 입력해 주세요.' },
            });
        }

        const allPrefs = getUserOcroPrefs() || {};
        const prev = allPrefs[userId] || {};
        if (!prev.ocroPinHash || !prev.ocroPinSalt) {
            return res.status(400).json({
                error: { code: 'PIN_NOT_CONFIGURED', message: '설정된 보안 PIN이 없습니다.' },
            });
        }

        if (!verifyPinHashTimingSafe(prev.ocroPinSalt, prev.ocroPinHash, pin)) {
            const failInfo = recordPinFailure(userId);
            if (failInfo.locked) {
                return res.status(429).json({
                    error: {
                        code: 'PIN_COOLDOWN',
                        message: `PIN 5회 연속 불일치로 ${failInfo.retryAfterSec}초간 입력이 제한됩니다.`,
                    },
                    verified: false,
                    failCount: failInfo.failCount,
                    retryAfterSec: failInfo.retryAfterSec,
                });
            }
            return res.status(401).json({
                error: { code: 'PIN_MISMATCH', message: 'PIN이 일치하지 않습니다.' },
                verified: false,
                failCount: failInfo.failCount,
                remainingAttempts: failInfo.remainingAttempts,
            });
        }

        clearPinFailures(userId);
        return res.json({
            success: true,
            verified: true,
        });
    });

    /**
     * POST /api/auth/ocro-pin/reset-with-password
     * Re-authenticates current user's login password to unlock/reset forgotten 4-digit PIN without losing in-memory counseling draft.
     */
    router.post('/ocro-pin/reset-with-password', requireAuthMiddleware, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return res.status(400).json({
                error: { code: 'INVALID_PAYLOAD', message: '유효하지 않은 본인 확인 요청입니다.' },
            });
        }
        const allowedKeys = new Set(['password', 'newPin']);
        for (const k of Object.keys(body)) {
            if (!allowedKeys.has(k)) {
                return res.status(400).json({
                    error: { code: 'UNEXPECTED_FIELD', message: '허용되지 않은 필드가 포함되어 있습니다.' },
                });
            }
        }
        const password = typeof body.password === 'string' ? body.password : '';
        if (!password || password.length > 200) {
            return res.status(400).json({
                error: { code: 'INVALID_PASSWORD', message: '로그인 비밀번호를 입력해 주세요.' },
            });
        }
        if (body.newPin !== undefined && body.newPin !== '' && !/^\d{4}$/.test(String(body.newPin))) {
            return res.status(400).json({
                error: { code: 'INVALID_PIN_FORMAT', message: '새 보안 PIN은 4자리 숫자여야 합니다.' },
            });
        }

        const userId = String(req.auth.id);
        const users = getUsers() || [];
        const user = users.find((u) => u && String(u.id) === userId);
        if (!user || !verifyPassword(user.password, password)) {
            return res.status(401).json({
                error: { code: 'INVALID_PASSWORD', message: '로그인 비밀번호가 일치하지 않습니다.' },
            });
        }

        clearPinFailures(userId);
        const allPrefs = getUserOcroPrefs() || {};
        const prev = allPrefs[userId] || {};
        let nextSalt = '';
        let nextHash = '';
        if (body.newPin && /^\d{4}$/.test(String(body.newPin))) {
            nextSalt = crypto.randomBytes(16).toString('hex');
            nextHash = hashPinWithSalt(nextSalt, String(body.newPin));
        }
        const autoLockMinutes = VALID_AUTOLOCK_MINUTES.has(prev.ocroAutoLockMinutes) ? prev.ocroAutoLockMinutes : 5;
        allPrefs[userId] = {
            ...prev,
            ocroPinSalt: nextSalt,
            ocroPinHash: nextHash,
            ocroAutoLockMinutes: autoLockMinutes,
            ocroPinUpdatedAt: new Date().toISOString(),
        };
        await persistUserOcroPrefs(allPrefs);

        return res.json({
            success: true,
            reset: true,
            hasPin: Boolean(nextHash && nextSalt),
            autoLockMinutes,
        });
    });

    return router;
}
