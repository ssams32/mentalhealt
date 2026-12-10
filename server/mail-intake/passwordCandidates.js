export const MAX_PASSWORD_CANDIDATES = 30;

const KEYWORD = /(?:비밀\s*번호|비번|암호|패스\s*워드|(?<![A-Za-z])(?:password|passwd|pwd|pw|p\/w)(?![A-Za-z]))\s*(?:은|는|:|：|=|-|is)?\s*[:：]?\s*["'“‘(\[]?([A-Za-z0-9!@#$%^&*_.\-]{4,20})/gi;
const DATE = /(?<!\d)(\d{4}|\d{2})[ \t]*(?:[-./][ \t]*(\d{1,2})[ \t]*[-./][ \t]*(\d{1,2})(?!\d)|년[ \t]*(\d{1,2})[ \t]*월[ \t]*(\d{1,2})[ \t]*일)/g;
const DIGITS = /(?<!\d)\d{4,8}(?!\d)/g;

function keywordValues(text) {
    return [...text.matchAll(KEYWORD)].map(m => m[1].replace(/[.,]+$/, '')).filter(v => v.length >= 4);
}

function dateValues(text) {
    return [...text.matchAll(DATE)].flatMap(([, y, m1, d1, m2, d2]) => {
        const m = m1 ?? m2;
        const d = d1 ?? d2;
        const month = Number(m);
        const day = Number(d);
        if (month < 1 || month > 12 || day < 1 || day > 31) return [];
        const year = y.length === 4 ? y : `${Number(y) > 30 ? '19' : '20'}${y}`;
        const mmdd = m.padStart(2, '0') + d.padStart(2, '0');
        return [year + mmdd, year.slice(2) + mmdd];
    });
}

const digitValues = (text) => text.match(DIGITS) ?? [];

function extractFromSources(sources) {
    return [keywordValues, dateValues, digitValues]
        .flatMap(extract => sources.flatMap(([source, text]) => extract(text).map(value => ({ value, source }))));
}

/**
 * Collects passwords a sender may have written for an encrypted attachment, most likely first:
 * values after a keyword ("비밀번호 : 900101"), then dates and digit runs from the subject,
 * body and attachment names, followed by the same extraction from opened attachment texts.
 * Returned values must never be logged or stored.
 */
export function findPasswordCandidates({ subject = '', body = '', fileNames = [], attachments = [] } = {}) {
    const mailSources = [
        ['subject', subject],
        ['body', body],
        ['filename', fileNames.map(name => name.replace(/\.[A-Za-z0-9]{1,8}$/, '')).join('\n')],
    ];
    const attachmentSources = attachments.map(text => ['attachment', String(text ?? '')]);
    const ordered = [
        ...extractFromSources(mailSources),
        ...extractFromSources(attachmentSources),
    ];
    const seen = new Set();
    return ordered
        .filter(({ value }) => !seen.has(value) && seen.add(value))
        .slice(0, MAX_PASSWORD_CANDIDATES);
}
