import type { User } from '../types';

export function isPermissionFlagGranted(value: unknown): boolean {
    if (value === true || value === 1) return true;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        return normalized === 'true' || normalized === '1';
    }
    return false;
}

export function hasVoicePermissionFlag(permissions: unknown): boolean {
    if (!permissions) return false;
    if (Array.isArray(permissions)) {
        return permissions.includes('VOICE_RECORDING_AI_ACCESS') || permissions.includes('voiceCalls');
    }
    if (typeof permissions === 'object') {
        const record = permissions as Record<string, unknown>;
        if (record.VOICE_RECORDING_AI_ACCESS !== undefined) {
            return isPermissionFlagGranted(record.VOICE_RECORDING_AI_ACCESS);
        }
        return isPermissionFlagGranted(record.voiceCalls);
    }
    return false;
}

export function hasOnlineSurveyPermissionFlag(permissions: unknown): boolean {
    if (!permissions) return false;
    if (Array.isArray(permissions)) {
        return permissions.includes('ONLINE_SURVEY_ACCESS');
    }
    if (typeof permissions === 'object') {
        const record = permissions as Record<string, unknown>;
        if (record.ONLINE_SURVEY_ACCESS !== undefined) {
            return isPermissionFlagGranted(record.ONLINE_SURVEY_ACCESS);
        }
        if (record.onlineSurveyAccess !== undefined) {
            return isPermissionFlagGranted(record.onlineSurveyAccess);
        }
    }
    return false;
}

export function hasSurveyAssignmentPermissionFlag(permissions: unknown): boolean {
    if (!permissions) return false;
    if (Array.isArray(permissions)) {
        return permissions.includes('SURVEY_ASSIGNMENT_ACCESS');
    }
    if (typeof permissions === 'object') {
        const record = permissions as Record<string, unknown>;
        if (record.SURVEY_ASSIGNMENT_ACCESS !== undefined) {
            return isPermissionFlagGranted(record.SURVEY_ASSIGNMENT_ACCESS);
        }
        if (record.surveyAssignmentAccess !== undefined) {
            return isPermissionFlagGranted(record.surveyAssignmentAccess);
        }
    }
    return false;
}

export function hasActiveVoiceAiAccess(user?: User | null): boolean {
    if (!user || user.status !== 'active') return false;
    if (user.role === 'admin') return true;
    return hasVoicePermissionFlag(user.permissions);
}
