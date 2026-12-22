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
    app.post('/api/mhis/agent/heartbeat', (req, res) => res.json({ ok: true, body: req.body }));
    app.post('/api/mhis/agent/pop', (req, res) => res.json({ item: null }));
    app.post('/api/mhis/agent/report', (req, res) => res.json({ ok: true, body: req.body }));
    app.post(
        '/api/mhis/agent/upload',
        express.raw({ type: (req) => !req.is('application/json'), limit: '10mb' }),
        (req, res) =>
            res.json({
                ok: true,
                contentType: req.headers['content-type'] || '',
                bytes: Buffer.isBuffer(req.body) ? req.body.length : 0,
            })
    );
    app.post('/api/mhis/queue', (req, res) => res.json({ ok: true }));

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

    it('exempts /api/mhis/agent/* Origin and Content-Type checks only when x-mhis-agent-token is present, and blocks tokenless requests with 403', async () => {
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const srv = await serveApp();
        try {
            const hbWithToken = await fetch(`${srv.baseUrl}/api/mhis/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': 'agent-secret-token',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbWithToken.status, 200);

            const popWithToken = await fetch(`${srv.baseUrl}/api/mhis/agent/pop`, {
                method: 'POST',
                headers: { 'x-mhis-agent-token': 'agent-secret-token' },
            });
            assert.equal(popWithToken.status, 200);

            const uploadMultipartWithToken = await fetch(`${srv.baseUrl}/api/mhis/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': 'agent-secret-token',
                    'Content-Type': 'multipart/form-data; boundary=----AgentUploadBoundary',
                },
                body: Buffer.from('------AgentUploadBoundary\r\ncontent\r\n------AgentUploadBoundary--\r\n'),
            });
            assert.equal(uploadMultipartWithToken.status, 200);
            const multipartBody = await uploadMultipartWithToken.json();
            assert.equal(multipartBody.ok, true);
            assert.ok(multipartBody.bytes > 0);

            const uploadOctetWithToken = await fetch(`${srv.baseUrl}/api/mhis/agent/upload`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': 'agent-secret-token',
                    'Content-Type': 'application/octet-stream',
                },
                body: Buffer.from('PK\x03\x04dummy'),
            });
            assert.equal(uploadOctetWithToken.status, 200);

            const hbWithoutToken = await fetch(`${srv.baseUrl}/api/mhis/agent/heartbeat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbWithoutToken.status, 403);

            const hbBlankToken = await fetch(`${srv.baseUrl}/api/mhis/agent/heartbeat`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': '   ',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
            });
            assert.equal(hbBlankToken.status, 403);

            const uploadWithoutToken = await fetch(`${srv.baseUrl}/api/mhis/agent/upload`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'multipart/form-data; boundary=----AgentUploadBoundary',
                },
                body: Buffer.from('------AgentUploadBoundary--\r\n'),
            });
            assert.equal(uploadWithoutToken.status, 403);

            const uploadCrossOriginWithoutToken = await fetch(`${srv.baseUrl}/api/mhis/agent/upload`, {
                method: 'POST',
                headers: {
                    Origin: 'https://evil.example',
                    'Content-Type': 'multipart/form-data; boundary=----AgentUploadBoundary',
                },
                body: Buffer.from('------AgentUploadBoundary--\r\n'),
            });
            assert.equal(uploadCrossOriginWithoutToken.status, 403);

            const uploadSameOriginMultipartWithoutToken = await fetch(`${srv.baseUrl}/api/mhis/agent/upload`, {
                method: 'POST',
                headers: {
                    Origin: srv.baseUrl,
                    'Content-Type': 'multipart/form-data; boundary=----AgentUploadBoundary',
                },
                body: Buffer.from('------AgentUploadBoundary--\r\n'),
            });
            assert.equal(uploadSameOriginMultipartWithoutToken.status, 415);

            const nonAgentWithToken = await fetch(`${srv.baseUrl}/api/mhis/queue`, {
                method: 'POST',
                headers: {
                    'x-mhis-agent-token': 'agent-secret-token',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({}),
            });
            assert.equal(nonAgentWithToken.status, 403);
        } finally {
            process.env.NODE_ENV = prevEnv;
            srv.close();
        }
    });
});
