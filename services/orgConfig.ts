import {
    TEAM_CODES,
    TEAMS_CONFIG,
} from '../constants';
import type { ReportGroup } from '../utils/caseMeetingReport';

export interface OrgTeam {
    name: string;
    code: string;
    report?: ReportGroup;
}

export type BudgetDocType = 'proposal' | 'resolution';
export type SuicideAccessScope = 'suicide_team' | 'all_staff';

export function normalizeBudgetDocType(value: unknown): BudgetDocType {
    return value === 'resolution' ? 'resolution' : 'proposal';
}

export function normalizeSuicideAccessScope(value: unknown): SuicideAccessScope {
    return value === 'all_staff' ? 'all_staff' : 'suicide_team';
}

export function normalizeAnonymizeDestroyedSuicide(value: unknown): boolean {
    return value === true;
}

export function normalizeCaseMeetingAutoDetail(value: unknown): boolean {
    return value !== false;
}

export function normalizeCaseMeetingDetailTeams(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    }
    return result;
}

export interface OrgSettings {
    orgName: string;
    orgShortName: string;
    region: string;
    setupCompleted: boolean;
    teams: OrgTeam[];
    subTeams: string[];
    subTeamParent: string;
    subTeamReports: Record<string, ReportGroup>;
    caseMeetingAutoDetail: boolean;
    caseMeetingDetailTeams: string[];
    regions: string[];
    referralPaths: string[];
    surveyPublicUrl: string;
    ocroFeedbackUrl: string;
    ocroFeedbackConfigured: boolean;
    homeWorkQueueVisible: boolean;
    budgetDocType: BudgetDocType;
    notificationEmail: string;
    suicideAccessScope: SuicideAccessScope;
    anonymizeDestroyedSuicide: boolean;
}

export const DEFAULT_TEAMS: OrgTeam[] = [
    { name: '증진팀', code: 'JJ' },
    { name: '회복팀', code: 'HB' },
    { name: '자살예방센터', code: 'JY' },
    { name: '아동청소년', code: 'AC' },
];

export const DEFAULT_REFERRAL_PATHS: string[] = [
    '가족',
    '경찰서',
    '소방',
    '의료기관',
    '기타',
    '본인',
    '읍면동 행정복지센터',
    '의뢰기관',
    '정신보건기관',
    '보건소',
    '지역사회복지관',
    '지인',
    '게이트키퍼',
];

export const DEFAULT_SETTINGS: OrgSettings = {
    orgName: '',
    orgShortName: '',
    region: '',
    setupCompleted: true,
    teams: DEFAULT_TEAMS.map((t) => ({ ...t })),
    subTeams: [],
    subTeamParent: '',
    subTeamReports: {},
    caseMeetingAutoDetail: true,
    caseMeetingDetailTeams: [],
    regions: [],
    referralPaths: [...DEFAULT_REFERRAL_PATHS],
    surveyPublicUrl: '',
    ocroFeedbackUrl: '',
    ocroFeedbackConfigured: false,
    homeWorkQueueVisible: true,
    budgetDocType: 'proposal',
    notificationEmail: '',
    suicideAccessScope: 'suicide_team',
    anonymizeDestroyedSuicide: false,
};

let cache: OrgSettings | null = null;
let initPromise: Promise<OrgSettings> | null = null;
type OrgConfigListener = (settings: OrgSettings) => void;
const listeners = new Set<OrgConfigListener>();

export function subscribeOrgConfig(listener: OrgConfigListener): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function notifyOrgConfigListeners(next: OrgSettings): void {
    listeners.forEach((fn) => {
        try {
            fn(next);
        } catch {}
    });
}

export function sanitizeOrgSettings(raw: any): OrgSettings | null {
    if (!raw || typeof raw !== 'object') return null;
    const pubName = typeof raw.orgName === 'string' && raw.orgName.trim()
        ? raw.orgName.trim() : DEFAULT_SETTINGS.orgName;
    const pubShort = typeof raw.orgShortName === 'string' && raw.orgShortName.trim()
        ? raw.orgShortName.trim() : DEFAULT_SETTINGS.orgShortName;
    const teams = Array.isArray(raw.teams) && raw.teams.length > 0
        ? raw.teams.filter((t: any) => t && t.name).map((t: any) => ({ name: String(t.name), code: String(t.code || 'ET'), report: (t.report ?? '') as ReportGroup }))
        : null;
    const ocroFeedbackUrl = typeof raw.ocroFeedbackUrl === 'string' ? raw.ocroFeedbackUrl.trim() : '';
    const ocroFeedbackConfigured = typeof raw.ocroFeedbackConfigured === 'boolean'
        ? raw.ocroFeedbackConfigured
        : Boolean(ocroFeedbackUrl);
    if (!teams) {
        return {
            ...DEFAULT_SETTINGS,
            orgName: pubName,
            orgShortName: pubShort,
            teams: DEFAULT_SETTINGS.teams.map((t) => ({ ...t })),
            subTeams: [...DEFAULT_SETTINGS.subTeams],
            regions: [...DEFAULT_SETTINGS.regions],
            referralPaths: [...DEFAULT_SETTINGS.referralPaths],
            setupCompleted: raw.setupCompleted !== false,
            ocroFeedbackUrl,
            ocroFeedbackConfigured,
            budgetDocType: normalizeBudgetDocType(raw.budgetDocType),
            notificationEmail: typeof raw.notificationEmail === 'string' ? raw.notificationEmail.trim() : '',
            suicideAccessScope: normalizeSuicideAccessScope(raw.suicideAccessScope),
            anonymizeDestroyedSuicide: normalizeAnonymizeDestroyedSuicide(raw.anonymizeDestroyedSuicide),
            caseMeetingAutoDetail: normalizeCaseMeetingAutoDetail(raw.caseMeetingAutoDetail),
            caseMeetingDetailTeams: normalizeCaseMeetingDetailTeams(raw.caseMeetingDetailTeams),
        };
    }
    return {
        orgName: typeof raw.orgName === 'string' && raw.orgName.trim() ? raw.orgName.trim() : DEFAULT_SETTINGS.orgName,
        orgShortName: typeof raw.orgShortName === 'string' && raw.orgShortName.trim() ? raw.orgShortName.trim() : DEFAULT_SETTINGS.orgShortName,
        region: String(raw.region || ''),
        setupCompleted: raw.setupCompleted !== false,
        teams,
        subTeams: Array.isArray(raw.subTeams) ? raw.subTeams.map(String) : [...DEFAULT_SETTINGS.subTeams],
        subTeamParent: typeof raw.subTeamParent === 'string' ? raw.subTeamParent.trim() : DEFAULT_SETTINGS.subTeamParent,
        subTeamReports: raw.subTeamReports && typeof raw.subTeamReports === 'object' ? raw.subTeamReports : {},
        caseMeetingAutoDetail: normalizeCaseMeetingAutoDetail(raw.caseMeetingAutoDetail),
        caseMeetingDetailTeams: normalizeCaseMeetingDetailTeams(raw.caseMeetingDetailTeams),
        regions: Array.isArray(raw.regions) && raw.regions.length > 0 ? raw.regions.map(String) : [...DEFAULT_SETTINGS.regions],
        referralPaths: Array.isArray(raw.referralPaths) && raw.referralPaths.length > 0 ? raw.referralPaths.map(String) : [...DEFAULT_SETTINGS.referralPaths],
        surveyPublicUrl: typeof raw.surveyPublicUrl === 'string' ? raw.surveyPublicUrl.trim() : '',
        ocroFeedbackUrl,
        ocroFeedbackConfigured,
        homeWorkQueueVisible: raw.homeWorkQueueVisible !== false,
        budgetDocType: normalizeBudgetDocType(raw.budgetDocType),
        notificationEmail: typeof raw.notificationEmail === 'string' ? raw.notificationEmail.trim() : '',
        suicideAccessScope: normalizeSuicideAccessScope(raw.suicideAccessScope),
        anonymizeDestroyedSuicide: normalizeAnonymizeDestroyedSuicide(raw.anonymizeDestroyedSuicide),
    };
}

function getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    try {
        const saved = window.sessionStorage.getItem('currentUser');
        if (saved) {
            const user = JSON.parse(saved);
            if (user?.id) headers['x-user-id'] = user.id;
            if (user?.role) headers['x-user-role'] = user.role;
        }
    } catch { /* 무시 */ }
    return headers;
}

/** 앱 부팅 시 1회 호출. 실패해도 폴백 기본값으로 동작. */
export function initOrgConfig(): Promise<OrgSettings> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
        try {
            const base = (import.meta as any).env?.VITE_API_BASE_URL || '/api';
            const res = await fetch(`${base}/settings`, { headers: getAuthHeaders() });
            if (res.ok) {
                const data = await res.json();
                const clean = sanitizeOrgSettings(data);
                if (clean) {
                    cache = clean;
                    notifyOrgConfigListeners(clean);
                    return clean;
                }
            }
        } catch { /* 폴백 */ }
        cache = { ...DEFAULT_SETTINGS };
        notifyOrgConfigListeners(cache);
        return cache;
    })();
    return initPromise;
}

/** 설정 강제 새로고침 (관리자 설정 변경 후) */
export async function refreshOrgConfig(): Promise<OrgSettings> {
    initPromise = null;
    cache = null;
    _teams = _subTeams = _regions = _paths = null;
    _teamsConfig = null;
    _teamsFor = _subTeamsFor = _regionsFor = _pathsFor = _teamsConfigFor = null;
    return initOrgConfig();
}

/** 이 센터의 Track A 설문 배포 주소. 관리자 페이지 > 기관 설정에서 입력하며, 없으면 빈 문자열. */
export function getSurveyPublicUrl(): string {
    return getOrgConfig().surveyPublicUrl;
}

export function getOcroFeedbackUrl(): string {
    return getOrgConfig().ocroFeedbackUrl;
}

export function isOcroFeedbackConfigured(): boolean {
    const cfg = getOrgConfig();
    return cfg.ocroFeedbackConfigured || Boolean(cfg.ocroFeedbackUrl);
}

/** 동기 조회. initOrgConfig() 이전에 호출되면 폴백 기본값 반환. */
export function getOrgConfig(): OrgSettings {
    return cache || DEFAULT_SETTINGS;
}

export function getOrgName(): string {
    return getOrgConfig().orgName;
}

export function getOrgShortName(): string {
    return getOrgConfig().orgShortName;
}

/** 팀 이름 목록 (기존 MAIN_TEAMS 대체). 동일 설정에 대해 안정적 참조 반환. */
let _teams: string[] | null = null;
let _teamsFor: OrgSettings | null = null;
export function getTeams(): string[] {
    const cfg = getOrgConfig();
    if (_teamsFor !== cfg || !_teams) {
        _teams = cfg.teams.map((t) => t.name);
        _teamsFor = cfg;
    }
    return _teams;
}

/** 팀 코드 조회 (기존 TEAM_CODES[team] || 'ET' 대체) */
export function getTeamCode(teamName: string): string {
    const t = getOrgConfig().teams.find((x) => x.name === teamName);
    if (t && t.code) return t.code;
    return (TEAM_CODES as Record<string, string>)[teamName] || 'ET';
}

/** 팀별 아이콘/타이틀 설정 (기존 TEAMS_CONFIG 대체). 신규 팀은 기본 아이콘. 안정적 참조 반환. */
let _teamsConfig: Record<string, { title: string; icon: string }> | null = null;
let _teamsConfigFor: OrgSettings | null = null;
export function getTeamsConfig(): Record<string, { title: string; icon: string }> {
    const cfg = getOrgConfig();
    if (_teamsConfigFor !== cfg || !_teamsConfig) {
        const built: Record<string, { title: string; icon: string }> = {};
        for (const t of cfg.teams) {
            const legacy = (TEAMS_CONFIG as Record<string, { title: string; icon: string }>)[t.name];
            built[t.name] = { title: t.name, icon: legacy?.icon || 'fa-users' };
        }
        _teamsConfig = built;
        _teamsConfigFor = cfg;
    }
    return _teamsConfig;
}

/** 세부팀을 사용하는 팀 이름 (기존 '남부분소' 하드코딩 대체) */
export function getSubTeamParent(): string {
    return getOrgConfig().subTeamParent;
}

/** 특정 팀의 세부팀 목록. 해당 팀이 아니면 빈 배열. */
export function getSubTeamsFor(teamName: string): string[] {
    const cfg = getOrgConfig();
    if (teamName && teamName === cfg.subTeamParent) return getSubTeams();
    return [];
}
let _subTeams: string[] | null = null;
let _subTeamsFor: OrgSettings | null = null;
export function getSubTeams(): string[] {
    const cfg = getOrgConfig();
    if (_subTeamsFor !== cfg || !_subTeams) {
        _subTeams = [...cfg.subTeams];
        _subTeamsFor = cfg;
    }
    return _subTeams;
}

/** 지역 목록 (기존 ICHEON_REGIONS 대체). 안정적 참조 반환. */
let _regions: string[] | null = null;
let _regionsFor: OrgSettings | null = null;
export function getRegions(): string[] {
    const cfg = getOrgConfig();
    if (_regionsFor !== cfg || !_regions) {
        _regions = [...cfg.regions];
        _regionsFor = cfg;
    }
    return _regions;
}

/** 의뢰경로 목록 (기존 REFERRAL_PATH_OPTIONS 대체). 안정적 참조 반환. */
let _paths: string[] | null = null;
let _pathsFor: OrgSettings | null = null;
export function getReferralPaths(): string[] {
    const cfg = getOrgConfig();
    if (_pathsFor !== cfg || !_paths) {
        _paths = [...cfg.referralPaths];
        _pathsFor = cfg;
    }
    return _paths;
}

export function getBudgetDocType(): BudgetDocType {
    return getOrgConfig().budgetDocType;
}

export function getSuicideAccessScope(): SuicideAccessScope {
    return normalizeSuicideAccessScope(getOrgConfig().suicideAccessScope);
}

export function getAnonymizeDestroyedSuicide(): boolean {
    return normalizeAnonymizeDestroyedSuicide(getOrgConfig().anonymizeDestroyedSuicide);
}

/** 초기 설정 완료 여부 */
export function isSetupCompleted(): boolean {
    return getOrgConfig().setupCompleted;
}
