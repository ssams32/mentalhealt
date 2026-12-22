import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { verifyStateChangingOrigin } from '../server/auth/csrfProtection.js';

async function serveApp() {
    const app = express();
    app.use('/api', verifyStateChangingOrigin);
    app.use(express.json());
    app.post('/api/users', (req, res) => res.json({ ok: true, body: req.body }));
    app.post('/api/upload', (req, res) => res.json({ ok: true, filename: req.body?.filename }));
    app.post('/api/backup/run', (req, res) => res.json({ ok: true }));
    app.delete('/api/referrals/R-1', (req, res) => res.json({ ok: true }));
    app.post('/api/mhis/helper/session', (req, res) => res.type('text/plain').send('helper-ok'));
    app.post('/api/software/pcs/helper-report', (req, res) => res.json({ ok: true }));

    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    return { baseUrl, port, close: () => server.close() };
}

describe('global CSRF protection & form blocking (C-02)', () => {
    it('blocks cross-port form POSTs, cross-site headers, and non-JSON payloads across /api', async () => {
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const srv = await serveApp();
        try {
            const crossPortForm = await fetch(`${srv.baseUrl}/api/users`, {
                method: 'POST',
                headers: {
                    Origin: 'http://127.0.0.1:5000',
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: 'id=evil_admin&role=admin',
            });
            assert.equal(crossPortForm.status, 403);

            const sameOriginForm = await fetch(`${srv.baseUrl}/api/users`, {
                method: 'POST',
                headers: {
                    Origin: srv.baseUrl,
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: 'id=evil_admin&role=admin',
            });
            assert.equal(sameOriginForm.status, 415);

            const crossSiteFetch = await fetch(`${srv.baseUrl}/api/users`, {
                method: 'POST',
                headers: {
                    'Sec-Fetch-Site': 'cross-site',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ id: 'evil' }),
            });
            assert.equal(crossSiteFetch.status, 403);
        } finally {
            process.env.NODE_ENV = prevEnv;
            srv.close();
        }
    });

    it('permits legitimate same-origin JSON uploads, bodyless POST/DELETE, and token-authenticated helper routes in production', async () => {
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const srv = await serveApp();
        try {
            const uploadRes = await fetch(`${srv.baseUrl}/api/upload`, {
                method: 'POST',
                headers: {
                    Origin: srv.baseUrl,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ filename: 'test.pdf', base64: 'JVBERi0=' }),
            });
            assert.equal(uploadRes.status, 200);

            const bodylessPost = await fetch(`${srv.baseUrl}/api/backup/run`, {
                method: 'POST',
                headers: { Origin: srv.baseUrl },
            });
            assert.equal(bodylessPost.status, 200);

            const bodylessDelete = await fetch(`${srv.baseUrl}/api/referrals/R-1`, {
                method: 'DELETE',
                headers: { Origin: srv.baseUrl },
            });
            assert.equal(bodylessDelete.status, 200);

            const blockedOriginless = await fetch(`${srv.baseUrl}/api/users`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: 'x' }),
            });
            assert.equal(blockedOriginless.status, 403);

            const mhisHelper = await fetch(`${srv.baseUrl}/api/mhis/helper/session`, {
                method: 'POST',
                headers: { 'X-Helper-Code': 'one-time-code' },
            });
            assert.equal(mhisHelper.status, 200);

            const softwareHelper = await fetch(`${srv.baseUrl}/api/software/pcs/helper-report`, {
                method: 'POST',
                headers: {
                    'X-Helper-Token': 'one-time-token',
                    'Content-Type': 'application/json; charset=utf-8',
                },
                body: JSON.stringify({ computerName: 'TEST-PC' }),
            });
            assert.equal(softwareHelper.status, 200);
        } finally {
            process.env.NODE_ENV = prevEnv;
            srv.close();
        }
    });
});
