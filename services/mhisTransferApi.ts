import { notifySessionExpired } from './apiClient';
import type {
    EnqueueMhisTransferRequest,
    LedgerType,
    MhisScheduleMode,
    MhisSyncStatusSummary,
    MhisTransferStatus,
} from '../types/mhisTransfer';

export class ApiConflictError extends Error {
    readonly status = 409;
    readonly code?: string;

    constructor(message: string, code?: string) {
        super(message);
        this.name = 'ApiConflictError';
        this.code = code;
    }
}

function getBaseUrl(): string {
    const envBase = (import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } })?.env
        ?.VITE_API_BASE_URL;
    return envBase || '/api';
}

function getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
            const saved = window.sessionStorage.getItem('currentUser');
            if (saved) {
                const user = JSON.parse(saved);
                if (user?.id) headers['x-user-id'] = String(user.id);
                if (user?.role) headers['x-user-role'] = String(user.role);
                if (user?.team) headers['x-user-team'] = encodeURIComponent(String(user.team));
            }
        }
    } catch {
        // Ignore storage read failure
    }
    return headers;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${getBaseUrl()}${path}`, {
        credentials: 'include',
        ...init,
        headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders(),
            ...(init?.headers ?? {}),
        },
    });

    if (res.status === 401) {
        notifySessionExpired();
    }

    if (res.status === 409) {
        const body = await res
            .json()
            .catch(() => ({ message: '이미 처리 중이거나 잠긴 행입니다.' }));
        throw new ApiConflictError(
            body.message ?? body.error ?? '이미 처리 중이거나 잠긴 행입니다.',
            body.code,
        );
    }

    if (!res.ok) {
        const body = await res.json().catch(() => ({ message: '요청 실패' }));
        const msg =
            typeof body?.error === 'string'
                ? body.error
                : (body?.error?.message ?? body?.message ?? `HTTP ${res.status}`);
        throw new Error(msg);
    }

    return res.json() as Promise<T>;
}

export const mhisTransferApi = {
    enqueue(payload: EnqueueMhisTransferRequest) {
        return requestJson<{ queueId: string; scheduledAt: string; status: MhisTransferStatus }>(
            '/mhis/queue',
            { method: 'POST', body: JSON.stringify(payload) },
        );
    },

    cancel(queueId: string) {
        return requestJson<{ ok: boolean }>(`/mhis/queue/${encodeURIComponent(queueId)}/cancel`, {
            method: 'POST',
        });
    },

    retryFailed(
        ledgerType: LedgerType,
        rowId: string,
        scheduleMode?: MhisScheduleMode,
        scheduledClockTime?: string,
    ) {
        return requestJson<{ queueId: string; scheduledAt: string }>('/mhis/rows/retry', {
            method: 'POST',
            body: JSON.stringify({ ledgerType, rowId, scheduleMode, scheduledClockTime }),
        });
    },

    resolveUncertain(
        ledgerType: LedgerType,
        rowId: string,
        decision: 'CONFIRM_SAVED' | 'UNLOCK_UNSAVED',
    ) {
        return requestJson<{ ok: boolean }>('/mhis/rows/resolve-uncertain', {
            method: 'POST',
            body: JSON.stringify({ ledgerType, rowId, decision }),
        });
    },

    getStatusSummary() {
        return requestJson<MhisSyncStatusSummary>('/mhis/status');
    },
};
