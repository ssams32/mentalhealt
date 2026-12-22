import crypto from 'crypto';

const KEY_LENGTH = 64;
const HASH_FORMAT = /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/;

export const isPasswordHash = (stored) => typeof stored === 'string' && HASH_FORMAT.test(stored);

export function hashPassword(plain) {
    const salt = crypto.randomBytes(16).toString('hex');
    const key = crypto.scryptSync(String(plain), salt, KEY_LENGTH).toString('hex');
    return `scrypt:${salt}:${key}`;
}

const safeEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

/**
 * Compares a typed password with the stored value. Accounts created before hashing was introduced
 * still hold the password as plain text; those are compared directly and upgraded on next login.
 */
export function verifyPassword(stored, input) {
    if (isPasswordHash(stored)) {
        const [, salt, key] = stored.split(':');
        return safeEqual(crypto.scryptSync(String(input), salt, KEY_LENGTH), Buffer.from(key, 'hex'));
    }
    return safeEqual(Buffer.from(String(stored ?? '')), Buffer.from(String(input)));
}

export function withHashedPassword(user) {
    if (typeof user.password !== 'string' || user.password === '' || isPasswordHash(user.password)) return user;
    return { ...user, password: hashPassword(user.password) };
}
