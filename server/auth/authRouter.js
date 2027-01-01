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
        now = () => Date.now(),
        throttleOptions = {},
    } = options;
    const loginThrottle = createLoginThrottle(now, throttleOptions);
    const ocroPinThrottleMap = new Map();
    const PIN_MAX_FAILS = 5;
    const PIN_COOLDOWN_MS = 30 * 1000;
    const MAX_GENERAL_MEMO_CHARS = 20000;
    const MAX_GENERAL_NOTES = 5;
    const MAX_NOTE_TITLE_CHARS = 24;
    const VALID_AUTOLOCK_MINUTES = new Set([0, 3, 5, 10]);
    const VALID_PAPER_THEMES = new Set(['yellow', 'cream', 'mint']);
    const VALID_DEFAULT_TABS = new Set(['general', 'counseling']);

    function normalizeUserGeneralMemoState(userPref = {}) {
        const legacyText = typeof userPref.generalMemoText === 'string' ? userPref.generalMemoText : '';
        let notes = [];
        if (Array.isArray(userPref.generalMemoNotes) && userPref.generalMemoNotes.length > 0) {
            notes = userPref.generalMemoNotes.slice(0, MAX_GENERAL_NOTES).map((n, idx) => ({
                id: typeof n?.id === 'string' && n.id.trim() ? n.id.trim().slice(0, 32) : `note-${idx + 1}`,
                title:
                    typeof n?.title === 'string' && n.title.trim()
                        ? n.title.trim().slice(0, MAX_NOTE_TITLE_CHARS)
                        : String(idx + 1),
                content: typeof n?.content === 'string' ? n.content.slice(0, MAX_GENERAL_MEMO_CHARS) : '',
                pinned: Boolean(n?.pinned),
            }));
        } else {
            notes = [
                {
                    id: 'note-1',
                    title: '1',
                    content: legacyText,
                    pinned: false,
                },
            ];
        }
        const rawActiveId = typeof userPref.generalMemoActiveId === 'string' ? userPref.generalMemoActiveId : '';
        const activeNote = notes.find((n) => n.id === rawActiveId) || notes[0];
        const paperTheme = VALID_PAPER_THEMES.has(userPref.stickyPaperTheme) ? userPref.stickyPaperTheme : 'yellow';
        const rawFont = Number(userPref.stickyFontSize);
        const fontSize = Number.isFinite(rawFont) ? Math.min(22, Math.max(11, Math.round(rawFont * 2) / 2)) : 13.5;
        const rawW = Number(userPref.stickyWidth);
        const stickyWidth = Number.isFinite(rawW) ? Math.min(1200, Math.max(240, Math.round(rawW))) : 330;
        const rawH = Number(userPref.stickyHeight);
        const stickyHeight = Number.isFinite(rawH) ? Math.min(1100, Math.max(260, Math.round(rawH))) : 440;
        const stickyDefaultTab = VALID_DEFAULT_TABS.has(userPref.stickyDefaultTab) ? userPref.stickyDefaultTab : null;

        return {
            text: activeNote ? activeNote.content : '',
            notes,
            activeNoteId: activeNote ? activeNote.id : notes[0].id,
            paperTheme,
            fontSize,
            stickyWidth,
            stickyHeight,
            stickyDefaultTab,
            updatedAt: userPref.generalMemoUpdatedAt || null,
        };
    }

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
     * Per-user isolated administrative sticky memo & Post-it preferences (never shared across accounts, never sent to OCRO).
     */
    router.get('/general-memo', requireAuthMiddleware, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const userId = String(req.auth.id);
        const allPrefs = getUserOcroPrefs() || {};
        const state = normalizeUserGeneralMemoState(allPrefs[userId] || {});
        return res.json({
            success: true,
            ...state,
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
        const allowedKeys = new Set([
            'text',
            'notes',
            'activeNoteId',
            'paperTheme',
            'fontSize',
            'stickyWidth',
            'stickyHeight',
            'stickyDefaultTab',
        ]);
        for (const k of Object.keys(body)) {
            if (!allowedKeys.has(k)) {
                return res.status(400).json({
                    error: { code: 'UNEXPECTED_FIELD', message: '허용되지 않은 필드가 포함되어 있습니다.' },
                });
            }
        }

        const userId = String(req.auth.id);
        const allPrefs = getUserOcroPrefs() || {};
        const prev = allPrefs[userId] || {};
        const curState = normalizeUserGeneralMemoState(prev);

        let nextNotes = curState.notes.map((n) => ({ ...n }));
        let nextActiveId = curState.activeNoteId;

        if (body.notes !== undefined) {
            if (!Array.isArray(body.notes) || body.notes.length === 0) {
                return res.status(400).json({
                    error: { code: 'INVALID_NOTES', message: '메모 목록은 1장 이상이어야 합니다.' },
                });
            }
            if (body.notes.length > MAX_GENERAL_NOTES) {
                return res.status(400).json({
                    error: { code: 'TOO_MANY_NOTES', message: `일반 메모는 최대 ${MAX_GENERAL_NOTES}장까지 생성할 수 있습니다.` },
                });
            }
            const parsedNotes = [];
            const seenIds = new Set();
            for (let i = 0; i < body.notes.length; i++) {
                const rawNote = body.notes[i];
                if (!rawNote || typeof rawNote !== 'object' || Array.isArray(rawNote)) {
                    return res.status(400).json({
                        error: { code: 'INVALID_NOTE_ITEM', message: '유효하지 않은 메모 항목입니다.' },
                    });
                }
                for (const nk of Object.keys(rawNote)) {
                    if (!['id', 'title', 'content', 'pinned'].includes(nk)) {
                        return res.status(400).json({
                            error: { code: 'UNEXPECTED_NOTE_FIELD', message: '허용되지 않은 메모 속성입니다.' },
                        });
                    }
                }
                if (typeof rawNote.content !== 'string') {
                    return res.status(400).json({
                        error: { code: 'INVALID_MEMO_TEXT', message: '메모 내용은 문자열이어야 합니다.' },
                    });
                }
                if (rawNote.content.length > MAX_GENERAL_MEMO_CHARS) {
                    return res.status(400).json({
                        error: {
                            code: 'MEMO_TOO_LONG',
                            message: `일반 업무 메모는 장당 최대 ${MAX_GENERAL_MEMO_CHARS.toLocaleString()}자까지 저장할 수 있습니다.`,
                        },
                    });
                }
                const rawId = typeof rawNote.id === 'string' && rawNote.id.trim() ? rawNote.id.trim().slice(0, 32) : `note-${i + 1}`;
                const safeId = seenIds.has(rawId) ? `${rawId}-${i + 1}` : rawId;
                seenIds.add(safeId);
                const safeTitle =
                    typeof rawNote.title === 'string' && rawNote.title.trim()
                        ? rawNote.title.trim().slice(0, MAX_NOTE_TITLE_CHARS)
                        : String(i + 1);
                parsedNotes.push({
                    id: safeId,
                    title: safeTitle,
                    content: rawNote.content,
                    pinned: Boolean(rawNote.pinned),
                });
            }
            nextNotes = parsedNotes;
        }

        if (body.activeNoteId !== undefined) {
            if (typeof body.activeNoteId !== 'string' || !body.activeNoteId.trim()) {
                return res.status(400).json({
                    error: { code: 'INVALID_ACTIVE_NOTE', message: '유효하지 않은 활성 메모 ID입니다.' },
                });
            }
            nextActiveId = body.activeNoteId.trim().slice(0, 32);
        }
        if (!nextNotes.some((n) => n.id === nextActiveId)) {
            nextActiveId = nextNotes[0].id;
        }

        if (body.text !== undefined) {
            if (typeof body.text !== 'string') {
                return res.status(400).json({
                    error: { code: 'INVALID_MEMO_TEXT', message: '메모 내용은 문자열이어야 합니다.' },
                });
            }
            if (body.text.length > MAX_GENERAL_MEMO_CHARS) {
                return res.status(400).json({
                    error: {
                        code: 'MEMO_TOO_LONG',
                        message: `일반 업무 메모는 최대 ${MAX_GENERAL_MEMO_CHARS.toLocaleString()}자까지 저장할 수 있습니다.`,
                    },
                });
            }
            if (body.notes === undefined) {
                const target = nextNotes.find((n) => n.id === nextActiveId) || nextNotes[0];
                if (target) target.content = body.text;
            }
        }

        let nextPaperTheme = curState.paperTheme;
        if (body.paperTheme !== undefined) {
            if (!VALID_PAPER_THEMES.has(body.paperTheme)) {
                return res.status(400).json({
                    error: { code: 'INVALID_THEME', message: '허용되지 않은 메모지 색상 테마입니다.' },
                });
            }
            nextPaperTheme = body.paperTheme;
        }

        let nextFontSize = curState.fontSize;
        if (body.fontSize !== undefined) {
            const f = Number(body.fontSize);
            if (!Number.isFinite(f)) {
                return res.status(400).json({
                    error: { code: 'INVALID_FONT_SIZE', message: '유효하지 않은 글자 크기입니다.' },
                });
            }
            nextFontSize = Math.min(22, Math.max(11, Math.round(f * 2) / 2));
        }

        let nextWidth = curState.stickyWidth;
        if (body.stickyWidth !== undefined) {
            const w = Number(body.stickyWidth);
            if (!Number.isFinite(w)) {
                return res.status(400).json({
                    error: { code: 'INVALID_STICKY_WIDTH', message: '유효하지 않은 창 너비입니다.' },
                });
            }
            nextWidth = Math.min(1200, Math.max(240, Math.round(w)));
        }

        let nextHeight = curState.stickyHeight;
        if (body.stickyHeight !== undefined) {
            const h = Number(body.stickyHeight);
            if (!Number.isFinite(h)) {
                return res.status(400).json({
                    error: { code: 'INVALID_STICKY_HEIGHT', message: '유효하지 않은 창 높이입니다.' },
                });
            }
            nextHeight = Math.min(1100, Math.max(260, Math.round(h)));
        }

        let nextDefaultTab = curState.stickyDefaultTab;
        if (body.stickyDefaultTab !== undefined) {
            if (body.stickyDefaultTab !== null && !VALID_DEFAULT_TABS.has(body.stickyDefaultTab)) {
                return res.status(400).json({
                    error: { code: 'INVALID_DEFAULT_TAB', message: '유효하지 않은 기본 시작 탭입니다.' },
                });
            }
            nextDefaultTab = body.stickyDefaultTab;
        }

        const activeObj = nextNotes.find((n) => n.id === nextActiveId) || nextNotes[0];
        const updatedAt = new Date().toISOString();
        allPrefs[userId] = {
            ...prev,
            generalMemoText: activeObj ? activeObj.content : '',
            generalMemoNotes: nextNotes,
            generalMemoActiveId: nextActiveId,
            stickyPaperTheme: nextPaperTheme,
            stickyFontSize: nextFontSize,
            stickyWidth: nextWidth,
            stickyHeight: nextHeight,
            stickyDefaultTab: nextDefaultTab,
            generalMemoUpdatedAt: updatedAt,
        };
        await persistUserOcroPrefs(allPrefs);
        const savedState = normalizeUserGeneralMemoState(allPrefs[userId]);
        return res.json({
            success: true,
            ...savedState,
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

        if (hadExistingPin) {
            if (!verifyPinHashTimingSafe(prev.ocroPinSalt, prev.ocroPinHash, body.currentPin)) {
                const failInfo = recordPinFailure(userId);
                await recordAccess(
                    userId,
                    '상담 메모 PIN 설정 변경 실패',
                    failInfo.locked
                        ? `기존 PIN 5회 불일치로 ${failInfo.retryAfterSec}초 잠금`
                        : `기존 PIN 불일치 (${failInfo.failCount}/${PIN_MAX_FAILS})`,
                );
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
            clearPinFailures(userId);
        }

        if (body.pin !== undefined) {
            nextSalt = crypto.randomBytes(16).toString('hex');
            nextHash = hashPinWithSalt(nextSalt, String(body.pin));
            clearPinFailures(userId);
        }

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
        const account = normalizeLoginThrottleKey(user?.username || req.auth?.username || userId);
        const clientIp = req.ip || req.socket?.remoteAddress || '';
        const lockedForMs = loginThrottle.lockedForMs(account, clientIp);
        if (lockedForMs > 0) {
            return res.status(429).json({
                error: {
                    code: 'LOGIN_LOCKED',
                    message: `비밀번호 확인에 여러 번 실패해 잠시 잠겼습니다. ${Math.ceil(lockedForMs / 60000)}분 뒤 다시 시도해 주세요.`,
                },
                retryAfterSec: Math.ceil(lockedForMs / 1000),
            });
        }

        if (!user || !verifyPassword(user.password, password)) {
            const { locked, remaining } = loginThrottle.recordFailure(account, clientIp);
            await recordAccess(
                userId,
                '상담 메모 PIN 복구 실패',
                locked ? '5회 실패로 5분 잠금' : `비밀번호 불일치 (남은 시도 ${remaining}회)`,
            );
            if (locked) {
                const retryMs = loginThrottle.lockedForMs(account, clientIp);
                return res.status(429).json({
                    error: {
                        code: 'LOGIN_LOCKED',
                        message: '비밀번호 확인에 5회 실패해 5분간 잠겼습니다. 잠시 뒤 다시 시도해 주세요.',
                    },
                    retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)),
                });
            }
            return res.status(401).json({
                error: { code: 'INVALID_PASSWORD', message: '로그인 비밀번호가 일치하지 않습니다.' },
                remainingAttempts: remaining,
            });
        }

        loginThrottle.recordSuccess(account);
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
        await recordAccess(
            userId,
            '상담 메모 PIN 복구',
            nextHash ? '비밀번호 재인증 후 새 PIN 설정' : '비밀번호 재인증 후 PIN 초기화',
        );

        return res.json({
            success: true,
            reset: true,
            hasPin: Boolean(nextHash && nextSalt),
            autoLockMinutes,
        });
    });

    return router;
}
