import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { hashPassword, isPasswordHash, verifyPassword, withHashedPassword } from '../server/auth/passwordHash.js';
import { SessionRepository } from '../server/auth/sessionRepository.js';
import { AuthService } from '../server/auth/authService.js';
import { createAuthMiddleware } from '../server/auth/authMiddleware.js';
import { createAuthRouter } from '../server/auth/authRouter.js';
import { createLoginThrottle } from '../server/auth/loginThrottle.js';

describe('passwordHash & SessionRepository core invariants', () => {
    it('hashes passwords with scrypt, verifies both hashed and legacy plaintext, and upgrades idempotently', () => {
        const hashed = hashPassword('S3cureP@ssw0rd!');
        assert.equal(isPasswordHash(hashed), true);
        assert.equal(isPasswordHash('plain-secret'), false);
        assert.equal(verifyPassword(hashed, 'S3cureP@ssw0rd!'), true);
        assert.equal(verifyPassword(hashed, 'wrong-password'), false);
        assert.equal(verifyPassword('legacy-plain', 'legacy-plain'), true);
        assert.equal(verifyPassword('legacy-plain', 'legacy-wrong'), false);

        const upgraded = withHashedPassword({ id: 'u1', password: 'plain-password' });
        assert.equal(isPasswordHash(upgraded.password), true);
        assert.equal(withHashedPassword(upgraded), upgraded);
    });

    it('stores only SHA-256 session token hashes, throttles touchSession, revokes by token/userId, prunes old sessions, and fails closed on corruption', async () => {
        let store = [];
        let persistCount = 0;
        let corruptMode = false;

        const repo = new SessionRepository(
            () => {
                if (corruptMode) throw new Error('JSON parse failure');
                return store;
            },
            async (_file, next) => {
                persistCount += 1;
                store = next;
            }
        );

        const { token, session } = await repo.createSession('user-101', { ttlHours: 4 });
        assert.equal(persistCount, 1);
        assert.notEqual(session.sessionTokenHash, token);
        assert.equal(JSON.stringify(store).includes(token), false);
        assert.equal(repo.findSessionByToken(token)?.id, session.id);
        assert.equal(repo.findSessionByToken('non-existent-token'), null);

        await repo.touchSession(session.id);
        assert.equal(persistCount, 2);
        await repo.touchSession(session.id);
        assert.equal(persistCount, 2);

        const { token: token2 } = await repo.createSession('user-101', { ttlHours: 4 });
        assert.equal(await repo.revokeSessionByToken(token), true);
        assert.equal(repo.findSessionByToken(token), null);
        assert.ok(repo.findSessionByToken(token2));

        assert.equal(await repo.revokeSessionsByUserId('user-101'), 1);
        assert.equal(repo.findSessionByToken(token2), null);

        const tenDaysAgoIso = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
        store.push({
            id: 'old-expired',
            sessionTokenHash: 'h1',
            userId: 'user-999',
            issuedAt: tenDaysAgoIso,
            expiresAt: tenDaysAgoIso,
            lastSeenAt: tenDaysAgoIso,
            revokedAt: null,
            sessionVersion: 1,
        });
        const countBeforeCleanup = store.length;
        await repo.cleanupExpiredSessions();
        assert.equal(store.length, countBeforeCleanup - 1);
        assert.equal(store.some((s) => s.id === 'old-expired'), false);

        corruptMode = true;
        assert.equal(repo.findSessionByToken(token2), null);
        assert.equal(repo.isCorrupted, true);
        const persistBeforeBlocked = persistCount;
        await assert.rejects(
            () => repo.createSession('user-101'),
            (err) => err.code === 'AUTH_SESSION_STORE_UNAVAILABLE' && err.status === 503
        );
        assert.equal(persistCount, persistBeforeBlocked);

        corruptMode = false;
        repo.resetCorruptionState();
        const recovered = await repo.createSession('user-101');
        assert.ok(repo.findSessionByToken(recovered.token));
    });
});

describe('AuthService, loginThrottle, authRouter, authMiddleware, and CSRF lifecycle', () => {
    it('prevents user enumeration, upgrades legacy plaintext password on login, normalizes staff role, locks brute-force, and enforces CSRF + session logout', async () => {
        const users = [
            {
                id: 'admin-1',
                username: 'admin1',
                name: '가짜관리자',
                password: 'legacyPlainPassword!1',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
            {
                id: 'staff-1',
                username: 'staff1',
                name: '가짜직원',
                password: hashPassword('StaffPass!123'),
                role: 'staff',
                team: '회복팀',
                status: 'active',
            },
            {
                id: 'inactive-1',
                username: 'inactive1',
                name: '비활성계정',
                password: hashPassword('InactivePass!123'),
                role: 'user',
                team: '회복팀',
                status: 'inactive',
            },
        ];
        let sessions = [];

        const sessionRepo = new SessionRepository(
            () => sessions,
            async (_name, next) => {
                sessions = next;
            }
        );
        const authService = new AuthService(
            sessionRepo,
            () => users,
            async (userId, newHash) => {
                const u = users.find((x) => x.id === userId);
                if (u) u.password = newHash;
            }
        );

        for (const [uname, pw] of [
            ['unknown_user', 'whatever'],
            ['inactive1', 'InactivePass!123'],
            ['staff1', 'WrongPass!'],
        ]) {
            await assert.rejects(
                () => authService.login(uname, pw),
                (err) => err.code === 'INVALID_CREDENTIALS' && err.status === 401 && err.message === '아이디 또는 비밀번호를 확인해 주세요.'
            );
        }

        const staffLogin = await authService.login('staff1', 'StaffPass!123');
        assert.equal(staffLogin.user.role, 'user');
        assert.equal('password' in staffLogin.user, false);

        let fakeNow = 1_000_000;
        const throttle = createLoginThrottle(() => fakeNow, { maxFailures: 3, lockMs: 60_000 });
        assert.equal(throttle.recordFailure('staff1', '10.0.0.1').locked, false);
        assert.equal(throttle.recordFailure('staff1@icheon.go.kr', '10.0.0.1').locked, false);
        assert.equal(throttle.recordFailure('STAFF1', '10.0.0.1').locked, true);
        assert.ok(throttle.lockedForMs('staff1', '10.0.0.1') > 0);
        fakeNow += 61_000;
        assert.equal(throttle.lockedForMs('staff1', '10.0.0.1'), 0);

        const { requireAuth, requireAdmin } = createAuthMiddleware(authService);
        const app = express();
        app.use(express.json());
        app.use('/api/auth', createAuthRouter(authService, requireAuth));
        app.get('/api/admin-only', requireAdmin, (_req, res) => res.json({ ok: true }));

        const server = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve(s));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const csrfBlocked = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: {
                    Origin: 'https://evil.example.com',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ username: 'admin1', password: 'legacyPlainPassword!1' }),
            });
            assert.equal(csrfBlocked.status, 403);

            const formBlocked = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: {
                    Origin: baseUrl,
                    'Content-Type': 'text/plain',
                },
                body: 'username=admin1',
            });
            assert.equal(formBlocked.status, 415);

            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: {
                    Origin: baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ username: 'admin1', password: 'legacyPlainPassword!1' }),
            });
            assert.equal(loginRes.status, 200);
            assert.equal(isPasswordHash(users[0].password), true);

            const setCookie = loginRes.headers.get('set-cookie') || '';
            assert.match(setCookie, /HttpOnly/);
            assert.match(setCookie, /SameSite=Lax/);
            const cookie = setCookie.split(';')[0];

            const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
            assert.equal(meRes.status, 200);
            const meBody = await meRes.json();
            assert.equal(meBody.user.id, 'admin-1');

            const adminRes = await fetch(`${baseUrl}/api/admin-only`, { headers: { Cookie: cookie } });
            assert.equal(adminRes.status, 200);

            const staffCookie = `mind_session=${encodeURIComponent(staffLogin.token)}`;
            const staffForbidden = await fetch(`${baseUrl}/api/admin-only`, { headers: { Cookie: staffCookie } });
            assert.equal(staffForbidden.status, 403);

            const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
                method: 'POST',
                headers: { Origin: baseUrl, Cookie: cookie },
            });
            assert.equal(logoutRes.status, 200);

            const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
            assert.equal(meAfterLogout.status, 401);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});
