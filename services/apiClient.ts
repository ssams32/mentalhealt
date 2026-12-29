import { User, Log, Referral, SuicideAttempterReferral, Note, ActivityLog, ActivityEntry, ActivityFilters, WebsiteReferralSummary,
    ExternalApiConfig, ExternalApiStatus, ExternalApiHistoryItem, ExternalApiTestResult, ExternalApiSyncJob, MailIntakeStatus, MailProviderId, MailProviderStatus,
    IntakeAssignmentInfo, IntakeAssignmentSettings, CaseMeetingOverview, CaseMeetingReportInput,
    ManualUpdateStatus, ManualUpdateTriggerResult
} from '../types';
import {
    classifyIncomingReferral,
    normalizeFullReferral,
    normalizeFullSuicideReferral,
    prepareReferralForUpdate,
    prepareSuicideReferralForUpdate,
    ReferralCompositeIndex,
    ReferralMatchKind,
    shouldDisplayUnnamedMailReferral,
} from '../utils/clientIdentity';

import {
    IspAchievementYearlyResponse,
    IspDetailLevel
} from '../components/caseAnalysis/types';

type SessionExpiredHandler = () => void;
let sessionExpiredHandler: SessionExpiredHandler | null = null;
let isSessionExpiredNotified = false;

export function registerSessionExpiredHandler(handler: SessionExpiredHandler) {
    sessionExpiredHandler = handler;
}

export function notifySessionExpired() {
    if (!isSessionExpiredNotified) {
        isSessionExpiredNotified = true;
        if (sessionExpiredHandler) {
            sessionExpiredHandler();
        }
    }
}

export const ANALYSIS_CURRENT_TIMEOUT_MS = 120_000;
export const ANALYSIS_UPLOAD_CHUNK_CHARS = 250_000;
export const ANALYSIS_SAVE_RETRY_DELAYS_MS = [800, 1600] as const;

export function splitUtf16SafeChunks(input: string, maxChars: number): string[] {
    const safeMax = Math.max(2, Math.floor(maxChars));
    if (input.length <= safeMax) return [input];
    const chunks: string[] = [];
    let start = 0;
    while (start < input.length) {
        let end = Math.min(start + safeMax, input.length);
        if (end < input.length && end > start + 1) {
            const lastCode = input.charCodeAt(end - 1);
            if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
                end -= 1;
            }
        }
        chunks.push(input.slice(start, end));
        start = end;
    }
    return chunks;
}

function isRetryableAnalysisSaveError(error: any): boolean {
    if (!error) return false;
    const status = error.status;
    if (
        status === 400 ||
        status === 401 ||
        status === 403 ||
        status === 404 ||
        status === 409 ||
        status === 413 ||
        status === 422
    ) {
        return false;
    }
    if (error.code === 'REQUEST_TIMEOUT' || error.name === 'TimeoutError') {
        return true;
    }
    if (status === undefined) {
        return true;
    }
    return status === 408 || status === 429 || status >= 500;
}

export interface ReferralNoteMetaEntry {
    referralId?: string;
    refNo?: string;
    clientId?: string;
    notes: Array<{ createdAt: string; author: string }>;
}

export function resetSessionExpiredGuard() {
    isSessionExpiredNotified = false;
}

/**
 * [ApiClient]
 * GAS 레거시를 탈피하고 시놀로지 나스(Port 8888) REST API와 직접 통신하는 현대적인 통신 모듈입니다.
 * 408 타임아웃 방지를 위한 지수 백오프 재시도 로직과 중앙집중형 에러 핸들링을 포함합니다.
 */
class ApiClient {
    private baseUrl = (import.meta as any)?.env?.VITE_API_BASE_URL || '/api';
    private loadingListeners: ((isLoading: boolean) => void)[] = [];
    private activeRequests = 0;
    private resourceVersions: Record<string, number> = {};
    private inflightGetRequests = new Map<string, Promise<any>>();

    private resolveVersionedStoreKey(url: string): string | null {
        const cleanPath = url.split('?')[0];
        if (cleanPath === '/budget/plans' || cleanPath.startsWith('/budget/plans/')) return '/budget/plans';
        if (cleanPath === '/budget/transactions' && !cleanPath.endsWith('/years')) return '/budget/transactions';
        if (cleanPath.startsWith('/budget/transactions/') && cleanPath !== '/budget/transactions/years') return '/budget/transactions';
        if (cleanPath === '/budget/metadata') return '/budget/metadata';
        if (cleanPath === '/budget/item-mappings') return '/budget/item-mappings';
        if (cleanPath === '/pcassets' || cleanPath.startsWith('/pcassets/')) return '/pcassets';
        return null;
    }

    getTrackedResourceVersion(resourceKey: string): number | undefined {
        return this.resourceVersions[resourceKey];
    }


    addLoadingListener(listener: (isLoading: boolean) => void) {
        this.loadingListeners.push(listener);
    }

    removeLoadingListener(listener: (isLoading: boolean) => void) {
        this.loadingListeners = this.loadingListeners.filter(l => l !== listener);
    }

    private notifyLoading(isLoading: boolean) {
        this.loadingListeners.forEach(l => l(isLoading));
    }

    private async wait(ms: number) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    private getAuthHeaders(): Record<string, string> {
        const headers: Record<string, string> = {};
        try {
            if (typeof window !== 'undefined' && window.sessionStorage) {
                const saved = window.sessionStorage.getItem('currentUser');
                if (saved) {
                    const user = JSON.parse(saved);
                    if (user?.id) headers['x-user-id'] = user.id;
                    if (user?.role) headers['x-user-role'] = user.role;
                    if (user?.team) headers['x-user-team'] = encodeURIComponent(user.team);
                }
            }
        } catch (ignore) {}
        return headers;
    }

    private isHeavyFullCollectionGet(url: string, method: string): boolean {
        if (method !== 'GET') return false;
        const [cleanPath, rawQuery = ''] = url.split('?');
        const params = new URLSearchParams(rawQuery);
        const view = params.get('view');
        if (cleanPath === '/referrals') {
            return view !== 'summary' && view !== 'notes-meta';
        }
        if (cleanPath === '/suicideattempters' || cleanPath === '/unregistered') {
            return view !== 'summary';
        }
        if (cleanPath === '/analysis/current') {
            return view !== 'case-meeting';
        }
        return false;
    }

    private async request<T>(url: string, options: RequestInit = {}, retryCount = 0, timeoutMs: number = 30000): Promise<T> {
        const method = (options.method || 'GET').toUpperCase();
        const canDedupGet = method === 'GET' && !options.signal && retryCount === 0;
        if (canDedupGet) {
            const auth = this.getAuthHeaders();
            const authKey = `${auth['x-user-id'] || ''}:${auth['x-user-role'] || ''}:${auth['x-user-team'] || ''}`;
            const dedupKey = `${authKey}::${this.baseUrl}${url}`;
            const existing = this.inflightGetRequests.get(dedupKey);
            if (existing) {
                return existing as Promise<T>;
            }
            const pending = this.executeRequest<T>(url, options, retryCount, timeoutMs);
            this.inflightGetRequests.set(dedupKey, pending);
            pending.finally(() => {
                if (this.inflightGetRequests.get(dedupKey) === pending) {
                    this.inflightGetRequests.delete(dedupKey);
                }
            }).catch(() => {});
            return pending;
        }
        return this.executeRequest<T>(url, options, retryCount, timeoutMs);
    }

    private async executeRequest<T>(url: string, options: RequestInit = {}, retryCount = 0, timeoutMs: number = 30000): Promise<T> {
        if (this.activeRequests === 0) this.notifyLoading(true);
        this.activeRequests++;

        let response: Response | null = null;
        const fullUrl = `${this.baseUrl}${url}`;
        const method = (options.method || 'GET').toUpperCase();
        let timedOutByClient = false;

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => {
                timedOutByClient = true;
                controller.abort();
            }, timeoutMs);
            const callerSignal = options.signal;
            const onCallerAbort = () => controller.abort();
            if (callerSignal) {
                if (callerSignal.aborted) controller.abort();
                else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
            }

            try {
                response = await fetch(fullUrl, {
                    credentials: 'include',
                    ...options,
                    headers: {
                        'Content-Type': 'application/json',
                        ...this.getAuthHeaders(),
                        ...options.headers,
                    },
                    signal: controller.signal
                });
            } catch (fetchErr: any) {
                if (timedOutByClient && !callerSignal?.aborted) {
                    const timeoutErr = new Error('요청 시간이 초과되었습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.') as any;
                    timeoutErr.name = 'TimeoutError';
                    timeoutErr.code = 'REQUEST_TIMEOUT';
                    throw timeoutErr;
                }
                throw fetchErr;
            } finally {
                clearTimeout(timeoutId);
                if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
            }

            const isIdempotent = method === 'GET' || Boolean(options.headers && (options.headers as any)['Idempotency-Key']);
            const maxRetries = this.isHeavyFullCollectionGet(url, method) ? 0 : 3;
            if (response.status === 408 && isIdempotent && retryCount < maxRetries) {
                console.warn(`[API] 408 Timeout detected on idempotent request. Retrying... (${retryCount + 1}/${maxRetries})`);
                this.activeRequests--;
                const delay = Math.pow(2, retryCount) * 1000 + Math.floor(Math.random() * 200);
                await this.wait(delay);
                return this.executeRequest<T>(url, options, retryCount + 1, timeoutMs);
            }

            if (!response.ok) {
                if (response.status === 401) {
                    const isAuthBypassUrl =
                        url === '/auth/login' ||
                        url === '/auth/logout' ||
                        url === '/auth/me' ||
                        url.startsWith('/suicide-share/public/');
                    if (!isAuthBypassUrl) {
                        notifySessionExpired();
                    }
                }

                let errorBody: any = null;
                try {
                    errorBody = await response.json();
                } catch (ignore) {}

                const structuredError = errorBody?.error;
                let errMsg: string;
                if (typeof structuredError === 'string') {
                    errMsg = structuredError;
                } else if (typeof structuredError?.message === 'string') {
                    errMsg = structuredError.message;
                } else if (typeof errorBody?.message === 'string') {
                    errMsg = errorBody.message;
                } else {
                    errMsg = `HTTP Error: ${response.status} ${response.statusText}`;
                }
                const err = new Error(errMsg) as any;
                err.status = response.status;
                err.code = structuredError?.code || errorBody?.code;
                err.serverItem = structuredError?.serverItem || errorBody?.serverItem;
                err.latestRecord = structuredError?.latestRecord || errorBody?.latestRecord;
                err.currentVersion = structuredError?.currentVersion || errorBody?.currentVersion;
                err.remainingAttempts = errorBody?.remainingAttempts;
                err.retryAfterSeconds = errorBody?.retryAfterSeconds;
                throw err;
            }

            const headerVersion = response.headers?.get?.('x-resource-version');
            const storeKey = this.resolveVersionedStoreKey(url);
            if (storeKey && headerVersion !== null && headerVersion !== undefined && headerVersion !== '') {
                const parsedHeaderVer = Number(headerVersion);
                if (Number.isFinite(parsedHeaderVer) && parsedHeaderVer > 0) {
                    this.resourceVersions[storeKey] = parsedHeaderVer;
                }
            }

            const data = await response.json();
            if (storeKey && data && typeof data === 'object' && !Array.isArray(data)) {
                const nextVer = Number((data as any).storeVersion ?? (data as any).version);
                if (Number.isFinite(nextVer) && nextVer > 0) {
                    this.resourceVersions[storeKey] = nextVer;
                }
            }
            return data as T;

        } catch (error: any) {
            console.error(`[API Error] ${options.method || 'GET'} ${fullUrl}:`, error);

            // "Failed to fetch" (서버 오프라인) 처리
            if (error instanceof TypeError && error.message === 'Failed to fetch') {
                throw new Error('서버 연결 실패: 백엔드 서버(Port 8889)가 실행 중인지 확인해주세요.');
            }

            throw error;
        } finally {
            this.activeRequests--;
            if (this.activeRequests === 0) this.notifyLoading(false);
        }
    }

    // --- 인터페이스 호환성 유지 메서드 ---

    // Users
    async getUsers(): Promise<User[]> { return this.request<User[]>('/users'); }

    // --- Org Settings (다센터 지원) ---
    async getSettingsStatus(): Promise<{ setupCompleted: boolean }> {
        return this.request<{ setupCompleted: boolean }>('/settings');
    }
    async getSettings(): Promise<any> { return this.request<any>('/settings'); }
    async updateSettings(settings: any): Promise<{ success: boolean; settings: any }> {
        return this.request<{ success: boolean; settings: any }>('/settings', { method: 'PUT', body: JSON.stringify(settings) });
    }
    async completeSetup(payload: any): Promise<{ success: boolean }> {
        return this.request<{ success: boolean }>('/setup', { method: 'POST', body: JSON.stringify(payload) });
    }
    async createUser(user: User): Promise<any> { return this.request('/users', { method: 'POST', body: JSON.stringify(user) }); }
    async updateUser(user: User): Promise<any> { return this.request('/users', { method: 'PUT', body: JSON.stringify(user) }); }
    async deleteUser(userId: string): Promise<any> { return this.request(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE' }); }
    async changeMyPassword(userId: string, oldPassword: string, newPassword: string): Promise<any> {
        return this.request('/users/change-password', { method: 'POST', body: JSON.stringify({ userId, oldPassword, newPassword }) });
    }
    async resetUserPassword(adminId: string, targetId: string, newPassword: string): Promise<any> {
        return this.request('/users/reset-password', { method: 'POST', body: JSON.stringify({ adminId, targetId, newPassword }) });
    }
    async importUsers(users: any[]): Promise<any> {
        return this.request('/users/import', { method: 'POST', body: JSON.stringify(users) });
    }
    async patchVoiceAccess(userId: string, granted: boolean): Promise<any> {
        return this.request(`/users/${encodeURIComponent(userId)}/voice-access`, {
            method: 'PATCH',
            body: JSON.stringify({ granted })
        });
    }
    async patchOnlineSurveyAccess(userId: string, granted: boolean): Promise<any> {
        return this.request(`/users/${encodeURIComponent(userId)}/online-survey-access`, {
            method: 'PATCH',
            body: JSON.stringify({ granted })
        });
    }
    async patchUserAssignedBusinesses(userId: string, assignedBusinesses: string[]): Promise<{ success: boolean; user: User }> {
        return this.request<{ success: boolean; user: User }>(`/users/${encodeURIComponent(userId)}/assigned-businesses`, {
            method: 'PATCH',
            body: JSON.stringify({ assignedBusinesses })
        });
    }

    // Referrals
    async getReferrals(params?: { team?: string; closureStatus?: string; registrationStatus?: string; view?: string }): Promise<Referral[]> {
        let query = '';
        if (params) {
            const searchParams = new URLSearchParams();
            if (params.team) searchParams.set('team', params.team);
            if (params.closureStatus) searchParams.set('closureStatus', params.closureStatus);
            if (params.registrationStatus) searchParams.set('registrationStatus', params.registrationStatus);
            if (params.view) searchParams.set('view', params.view);
            const qs = searchParams.toString();
            if (qs) query = `?${qs}`;
        }
        const isLightweightView = params?.view === 'summary' || params?.view === 'notes-meta';
        return this.request<Referral[]>(`/referrals${query}`, {}, 0, isLightweightView ? 30000 : ANALYSIS_CURRENT_TIMEOUT_MS);
    }

    async getReferralNotesMeta(): Promise<ReferralNoteMetaEntry[]> {
        return this.request<ReferralNoteMetaEntry[]>('/referrals?view=notes-meta');
    }

    async createReferral(referral: Partial<Referral>, idempotencyKey?: string): Promise<{ success: boolean; data: Referral }> {
        const headers: Record<string, string> = {};
        const effectiveKey = idempotencyKey || `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        headers['Idempotency-Key'] = effectiveKey;

        return this.request<{ success: boolean; data: Referral }>('/referrals', {
            method: 'POST',
            headers,
            body: JSON.stringify(referral)
        });
    }

    async deletePendingReferral(id: string): Promise<any> {
        return this.request(`/pending-referrals/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }

    async getDismissedPendingReferrals(): Promise<any[]> {
        return this.request<any[]>('/pending-referrals/dismissed');
    }

    async restorePendingReferral(id: string): Promise<{ success: boolean; item: any }> {
        return this.request(`/pending-referrals/${encodeURIComponent(id)}/restore`, { method: 'POST' });
    }

    async getReferral(id: string): Promise<Referral> {
        const record = await this.request<Referral>(`/referrals/${encodeURIComponent(id)}`);
        return normalizeFullReferral(record);
    }

    async updateReferral(referral: Partial<Referral>, idempotencyKey?: string): Promise<{ success: boolean; data: Referral }> {
        const sanitizedPayload = prepareReferralForUpdate(referral);
        const targetId = sanitizedPayload.referralId || sanitizedPayload.refNo || sanitizedPayload.clientId;
        const url = targetId ? `/referrals/${encodeURIComponent(targetId)}` : '/referrals';
        const headers: Record<string, string> = {};
        if (idempotencyKey) {
            headers['Idempotency-Key'] = idempotencyKey;
        }
        const res = await this.request<{ success: boolean; data: Referral }>(url, {
            method: 'PUT',
            headers,
            body: JSON.stringify(sanitizedPayload)
        });
        if (res && res.data) {
            return { ...res, data: normalizeFullReferral(res.data) };
        }
        return res;
    }

    async deleteReferral(id: string): Promise<any> {
        return this.request(`/referrals/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }

    async deleteReferralsBulk(ids: string[]): Promise<any> {
        return this.request('/referrals/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
    }

    async saveNotes(refNo: string, notes: any[], referralId?: string, idempotencyKey?: string, version?: number): Promise<{ success: boolean; data: Referral }> {
        const headers: Record<string, string> = {};
        if (idempotencyKey) {
            headers['Idempotency-Key'] = idempotencyKey;
        }
        return this.request<{ success: boolean; data: Referral }>('/saveNotes', {
            method: 'POST',
            headers,
            body: JSON.stringify({ refNo, notes, referralId, version })
        });
    }

    async getUnregistered(params?: { view?: 'summary' | 'full' }): Promise<Referral[]> {
        const isSummary = params?.view === 'summary';
        const query = isSummary ? '?view=summary' : '';
        return this.request<Referral[]>(`/unregistered${query}`, {}, 0, isSummary ? 30000 : ANALYSIS_CURRENT_TIMEOUT_MS);
    }
    async createUnregistered(data: Referral): Promise<{ success: boolean; data?: Referral; record?: Referral }> { return this.request('/unregistered', { method: 'POST', body: JSON.stringify(data) }); }
    async updateUnregistered(data: Referral): Promise<{ success: boolean; data?: Referral; record?: Referral }> {
        const sanitized = prepareReferralForUpdate(data);
        return this.request('/unregistered', { method: 'PUT', body: JSON.stringify(sanitized) });
    }
    async patchUnregistered(id: string, patch: Partial<Referral>): Promise<{ success: boolean; data?: Referral; record?: Referral }> {
        const sanitized = prepareReferralForUpdate(patch as Referral);
        return this.request(`/unregistered/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(sanitized) });
    }
    async deleteUnregistered(id: string): Promise<any> { return this.request(`/unregistered/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

    async getPendingReferrals(): Promise<any[]> {
        const rawData = await this.request<any[]>('/pending-referrals');
        return (rawData || []).map(item => ({
            ...item,
            id: item.id || item.externalIdx || `pend_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            name: item.source === 'mail' ? (item.name || '') : (item.name || item.SameName || item.requesterName || '이름 미입력'),
            phone: item.phone || item.agencyPhone || item.phoneNumber || '',
            age: item.age || '',
            gender: item.gender || '미상',
            createdAt: item.createdAt || new Date().toISOString()
        }));
    }

    async getPendingSuicideMailCandidates(): Promise<any[]> {
        const rawData = await this.request<any[]>('/pending-referrals/suicide-candidates');
        return (rawData || []).map(item => ({
            ...item,
            id: item.id || item.externalIdx || `pend_sa_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            name: item.name || '',
            phone: item.phone || item.agencyPhone || item.phoneNumber || '',
            age: item.age || '',
            gender: item.gender || '미상',
            createdAt: item.createdAt || new Date().toISOString()
        }));
    }

    // Website Referrals (External imhc.co.kr sync & 9월 notification)
    async getWebsiteReferralsSummary(): Promise<WebsiteReferralSummary> {
        return this.request<WebsiteReferralSummary>('/website-referrals/summary');
    }

    async syncWebsiteReferrals(): Promise<WebsiteReferralSummary> {
        return this.request<WebsiteReferralSummary>('/website-referrals/sync', {
            method: 'POST'
        });
    }

    async markWebsiteReferralsSeen(ids?: string[]): Promise<WebsiteReferralSummary> {
        return this.request<WebsiteReferralSummary>('/website-referrals/mark-seen', {
            method: 'POST',
            body: JSON.stringify({ ids })
        });
    }

    // Budget
    async getBudgetHierarchy(year: number): Promise<{ year: number; tree: any[]; sourceYear: number }> { return this.request(`/budget/hierarchy?year=${year}`); }
    async saveBudgetHierarchy(hierarchy: any[], year: number): Promise<any> { return this.request(`/budget/hierarchy?year=${year}`, { method: 'POST', body: JSON.stringify(hierarchy) }); }
    async getBudgetPlans(): Promise<Record<string, any>> { return this.request<Record<string, any>>('/budget/plans'); }
    async saveBudgetPlans(plans: Record<string, any>, expectedVersion?: number): Promise<any> {
        const headers: Record<string, string> = {};
        const resolvedVersion = expectedVersion ?? this.resourceVersions['/budget/plans'];
        if (resolvedVersion !== undefined) headers['X-Expected-Version'] = String(resolvedVersion);
        return this.request('/budget/plans', { method: 'POST', headers, body: JSON.stringify(plans) });
    }
    async patchBudgetPlan(key: string, plan: Record<string, any>, expectedVersion?: number): Promise<{ success: boolean; key: string; plan: any }> {
        const body = expectedVersion !== undefined && plan.version === undefined ? { ...plan, version: expectedVersion } : plan;
        return this.request(`/budget/plans/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(body) });
    }
    async getBudgetTransactions(
        year?: number,
        options?: { docType?: 'proposal' | 'resolution'; fallbackDocType?: 'proposal' | 'resolution' }
    ): Promise<any[]> {
        const params = new URLSearchParams();
        if (year !== undefined) params.set('year', String(year));
        if (options?.docType) params.set('docType', options.docType);
        if (options?.fallbackDocType) params.set('fallbackDocType', options.fallbackDocType);
        const query = params.toString();
        return this.request<any[]>(`/budget/transactions${query ? `?${query}` : ''}`);
    }
    async getBudgetTransactionYears(): Promise<{ years: number[]; countsByYear?: Record<string, number> }> {
        return this.request<{ years: number[]; countsByYear?: Record<string, number> }>('/budget/transactions/years');
    }
    async createBudgetTransaction(transaction: Record<string, any>): Promise<{ success: boolean; data: any }> {
        return this.request('/budget/transactions/item', {
            method: 'POST',
            body: JSON.stringify(transaction),
        });
    }
    async saveBudgetTransactions(transactions: any[], expectedVersion?: number): Promise<any> {
        const headers: Record<string, string> = {};
        const resolvedVersion = expectedVersion ?? this.resourceVersions['/budget/transactions'];
        if (resolvedVersion !== undefined) headers['X-Expected-Version'] = String(resolvedVersion);
        return this.request('/budget/transactions', { method: 'POST', headers, body: JSON.stringify(transactions) });
    }
    async updateBudgetTransaction(id: string, changes: Record<string, any>, expectedVersion?: number): Promise<{ success: boolean; data: any }> {
        const body = expectedVersion !== undefined && changes.version === undefined
            ? { ...changes, version: expectedVersion }
            : changes;
        return this.request(`/budget/transactions/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(body),
        });
    }
    async deleteBudgetTransaction(id: string): Promise<{ success: boolean }> {
        return this.request(`/budget/transactions/${encodeURIComponent(id)}`, {
            method: 'DELETE',
        });
    }
    async getBudgetMetadata(): Promise<any> { return this.request('/budget/metadata'); }
    async saveBudgetMetadata(metadata: any, expectedVersion?: number): Promise<any> {
        const headers: Record<string, string> = {};
        const resolvedVersion = expectedVersion ?? this.resourceVersions['/budget/metadata'];
        if (resolvedVersion !== undefined) headers['X-Expected-Version'] = String(resolvedVersion);
        return this.request('/budget/metadata', { method: 'POST', headers, body: JSON.stringify(metadata) });
    }
    async getBudgetItemMappings(): Promise<any> { return this.request('/budget/item-mappings'); }
    async saveBudgetItemMappings(mappings: any, expectedVersion?: number): Promise<any> {
        const headers: Record<string, string> = {};
        const resolvedVersion = expectedVersion ?? this.resourceVersions['/budget/item-mappings'];
        if (resolvedVersion !== undefined) headers['X-Expected-Version'] = String(resolvedVersion);
        return this.request('/budget/item-mappings', { method: 'PUT', headers, body: JSON.stringify(mappings) });
    }

    // Trash
    async getTrash(): Promise<any[]> { return this.request<any[]>('/trash'); }
    async restoreTrash(id: string): Promise<any> { return this.request('/trash/restore', { method: 'POST', body: JSON.stringify({ id }) }); }
    async permanentDelete(id: string): Promise<any> { return this.request(`/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }); }


    // Logs
    async getLogs(): Promise<Log[]> { return this.request<Log[]>('/logs'); }
    async logActivity(menu: string, action: string, details: string): Promise<any> {
        return this.request('/activity', { method: 'POST', body: JSON.stringify({ menu, action, details }) });
    }

    async getActivity(filters: ActivityFilters): Promise<{ total: number; entries: ActivityEntry[] }> {
        const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [k, String(v)]));
        return this.request(`/activity?${params}`);
    }

    async getSuicideAttempters(params?: { view?: 'summary' | 'full' }): Promise<SuicideAttempterReferral[]> {
        const isSummary = params?.view === 'summary';
        const query = isSummary ? '?view=summary' : '';
        return this.request<SuicideAttempterReferral[]>(`/suicideattempters${query}`, {}, 0, isSummary ? 30000 : ANALYSIS_CURRENT_TIMEOUT_MS);
    }
    async getSuicideAttempter(uid: string): Promise<SuicideAttempterReferral> {
        const record = await this.request<SuicideAttempterReferral>(`/suicideattempters/${encodeURIComponent(uid)}`);
        return normalizeFullSuicideReferral(record);
    }
    async getMyOpenSuicideWorkQueue(): Promise<SuicideAttempterReferral[]> { return this.request<SuicideAttempterReferral[]>('/suicideattempters/my-open-work-queue'); }
    async createSuicideAttempter(sa: SuicideAttempterReferral): Promise<{ success: boolean; record: SuicideAttempterReferral }> { return this.request('/suicideattempters', { method: 'POST', body: JSON.stringify(sa) }); }
    async updateSuicideAttempter(sa: SuicideAttempterReferral): Promise<{ success: boolean; record: SuicideAttempterReferral }> {
        const sanitized = prepareSuicideReferralForUpdate(sa);
        const res = await this.request<{ success: boolean; record: SuicideAttempterReferral }>('/suicideattempters', { method: 'PUT', body: JSON.stringify(sanitized) });
        if (res && res.record) {
            return { ...res, record: normalizeFullSuicideReferral(res.record) };
        }
        return res;
    }
    async patchSuicideAttempter(uid: string, patch: Partial<SuicideAttempterReferral>): Promise<{ success: boolean; record: SuicideAttempterReferral }> {
        const sanitized = prepareSuicideReferralForUpdate(patch);
        const res = await this.request<{ success: boolean; record: SuicideAttempterReferral }>(`/suicideattempters/${encodeURIComponent(uid)}`, { method: 'PATCH', body: JSON.stringify(sanitized) });
        if (res && res.record) {
            return { ...res, record: normalizeFullSuicideReferral(res.record) };
        }
        return res;
    }
    async deleteSuicideAttempter(id: string): Promise<any> { return this.request(`/suicideattempters/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
    async deleteSuicideAttemptersBulk(uids: string[]): Promise<any> { return this.request('/suicideattempters/bulk-delete', { method: 'POST', body: JSON.stringify({ uids }) }); }

    async getSuicideShareAdmin(): Promise<{
        success: boolean;
        enabled: boolean;
        hasPassword: boolean;
        token: string | null;
        expiresAt: string | null;
        isExpired: boolean;
        updatedAt: string | null;
    }> {
        return this.request('/suicide-share/admin');
    }

    async updateSuicideShareAdmin(payload: {
        enabled?: boolean;
        password?: string;
        regenerateToken?: boolean;
        expiresInDays?: number | null;
    }): Promise<{
        success: boolean;
        enabled: boolean;
        hasPassword: boolean;
        token: string | null;
        expiresAt: string | null;
        isExpired: boolean;
        updatedAt: string | null;
    }> {
        return this.request('/suicide-share/admin', {
            method: 'PUT',
            body: JSON.stringify(payload),
        });
    }

    async getSuicideSharePublicStatus(token: string): Promise<{
        success: boolean;
        active: boolean;
        orgName: string;
        orgShortName: string;
    }> {
        return this.request(`/suicide-share/public/${encodeURIComponent(token)}/status`);
    }

    async verifySuicideSharePassword(token: string, password: string): Promise<{
        success: boolean;
        shareSessionToken: string;
        expiresInMs: number;
    }> {
        return this.request(`/suicide-share/public/${encodeURIComponent(token)}/verify`, {
            method: 'POST',
            body: JSON.stringify({ password }),
        });
    }

    async getSuicideShareBootstrap(token: string, shareSessionToken: string): Promise<{
        success: boolean;
        orgName: string;
        orgShortName: string;
        suicideAccessScope: 'suicide_team' | 'all_staff';
        anonymizeDestroyedSuicide: boolean;
        regions: string[];
        eligibleUsers: Array<{ name: string; team: string }>;
        records: SuicideAttempterReferral[];
    }> {
        return this.request(`/suicide-share/public/${encodeURIComponent(token)}/bootstrap`, {
            headers: { 'x-suicide-share-session': shareSessionToken },
        });
    }

    async getSuicideShareRecord(token: string, shareSessionToken: string, uid: string): Promise<{
        success: boolean;
        record: SuicideAttempterReferral;
    }> {
        return this.request(
            `/suicide-share/public/${encodeURIComponent(token)}/records/${encodeURIComponent(uid)}`,
            { headers: { 'x-suicide-share-session': shareSessionToken } },
        );
    }

    async createSuicideShareRecord(
        token: string,
        shareSessionToken: string,
        record: Partial<SuicideAttempterReferral>,
    ): Promise<{ success: boolean; record: SuicideAttempterReferral }> {
        return this.request(`/suicide-share/public/${encodeURIComponent(token)}/records`, {
            method: 'POST',
            headers: { 'x-suicide-share-session': shareSessionToken },
            body: JSON.stringify(record),
        });
    }

    async patchSuicideShareRecord(
        token: string,
        shareSessionToken: string,
        uid: string,
        patch: Partial<SuicideAttempterReferral>,
    ): Promise<{ success: boolean; record: SuicideAttempterReferral }> {
        const sanitized = prepareSuicideReferralForUpdate(patch);
        return this.request(
            `/suicide-share/public/${encodeURIComponent(token)}/records/${encodeURIComponent(uid)}`,
            {
                method: 'PATCH',
                headers: { 'x-suicide-share-session': shareSessionToken },
                body: JSON.stringify(sanitized),
            },
        );
    }

    async getAnalysisCurrent(options?: { view?: 'full' | 'case-meeting'; timeoutMs?: number; signal?: AbortSignal }): Promise<any> {
        const query = options?.view === 'case-meeting' ? '?view=case-meeting' : '';
        const effectiveTimeoutMs = options?.timeoutMs ?? (options?.view === 'case-meeting' ? 30_000 : ANALYSIS_CURRENT_TIMEOUT_MS);
        return this.request(`/analysis/current${query}`, options?.signal ? { signal: options.signal } : {}, 0, effectiveTimeoutMs);
    }
    private async postAnalysisPayloadWithRetry(
        bodyPayload: Record<string, any>,
        retryDelaysMs: readonly number[],
        timeoutMs: number,
    ): Promise<any> {
        let attempt = 0;
        while (true) {
            try {
                return await this.request('/analysis/current', {
                    method: 'POST',
                    body: JSON.stringify(bodyPayload),
                }, 0, timeoutMs);
            } catch (err: any) {
                if (attempt < retryDelaysMs.length && isRetryableAnalysisSaveError(err)) {
                    const delayMs = retryDelaysMs[attempt];
                    attempt += 1;
                    await this.wait(delayMs);
                    continue;
                }
                throw err;
            }
        }
    }

    private async uploadAnalysisInChunks(
        serialized: string,
        chunkMaxChars: number,
        retryDelaysMs: readonly number[],
        timeoutMs: number,
    ): Promise<any> {
        const chunks = splitUtf16SafeChunks(serialized, chunkMaxChars);
        const uploadId = `ca_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        let lastResponse: any = { success: true };

        try {
            for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
                lastResponse = await this.postAnalysisPayloadWithRetry(
                    {
                        chunkUpload: {
                            uploadId,
                            chunkIndex,
                            totalChunks: chunks.length,
                            chunk: chunks[chunkIndex],
                        },
                    },
                    retryDelaysMs,
                    timeoutMs,
                );
            }
            return lastResponse;
        } catch (err) {
            this.request('/analysis/current', {
                method: 'POST',
                body: JSON.stringify({ chunkUpload: { uploadId, abort: true } }),
            }, 0, 10_000).catch(() => {});
            throw err;
        }
    }

    async saveAnalysisCurrent(
        data: any,
        options?: { chunkMaxChars?: number; retryDelaysMs?: readonly number[]; timeoutMs?: number },
    ): Promise<any> {
        const chunkMaxChars = options?.chunkMaxChars ?? ANALYSIS_UPLOAD_CHUNK_CHARS;
        const retryDelaysMs = options?.retryDelaysMs ?? ANALYSIS_SAVE_RETRY_DELAYS_MS;
        const timeoutMs = options?.timeoutMs ?? ANALYSIS_CURRENT_TIMEOUT_MS;

        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return this.postAnalysisPayloadWithRetry({ data }, [], timeoutMs);
        }

        const serialized = JSON.stringify(data);
        if (serialized.length <= chunkMaxChars) {
            try {
                return await this.postAnalysisPayloadWithRetry({ data }, retryDelaysMs, timeoutMs);
            } catch (err: any) {
                if (err?.status === 413 && serialized.length > 32_000) {
                    const fallbackChunkChars = Math.max(16_000, Math.floor(chunkMaxChars / 4));
                    return this.uploadAnalysisInChunks(serialized, fallbackChunkChars, retryDelaysMs, timeoutMs);
                }
                throw err;
            }
        }

        return this.uploadAnalysisInChunks(serialized, chunkMaxChars, retryDelaysMs, timeoutMs);
    }
    async addBriefingComment(memberKey: string, text: string): Promise<any> {
        return this.request('/analysis/briefing-comments', { method: 'POST', body: JSON.stringify({ memberKey, text }) });
    }
    async updateBriefingComment(memberKey: string, commentId: string, text: string): Promise<any> {
        return this.request('/analysis/briefing-comments', { method: 'PUT', body: JSON.stringify({ memberKey, commentId, text }) });
    }
    async deleteBriefingComment(memberKey: string, commentId: string): Promise<any> {
        return this.request('/analysis/briefing-comments', { method: 'DELETE', body: JSON.stringify({ memberKey, commentId }) });
    }
    async getISPAchievement(month: string): Promise<any> {
        return this.request(`/analysis/isp-achievement?month=${encodeURIComponent(month)}`);
    }

    async getISPAchievementYearly(
        year: string | number,
        options?: {
            detailLevel?: IspDetailLevel;
            signal?: AbortSignal;
        }
    ): Promise<IspAchievementYearlyResponse> {
        const detailLevel = options?.detailLevel || 'summary';
        const query = new URLSearchParams({
            year: String(year),
            detailLevel
        });

        return this.request<IspAchievementYearlyResponse>(`/analysis/isp-achievement-yearly?${query.toString()}`, {
            signal: options?.signal
        });
    }

    // Files
    async uploadFile(data: any): Promise<any> { return this.request('/upload', { method: 'POST', body: JSON.stringify(data) }); }
    async deleteFile(folder: string, fileId: string): Promise<any> {
        return this.request(`/deleteFile/${encodeURIComponent(folder)}/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
    }

    async syncRequest(
        incoming: any,
        existingReferrals: Referral[] | ReferralCompositeIndex<Referral>
    ): Promise<{ updated: boolean; alert: boolean; matchKind?: ReferralMatchKind; matchedRefNo?: string; error?: string }> {
        try {
            if (!incoming) {
                return { updated: false, alert: false };
            }
            if (!String(incoming.name || '').trim()) {
                if (shouldDisplayUnnamedMailReferral(incoming)) {
                    return { updated: false, alert: true };
                }
                console.warn('[Sync] 필수 데이터(이름)가 누락되어 비교를 건너뜁니다.');
                return { updated: false, alert: false };
            }
            const result = classifyIncomingReferral(incoming, existingReferrals || []);
            return {
                updated: false,
                alert: result.kind !== 'duplicate',
                matchKind: result.kind,
                matchedRefNo: result.match?.refNo,
            };
        } catch (error) {
            console.error('[Sync] Error during syncRequest:', error);
            return { updated: false, alert: true, error: String(error) };
        }
    }

    // ──────────────────────────────────────────────────────────
    // [Track A1 & A2] Authentication & Capability API
    // ──────────────────────────────────────────────────────────
    async login(username: string, password: string): Promise<{ success: boolean; user: User; passwordChangeRecommended?: boolean }> {
        return this.request<{ success: boolean; user: User; passwordChangeRecommended?: boolean }>('/auth/login', {
            method: 'POST',
            body: JSON.stringify({ username, password })
        });
    }

    async logout(): Promise<{ success: boolean; message: string }> {
        return this.request<{ success: boolean; message: string }>('/auth/logout', {
            method: 'POST'
        });
    }

    async getMe(): Promise<{ success: boolean; user: User }> {
        return this.request<{ success: boolean; user: User }>('/auth/me');
    }

    async getVoiceCapabilities(): Promise<{ success: boolean; user: User; capabilities: string[] }> {
        return this.request<{ success: boolean; user: User; capabilities: string[] }>('/auth/capabilities');
    }

    // ──────────────────────────────────────────────────────────
    // [Voice Calls] 상담/행정전화 관리 API
    // ──────────────────────────────────────────────────────────
    async getVoiceCalls(params?: {
        tab?: string;
        category?: string;
        assignment?: string;
        search?: string;
        startDate?: string;
        endDate?: string;
        department?: string;
    }): Promise<{ total: number; calls: any[] }> {
        const query = new URLSearchParams();
        if (params) {
            Object.entries(params).forEach(([k, v]) => {
                if (v !== undefined && v !== null && v !== '') query.append(k, String(v));
            });
        }
        const qs = query.toString() ? `?${query.toString()}` : '';
        return this.request<{ total: number; calls: any[] }>(`/voice-calls${qs}`);
    }

    async getVoiceCallStats(): Promise<{
        total: number;
        pendingClassification: number;
        administrative: number;
        individualCounseling: number;
        intakeCounseling: number;
        totalCounseling: number;
        unassigned: number;
        assigned: number;
        linkedToReferral: number;
    }> {
        return this.request('/voice-calls/stats');
    }

    async getVoiceCall(id: string): Promise<any> {
        return this.request(`/voice-calls/${id}`);
    }

    async classifyVoiceCall(id: string, data: {
        callRecordType: 'administrative_call' | 'individual_counseling' | 'intake_counseling';
        notes?: string;
        callerPhoneNumber?: string;
        clientName?: string;
    }): Promise<{ success: boolean; message: string; call: any }> {
        return this.request(`/voice-calls/${id}/classify`, {
            method: 'POST',
            body: JSON.stringify(data)
        });
    }

    async assignVoiceCall(id: string, data: {
        assignedDepartmentId?: string;
        assignedUserId?: string;
        assignedUserName?: string;
    }): Promise<{ success: boolean; message: string; call: any }> {
        return this.request(`/voice-calls/${id}/assign`, {
            method: 'POST',
            body: JSON.stringify(data)
        });
    }

    async linkVoiceCall(id: string, data: {
        referralId?: string;
        refNo?: string;
        clientId?: string;
        clientName?: string;
    }): Promise<{ success: boolean; message: string; call: any }> {
        return this.request(`/voice-calls/${id}/link`, {
            method: 'POST',
            body: JSON.stringify(data)
        });
    }

    async syncVoiceCalls(): Promise<{
        success: boolean;
        message: string;
        scanned: number;
        imported: number;
        skipped: number;
    }> {
        return this.request('/voice-calls/sync', {
            method: 'POST'
        });
    }

    async seedSampleVoiceCalls(): Promise<{
        success: boolean;
        message: string;
        count: number;
    }> {
        return this.request('/voice-calls/seed-samples', {
            method: 'POST'
        });
    }

    // ──────────────────────────────────────────────────────────
    // [Track B: Surveys] 온라인 설문 수신 및 관리 API
    // ──────────────────────────────────────────────────────────
    async getSurveyStatus(): Promise<any> {
        return this.request('/surveys/status');
    }

    async importOnlineSurveys(options?: number | { batchSize?: number; maxItems?: number }): Promise<{
        success: boolean;
        message: string;
        jobId?: string; // 202 비동기 잡 응답 (신규)
        summary?: {
            jobId?: string;
            batchId: string;
            discovered?: number;
            totalFetched: number;
            imported: number;
            reused?: number;
            duplicates: number;
            failed?: number;
            quarantined: number;
            acknowledged?: number;
            deleted?: number;
            skipped?: number;
            stopReason?: string;
            ackPending: number;
            deletePending: number;
        }; // 동기 완료 응답 (구버전 서버 호환용, 현재는 잡 폴링으로 수신)
    }> {
        const body = typeof options === 'number'
            ? { limit: options }
            : (options || {});
        return this.request('/surveys/import', {
            method: 'POST',
            body: JSON.stringify(body)
        });
    }

    async getSurveyReadiness(): Promise<{
        readiness: Record<'trackAUrlConfigured' | 'serviceAuthConfigured' | 'privateKeyReadableAndParseable' | 'workerIdConfigured', boolean>;
        mode: string;
    }> {
        return this.request('/surveys/readiness');
    }

    async getSurveySyncStatus(): Promise<{
        success: boolean;
        autoSyncEnabled: boolean;
        intervalMinutes: number;
        batchSize: number;
        maxItems: number;
        isRunning: boolean;
        lastSyncAt: string | null;
        lastResult: string | null;
        nextScheduledAt: string | null;
        lastImportedCount: number;
        lastFailedCount: number;
        manualJob?: {
            status: 'idle' | 'running' | 'completed' | 'failed';
            jobId: string | null;
            isRunning: boolean;
            startedAt: string | null;
            completedAt: string | null;
            summary: any | null;
            error: { code: string; message: string } | null;
        } | null;
    }> {
        return this.request('/surveys/sync-status');
    }

    async getSurveyImports(params?: {
        fromDate?: string;
        toDate?: string;
        sortBy?: string;
        statusFilter?: string;
        staffFilter?: string;
        campaignFilter?: string;
        q?: string;
    }): Promise<{ total: number; imports: any[] }> {
        const queryParams = new URLSearchParams();
        if (params) {
            if (params.fromDate) queryParams.set('fromDate', params.fromDate);
            if (params.toDate) queryParams.set('toDate', params.toDate);
            if (params.sortBy) queryParams.set('sortBy', params.sortBy);
            if (params.statusFilter) queryParams.set('statusFilter', params.statusFilter);
            if (params.staffFilter) queryParams.set('staffFilter', params.staffFilter);
            if (params.campaignFilter && params.campaignFilter !== 'all') queryParams.set('campaignFilter', params.campaignFilter);
            if (params.q) queryParams.set('q', params.q);
        }
        const qs = queryParams.toString();
        return this.request(`/surveys/imports${qs ? `?${qs}` : ''}`);
    }

    async getSurveySubmission(id: string): Promise<{ submission: any }> {
        return this.request(`/surveys/submissions/${id}`);
    }

    async retrySurveyDeletions(): Promise<{ success: boolean; result: { total: number; succeeded: number; failed: number } }> {
        return this.request('/surveys/retry-deletions', {
            method: 'POST'
        });
    }

    async getSurveyAssignableStaff(): Promise<{
        staff: Array<{
            id: string;
            name: string;
            team: string;
            role: string;
            pendingAssignmentCount?: number;
            myAssignedPendingCount?: number;
        }>
    }> {
        return this.request('/surveys/assignable-staff');
    }

    async assignSurveyStaff(id: string, payload: {
        assignedUserId: string;
        assignedDepartmentId?: string;
        assignmentPriority?: 'NORMAL' | 'PRIORITY_REVIEW' | 'IMMEDIATE_REVIEW';
        expectedVersion?: number;
        reason?: string;
    }): Promise<{ success: boolean; message: string; submission: any }> {
        return this.request(`/surveys/${id}/assign`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    async reassignSurveyStaff(id: string, payload: {
        assignedUserId: string;
        assignedDepartmentId?: string;
        assignmentPriority?: 'NORMAL' | 'PRIORITY_REVIEW' | 'IMMEDIATE_REVIEW';
        expectedVersion?: number;
        reason?: string;
    }): Promise<{ success: boolean; message: string; submission: any }> {
        return this.request(`/surveys/${id}/reassign`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    async bulkAssignSurveys(payload: {
        submissionIds: string[];
        targetUserId: string;
        mode?: 'unassigned-only' | 'include-reassignment';
        note?: string;
    }): Promise<{
        requested: number;
        assigned: number;
        reassigned: number;
        skipped: number;
        failed: number;
        results: Array<{ submissionId: string; status: 'ASSIGNED' | 'REASSIGNED' | 'SKIPPED' | 'FAILED'; reasonCode: string }>;
        bulkRequestId?: string;
    }> {
        return this.request('/surveys/bulk-assign', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    async unassignSurveyStaff(id: string, reason?: string): Promise<{ success: boolean; message: string; submission: any }> {
        return this.request(`/surveys/${id}/unassign`, {
            method: 'POST',
            body: JSON.stringify({ reason })
        });
    }

    async updateSurveyConsultationStatus(id: string, payload: {
        consultationStatus: string;
        note?: string;
    }): Promise<{ success: boolean; message: string; submission: any }> {
        return this.request(`/surveys/${id}/consultation-status`, {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    async getSurveyAssignmentHistory(id: string): Promise<{ history: any[] }> {
        return this.request(`/surveys/${id}/assignment-history`);
    }

    async getSurveyReferralDraft(id: string): Promise<{ success: boolean; isAlreadyRegistered?: boolean; existingReferralId?: string; refNo?: string; draft?: any }> {
        return this.request(`/surveys/submissions/${encodeURIComponent(id)}/referral-draft`);
    }

    async downloadSurveyExport(filters: Record<string, string> = {}): Promise<{ blob: Blob; filename: string }> {
        const queryParams = new URLSearchParams();
        Object.entries(filters).forEach(([k, v]) => {
            if (v && v !== 'all') queryParams.append(k, v);
        });
        const url = `${this.baseUrl}/surveys/export${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;

        const resp = await fetch(url, {
            credentials: 'include',
            headers: {
                ...this.getAuthHeaders()
            }
        });

        if (!resp.ok) {
            let errorMsg = `Export failed with HTTP ${resp.status}`;
            try {
                const errJson = await resp.json();
                errorMsg = errJson.error?.message || errJson.message || errorMsg;
            } catch (ignore) {}
            throw new Error(errorMsg);
        }

        const disposition = resp.headers.get('Content-Disposition');
        let filename = 'online-surveys.xlsx';
        if (disposition && disposition.includes('filename=')) {
            const match = disposition.match(/filename="?([^"]+)"?/);
            if (match && match[1]) filename = match[1];
        }

        const blob = await resp.blob();
        return { blob, filename };
    }

    async purgeDemoSurveysDryRun(reason: string = '더미 데이터 삭제 계획 확인'): Promise<{ success: boolean; plan: any }> {
        return this.request('/surveys/admin/purge-demo/dry-run', {
            method: 'POST',
            body: JSON.stringify({ reason })
        });
    }

    async purgeDemoSurveys(reason: string, confirmation: string): Promise<{ success: boolean; message: string; result: any }> {
        return this.request('/surveys/admin/purge-demo', {
            method: 'POST',
            body: JSON.stringify({ reason, confirmation })
        });
    }

    async deleteSurveySubmission(id: string, reason: string, confirmSubmissionId?: string): Promise<{ success: boolean; message: string; result: any }> {
        return this.request(`/surveys/admin/submissions/${id}`, {
            method: 'DELETE',
            body: JSON.stringify({ reason, confirmSubmissionId: confirmSubmissionId || id })
        });
    }

    async softDeleteSurveySubmission(id: string, reason: string, confirmSubmissionId?: string): Promise<{ success: boolean; message: string; result: any }> {
        return this.request(`/surveys/submissions/${id}/soft-delete`, {
            method: 'POST',
            body: JSON.stringify({ reason, confirmSubmissionId: confirmSubmissionId || id })
        });
    }

    async getTrashSurveySubmissions(): Promise<{ success: boolean; total: number; submissions: any[] }> {
        return this.request('/surveys/admin/trash');
    }

    async restoreSurveySubmission(id: string): Promise<{ success: boolean; message: string; submission: any }> {
        return this.request(`/surveys/admin/submissions/${id}/restore`, {
            method: 'POST'
        });
    }

    // ──────────────────────────────────────────────────────────
    // [Track B: Campaigns] 온라인 설문 캠페인 관리 API
    // ──────────────────────────────────────────────────────────
    async getSurveyCampaigns(): Promise<{
        total: number;
        campaigns: Array<{
            code: string;
            companyName: string;
            purpose: string | null;
            startsAt: string | null;
            endsAt: string | null;
            isActive: boolean;
            isRegistered: boolean;
            campaignRegistrationStatus: 'REGISTERED' | 'UNREGISTERED';
            receivedCount: number;
            pendingReviewCount: number;
            registeredReferralCount: number;
            completedCount: number;
            counts: {
                receivedCount: number;
                pendingReviewCount: number;
                registeredReferralCount: number;
                completedCount: number;
            };
        }>;
        unspecifiedCounts: {
            receivedCount: number;
            pendingReviewCount: number;
            registeredReferralCount: number;
            completedCount: number;
        };
        totalCounts: {
            receivedCount: number;
            pendingReviewCount: number;
            registeredReferralCount: number;
            completedCount: number;
        };
    }> {
        return this.request('/surveys/campaigns');
    }

    async createSurveyCampaign(payload: {
        code: string;
        companyName: string;
        purpose: string;
        startsAt?: string | null;
        endsAt?: string | null;
        isActive?: boolean;
        selectedAssessments?: string[];
    }): Promise<{ success: boolean; campaign: any }> {
        return this.request('/surveys/campaigns', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    async updateSurveyCampaign(code: string, payload: {
        companyName?: string;
        purpose?: string;
        startsAt?: string | null;
        endsAt?: string | null;
        isActive?: boolean;
        selectedAssessments?: string[];
    }): Promise<{ success: boolean; campaign: any }> {
        return this.request(`/surveys/campaigns/${encodeURIComponent(code)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
        });
    }

    // 접수 건 1건/복수 건의 캠페인 지정·변경 (관리자 전용). campaignCode=null이면 미지정(일반접수)으로 해제
    async bulkAssignSurveyCampaign(payload: {
        submissionIds: string[];
        campaignCode: string | null;
    }): Promise<{
        success: boolean;
        requested: number;
        updated: number;
        unchanged: number;
        skipped: number;
        notFound: number;
        campaignCode: string | null;
        campaign: { code: string; companyName: string | null } | null;
        results: Array<{
            submissionId: string;
            status: 'UPDATED' | 'UNCHANGED' | 'SKIPPED_DELETED' | 'NOT_FOUND';
            previousCampaignCode?: string | null;
            campaignCode?: string | null;
        }>;
    }> {
        return this.request('/surveys/bulk-campaign', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    // 접수 건 간편 일괄 삭제 (관리자 전용, 2단계 확인 — confirmText에 '삭제' 필수)
    // 의뢰로 전환된 건은 서버에서 자동 제외되어 skipped로 보고됨
    async bulkDeleteSurveySubmissions(payload: {
        submissionIds: string[];
        confirmText: string;
        reason?: string;
    }): Promise<{
        success: boolean;
        requested: number;
        deleted: number;
        skipped: number;
        failed: number;
        deletedFileCount: number;
        results: Array<{
            submissionId: string;
            status: 'DELETED' | 'SKIPPED_REFERRAL_LINKED' | 'ALREADY_DELETED' | 'NOT_FOUND' | 'FAILED';
            referralId?: string | null;
            refNo?: string | null;
            reasonCode?: string;
        }>;
    }> {
        return this.request('/surveys/bulk-delete', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
    }

    // ──────────────────────────────────────────────────────────
    // [Track B: Notifications] 사내 인앱 알림 API
    // ──────────────────────────────────────────────────────────
    async getInternalNotifications(params: { limit?: number; includeRead?: boolean } = {}): Promise<{ notifications: any[] }> {
        const query = new URLSearchParams();
        if (params.limit) query.append('limit', String(params.limit));
        if (params.includeRead !== undefined) query.append('includeRead', String(params.includeRead));
        const qs = query.toString();
        const res = await this.request<{ notifications: any[] }>(`/notifications${qs ? `?${qs}` : ''}`);
        return { notifications: (res.notifications || []).map(n => ({ ...n, id: n.notificationId, isRead: Boolean(n.readAt) })) };
    }

    async getUnreadNotificationCount(): Promise<{ unreadCount: number }> {
        return this.request('/notifications/unread-count');
    }

    async markNotificationAsRead(id: string): Promise<{ success: boolean; notification: any }> {
        return this.request(`/notifications/${id}/read`, {
            method: 'POST'
        });
    }

    async markAllNotificationsAsRead(): Promise<{ success: boolean; updatedCount: number }> {
        return this.request('/notifications/read-all', {
            method: 'POST'
        });
    }

    async dismissNotification(id: string): Promise<{ success: boolean }> {
        return this.request(`/notifications/${id}/dismiss`, {
            method: 'POST'
        });
    }

    // 호환성 유지용 빈 함수
    isAvailable(): boolean { return true; }

    // New referral assignment (team, then staff)
    async getIntakeAssignment(): Promise<IntakeAssignmentInfo> {
        return this.request<IntakeAssignmentInfo>('/intake-assignment/settings');
    }

    async saveIntakeAssignmentSettings(settings: IntakeAssignmentSettings): Promise<{ settings: IntakeAssignmentSettings }> {
        return this.request('/intake-assignment/settings', { method: 'PUT', body: JSON.stringify(settings) });
    }

    async assignPendingTeam(id: string, team: string | null): Promise<{ item: any }> {
        return this.request(`/intake-assignment/pending/${encodeURIComponent(id)}/team`, { method: 'PUT', body: JSON.stringify({ team }) });
    }

    async assignPendingStaff(id: string, userId: string | null): Promise<{ item: any }> {
        return this.request(`/intake-assignment/pending/${encodeURIComponent(id)}/staff`, { method: 'PUT', body: JSON.stringify({ userId }) });
    }

    async claimPendingSuicide(id: string): Promise<{ item: any }> {
        return this.request(`/intake-assignment/pending/${encodeURIComponent(id)}/claim`, { method: 'POST' });
    }

    async unclaimPendingSuicide(id: string): Promise<{ item: any }> {
        return this.request(`/intake-assignment/pending/${encodeURIComponent(id)}/unclaim`, { method: 'POST' });
    }

    async reassignPendingSuicide(id: string, userId: string | null): Promise<{ item: any }> {
        return this.request(`/intake-assignment/pending/${encodeURIComponent(id)}/reassign`, {
            method: 'POST',
            body: JSON.stringify({ userId }),
        });
    }

    // Case-meeting report (hand-entered parts, per month)
    async getCaseMeetingReport(month: string): Promise<{ report: CaseMeetingReportInput | null; carryOver: CaseMeetingOverview | null }> {
        return this.request(`/case-meeting-reports/${month}`);
    }

    async saveCaseMeetingReport(month: string, input: CaseMeetingReportInput): Promise<{ report: CaseMeetingReportInput }> {
        return this.request(`/case-meeting-reports/${month}`, { method: 'PUT', body: JSON.stringify(input) });
    }

    async patchCaseMeetingReport(month: string, patch: Partial<CaseMeetingReportInput>): Promise<{ report: CaseMeetingReportInput }> {
        return this.request(`/case-meeting-reports/${month}`, { method: 'PATCH', body: JSON.stringify(patch) });
    }

    async getMailIntakeEnabled(): Promise<{ enabled: boolean }> {
        return this.request<{ enabled: boolean }>('/mail-intake/enabled');
    }

    async refreshMailIntake(): Promise<{ ok: boolean; enabled: boolean; ran: boolean; shared?: boolean; throttled?: boolean; skipped?: string; fetched?: number; processed?: number }> {
        return this.request('/mail-intake/refresh', { method: 'POST' }, 0, 300000);
    }

    // Mail Intake Admin
    async getMailIntakeStatus(): Promise<MailIntakeStatus> {
        return this.request<MailIntakeStatus>('/mail-intake/status');
    }

    async saveMailIntakeEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
        return this.request<{ enabled: boolean }>('/mail-intake/settings', { method: 'PUT', body: JSON.stringify({ enabled }) });
    }

    async saveMailProvider(id: MailProviderId, settings: { enabled: boolean; folder: string }): Promise<MailProviderStatus> {
        return this.request<MailProviderStatus>(`/mail-intake/providers/${id}`, { method: 'PUT', body: JSON.stringify(settings) });
    }

    async saveGmailCredentials(credentials: { user: string; appPassword: string }): Promise<{ configured: boolean; account: string; source: 'ui' }> {
        return this.request(`/mail-intake/providers/gmail/credentials`, { method: 'PUT', body: JSON.stringify(credentials) });
    }

    async deleteGmailCredentials(): Promise<MailProviderStatus> {
        return this.request<MailProviderStatus>(`/mail-intake/providers/gmail/credentials`, { method: 'DELETE' });
    }

    async testMailProvider(id: MailProviderId): Promise<{ ok: boolean; messages?: number; error?: string }> {
        return this.request(`/mail-intake/providers/${id}/test`, { method: 'POST' }, 0, 60000);
    }

    async runMailIntake(): Promise<MailIntakeStatus['lastRun']> {
        return this.request(`/mail-intake/run`, { method: 'POST' }, 0, 300000);
    }

    // External API Admin
    async getExternalApiConfig(): Promise<ExternalApiConfig> {
        return this.request<ExternalApiConfig>('/external-api/config');
    }

    async saveExternalApiConfig(patch: Partial<ExternalApiConfig>): Promise<{ success: boolean; config: ExternalApiConfig }> {
        return this.request<{ success: boolean; config: ExternalApiConfig }>('/external-api/config', {
            method: 'PUT',
            body: JSON.stringify(patch)
        });
    }

    async registerExternalApiKey(key: string): Promise<{ success: boolean; keyPresent: boolean; keyFingerprint: string }> {
        return this.request<{ success: boolean; keyPresent: boolean; keyFingerprint: string }>('/external-api/key', {
            method: 'POST',
            body: JSON.stringify({ key })
        });
    }

    async deleteExternalApiKey(): Promise<{ success: boolean; keyPresent: boolean }> {
        return this.request<{ success: boolean; keyPresent: boolean }>('/external-api/key', {
            method: 'DELETE'
        });
    }

    async testExternalApiConnection(): Promise<ExternalApiTestResult> {
        return this.request<ExternalApiTestResult>('/external-api/test-connection', { method: 'POST' });
    }

    async getExternalApiStatus(): Promise<ExternalApiStatus> {
        return this.request<ExternalApiStatus>('/external-api/status');
    }

    async getExternalApiHistory(limit?: number): Promise<{ items: ExternalApiHistoryItem[]; total: number }> {
        const query = limit ? `?limit=${limit}` : '';
        return this.request<{ items: ExternalApiHistoryItem[]; total: number }>(`/external-api/history${query}`);
    }

    async triggerExternalApiSync(): Promise<{ success: boolean; jobId: string }> {
        return this.request<{ success: boolean; jobId: string }>('/external-api/sync', { method: 'POST' });
    }

    async getExternalApiSyncJob(jobId: string): Promise<ExternalApiSyncJob> {
        return this.request<ExternalApiSyncJob>(`/external-api/sync/${encodeURIComponent(jobId)}`);
    }

    async retryExternalApiHistoryItem(id: string): Promise<{ success: boolean }> {
        return this.request<{ success: boolean }>(`/external-api/retry/${encodeURIComponent(id)}`, { method: 'POST' });
    }

    async getManualUpdateStatus(): Promise<ManualUpdateStatus> {
        return this.request<ManualUpdateStatus>('/system/manual-update');
    }

    async triggerManualUpdate(): Promise<ManualUpdateTriggerResult> {
        return this.request<ManualUpdateTriggerResult>('/system/manual-update', { method: 'POST' }, 0, 25000);
    }

    async submitOcroFeedback(payload: { message: string; appVersion?: string }): Promise<{ ok: boolean; centerCode?: string }> {
        return this.request<{ ok: boolean; centerCode?: string }>('/ocro/feedback', {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    }
}

/**
 * [Campaign Link Helper]
 * Track A 설문 기본 URL과 캠페인 코드를 결합하여 배포 링크를 안전하게 생성합니다.
 * 센터별 설문 배포 주소(관리자 페이지 > 기관 설정)를 기반으로 생성하며,
 * 배포 주소가 미설정된 경우 빈 문자열을 반환합니다 (fail-closed).
 * 선택된 척도 목록(selectedAssessments)이 있으면 &scales= 파라미터를 추가합니다.
 * 예: ?c=CODE&scales=cape-15,ces-d (코드 순서대로 콤마 구분, URL 인코딩)
 */
export function buildCampaignDistributionUrl(campaignCode: string, surveyBaseUrl: string, selectedAssessments?: string[]): string {
    if (!campaignCode || typeof campaignCode !== 'string') return '';
    const cleanCode = campaignCode.trim().toUpperCase();
    if (!cleanCode) return '';
    const encoded = encodeURIComponent(cleanCode);

    let baseUrl = (surveyBaseUrl || '').trim();

    if (!baseUrl) return '';

    baseUrl = baseUrl.replace(/\/+$/, '');
    const separator = baseUrl.includes('?') ? '&' : '?';
    let url = `${baseUrl}${separator}c=${encoded}`;

    // 선택된 척도 목록이 있고 비어 있지 않으면 scales 파라미터 추가
    if (selectedAssessments && Array.isArray(selectedAssessments) && selectedAssessments.length > 0) {
        // 유효한 척도 코드만 필터링 (알려진 7개 척도)
        const validScales = ['phq-9', 'gad-7', 'isi-k', 'bepsi-k', 'sbq-r', 'cape-15', 'ces-d'];
        const filteredScales = selectedAssessments.filter(s => validScales.includes(s));
        if (filteredScales.length > 0) {
            const scalesParam = filteredScales.join(',');
            url += `&scales=${encodeURIComponent(scalesParam)}`;
        }
    }

    return url;
}

/**
 * [Campaign Label Helper]
 * 접수 항목의 캠페인 상태에 따른 레이블 및 스타일 분류를 반환합니다.
 */
export function getCampaignLabelInfo(item: {
    campaignCode?: string | null;
    campaignName?: string | null;
    campaignRegistrationStatus?: string | null;
}): {
    label: string;
    code: string | null;
    type: 'registered' | 'unregistered' | 'unspecified';
    isWarning: boolean;
} {
    const code = item?.campaignCode ? String(item.campaignCode).trim().toUpperCase() : null;
    if (!code) {
        return {
            label: '미지정',
            code: null,
            type: 'unspecified',
            isWarning: false
        };
    }

    if (item.campaignRegistrationStatus === 'UNREGISTERED') {
        return {
            label: '미등록 캠페인',
            code,
            type: 'unregistered',
            isWarning: true
        };
    }

    const companyName = item.campaignName && item.campaignName.trim() ? item.campaignName.trim() : code;
    return {
        label: companyName,
        code,
        type: 'registered',
        isWarning: false
    };
}

export { ApiClient };
export const apiClient = new ApiClient();
