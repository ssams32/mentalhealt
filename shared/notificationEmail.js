export const INVALID_NOTIFICATION_EMAIL_MESSAGE = '이메일 주소를 확인해 주세요.';

const FORBIDDEN_ENV_CHARS = /[\s\u0000-\u001f\u007f"'`$#\\,;]/;

export function validateNotificationEmail(value) {
    if (typeof value !== 'string') {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    const email = value.trim();
    if (email === '') {
        return { ok: true, email: '' };
    }
    if (email.length > 254 || FORBIDDEN_ENV_CHARS.test(email)) {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    const atIndex = email.indexOf('@');
    if (atIndex <= 0 || atIndex !== email.lastIndexOf('@') || atIndex === email.length - 1) {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    const local = email.slice(0, atIndex);
    const domain = email.slice(atIndex + 1);
    if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    const labels = domain.split('.');
    if (labels.length < 2 || labels.some((label) => !label || label.startsWith('-') || label.endsWith('-'))) {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    if (labels[labels.length - 1].length < 2) {
        return { ok: false, error: INVALID_NOTIFICATION_EMAIL_MESSAGE };
    }
    return { ok: true, email };
}
