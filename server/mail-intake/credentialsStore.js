import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
    decryptApiKeyString,
    encryptApiKeyString,
    getMasterKey,
} from '../external-api/engineConfig.js';

const CREDENTIALS_FILE = 'gmail-credentials.enc.json';
const MASTER_KEY_FILE = 'master.key';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const APP_PASSWORD_LENGTH = 16;

export function maskEmailAccount(email) {
    if (typeof email !== 'string') return '';
    const trimmed = email.trim();
    const at = trimmed.indexOf('@');
    if (at <= 0 || at === trimmed.length - 1) return '';
    return `${trimmed[0]}***${trimmed.slice(at)}`;
}

export function validateGmailCredentials(input = {}) {
    const user = typeof input?.user === 'string' ? input.user.trim() : '';
    if (!user || user.length > 254 || !EMAIL_PATTERN.test(user)) {
        return { ok: false, error: 'INVALID_GMAIL_USER' };
    }
    const rawPassword = typeof input?.appPassword === 'string' ? input.appPassword : '';
    const appPassword = rawPassword.replace(/\s+/g, '');
    if (appPassword.length !== APP_PASSWORD_LENGTH || /[\u0000-\u001f]/.test(appPassword)) {
        return { ok: false, error: 'INVALID_GMAIL_APP_PASSWORD' };
    }
    return { ok: true, user, appPassword };
}

/**
 * Stores UI-entered Gmail credentials encrypted with AES-256-GCM under DATA_DIR/mail-intake/.
 * Master key order: HOMEPAGE_KEY_ENCRYPTION_KEY env -> auto-generated 0600 key file in the same dir.
 * Limitation: when the key file sits on the same disk as the ciphertext, this prevents exposure via
 * UI, API responses, logs, and partial backups, but does not protect against an attacker with full
 * NAS disk access (the same trust boundary as plaintext referral JSON files on the same disk).
 */
export function createCredentialsStore({ dir, env = process.env }) {
    const credPath = path.join(dir, CREDENTIALS_FILE);
    const keyPath = path.join(dir, MASTER_KEY_FILE);

    function resolveMasterKey(createIfMissing) {
        const envKey = getMasterKey(env.HOMEPAGE_KEY_ENCRYPTION_KEY ?? '');
        if (envKey) return envKey;

        if (fs.existsSync(keyPath)) {
            try {
                const hex = fs.readFileSync(keyPath, 'utf8').trim();
                if (/^[0-9a-fA-F]{64}$/.test(hex)) {
                    return Buffer.from(hex, 'hex');
                }
            } catch {
                return null;
            }
        }

        if (!createIfMissing) return null;

        fs.mkdirSync(dir, { recursive: true });
        const generated = crypto.randomBytes(32);
        fs.writeFileSync(keyPath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
        try {
            fs.chmodSync(keyPath, 0o600);
        } catch {
            // ignore on filesystems without POSIX chmod
        }
        return generated;
    }

    function load() {
        if (!fs.existsSync(credPath)) return null;
        const masterKey = resolveMasterKey(false);
        if (!masterKey) return null;

        try {
            const raw = fs.readFileSync(credPath, 'utf8').trim();
            if (!raw) return null;
            const payload = JSON.parse(raw);
            if (!payload?.iv || !payload?.tag || !payload?.data) return null;
            const decrypted = JSON.parse(decryptApiKeyString(payload, masterKey));
            if (typeof decrypted?.user === 'string' && typeof decrypted?.appPassword === 'string' && decrypted.user && decrypted.appPassword) {
                return { user: decrypted.user, appPassword: decrypted.appPassword };
            }
            return null;
        } catch {
            return null;
        }
    }

    function save({ user, appPassword }) {
        const masterKey = resolveMasterKey(true);
        const encrypted = encryptApiKeyString(JSON.stringify({ user, appPassword }), masterKey);
        const payload = { ...encrypted, updatedAt: new Date().toISOString() };
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(credPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
        try {
            fs.chmodSync(credPath, 0o600);
        } catch {
            // ignore on filesystems without POSIX chmod
        }
        return { configured: true, account: maskEmailAccount(user), source: 'ui' };
    }

    function remove() {
        if (fs.existsSync(credPath)) {
            fs.unlinkSync(credPath);
        }
    }

    return {
        load,
        save,
        remove,
        hasStored: () => load() !== null,
        paths: { credentials: credPath, masterKey: keyPath },
    };
}
