import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { transpileGraph } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMiniDom() {
    class MiniIFrame {}
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag.toUpperCase() : undefined;
            this._rawTag = this.nodeType === 1 ? tag : undefined;
            this.namespaceURI = ns || 'http://www.w3.org/2000/svg';
            if (!ns) this.namespaceURI = 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this._listeners = new Map();
            this.value = '';
        }
        get children() {
            return this.childNodes.filter(c => c.nodeType === 1);
        }
        get firstChild() {
            return this.childNodes[0] || null;
        }
        get nextSibling() {
            if (!this.parentNode) return null;
            const i = this.parentNode.childNodes.indexOf(this);
            return this.parentNode.childNodes[i + 1] || null;
        }
        set textContent(v) {
            this.childNodes = [];
            if (this.nodeType === 3) {
                this._text = String(v ?? '');
            } else if (v !== '' && v != null) {
                const t = new MiniNode('#text');
                t._text = String(v);
                t.ownerDocument = this.ownerDocument;
                this.appendChild(t);
            }
        }
        get textContent() {
            return this.nodeType === 3 ? this._text : this.childNodes.map(c => c.textContent).join('');
        }
        set nodeValue(v) {
            this._text = String(v ?? '');
        }
        get nodeValue() {
            return this._text;
        }
        appendChild(child) {
            if (child.parentNode) child.parentNode.removeChild(child);
            child.parentNode = this;
            this.childNodes.push(child);
            return child;
        }
        insertBefore(child, ref) {
            if (!ref) return this.appendChild(child);
            if (child.parentNode) child.parentNode.removeChild(child);
            const i = this.childNodes.indexOf(ref);
            child.parentNode = this;
            if (i === -1) this.childNodes.push(child);
            else this.childNodes.splice(i, 0, child);
            return child;
        }
        removeChild(child) {
            const i = this.childNodes.indexOf(child);
            if (i !== -1) {
                this.childNodes.splice(i, 1);
                child.parentNode = null;
            }
            return child;
        }
        setAttribute(k, v) {
            this.attributes.set(k, String(v));
        }
        setAttributeNS(_ns, k, v) {
            this.attributes.set(k, String(v));
        }
        removeAttribute(k) {
            this.attributes.delete(k);
        }
        getAttribute(k) {
            return this.attributes.get(k) ?? null;
        }
        hasAttribute(k) {
            return this.attributes.has(k);
        }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            if (!this._listeners.has(type)) return;
            this._listeners.set(type, this._listeners.get(type).filter(f => f !== fn));
        }
        getElementsByTagName(tag) {
            const upper = tag.toUpperCase();
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    if (upper === '*' || c.tagName === upper) out.push(c);
                    out.push(...c.getElementsByTagName(tag));
                }
            }
            return out;
        }
        querySelectorAll(tag) {
            return this.getElementsByTagName(tag);
        }
    }

    const keys = [
        'window',
        'document',
        'sessionStorage',
        'localStorage',
        'HTMLIFrameElement',
        'SVGElement',
        'HTMLElement',
        'Element',
        'Node',
        'ResizeObserver',
        'IS_REACT_ACT_ENVIRONMENT',
    ];
    const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

    const makeStorage = () => {
        const store = new Map();
        return {
            getItem: k => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(String(k), String(v)),
            removeItem: k => store.delete(String(k)),
            clear: () => store.clear(),
            key: i => [...store.keys()][i] ?? null,
            get length() {
                return store.size;
            },
        };
    };
    const sessionStorage = makeStorage();
    const localStorage = makeStorage();

    const doc = {
        nodeType: 9,
        title: '',
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        defaultView: null,
        createElement(t) {
            const n = new MiniNode(t);
            n.ownerDocument = doc;
            return n;
        },
        createElementNS(ns, t) {
            const n = new MiniNode(t, ns);
            n.ownerDocument = doc;
            return n;
        },
        createTextNode(v) {
            const n = new MiniNode('#text');
            n._text = String(v);
            n.ownerDocument = doc;
            return n;
        },
        createComment(v) {
            const n = new MiniNode('#comment');
            n._text = String(v);
            n.ownerDocument = doc;
            return n;
        },
        getElementById(id) {
            return doc.body.getElementsByTagName('*').find(el => el.getAttribute('id') === id) || null;
        },
        addEventListener() {},
        removeEventListener() {},
    };
    doc.body.ownerDocument = doc;
    doc.documentElement.ownerDocument = doc;

    const activeTimers = new Set();
    const activeIntervals = new Set();
    const win = {
        document: doc,
        sessionStorage,
        localStorage,
        HTMLIFrameElement: MiniIFrame,
        location: {
            hostname: '127.0.0.1',
            origin: 'http://127.0.0.1',
            pathname: '/',
            search: '',
            hash: '',
            reload() {},
        },
        history: { replaceState() {} },
        navigator: { userAgent: 'node' },
        confirm: () => true,
        setTimeout: (fn, ms) => {
            const id = globalThis.setTimeout(() => {
                activeTimers.delete(id);
                fn();
            }, ms);
            activeTimers.add(id);
            return id;
        },
        clearTimeout: id => {
            activeTimers.delete(id);
            globalThis.clearTimeout(id);
        },
        setInterval: (fn, ms) => {
            const id = globalThis.setInterval(fn, ms);
            activeIntervals.add(id);
            return id;
        },
        clearInterval: id => {
            activeIntervals.delete(id);
            globalThis.clearInterval(id);
        },
        addEventListener() {},
        removeEventListener() {},
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
    };
    doc.defaultView = win;

    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLIFrameElement', { value: MiniIFrame, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'SVGElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Node', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'ResizeObserver', {
        value: class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
        configurable: true,
        writable: true,
    });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });

    return {
        doc,
        win,
        sessionStorage,
        restore() {
            for (const id of activeTimers) {
                globalThis.clearTimeout(id);
            }
            activeTimers.clear();
            for (const id of activeIntervals) {
                globalThis.clearInterval(id);
            }
            activeIntervals.clear();
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

function getReactProps(node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps$'));
    return key ? node[key] : null;
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise(r => setTimeout(r, 120));
    }
    throw new Error(`Server at ${baseUrl} did not become healthy`);
}

function buildSynthetic23MbAnalysis({ marker, targetMinBytes = Math.ceil(22.7 * 1024 * 1024), includeComments = false }) {
    const sessionBlock = `[${marker}] 가짜 심층 상담 기록 본문 데이터 `.repeat(320);
    const sessionsPerMember = 8;
    const memberCount = 260;

    const counselorNames = ['김○○', '이○○', '박○○'];
    const departments = ['증진팀', '회복팀', '자살예방센터'];

    const counselorPerformance = counselorNames.map((counselorName, idx) => ({
        counselorName,
        department: departments[idx],
        types: { inOffice: 40, visit: 30, online: 0, emergency: 2, phone: 60, message: 0, other: 0 },
        totalSessions: 132,
        totalEmergency: 2,
        totalGeneral: 132,
        faceToFaceSessions: [],
        allSessions: [],
    }));

    const memberPerformance = [];
    const ispPlans = [];
    const briefingMembers = [];

    for (let i = 1; i <= memberCount; i++) {
        const regNo = `2026${String(i).padStart(4, '0')}`;
        const memberName = `${counselorNames[i % 3]}${i}`;
        const counselor = counselorNames[i % 3];
        const dept = departments[i % 3];
        const detailedSessions = [];
        const briefingSessions = [];

        for (let s = 1; s <= sessionsPerMember; s++) {
            const date = `2026-11-${String((s % 28) + 1).padStart(2, '0')}`;
            detailedSessions.push({
                date,
                month: 11,
                year: 2026,
                type: s % 2 === 0 ? '방문' : '전화',
                category: 'individual',
                counselor,
                content: sessionBlock,
            });
            briefingSessions.push({
                date,
                category: 'individual',
                type: s % 2 === 0 ? 'visit' : 'phone',
                rawType: s % 2 === 0 ? '방문' : '전화',
                counselor,
                emergency: false,
                absent: false,
                topic: '정기 모니터링',
                problemArea: '정서관리',
                needItem: '증상관리',
                content: sessionBlock,
            });
        }

        counselorPerformance[i % 3].allSessions.push({
            date: '2026-11-10',
            type: 'visit',
            category: 'individual',
            memberName,
            content: sessionBlock,
        });

        memberPerformance.push({
            memberName,
            registrationNo: regNo,
            counselorName: counselor,
            department: dept,
            totalSessions: sessionsPerMember,
            detailedSessions,
        });

        ispPlans.push({
            registrationNo: regNo,
            normalizedRegistrationNo: regNo,
            memberName,
            registrant: counselor,
            establishedDate: '2026-01-15',
            managementCategory: '집중관리',
            ispResultText: `[${marker}] 가짜 ISP 수립 결과 요약 `.repeat(40),
        });

        briefingMembers.push({
            memberName,
            normalizedName: memberName,
            registrationNo: regNo,
            normalizedRegistrationNo: regNo,
            mainCounselor: counselor,
            department: dept,
            sessions: briefingSessions,
        });
    }

    const payload = {
        counselorPerformance,
        memberPerformance,
        ispExpiringMembers: [],
        ispPlans,
        briefingMembers,
        deregisteredRegNos: [],
        registrations: [
            {
                assignee: '김○○',
                name: '박○○',
                gender: '여성',
                program: '중증정신질환사업',
                birthDate: '1990-01-01',
                registeredDate: '2026-02-01',
                diagnosis: '우울증',
            },
        ],
        caseMeeting: {
            contacts: {
                '2026-11': {
                    adult: { phone: 120, visit: 80, online: 0, walkIn: 10 },
                    youth: { phone: 0, visit: 0, online: 0, walkIn: 0 },
                    suicide: { phone: 30, visit: 15, online: 0, walkIn: 0 },
                },
            },
            roster: [
                { program: '중증정신질환사업', birthDate: '1990-01-01', gender: '여성' },
            ],
            discharges: [],
            emergencies: [],
        },
        ...(includeComments
            ? {
                briefingComments: {
                    'reg:20260001': [
                        {
                            id: 'c_preserve_227mb',
                            text: '기존 22.7MB 분석파일 슈퍼비전 코멘트',
                            author: '김○○',
                            authorId: 'admin_1',
                            createdAt: '2025-11-25T09:00:00.000Z',
                            updatedAt: '2025-11-25T09:00:00.000Z',
                        },
                    ],
                },
            }
            : {}),
    };

    let json = JSON.stringify(payload);
    while (Buffer.byteLength(json, 'utf8') < targetMinBytes) {
        const extraIdx = payload.briefingMembers.length + 1;
        const regNo = `20269${String(extraIdx).padStart(4, '0')}`;
        payload.briefingMembers.push({
            memberName: `최○○${extraIdx}`,
            normalizedName: `최○○${extraIdx}`,
            registrationNo: regNo,
            normalizedRegistrationNo: regNo,
            mainCounselor: '김○○',
            department: '증진팀',
            sessions: Array.from({ length: 12 }, (_, k) => ({
                date: `2026-11-${String((k % 28) + 1).padStart(2, '0')}`,
                category: 'individual',
                type: 'phone',
                rawType: '전화',
                counselor: '김○○',
                emergency: false,
                absent: false,
                topic: '추가 모니터링',
                problemArea: '정서관리',
                needItem: '증상관리',
                content: sessionBlock,
            })),
        });
        json = JSON.stringify(payload);
    }

    return { payload, json, byteLength: Buffer.byteLength(json, 'utf8') };
}

describe('Symptom 1 & Symptom 2 reproduction and regression suite', () => {
    it('prevents empty/error referral responses from overwriting loaded counts to 0 while keeping 430 suicide attempters intact, and retries automatically in App', async () => {
        const summaryReferrals = [
            {
                referralId: 'ref-jj-1',
                refNo: 'JJ-26-001',
                clientId: 'C-26-001',
                name: '김○○',
                phone: '010-0000-0001',
                gender: '여성',
                age: 33,
                requestDate: '2026-12-03',
                referralPath: '보건소',
                requestAgency: '보건소',
                diagnosisName: '우울증',
                actionResult: '상담진행',
                closureStatus: '미종결',
                criLevel: 'b',
                region: '중리동',
                assignee: '이○○',
                team: '증진팀',
                _isSummary: true,
                noteCount: 2,
                attachments: [],
            },
            {
                referralId: 'ref-hb-2',
                refNo: 'HB-26-002',
                clientId: 'C-26-002',
                name: '박○○',
                phone: '010-0000-0002',
                gender: '남성',
                age: 41,
                requestDate: '2026-12-05',
                referralPath: '경찰서',
                requestAgency: '경찰서',
                diagnosisName: '조현병',
                actionResult: '등록관리',
                closureStatus: '종결',
                criLevel: 'a',
                region: '관고동',
                assignee: '최○○',
                team: '회복팀',
                _isSummary: true,
                noteCount: 1,
                attachments: [],
            },
        ];

        const suicide430 = Array.from({ length: 430 }, (_, idx) => ({
            uid: `26-${String(idx + 1).padStart(3, '0')}`,
            sn: `2026-${idx + 1}`,
            name: `정○○`,
            receiptDate: '2026-12-01',
            gender: '여성',
            age: 29,
            requestAgency: '경찰서',
            pic: '김○○',
            infoTarget: '자살시도자',
            processingStatus: idx % 2 === 0 ? '서비스동의' : '처리중',
            interventionStatus: '일반상담(미등록)',
            registrationStatus: '미등록',
            region: '중리동',
            team: '자살예방센터',
            assignee: '김○○',
            _isSummary: true,
            noteCount: 1,
            attachments: [],
        }));

        const guardGraph = transpileGraph(
            ['utils/referralLoadGuard.ts'],
            {},
            'referral-guard-unit-',
        );
        try {
            const { loadReferralsWithGuard, resolveReferralLoadDecision } = await guardGraph.importModule('utils/referralLoadGuard.mjs');

            let summaryAttempt = 0;
            const retryReasons = [];
            const recoveredFromFailures = await loadReferralsWithGuard({
                fetchReferrals: async () => {
                    summaryAttempt += 1;
                    if (summaryAttempt <= 2) {
                        const err = new Error('Gateway Timeout');
                        err.status = 504;
                        throw err;
                    }
                    return summaryReferrals;
                },
                getExistingReferrals: () => [],
                waitFn: async () => {},
                onRetry: info => retryReasons.push(info.reason),
            });
            assert.equal(recoveredFromFailures.status, 'updated');
            assert.equal(recoveredFromFailures.attempts, 3);
            assert.deepEqual(retryReasons, ['error', 'error']);
            assert.equal(recoveredFromFailures.referrals.length, 2);

            let emptyCalls = 0;
            const preservedOnMidSessionEmpty = await loadReferralsWithGuard({
                fetchReferrals: async () => {
                    emptyCalls += 1;
                    return [];
                },
                getExistingReferrals: () => summaryReferrals,
                waitFn: async () => {},
            });
            assert.equal(preservedOnMidSessionEmpty.status, 'preserved_existing_on_empty');
            assert.equal(preservedOnMidSessionEmpty.preservedExisting, true);
            assert.equal(preservedOnMidSessionEmpty.isOfflineFallback, false);
            assert.equal(emptyCalls, 3);
            assert.equal(preservedOnMidSessionEmpty.referrals.length, 2);

            let errorCalls = 0;
            const preservedOnMidSessionError = await loadReferralsWithGuard({
                fetchReferrals: async () => {
                    errorCalls += 1;
                    throw new Error('요청 시간이 초과되었습니다.');
                },
                getExistingReferrals: () => summaryReferrals,
                waitFn: async () => {},
            });
            assert.equal(preservedOnMidSessionError.status, 'preserved_existing_on_error');
            assert.equal(preservedOnMidSessionError.preservedExisting, true);
            assert.equal(preservedOnMidSessionError.isOfflineFallback, false);
            assert.equal(errorCalls, 4);
            assert.equal(preservedOnMidSessionError.referrals.length, 2);

            let unauthCalls = 0;
            const unauthResult = await loadReferralsWithGuard({
                fetchReferrals: async () => {
                    unauthCalls += 1;
                    const err = new Error('Unauthorized');
                    err.status = 401;
                    throw err;
                },
                getExistingReferrals: () => [],
                waitFn: async () => {},
            });
            assert.equal(unauthCalls, 1);
            assert.equal(unauthResult.status, 'failed_empty');

            const decision = resolveReferralLoadDecision(summaryReferrals, []);
            assert.equal(decision.status, 'preserved_existing_on_empty');
            assert.equal(decision.referrals.length, 2);
        } finally {
            guardGraph.cleanup();
        }

        const hook = {
            summaryResponses: [summaryReferrals],
            fullResponses: [],
            summaryCalls: 0,
            fullCalls: 0,
            latestEnsureFull: null,
            latestTriggerReload: null,
        };
        globalThis.__appZeroDropHook = hook;

        const appGraph = transpileGraph(
            [
                'shared/referralDomain.js',
                'shared/suicideAccess.js',
                'constants.ts',
                'utils/date.ts',
                'utils/safeLocalStorage.ts',
                'utils/sessionCleanup.ts',
                'utils/passwordPolicy.ts',
                'utils/unsavedChanges.ts',
                'utils/referralMerge.ts',
                'utils/assetLabels.ts',
                'utils/homeReferralVisibility.ts',
                'utils/permissionFlags.ts',
                'utils/clientIdentity.ts',
                'utils/referralLoadGuard.ts',
                'utils/homeKeyStats.ts',
                'components/home/KeyStatsPanel.tsx',
                'components/home/HomePage.tsx',
                'App.tsx',
            ],
            {
                'types.mjs': 'export {};',
                'utils/lazyPage.mjs': `
                    import React from 'react';
                    export function lazyPage(loader) {
                        const src = String(loader);
                        if (src.includes('ReportsPage')) {
                            return function StubReportsPage({ onEnsureFullReferrals }) {
                                globalThis.__appZeroDropHook.latestEnsureFull = onEnsureFullReferrals;
                                return React.createElement('div', null, '통계화면');
                            };
                        }
                        return function StubLazyPage() { return null; };
                    }
                `,
                'services/orgConfig.mjs': `
                    const cfg = {
                        orgName: '가상정신건강복지센터',
                        orgShortName: '가상센터',
                        setupCompleted: true,
                        teams: [
                            { name: '증진팀', code: 'JJ' },
                            { name: '회복팀', code: 'HB' },
                            { name: '자살예방센터', code: 'JY' },
                        ],
                        subTeams: [],
                        subTeamParent: '',
                        subTeamReports: {},
                        regions: ['중리동', '관고동'],
                        referralPaths: ['보건소', '경찰서'],
                        homeWorkQueueVisible: false,
                        suicideAccessScope: 'suicide_team',
                        anonymizeDestroyedSuicide: false,
                    };
                    export const initOrgConfig = async () => cfg;
                    export const refreshOrgConfig = async () => cfg;
                    export const subscribeOrgConfig = () => () => {};
                    export const getOrgConfig = () => cfg;
                    export const getTeams = () => cfg.teams.map(t => t.name);
                    export const getRegions = () => cfg.regions;
                    export const getOrgShortName = () => cfg.orgShortName;
                    export const getSuicideAccessScope = () => cfg.suicideAccessScope;
                    export const getAnonymizeDestroyedSuicide = () => false;
                `,
                'services/apiClient.mjs': `
                    export function registerSessionExpiredHandler() {}
                    export function notifySessionExpired() {}
                    export function resetSessionExpiredGuard() {}
                    export const apiClient = {
                        isAvailable: () => true,
                        getMe: async () => ({
                            success: true,
                            user: { id: 'admin_1', username: 'admin_1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' },
                        }),
                        getUsers: async () => [
                            { id: 'admin_1', username: 'admin_1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' },
                        ],
                        getReferrals: async (params) => {
                            const h = globalThis.__appZeroDropHook;
                            if (params && params.view === 'summary') {
                                h.summaryCalls += 1;
                                const next = h.summaryResponses.length > 1 ? h.summaryResponses.shift() : h.summaryResponses[0];
                                if (next instanceof Error) throw next;
                                return next;
                            }
                            h.fullCalls += 1;
                            const nextFull = h.fullResponses.length > 1 ? h.fullResponses.shift() : h.fullResponses[0];
                            if (nextFull instanceof Error) throw nextFull;
                            return nextFull;
                        },
                        getSuicideAttempters: async () => ${JSON.stringify(suicide430)},
                        getUnregistered: async () => [],
                        getPendingReferrals: async () => [],
                        getPendingSuicideMailCandidates: async () => [],
                        getMailIntakeEnabled: async () => ({ enabled: false }),
                        getIntakeAssignment: async () => null,
                    };
                `,
                'components/auth/LoginScreen.mjs': `import React from 'react'; export default function LoginScreen() { return React.createElement('div', null, '로그인'); }`,
                'components/setup/SetupWizard.mjs': `import React from 'react'; export default function SetupWizard() { return React.createElement('div', null, '초기설정'); }`,
                'components/layout/Sidebar.mjs': `
                    import React from 'react';
                    export default function Sidebar({ setActivePage }) {
                        return React.createElement('nav', null,
                            React.createElement('button', { 'data-nav': 'home', onClick: () => setActivePage('home') }, '홈이동'),
                            React.createElement('button', { 'data-nav': 'reports', onClick: () => setActivePage('reports') }, '통계이동'),
                            React.createElement('button', { 'data-nav': 'accounts', onClick: () => setActivePage('accounts') }, '계정이동'),
                        );
                    }
                `,
                'components/referrals/ReferralDashboardV2.mjs': `import React from 'react'; export default function ReferralDashboardV2() { return null; }`,
                'components/suicideAttempters/SuicideAttemptersPage.mjs': `import React from 'react'; export default function SuicideAttemptersPage() { return null; }`,
                'components/auth/InactivityTimer.mjs': `export default function InactivityTimer() { return null; }`,
                'components/common/Toast.mjs': `export default function Toast() { return null; }`,
                'components/home/ReferralInbox.mjs': `export default function ReferralInbox() { return null; }`,
                'components/home/SuicideMailReviewInbox.mjs': `export default function SuicideMailReviewInbox() { return null; }`,
                'components/home/DismissedWebsiteReferrals.mjs': `export default function DismissedWebsiteReferrals() { return null; }`,
                'components/home/WorkQueuePanel.mjs': `export default function WorkQueuePanel() { return null; }`,
                'components/home/ReleaseNotesCard.mjs': `export default function ReleaseNotesCard() { return null; }`,
                'components/caseAnalysis/CaseAnalysisSystem.mjs': `export default function CaseAnalysisSystem() { return null; }`,
                'components/data/DataManagementPage.mjs': `export default function DataManagementPage() { return null; }`,
                'components/reports/ReportsPage.mjs': `
                    import React from 'react';
                    export default function ReportsPage({ onEnsureFullReferrals }) {
                        globalThis.__appZeroDropHook.latestEnsureFull = onEnsureFullReferrals;
                        return React.createElement('div', null, '통계화면');
                    }
                `,
                'components/accounts/AccountsPage.mjs': `export default function AccountsPage() { return null; }`,
                'components/budget/BudgetPage.mjs': `export function BudgetPage() { return null; }`,
                'components/calls/CallAutomationPage.mjs': `export function CallAutomationPage() { return null; }`,
                'components/survey/SurveyManagementPage.mjs': `export function SurveyManagementPage() { return null; }`,
                'components/assets/AssetListPage.mjs': `export default function AssetListPage() { return null; }`,
                'components/assets/AssetScanPage.mjs': `export default function AssetScanPage() { return null; }`,
            },
            'app-zero-drop-int-',
        );

        const dom = createMiniDom();
        const savedFetch = globalThis.fetch;
        globalThis.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                badgeCount: 0,
                effectiveAgentState: 'OFFLINE',
                lastHeartbeatAt: null,
                queuedCount: 0,
                issues: [],
            }),
        });
        let root = null;

        try {
            const { default: App } = await appGraph.importModule('App.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            await act(async () => {
                root.render(React.createElement(App));
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 60));
            });

            assert.equal(host.textContent.includes('전체 의뢰'), true);
            assert.equal(host.textContent.includes('진행중 1 / 종결 1'), true);
            assert.equal(host.textContent.includes('430'), true);

            const reportsNavBtn = host.getElementsByTagName('button').find(b => b.getAttribute('data-nav') === 'reports');
            assert.ok(reportsNavBtn);
            await act(async () => {
                getReactProps(reportsNavBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 40));
            });
            assert.equal(typeof hook.latestEnsureFull, 'function');

            hook.fullResponses = [[], [], []];
            await act(async () => {
                const preserved = await hook.latestEnsureFull();
                assert.equal(preserved.length, 2);
            });
            assert.equal(hook.fullCalls, 3);

            const homeNavBtn = host.getElementsByTagName('button').find(b => b.getAttribute('data-nav') === 'home');
            await act(async () => {
                getReactProps(homeNavBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 30));
            });

            assert.equal(host.textContent.includes('진행중 1 / 종결 1'), true);
            assert.equal(host.textContent.includes('진행중 0 / 종결 0'), false);
            assert.equal(host.textContent.includes('430'), true);

            await act(async () => {
                getReactProps(reportsNavBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 20));
            });

            hook.fullCalls = 0;
            hook.fullResponses = [
                new Error('502 Bad Gateway'),
                summaryReferrals.map(r => ({
                    ...r,
                    _isSummary: undefined,
                    notes: [{ id: 'n1', content: '상담 본문', author: '김○○', createdAt: '2026-12-03' }],
                })),
            ];
            await act(async () => {
                const upgraded = await hook.latestEnsureFull();
                assert.equal(upgraded.length, 2);
                assert.equal(upgraded[0]._isSummary, undefined);
                assert.equal(upgraded[0].notes.length, 1);
            });
            assert.equal(hook.fullCalls, 2);

            await act(async () => {
                getReactProps(homeNavBtn).onClick();
            });
            assert.equal(host.textContent.includes('진행중 1 / 종결 1'), true);
            assert.equal(host.textContent.includes('430'), true);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            globalThis.fetch = savedFetch;
            delete globalThis.__appZeroDropHook;
            dom.restore();
            appGraph.cleanup();
        }
    });

    it('protects existing 22.7MB GlobalCaseAnalysis.json from empty/partial/aborted/failed saves and succeeds saving 23MB+ uploads via <1MB chunked POST with retry', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-23mb-guard-'));
        const dataDir = path.join(tmpDir, 'data');
        const attDir = path.join(tmpDir, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            {
                id: 'admin_1',
                username: 'admin_1',
                name: '김○○',
                password: 'AdminStrongPassword1!',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            },
        ];
        const settings = {
            setupCompleted: true,
            orgName: '가상정신건강복지센터',
            orgShortName: '가상센터',
            teams: [
                { name: '증진팀', code: 'JJ', report: '나이' },
                { name: '회복팀', code: 'HB', report: '회복' },
                { name: '자살예방센터', code: 'JY', report: '자살' },
            ],
        };

        const existing227Mb = buildSynthetic23MbAnalysis({
            marker: 'EXISTING_2025_11_25_22_7MB',
            targetMinBytes: Math.ceil(22.7 * 1024 * 1024),
            includeComments: true,
        });
        assert.ok(
            existing227Mb.byteLength >= Math.ceil(22.7 * 1024 * 1024),
            `Expected >= 22.7MB synthetic GlobalCaseAnalysis.json, got ${existing227Mb.byteLength}`,
        );

        const globalAnalysisPath = path.join(dataDir, 'GlobalCaseAnalysis.json');
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify([]));
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify([]));
        fs.writeFileSync(globalAnalysisPath, existing227Mb.json);

        const port = await getFreePort();
        const baseUrl = `http://127.0.0.1:${port}`;
        const serverProc = spawn('node', ['server.js'], {
            cwd: repoRoot,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                PRIVATE_AUDIO_DIR: path.join(tmpDir, 'private-audio'),
                CORS_ALLOWED_ORIGINS: baseUrl,
                SURVEY_TRACK_A_MODE: 'mock',
            },
            stdio: 'ignore',
        });

        const apiGraph = transpileGraph(
            ['utils/clientIdentity.ts', 'services/apiClient.ts'],
            {
                'types.mjs': 'export {};',
                'components/caseAnalysis/types.mjs': 'export {};',
            },
            'api-chunk-23mb-',
        );

        const realFetch = globalThis.fetch;
        const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

        try {
            await waitForHealth(baseUrl);

            const loginRes = await realFetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'admin_1', password: 'AdminStrongPassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const setCookies = loginRes.headers.getSetCookie
                ? loginRes.headers.getSetCookie()
                : [loginRes.headers.get('set-cookie') || ''];
            const adminCookie = setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');

            const postJson = async bodyObj => {
                const res = await realFetch(`${baseUrl}/api/analysis/current`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Origin: baseUrl,
                        Cookie: adminCookie,
                    },
                    body: JSON.stringify(bodyObj),
                });
                return { status: res.status, json: await res.json() };
            };

            const invalidPayloads = [
                { data: null },
                { data: {} },
                { data: { counselorPerformance: [{ counselorName: '김○○', department: '증진팀' }] } },
                {
                    data: {
                        counselorPerformance: [],
                        memberPerformance: [],
                        ispExpiringMembers: [],
                        ispPlans: [],
                        briefingMembers: [],
                    },
                },
                {
                    data: {
                        counselorPerformance: [],
                        memberPerformance: [{ memberName: '박○○' }],
                        ispExpiringMembers: [],
                        ispPlans: [{ registrationNo: '20260001', memberName: '박○○', registrant: '김○○' }],
                        briefingMembers: [{ memberName: '박○○', mainCounselor: '김○○', sessions: [] }],
                    },
                },
                {
                    data: {
                        counselorPerformance: [{ counselorName: '김○○', department: '증진팀' }],
                        memberPerformance: [{ memberName: '박○○' }],
                        ispExpiringMembers: [],
                        ispPlans: [],
                        briefingMembers: [{ memberName: '박○○', mainCounselor: '김○○', sessions: [] }],
                    },
                },
            ];

            for (const badBody of invalidPayloads) {
                const rejected = await postJson(badBody);
                assert.equal(rejected.status, 400);
                assert.equal(rejected.json.success, false);
            }

            const chunk0 = await postJson({
                chunkUpload: {
                    uploadId: 'incomplete_upload_1',
                    chunkIndex: 0,
                    totalChunks: 3,
                    chunk: '{"counselorPerformance":',
                },
            });
            assert.equal(chunk0.status, 200);
            assert.equal(chunk0.json.partial, true);

            const missingMiddleCommit = await postJson({
                chunkUpload: {
                    uploadId: 'incomplete_upload_1',
                    chunkIndex: 2,
                    totalChunks: 3,
                    chunk: '[]}',
                },
            });
            assert.equal(missingMiddleCommit.status, 400);
            assert.equal(missingMiddleCommit.json.code, 'INCOMPLETE_ANALYSIS_UPLOAD');

            assert.equal(fs.statSync(globalAnalysisPath).size, existing227Mb.byteLength);

            const validCandidate = buildSynthetic23MbAnalysis({
                marker: 'DISK_FAILURE_MUST_NOT_CORRUPT_MEMORY',
                targetMinBytes: 512 * 1024,
            });
            const originalBytesOnDisk = fs.readFileSync(globalAnalysisPath);
            fs.unlinkSync(globalAnalysisPath);
            fs.mkdirSync(globalAnalysisPath);
            try {
                const diskFailRes = await postJson({ data: validCandidate.payload });
                assert.equal(diskFailRes.status, 500);

                const stillIntactInMem = await (
                    await realFetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: adminCookie } })
                ).json();
                assert.equal(
                    stillIntactInMem.data.briefingMembers[0].sessions[0].content.includes('EXISTING_2025_11_25_22_7MB'),
                    true,
                );
                assert.equal(
                    stillIntactInMem.data.briefingComments['reg:20260001'][0].id,
                    'c_preserve_227mb',
                );
            } finally {
                fs.rmSync(globalAnalysisPath, { recursive: true, force: true });
                fs.writeFileSync(globalAnalysisPath, originalBytesOnDisk);
            }

            const next23Mb = buildSynthetic23MbAnalysis({
                marker: 'NEW_2026_12_14_23_2MB_UPLOAD',
                targetMinBytes: Math.ceil(23.2 * 1024 * 1024),
            });
            assert.ok(next23Mb.byteLength >= Math.ceil(23.2 * 1024 * 1024));

            Object.defineProperty(globalThis, 'window', {
                value: { location: { hostname: '127.0.0.1', origin: baseUrl } },
                configurable: true,
                writable: true,
            });
            const { ApiClient } = await apiGraph.importModule('services/apiClient.mjs');
            const client = new ApiClient();
            client.baseUrl = `${baseUrl}/api`;
            client.wait = async () => {};

            const observedChunkBytes = [];
            let injectedChunk502 = false;
            globalThis.fetch = async (url, init = {}) => {
                const bodyBytes = init.body ? Buffer.byteLength(String(init.body), 'utf8') : 0;
                observedChunkBytes.push(bodyBytes);
                if (bodyBytes > 1024 * 1024) {
                    return {
                        ok: false,
                        status: 413,
                        statusText: 'Payload Too Large',
                        headers: new Map(),
                        json: async () => ({ success: false, error: 'Nginx 1MB client_max_body_size exceeded' }),
                    };
                }
                if (!injectedChunk502 && observedChunkBytes.length === 5) {
                    injectedChunk502 = true;
                    return {
                        ok: false,
                        status: 502,
                        statusText: 'Bad Gateway',
                        headers: new Map(),
                        json: async () => ({ error: 'Bad Gateway' }),
                    };
                }
                return realFetch(url, {
                    ...init,
                    headers: {
                        ...(init.headers || {}),
                        Origin: baseUrl,
                        Cookie: adminCookie,
                    },
                });
            };

            const saveRes = await client.saveAnalysisCurrent(next23Mb.payload);
            assert.equal(saveRes.success, true);
            assert.equal(injectedChunk502, true);
            assert.ok(observedChunkBytes.length > 20, `Expected multi-chunk upload, got ${observedChunkBytes.length} requests`);
            assert.equal(
                observedChunkBytes.every(bytes => bytes < 1024 * 1024),
                true,
                `Expected every chunk < 1MB, max was ${Math.max(...observedChunkBytes)}`,
            );

            const reloadedRes = await realFetch(`${baseUrl}/api/analysis/current`, {
                headers: { Cookie: adminCookie },
            });
            assert.equal(reloadedRes.status, 200);
            const reloadedJson = await reloadedRes.json();
            assert.equal(
                reloadedJson.data.briefingMembers[0].sessions[0].content.includes('NEW_2026_12_14_23_2MB_UPLOAD'),
                true,
            );
            assert.equal(
                reloadedJson.data.briefingComments['reg:20260001'][0].id,
                'c_preserve_227mb',
            );

            const persistedOnDisk = JSON.parse(fs.readFileSync(globalAnalysisPath, 'utf8'));
            assert.equal(
                persistedOnDisk.briefingMembers[0].sessions[0].content.includes('NEW_2026_12_14_23_2MB_UPLOAD'),
                true,
            );
            assert.equal(
                persistedOnDisk.briefingComments['reg:20260001'][0].id,
                'c_preserve_227mb',
            );

            const directLargeRes = await realFetch(`${baseUrl}/api/analysis/current`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: adminCookie,
                },
                body: JSON.stringify({ data: existing227Mb.payload }),
            });
            assert.equal(directLargeRes.status, 200);
        } finally {
            globalThis.fetch = realFetch;
            if (savedWindow === undefined) delete globalThis.window;
            else Object.defineProperty(globalThis, 'window', savedWindow);
            apiGraph.cleanup();
            serverProc.kill('SIGTERM');
            await new Promise(r => setTimeout(r, 250));
            if (!serverProc.killed) serverProc.kill('SIGKILL');
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('preserves previously loaded dashboard when Excel parse fails/is empty and supports retry-save button in CaseAnalysisSystem', async () => {
        const existingDashboardData = {
            counselorPerformance: [
                {
                    counselorName: '김○○',
                    department: '증진팀',
                    allSessions: [{ date: '2026-10-10', type: 'visit', category: 'individual', memberName: '이○○' }],
                },
            ],
            memberPerformance: [{ memberName: '이○○', counselorName: '김○○' }],
            ispExpiringMembers: [],
            ispPlans: [{ registrationNo: '20260001', memberName: '이○○', registrant: '김○○' }],
            briefingMembers: [{ memberName: '이○○', mainCounselor: '김○○', department: '증진팀', sessions: [] }],
            deregisteredRegNos: [],
            registrations: [],
            caseMeeting: null,
            briefingComments: {},
        };

        const newParsedData = {
            ...existingDashboardData,
            counselorPerformance: [
                ...existingDashboardData.counselorPerformance,
                {
                    counselorName: '박○○',
                    department: '증진팀',
                    allSessions: [{ date: '2026-11-12', type: 'phone', category: 'individual', memberName: '최○○' }],
                },
            ],
        };

        const hook = {
            uploadHandler: null,
            analyzeMode: 'missing_required',
            saveShouldFail: true,
            saveCalls: 0,
        };
        globalThis.__caUploadGuardHook = hook;

        const graph = transpileGraph(
            ['components/caseAnalysis/CaseAnalysisSystem.tsx'],
            {
                'types.mjs': 'export {};',
                'services/excelAnalysisService.mjs': `
                    export async function analyzeAllFiles() {
                        const mode = globalThis.__caUploadGuardHook.analyzeMode;
                        if (mode === 'missing_required') {
                            throw new Error('필수 파일 누락: 2.자원조정, 5.ISP수립');
                        }
                        if (mode === 'empty_parsed') {
                            return {
                                counselorPerformance: [],
                                memberPerformance: [],
                                ispExpiringMembers: [],
                                ispPlans: [],
                                briefingMembers: [],
                            };
                        }
                        return ${JSON.stringify(newParsedData)};
                    }
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: async () => ({ success: true, data: ${JSON.stringify(existingDashboardData)} }),
                        getUsers: async () => [{ id: 'u1', name: '김○○', team: '증진팀', status: 'active' }],
                        getSettings: async () => ({ teams: [{ name: '증진팀' }] }),
                        saveAnalysisCurrent: async () => {
                            const h = globalThis.__caUploadGuardHook;
                            h.saveCalls += 1;
                            if (h.saveShouldFail) {
                                throw new Error('일시적 네트워크 지연');
                            }
                            return { success: true };
                        },
                    };
                `,
                'utils/date.mjs': 'export const formatLocalDateKey = (d) => d.toISOString().slice(0, 10);',
                'components/layout/PageContainer.mjs': `
                    import React from 'react';
                    export default function PageContainer({ children }) { return React.createElement('div', null, children); }
                `,
                'components/caseAnalysis/FileUploadArea.mjs': `
                    import React from 'react';
                    export default function FileUploadArea({ onFilesUpload }) {
                        globalThis.__caUploadGuardHook.uploadHandler = onFilesUpload;
                        return React.createElement('div', null, '업로드영역');
                    }
                `,
                'components/caseAnalysis/FilterControls.mjs': `
                    import React from 'react';
                    export default function FilterControls() { return React.createElement('div', null, '필터영역'); }
                `,
                'components/caseAnalysis/AnalysisDashboard.mjs': `
                    import React from 'react';
                    export default function AnalysisDashboard({ analysisResult }) {
                        return React.createElement('div', null, '상담원수:' + analysisResult.counselorPerformance.length);
                    }
                `,
                'components/caseAnalysis/StaffSettingsPanel.mjs': `
                    import React from 'react';
                    export default function StaffSettingsPanel() { return React.createElement('div', null, '직원설정'); }
                `,
            },
            'ca-upload-guard-ui-',
        );

        const dom = createMiniDom();
        let root = null;
        try {
            const { default: CaseAnalysisSystem } = await graph.importModule('components/caseAnalysis/CaseAnalysisSystem.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            await act(async () => {
                root.render(React.createElement(CaseAnalysisSystem, {
                    currentUser: { id: 'admin1', username: 'admin1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' },
                }));
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 25));
            });

            assert.equal(host.textContent.includes('상담원수:1'), true);

            await act(async () => {
                await hook.uploadHandler([{ name: '1.개별상담.xlsx' }]);
            });
            assert.equal(hook.saveCalls, 0);
            assert.equal(host.textContent.includes('필수 파일 누락'), true);
            assert.equal(host.textContent.includes('상담원수:1'), true);

            hook.analyzeMode = 'empty_parsed';
            await act(async () => {
                await hook.uploadHandler([{ name: '빈양식.xlsx' }]);
            });
            assert.equal(hook.saveCalls, 0);
            assert.equal(host.textContent.includes('기존 분석 결과를 유지했습니다'), true);
            assert.equal(host.textContent.includes('상담원수:1'), true);

            hook.analyzeMode = 'valid';
            hook.saveShouldFail = true;
            await act(async () => {
                await hook.uploadHandler([{ name: '정상4종.xlsx' }]);
            });
            assert.equal(hook.saveCalls, 1);
            assert.equal(host.textContent.includes('상담원수:2'), true);
            assert.equal(host.textContent.includes('서버 저장에 실패하여 현재 화면에만 표시됩니다.'), true);

            const retrySaveBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('다시 저장'));
            assert.ok(retrySaveBtn);

            hook.saveShouldFail = false;
            await act(async () => {
                await getReactProps(retrySaveBtn).onClick();
            });
            assert.equal(hook.saveCalls, 2);
            assert.equal(host.textContent.includes('서버 저장에 실패하여 현재 화면에만 표시됩니다.'), false);
            assert.equal(host.textContent.includes('상담원수:2'), true);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            delete globalThis.__caUploadGuardHook;
            dom.restore();
            graph.cleanup();
        }
    });
});
