import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { loadProviderCredentials } from '../server/mail-intake/config.js';
import { createOutlookTokenProvider } from '../server/mail-intake/outlookToken.js';
import { describeMailError } from '../server/mail-intake/mailSource.js';
import { createMailIntake } from '../server/mail-intake/index.js';

const GMAIL_ENV = { GMAIL_IMAP_USER: 'center@gmail.com', GMAIL_APP_PASSWORD: 'gmail-secret-pw' };
const OUTLOOK_ENV = { OUTLOOK_TENANT_ID: 'tenant-1', OUTLOOK_CLIENT_ID: 'client-1', OUTLOOK_CLIENT_SECRET: 'outlook-secret', OUTLOOK_MAILBOX: 'referral@center.kr' };

describe('loadProviderCredentials', () => {
    it('reports each account as configured only when all its NAS settings are present', () => {
        const none = loadProviderCredentials({});
        assert.equal(none.gmail.configured, false);
        assert.deepEqual(none.gmail.missing, ['GMAIL_IMAP_USER', 'GMAIL_APP_PASSWORD']);
        assert.deepEqual(none.outlook.missing, ['OUTLOOK_TENANT_ID', 'OUTLOOK_CLIENT_ID', 'OUTLOOK_CLIENT_SECRET', 'OUTLOOK_MAILBOX']);

        const both = loadProviderCredentials({ ...GMAIL_ENV, ...OUTLOOK_ENV });
        assert.equal(both.gmail.configured, true);
        assert.equal(both.gmail.account, 'center@gmail.com');
        assert.equal(both.outlook.configured, true);
        assert.equal(both.outlook.account, 'referral@center.kr');
    });
});

describe('createOutlookTokenProvider', () => {
    function fakeFetch(responses) {
        const calls = [];
        return {
            calls,
            fetch: async (url, init) => {
                calls.push({ url, body: Object.fromEntries(new URLSearchParams(init.body)), method: init.method });
                const next = responses.shift();
                return { ok: next.status === 200, status: next.status, json: async () => next.body };
            },
        };
    }

    it('asks Microsoft for an app-only IMAP token and reuses it until shortly before it expires', async () => {
        let clock = 1_000_000;
        const net = fakeFetch([
            { status: 200, body: { access_token: 'token-a', expires_in: 3600 } },
            { status: 200, body: { access_token: 'token-b', expires_in: 3600 } },
        ]);
        const provider = createOutlookTokenProvider({ tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'outlook-secret', fetch: net.fetch, now: () => clock });

        assert.equal(await provider.getToken(), 'token-a');
        assert.deepEqual(net.calls[0], {
            url: 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token',
            method: 'POST',
            body: { client_id: 'client-1', client_secret: 'outlook-secret', scope: 'https://outlook.office365.com/.default', grant_type: 'client_credentials' },
        });
        clock += 3000 * 1000;
        assert.equal(await provider.getToken(), 'token-a');
        clock += 600 * 1000;
        assert.equal(await provider.getToken(), 'token-b');
    });

    it('fails with a code and no secret when Microsoft refuses', async () => {
        const net = fakeFetch([{ status: 401, body: { error: 'invalid_client', error_description: 'bad secret outlook-secret' } }]);
        const provider = createOutlookTokenProvider({ tenantId: 't', clientId: 'c', clientSecret: 'outlook-secret', fetch: net.fetch });
        await assert.rejects(provider.getToken(), (err) => err.code === 'TOKEN_FAILED' && !err.message.includes('outlook-secret'));
    });
});

describe('describeMailError', () => {
    it('turns connection failures into codes an admin can act on', () => {
        assert.equal(describeMailError({ authenticationFailed: true }), 'AUTH_FAILED');
        assert.equal(describeMailError({ code: 'TOKEN_FAILED' }), 'TOKEN_FAILED');
        assert.equal(describeMailError({ mailboxMissing: true }), 'MAILBOX_NOT_FOUND');
        assert.equal(describeMailError({ serverResponseCode: 'NONEXISTENT' }), 'MAILBOX_NOT_FOUND');
        for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN']) assert.equal(describeMailError({ code }), 'NETWORK');
        assert.equal(describeMailError(new Error('something else')), 'MAIL_ERROR');
    });
});

function memoryData() {
    const tables = {};
    return { getData: (name, fallback = []) => tables[name] ?? fallback, persistData: async (name, value) => { tables[name] = value; }, tables };
}

async function serve({ env = {}, requireAuth = (req, res, next) => next(), requireAdmin = (req, res, next) => next(), createSource } = {}) {
    const data = memoryData();
    const intake = createMailIntake({
        dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-acc-')),
        attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-acc-att-')),
        getData: data.getData,
        persistData: data.persistData,
        requireAuth,
        requireAdmin,
        env,
        logger: { info() {}, warn() {}, error() {} },
        createSource,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/mail-intake', intake.router);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/mail-intake`;
    const call = async (method, route, body) => {
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        const text = await res.text();
        return { status: res.status, text, json: text ? JSON.parse(text) : null };
    };
    return { call, data, intake, close: () => server.close() };
}

const emptySource = (id) => ({ id, async fetchNew() { return { messages: [], cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 0 } }; }, async testConnection() { return { messages: 3 }; } });

describe('mail intake admin API', () => {
    it('lists both accounts, off by default, without any secret', async () => {
        const api = await serve({ env: { ...GMAIL_ENV, ...OUTLOOK_ENV } });
        try {
            const res = await api.call('GET', '/status');
            assert.deepEqual(res.json.providers.map(p => [p.id, p.configured, p.enabled, p.folder, p.account]), [
                ['gmail', true, false, '의뢰서', 'center@gmail.com'],
                ['outlook', true, false, '의뢰서', 'referral@center.kr'],
            ]);
            for (const secret of ['gmail-secret-pw', 'outlook-secret', 'tenant-1', 'client-1']) assert.equal(res.text.includes(secret), false, secret);
        } finally { api.close(); }
    });

    it('saves an account switch and folder, and refuses to switch on an account without NAS settings', async () => {
        const api = await serve({ env: GMAIL_ENV });
        try {
            const saved = await api.call('PUT', '/providers/gmail', { enabled: true, folder: '  센터 의뢰서 ' });
            assert.equal(saved.status, 200);
            assert.deepEqual([saved.json.enabled, saved.json.folder], [true, '센터 의뢰서']);
            assert.deepEqual(api.data.tables.MailIntakeSettings.gmail, { enabled: true, folder: '센터 의뢰서' });

            const refused = await api.call('PUT', '/providers/outlook', { enabled: true, folder: '의뢰서' });
            assert.equal(refused.status, 409);
            assert.equal(refused.json.missing.length, 4);

            assert.equal((await api.call('PUT', '/providers/gmail', { enabled: true, folder: '' })).status, 400);
            assert.equal((await api.call('PUT', '/providers/yahoo', { enabled: true, folder: 'x' })).status, 404);
        } finally { api.close(); }
    });

    it('tests a connection and reports the reason when it fails', async () => {
        const createSource = (id) => (id === 'gmail'
            ? emptySource('gmail')
            : { id, async testConnection() { throw Object.assign(new Error('no'), { authenticationFailed: true }); } });
        const api = await serve({ env: { ...GMAIL_ENV, ...OUTLOOK_ENV }, createSource });
        try {
            assert.deepEqual((await api.call('POST', '/providers/gmail/test')).json, { ok: true, messages: 3 });
            assert.deepEqual((await api.call('POST', '/providers/outlook/test')).json, { ok: false, error: 'AUTH_FAILED' });
        } finally { api.close(); }
    });

    it('runs only the accounts that are switched on and configured', async () => {
        const used = [];
        const createSource = (id) => { used.push(id); return emptySource(id); };
        const api = await serve({ env: { ...GMAIL_ENV, ...OUTLOOK_ENV }, createSource });
        try {
            assert.equal((await api.call('POST', '/run')).status, 409);
            await api.call('PUT', '/providers/outlook', { enabled: true, folder: '의뢰서' });
            const run = await api.call('POST', '/run');
            assert.equal(run.status, 200);
            assert.deepEqual(used, ['outlook']);
            assert.equal((await api.call('GET', '/status')).json.lastRun.summary.fetched, 0);
        } finally { api.close(); }
    });

    it('exposes only { enabled } on GET /enabled to authenticated non-admins and blocks unauthenticated callers', async () => {
        const staffApi = await serve({
            env: { ...GMAIL_ENV, ...OUTLOOK_ENV },
            requireAuth: (req, res, next) => next(),
            requireAdmin: (req, res) => res.status(403).json({ error: 'forbidden' }),
        });
        try {
            const onRes = await staffApi.call('GET', '/enabled');
            assert.equal(onRes.status, 200);
            assert.deepEqual(onRes.json, { enabled: true });
            assert.deepEqual(Object.keys(onRes.json), ['enabled']);
            for (const leak of ['center@gmail.com', 'referral@center.kr', '의뢰서', 'gmail-secret-pw', 'outlook-secret', 'providers', 'counts']) {
                assert.equal(onRes.text.includes(leak), false, leak);
            }

            await staffApi.data.persistData('MailIntakeSettings', { mailIntakeEnabled: false, gmail: { enabled: true, folder: '기관 의뢰서' } });
            const offRes = await staffApi.call('GET', '/enabled');
            assert.equal(offRes.status, 200);
            assert.deepEqual(offRes.json, { enabled: false });
            assert.deepEqual(Object.keys(offRes.json), ['enabled']);

            assert.equal((await staffApi.call('GET', '/status')).status, 403);
        } finally { staffApi.close(); }

        const unauthApi = await serve({
            requireAuth: (req, res) => res.status(401).json({ error: { code: 'UNAUTHENTICATED' } }),
            requireAdmin: (req, res) => res.status(401).json({ error: { code: 'UNAUTHENTICATED' } }),
        });
        try {
            assert.equal((await unauthApi.call('GET', '/enabled')).status, 401);
        } finally { unauthApi.close(); }
    });

    it('is closed to non-admins', async () => {
        const api = await serve({ requireAdmin: (req, res) => res.status(403).json({ error: 'forbidden' }) });
        try {
            assert.equal((await api.call('GET', '/status')).status, 403);
            assert.equal((await api.call('PUT', '/settings', { enabled: false })).status, 403);
            assert.equal((await api.call('PUT', '/providers/gmail', { enabled: true, folder: 'x' })).status, 403);
            assert.equal((await api.call('POST', '/providers/gmail/test')).status, 403);
            assert.equal((await api.call('POST', '/run')).status, 403);
        } finally { api.close(); }
    });

    it('defaults master switch to enabled, skips cycles and rejects /run when off, preserves provider settings and existing referrals, and resumes when re-enabled', async () => {
        const fetchedBy = [];
        const createSource = (id, folder) => {
            fetchedBy.push({ id, folder });
            return emptySource(id);
        };
        const api = await serve({ env: { ...GMAIL_ENV, ...OUTLOOK_ENV }, createSource });
        try {
            const initial = await api.call('GET', '/status');
            assert.equal(initial.status, 200);
            assert.equal(initial.json.enabled, true);

            await api.call('PUT', '/providers/gmail', { enabled: true, folder: '기관 의뢰서' });
            await api.data.persistData('PendingReferrals', [
                { id: 'mail_existing_1', source: 'mail', name: '홍길동', status: 'pending' },
            ]);
            await api.data.persistData('MailIntake', [
                { mailKey: 'existing_1', status: 'parsed', subject: '의뢰서' },
            ]);

            const bad = await api.call('PUT', '/settings', { enabled: 'no' });
            assert.equal(bad.status, 400);
            assert.equal(bad.json.error, 'INVALID_MAIL_INTAKE_SETTING');

            const turnedOff = await api.call('PUT', '/settings', { enabled: false });
            assert.equal(turnedOff.status, 200);
            assert.equal(turnedOff.json.enabled, false);
            assert.equal(api.data.tables.MailIntakeSettings.mailIntakeEnabled, false);

            const statusOff = await api.call('GET', '/status');
            assert.equal(statusOff.json.enabled, false);
            const gmailWhileOff = statusOff.json.providers.find(p => p.id === 'gmail');
            assert.equal(gmailWhileOff.enabled, true);
            assert.equal(gmailWhileOff.folder, '기관 의뢰서');

            const runOff = await api.call('POST', '/run');
            assert.equal(runOff.status, 409);
            assert.equal(runOff.json.error, 'MAIL_INTAKE_OFF');

            const tickOff = api.intake.tick();
            assert.equal(tickOff, null);
            assert.deepEqual(fetchedBy, []);

            assert.equal(api.data.tables.PendingReferrals.length, 1);
            assert.equal(api.data.tables.PendingReferrals[0].id, 'mail_existing_1');
            assert.equal(api.data.tables.MailIntake.length, 1);

            const turnedOn = await api.call('PUT', '/settings', { enabled: true });
            assert.equal(turnedOn.status, 200);
            assert.equal(turnedOn.json.enabled, true);

            await api.intake.tick();
            assert.deepEqual(fetchedBy, [{ id: 'gmail', folder: '기관 의뢰서' }]);

            const runOn = await api.call('POST', '/run');
            assert.equal(runOn.status, 200);
            assert.equal(fetchedBy.length, 2);
            assert.deepEqual(fetchedBy[1], { id: 'gmail', folder: '기관 의뢰서' });
        } finally { api.close(); }
    });

    it('reports not_referral count in GET /status without adding empty or noreply mails to PendingReferrals', async () => {
        const makeRaw = (id, from, subject, body) => Buffer.from([
            `Message-ID: <${id}>`,
            `From: ${from}`,
            'To: center@example.test',
            `Subject: ${subject}`,
            'Date: Wed, 2 Dec 2026 09:00:00 +0900',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            '',
            body,
            '',
        ].join('\r\n'));

        const messages = [
            { uid: 1, raw: makeRaw('n1@test', 'Google Cloud <CloudPlatform-noreply@google.com>', 'Terms update', 'Service terms updated.') },
            { uid: 2, raw: makeRaw('n2@test', 'notice@example.test', 'Empty notice', 'General announcement without referral fields.') },
            { uid: 3, raw: makeRaw('r1@test', 'staff@example.test', 'Referral', '성명: 홍길동\n연락처: 010-0000-0000') },
        ];
        const createSource = (id) => ({
            id,
            async fetchNew() { return { messages, cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 3 } }; },
            async testConnection() { return { messages: 3 }; },
        });
        const api = await serve({ env: GMAIL_ENV, createSource });
        try {
            await api.call('PUT', '/providers/gmail', { enabled: true, folder: '의뢰서' });
            const run = await api.call('POST', '/run');
            assert.equal(run.status, 200);

            const status = await api.call('GET', '/status');
            assert.equal(status.status, 200);
            assert.deepEqual(status.json.counts, { not_referral: 2, parsed: 1 });
            assert.equal(api.data.getData('PendingReferrals', []).length, 1);
            assert.equal(api.data.getData('PendingReferrals', [])[0].name, '홍길동');
        } finally { api.close(); }
    });
});
