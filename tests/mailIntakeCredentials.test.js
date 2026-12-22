import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
    createCredentialsStore,
    maskEmailAccount,
    validateGmailCredentials,
} from '../server/mail-intake/credentialsStore.js';
import { loadProviderCredentials } from '../server/mail-intake/config.js';
import { createMailIntake } from '../server/mail-intake/index.js';

const FAKE_UI_USER = 'fake-center@gmail.com';
const FAKE_UI_PASSWORD_SPACED = 'abcd efgh ijkl mnop';
const FAKE_UI_PASSWORD_PLAIN = 'abcdefghijklmnop';
const FAKE_ENV = {
    GMAIL_IMAP_USER: 'env-center@gmail.com',
    GMAIL_APP_PASSWORD: 'zzzz yyyy xxxx wwww',
};
const FAKE_MASTER_KEY_HEX = 'a'.repeat(64);

function memoryData() {
    const tables = {};
    return {
        getData: (name, fallback = []) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        tables,
    };
}

async function serve({ env = {}, dataDir, requireAdmin = (req, res, next) => next(), createSource } = {}) {
    const dir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mail-creds-'));
    const data = memoryData();
    const intake = createMailIntake({
        dataDir: dir,
        attachmentsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mail-creds-att-')),
        getData: data.getData,
        persistData: data.persistData,
        requireAdmin,
        env,
        logger: { info() {}, warn() {}, error() {} },
        createSource,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/mail-intake', intake.router);
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}/api/mail-intake`;
    const call = async (method, route, body) => {
        const res = await fetch(base + route, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        return { status: res.status, text, json: text ? JSON.parse(text) : null };
    };
    return { call, data, dir, close: () => server.close() };
}

describe('mail intake credentialsStore', () => {
    it('encrypts and decrypts round-trip with auto-generated 0600 master key file', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-store-auto-'));
        const store = createCredentialsStore({ dir, env: {} });

        assert.equal(store.load(), null);
        assert.equal(fs.existsSync(store.paths.masterKey), false);

        const saved = store.save({ user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN });
        assert.deepEqual(saved, { configured: true, account: 'f***@gmail.com', source: 'ui' });

        assert.equal(fs.existsSync(store.paths.masterKey), true);
        assert.equal(fs.statSync(store.paths.masterKey).mode & 0o777, 0o600);
        assert.equal(fs.statSync(store.paths.credentials).mode & 0o777, 0o600);

        const rawDisk = fs.readFileSync(store.paths.credentials, 'utf8');
        assert.equal(rawDisk.includes(FAKE_UI_PASSWORD_PLAIN), false);
        assert.equal(rawDisk.includes(FAKE_UI_USER), false);

        const loaded = store.load();
        assert.deepEqual(loaded, { user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN });
        assert.equal(store.hasStored(), true);
    });

    it('uses HOMEPAGE_KEY_ENCRYPTION_KEY env when set without creating a master key file', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-store-envkey-'));
        const store = createCredentialsStore({ dir, env: { HOMEPAGE_KEY_ENCRYPTION_KEY: FAKE_MASTER_KEY_HEX } });

        store.save({ user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN });
        assert.equal(fs.existsSync(store.paths.masterKey), false);
        assert.deepEqual(store.load(), { user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN });

        const wrongKeyStore = createCredentialsStore({ dir, env: { HOMEPAGE_KEY_ENCRYPTION_KEY: 'b'.repeat(64) } });
        assert.equal(wrongKeyStore.load(), null);
    });

    it('validates Gmail address and strips spaces from 16-char app password', () => {
        assert.equal(maskEmailAccount('center@gmail.com'), 'c***@gmail.com');
        assert.deepEqual(
            validateGmailCredentials({ user: '  fake-center@gmail.com ', appPassword: FAKE_UI_PASSWORD_SPACED }),
            { ok: true, user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN },
        );
        assert.equal(validateGmailCredentials({ user: 'not-an-email', appPassword: FAKE_UI_PASSWORD_PLAIN }).error, 'INVALID_GMAIL_USER');
        assert.equal(validateGmailCredentials({ user: FAKE_UI_USER, appPassword: 'short' }).error, 'INVALID_GMAIL_APP_PASSWORD');
    });
});

describe('loadProviderCredentials precedence', () => {
    it('prefers environment variables over stored UI credentials and reports source', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-prec-'));
        const store = createCredentialsStore({ dir, env: {} });
        store.save({ user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN });

        const fromUi = loadProviderCredentials({}, { credentialsStore: store });
        assert.equal(fromUi.gmail.configured, true);
        assert.equal(fromUi.gmail.source, 'ui');
        assert.equal(fromUi.gmail.account, 'f***@gmail.com');
        assert.equal(fromUi.gmail.values.GMAIL_IMAP_USER, FAKE_UI_USER);
        assert.equal(fromUi.gmail.values.GMAIL_APP_PASSWORD, FAKE_UI_PASSWORD_PLAIN);
        assert.equal(fromUi.outlook.source, null);

        const fromEnv = loadProviderCredentials(FAKE_ENV, { credentialsStore: store });
        assert.equal(fromEnv.gmail.configured, true);
        assert.equal(fromEnv.gmail.source, 'env');
        assert.equal(fromEnv.gmail.account, FAKE_ENV.GMAIL_IMAP_USER);
        assert.equal(fromEnv.gmail.values.GMAIL_APP_PASSWORD, FAKE_ENV.GMAIL_APP_PASSWORD);
    });
});

describe('mail intake Gmail UI credentials API', () => {
    it('saves encrypted credentials, never leaks app password in any response, supports test/run, and resets on delete', async () => {
        const api = await serve({
            createSource: (id) => ({
                id,
                async testConnection() {
                    throw Object.assign(new Error(`rejected ${FAKE_UI_PASSWORD_PLAIN}`), { authenticationFailed: true });
                },
                async fetchNew() {
                    return { messages: [], cursor: { mailbox: '의뢰서', uidValidity: '1', lastUid: 0 } };
                },
            }),
        });
        try {
            const initial = await api.call('GET', '/status');
            const initialGmail = initial.json.providers.find(p => p.id === 'gmail');
            assert.equal(initialGmail.configured, false);
            assert.equal(initialGmail.source, null);

            const badPw = 'too-short';
            const badRes = await api.call('PUT', '/providers/gmail/credentials', { user: FAKE_UI_USER, appPassword: badPw });
            assert.equal(badRes.status, 400);
            assert.equal(badRes.json.error, 'INVALID_GMAIL_APP_PASSWORD');
            assert.equal(badRes.text.includes(badPw), false);

            const saveRes = await api.call('PUT', '/providers/gmail/credentials', {
                user: FAKE_UI_USER,
                appPassword: FAKE_UI_PASSWORD_SPACED,
            });
            assert.equal(saveRes.status, 200);
            assert.deepEqual(saveRes.json, { configured: true, account: 'f***@gmail.com', source: 'ui' });
            assert.equal(saveRes.text.includes(FAKE_UI_PASSWORD_PLAIN), false);
            assert.equal(saveRes.text.includes(FAKE_UI_PASSWORD_SPACED), false);

            const statusAfterSave = await api.call('GET', '/status');
            const gmailAfterSave = statusAfterSave.json.providers.find(p => p.id === 'gmail');
            assert.equal(gmailAfterSave.configured, true);
            assert.equal(gmailAfterSave.source, 'ui');
            assert.equal(gmailAfterSave.account, 'f***@gmail.com');
            assert.equal(statusAfterSave.text.includes(FAKE_UI_PASSWORD_PLAIN), false);

            const testRes = await api.call('POST', '/providers/gmail/test');
            assert.equal(testRes.status, 200);
            assert.deepEqual(testRes.json, { ok: false, error: 'AUTH_FAILED' });
            assert.equal(testRes.text.includes(FAKE_UI_PASSWORD_PLAIN), false);

            const enableRes = await api.call('PUT', '/providers/gmail', { enabled: true, folder: '의뢰서' });
            assert.equal(enableRes.status, 200);
            assert.equal(enableRes.json.enabled, true);

            const runRes = await api.call('POST', '/run');
            assert.equal(runRes.status, 200);
            assert.deepEqual(runRes.json.providers, ['gmail']);

            const delRes = await api.call('DELETE', '/providers/gmail/credentials');
            assert.equal(delRes.status, 200);
            assert.equal(delRes.json.configured, false);
            assert.equal(delRes.json.source, null);
            assert.equal(delRes.json.account, '');
            assert.equal(delRes.json.enabled, false);
            assert.equal(delRes.text.includes(FAKE_UI_PASSWORD_PLAIN), false);

            const statusAfterDelete = await api.call('GET', '/status');
            assert.equal(statusAfterDelete.json.providers.find(p => p.id === 'gmail').configured, false);

            const enableAfterDelete = await api.call('PUT', '/providers/gmail', { enabled: true, folder: '의뢰서' });
            assert.equal(enableAfterDelete.status, 409);
        } finally {
            api.close();
        }
    });

    it('rejects deleting credentials when Gmail is configured via environment variables', async () => {
        const api = await serve({ env: FAKE_ENV });
        try {
            const status = await api.call('GET', '/status');
            const gmail = status.json.providers.find(p => p.id === 'gmail');
            assert.equal(gmail.configured, true);
            assert.equal(gmail.source, 'env');
            assert.equal(gmail.account, FAKE_ENV.GMAIL_IMAP_USER);

            const delRes = await api.call('DELETE', '/providers/gmail/credentials');
            assert.equal(delRes.status, 409);
            assert.equal(delRes.json.error, 'MAIL_CREDENTIALS_MANAGED_BY_ENV');
        } finally {
            api.close();
        }
    });

    it('blocks non-admin access to credential save and delete routes', async () => {
        const api = await serve({ requireAdmin: (req, res) => res.status(403).json({ error: 'forbidden' }) });
        try {
            assert.equal((await api.call('PUT', '/providers/gmail/credentials', { user: FAKE_UI_USER, appPassword: FAKE_UI_PASSWORD_PLAIN })).status, 403);
            assert.equal((await api.call('DELETE', '/providers/gmail/credentials')).status, 403);
        } finally {
            api.close();
        }
    });
});
