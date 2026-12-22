export const PASSWORD_RECOMMENDED_MIN_LENGTH = 8;

export const PASSWORD_POLICY_MESSAGE =
    `비밀번호는 영문과 숫자를 섞어 ${PASSWORD_RECOMMENDED_MIN_LENGTH}자 이상이어야 합니다.`;

const PLACEHOLDER_INIT_PASSWORDS = new Set([
    '여기에_초기관리자_비밀번호_입력',
    '여기에_비밀번호_입력',
    '초기관리자_비밀번호',
    '우리센터가_새로_만든_값',
    'changeme',
    'change_me',
    'change-me',
    'your_password_here',
    'password_here',
    'replace_me',
]);

export function isPlaceholderInitPassword(password) {
    if (typeof password !== 'string') return true;
    const trimmed = password.trim();
    if (!trimmed) return true;
    if (PLACEHOLDER_INIT_PASSWORDS.has(trimmed) || PLACEHOLDER_INIT_PASSWORDS.has(trimmed.toLowerCase())) {
        return true;
    }
    if (trimmed.startsWith('여기에_') || /^<.*>$/.test(trimmed)) {
        return true;
    }
    return false;
}

export function getPasswordWeaknesses(password) {
    const pw = typeof password === 'string' ? password : String(password ?? '');
    const reasons = [];
    if (pw.length < PASSWORD_RECOMMENDED_MIN_LENGTH) {
        reasons.push(`${PASSWORD_RECOMMENDED_MIN_LENGTH}자 미만`);
    }
    if (/^\d+$/.test(pw)) {
        reasons.push('숫자로만 구성');
    } else {
        if (!/[A-Za-z]/.test(pw)) reasons.push('영문자 없음');
        if (!/\d/.test(pw)) reasons.push('숫자 없음');
    }
    return reasons;
}

export function validatePasswordPolicy(password) {
    if (typeof password !== 'string' || password.length === 0) {
        return {
            valid: false,
            reasons: ['비밀번호 미입력'],
            message: PASSWORD_POLICY_MESSAGE,
        };
    }
    const reasons = getPasswordWeaknesses(password);
    if (reasons.length > 0) {
        return {
            valid: false,
            reasons,
            message: `${PASSWORD_POLICY_MESSAGE} (${reasons.join(', ')})`,
        };
    }
    return { valid: true, reasons: [], message: '' };
}

export function isPasswordChangeRecommended(password) {
    return getPasswordWeaknesses(password).length > 0;
}
