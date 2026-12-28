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
import { transpileGraph, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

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
            this.namespaceURI = ns || 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this._listeners = new Map();
            this.value = '';
        }
        get id() {
            return this.attributes.get('id') || '';
        }
        set id(v) {
            this.attributes.set('id', String(v));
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
        get innerText() {
            return this.textContent;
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
        get options() {
            return this.getElementsByTagName('option');
        }
        get rows() {
            return this.getElementsByTagName('tr');
        }
        get cells() {
            return this.children.filter(c => c.tagName === 'TH' || c.tagName === 'TD');
        }
        getBoundingClientRect() {
            return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
        }
        getBBox() {
            return { x: 0, y: 0, width: 40, height: 14 };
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
        getElementsByClassName(cls) {
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    const classes = (c.getAttribute('class') || '').split(/\s+/);
                    if (classes.includes(cls)) out.push(c);
                    out.push(...c.getElementsByClassName(cls));
                }
            }
            return out;
        }
        querySelectorAll(tag) {
            return this.getElementsByTagName(tag);
        }
        get innerHTML() {
            return this.childNodes.map(c => c.outerHTML).join('');
        }
        get outerHTML() {
            if (this.nodeType === 3) return this._text;
            if (this.nodeType === 8) return '';
            const rawTag = this._rawTag || this.tagName.toLowerCase();
            const attrs = [...this.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
            return `<${rawTag}${attrs ? ' ' + attrs : ''}>${this.innerHTML}</${rawTag}>`;
        }
    }

    const keys = [
        'window',
        'document',
        'HTMLIFrameElement',
        'SVGElement',
        'HTMLElement',
        'Element',
        'Node',
        'ResizeObserver',
        'IS_REACT_ACT_ENVIRONMENT',
    ];
    const saved = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

    const doc = {
        nodeType: 9,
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
            const all = doc.body.getElementsByTagName('*');
            return all.find(el => el.getAttribute('id') === id) || null;
        },
        addEventListener() {},
        removeEventListener() {},
    };
    doc.body.ownerDocument = doc;
    doc.documentElement.ownerDocument = doc;

    const activeTimers = new Set();
    const win = {
        document: doc,
        HTMLIFrameElement: MiniIFrame,
        location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1' },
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
        clearTimeout: (id) => {
            activeTimers.delete(id);
            globalThis.clearTimeout(id);
        },
        addEventListener() {},
        removeEventListener() {},
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
    };
    doc.defaultView = win;

    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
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
        restore() {
            for (const id of activeTimers) {
                globalThis.clearTimeout(id);
            }
            activeTimers.clear();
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

describe('Case analysis load error handling and statistics/reports speed optimizations', () => {
    it('propagates analysis load errors/timeouts, exposes 120s default timeout, caps 408 retries on heavy collections, and preserves _isSummary in mutations', async () => {
        const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const savedFetch = globalThis.fetch;
        Object.defineProperty(globalThis, 'window', {
            value: { location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:3000' } },
            configurable: true,
            writable: true,
        });

        const graph = transpileGraph(
            ['utils/clientIdentity.ts', 'services/apiClient.ts'],
            { 'types.mjs': 'export {};' },
            'api-client-speed-',
        );

        try {
            const { apiClient, ANALYSIS_CURRENT_TIMEOUT_MS } = await graph.importModule('services/apiClient.mjs');
            assert.equal(ANALYSIS_CURRENT_TIMEOUT_MS, 120_000);

            let calls = [];
            globalThis.fetch = async (url) => {
                calls.push(String(url));
                return {
                    ok: false,
                    status: 500,
                    json: async () => ({ error: '스토리지 읽기 오류' }),
                };
            };
            await assert.rejects(
                () => apiClient.getAnalysisCurrent(),
                err => err && err.status === 500 && /스토리지 읽기 오류/.test(err.message),
            );
            assert.equal(calls.length, 1);

            calls = [];
            globalThis.fetch = async (url) => {
                calls.push(String(url));
                return {
                    ok: false,
                    status: 408,
                    json: async () => ({ error: 'Request Timeout' }),
                };
            };
            for (const fn of [
                () => apiClient.getAnalysisCurrent(),
                () => apiClient.getReferrals(),
                () => apiClient.getSuicideAttempters(),
                () => apiClient.getUnregistered(),
            ]) {
                const beforeCount = calls.length;
                await assert.rejects(fn, err => err && err.status === 408);
                assert.equal(calls.length - beforeCount, 1);
            }

            globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () => {
                    const abortErr = new Error('The operation was aborted.');
                    abortErr.name = 'AbortError';
                    reject(abortErr);
                });
            });
            await assert.rejects(
                () => apiClient.getAnalysisCurrent({ timeoutMs: 35 }),
                err => err && err.name === 'TimeoutError' && err.code === 'REQUEST_TIMEOUT',
            );

            const capturedRequests = [];
            globalThis.fetch = async (url, init) => {
                capturedRequests.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ success: true, data: null }),
                };
            };

            const emptyRes = await apiClient.getAnalysisCurrent({ view: 'case-meeting' });
            assert.deepEqual(emptyRes, { success: true, data: null });
            assert.equal(capturedRequests[0].url, '/api/analysis/current?view=case-meeting');

            await apiClient.updateSuicideAttempter({
                uid: '26-001',
                name: '김○○',
                notes: [],
                _isSummary: true,
                noteCount: 4,
                attachments: [{ id: 'a1', name: '문서.png', content: 'data:image/png;base64,AAAA' }],
            });
            const saPutReq = capturedRequests.find(r => r.url === '/api/suicideattempters');
            assert.ok(saPutReq);
            assert.equal(saPutReq.body._isSummary, true);
            assert.equal('noteCount' in saPutReq.body, false);
            assert.equal('attachments' in saPutReq.body, false);
            assert.equal('notes' in saPutReq.body, false);

            capturedRequests.length = 0;
            await apiClient.updateSuicideAttempter({
                uid: '26-001',
                name: '김○○',
                notes: [{ id: 'n1', content: '상담 메모', author: '김○○', createdAt: '2026-11-10' }],
                attachments: [{ id: 'a1', name: '문서.png', url: '/attachments/suicideAttempter/a1.png' }],
            });
            const fullSaPutReq = capturedRequests.find(r => r.url === '/api/suicideattempters');
            assert.ok(fullSaPutReq);
            assert.equal('_isSummary' in fullSaPutReq.body, false);
            assert.equal(fullSaPutReq.body.notes.length, 1);
            assert.equal(fullSaPutReq.body.attachments.length, 1);
        } finally {
            globalThis.fetch = savedFetch;
            if (savedWindow === undefined) delete globalThis.window;
            else Object.defineProperty(globalThis, 'window', savedWindow);
            graph.cleanup();
        }
    });

    it('renders load failure alert + retry button in CaseAnalysisSystem on error and only shows empty message when data is genuinely null', async () => {
        let mode = 'fail';
        let fetchCount = 0;
        globalThis.__caTestHook = {
            getAnalysisCurrent: async () => {
                fetchCount += 1;
                if (mode === 'fail') {
                    const err = new Error('요청 시간이 초과되었습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.');
                    err.name = 'TimeoutError';
                    throw err;
                }
                if (mode === 'empty') {
                    return { success: true, data: null };
                }
                return {
                    success: true,
                    data: {
                        counselorPerformance: [
                            {
                                counselorName: '김○○',
                                department: '증진팀',
                                individualCount: 3,
                                resourceCount: 1,
                                generalCount: 0,
                                faceToFaceCount: 2,
                                visitCount: 1,
                                phoneCount: 1,
                                absentCount: 0,
                                allSessions: [{ date: '2026-11-05', type: 'visit', category: 'individual', memberName: '박○○' }],
                            },
                        ],
                        memberPerformance: [],
                        ispExpiringMembers: [],
                        ispPlans: [],
                        briefingMembers: [],
                        deregisteredRegNos: [],
                        registrations: [],
                        caseMeeting: null,
                        briefingComments: {},
                    },
                };
            },
        };

        const graph = transpileGraph(
            ['components/caseAnalysis/CaseAnalysisSystem.tsx'],
            {
                'types.mjs': 'export {};',
                'services/excelAnalysisService.mjs': 'export async function analyzeAllFiles() { return {}; }',
                'services/apiClient.mjs': `
                    export const apiClient = {
                        getAnalysisCurrent: (...args) => globalThis.__caTestHook.getAnalysisCurrent(...args),
                        getUsers: async () => [{ id: 'u1', name: '김○○', team: '증진팀', status: 'active' }],
                        getSettings: async () => ({ teams: [{ name: '증진팀' }] }),
                        saveAnalysisCurrent: async () => ({ success: true }),
                        saveSettings: async () => ({ success: true }),
                    };
                `,
                'utils/date.mjs': 'export const formatLocalDateKey = (d) => d.toISOString().slice(0, 10);',
                'components/layout/PageContainer.mjs': `
                    import React from 'react';
                    export default function PageContainer({ children }) { return React.createElement('div', null, children); }
                `,
                'components/caseAnalysis/FileUploadArea.mjs': `
                    import React from 'react';
                    export default function FileUploadArea() { return React.createElement('div', null, '업로드영역'); }
                `,
                'components/caseAnalysis/FilterControls.mjs': `
                    import React from 'react';
                    export default function FilterControls() { return React.createElement('div', null, '필터영역'); }
                `,
                'components/caseAnalysis/AnalysisDashboard.mjs': `
                    import React from 'react';
                    export default function AnalysisDashboard({ analysisResult }) {
                        return React.createElement('div', { 'data-testid': 'analysis-dashboard' }, '대시보드로딩완료:' + analysisResult.counselorPerformance.length);
                    }
                `,
                'components/caseAnalysis/StaffSettingsPanel.mjs': `
                    import React from 'react';
                    export default function StaffSettingsPanel() { return React.createElement('div', null, '직원설정'); }
                `,
            },
            'case-analysis-ui-',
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
                await new Promise(r => setTimeout(r, 20));
            });

            assert.equal(host.textContent.includes('저장된 분석 결과를 불러오지 못했습니다'), true);
            assert.equal(host.textContent.includes('저장된 분석 결과가 없습니다'), false);

            const retryBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('다시 시도'));
            assert.ok(retryBtn);

            mode = 'loaded';
            await act(async () => {
                getReactProps(retryBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 20));
            });

            assert.equal(fetchCount, 2);
            assert.equal(host.textContent.includes('대시보드로딩완료:1'), true);
            assert.equal(host.textContent.includes('저장된 분석 결과를 불러오지 못했습니다'), false);

            await act(async () => {
                root.unmount();
            });

            mode = 'empty';
            const emptyHost = dom.doc.createElement('div');
            dom.doc.body.appendChild(emptyHost);
            root = createRoot(emptyHost);
            await act(async () => {
                root.render(React.createElement(CaseAnalysisSystem, {
                    currentUser: { id: 'admin1', username: 'admin1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' },
                }));
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 20));
            });

            assert.equal(emptyHost.textContent.includes('저장된 분석 결과가 없습니다'), true);
            assert.equal(emptyHost.textContent.includes('저장된 분석 결과를 불러오지 못했습니다'), false);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            delete globalThis.__caTestHook;
            dom.restore();
            graph.cleanup();
        }
    });

    it('uses lightweight case-meeting and notes-meta endpoints in CaseMeetingReportView and ReportsPage without full collection downloads or duplicate getUsers', async () => {
        const tracker = {
            analysisCalls: [],
            usersCalls: 0,
            notesMetaCalls: 0,
            ensureFullReferralsCalls: 0,
            failAnalysisOnce: true,
            lastPerfProps: null,
        };
        globalThis.__reportsSpeedHook = tracker;

        const graph = transpileGraph(
            [
                ...CASE_MEETING_VIEW_FILES,
                'shared/referralDomain.js',
                'constants.ts',
                'utils/branchName.ts',
                'utils/excelSanitize.ts',
                'utils/reportsExport.ts',
                'components/reports/ReportsPrintSummary.tsx',
                'components/reports/ReportsPage.tsx',
            ],
            {
                'types.mjs': 'export {};',
                'services/orgConfig.mjs': `
                    export const getOrgName = () => '가짜정신건강복지센터';
                    export const getSubTeamParent = () => '';
                    export const getOrgConfig = () => ({
                        teams: [{ name: '증진팀', report: '나이' }, { name: '회복팀', report: '회복' }],
                        subTeams: [],
                        subTeamParent: '',
                        subTeamReports: {},
                    });
                `,
                'services/apiClient.mjs': `
                    export const apiClient = {
                        logActivity: async () => {},
                        getAnalysisCurrent: async (opts) => {
                            globalThis.__reportsSpeedHook.analysisCalls.push(opts || null);
                            if (globalThis.__reportsSpeedHook.failAnalysisOnce) {
                                globalThis.__reportsSpeedHook.failAnalysisOnce = false;
                                throw new Error('타임아웃 오류');
                            }
                            return {
                                data: {
                                    registrations: [],
                                    caseMeeting: {
                                        contacts: { '2026-11': { adult: { phone: 12, visit: 5 } } },
                                        contactsByAssignee: { '2026-11': { '김○○': { phone: 12, visit: 5 } } },
                                        roster: [{ assignee: '김○○', name: '박○○', gender: '여성', program: '중증정신질환', birthDate: '1980-01-01', date: '', diagnosis: '' }],
                                        discharges: [],
                                        emergencies: [],
                                    },
                                    counselorPerformance: [],
                                },
                            };
                        },
                        getUsers: async () => {
                            globalThis.__reportsSpeedHook.usersCalls += 1;
                            return [];
                        },
                        getSettings: async () => ({ teams: [{ name: '증진팀' }, { name: '회복팀' }] }),
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                        getReferralNotesMeta: async () => {
                            globalThis.__reportsSpeedHook.notesMetaCalls += 1;
                            return [
                                {
                                    referralId: 'ref-1',
                                    refNo: 'JJ-26-001',
                                    clientId: 'C-26-001',
                                    notes: [
                                        { createdAt: '2026-11-10T02:00:00.000Z', author: '김○○' },
                                        { createdAt: '2026-11-18T02:00:00.000Z', author: '이○○' },
                                    ],
                                },
                            ];
                        },
                    };
                `,
                'utils/date.mjs': `export const todayKST = () => '2026-12-14';`,
                'components/reports/PerformanceReportView.mjs': `
                    import React from 'react';
                    export default function PerformanceReportView(props) {
                        globalThis.__reportsSpeedHook.lastPerfProps = props;
                        return React.createElement('div', { 'data-testid': 'perf-modal' }, '실적모달');
                    }
                `,
                '__pkg__/file-saver.mjs': 'export function saveAs() {}',
                '__pkg__/html2canvas.mjs': 'export default async function html2canvas() { return { toDataURL: () => "" }; }',
            },
            'reports-speed-ui-',
        );

        const dom = createMiniDom();
        let root = null;
        try {
            const { default: ReportsPage } = await graph.importModule('components/reports/ReportsPage.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            const summaryReferrals = [
                {
                    referralId: 'ref-1',
                    refNo: 'JJ-26-001',
                    clientId: 'C-26-001',
                    name: '박○○',
                    gender: '여성',
                    age: 34,
                    requestDate: '2026-11-05',
                    referralPath: '보건소',
                    requestAgency: '보건소',
                    diagnosisName: '우울증',
                    actionResult: '상담진행',
                    closureStatus: '미종결',
                    criLevel: 'c',
                    region: '중리동',
                    assignee: '김○○',
                    team: '증진팀',
                    notes: [],
                    noteCount: 2,
                    _isSummary: true,
                },
            ];

            await act(async () => {
                root.render(React.createElement(ReportsPage, {
                    referrals: summaryReferrals,
                    suicideAttempterReferrals: [],
                    sortedTeamTabs: ['증진팀', '회복팀'],
                    users: [{ id: 'u1', username: 'u1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' }],
                    currentUser: { id: 'u1', username: 'u1', name: '김○○', role: 'admin', team: '증진팀', status: 'active' },
                    onEnsureFullReferrals: async () => {
                        tracker.ensureFullReferralsCalls += 1;
                        return summaryReferrals;
                    },
                }));
            });

            const perfBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('실적 보고서'));
            assert.ok(perfBtn);
            await act(async () => {
                getReactProps(perfBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 20));
            });

            assert.equal(tracker.notesMetaCalls, 1);
            assert.equal(tracker.ensureFullReferralsCalls, 0);
            assert.equal(tracker.lastPerfProps.referrals[0].notes.length, 2);
            assert.equal(tracker.lastPerfProps.referrals[0].notes[0].author, '김○○');

            await act(async () => {
                tracker.lastPerfProps.onClose();
            });

            const cmBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('사례회의 결과보고'));
            assert.ok(cmBtn);
            await act(async () => {
                getReactProps(cmBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 20));
            });

            assert.equal(tracker.usersCalls, 0);
            assert.equal(tracker.analysisCalls.length, 1);
            assert.deepEqual(tracker.analysisCalls[0], { view: 'case-meeting' });
            assert.equal(host.textContent.includes('사례분석 데이터를 불러오지 못했습니다'), true);
            assert.equal(host.textContent.includes('부서별 실적을 채울 엑셀 자료가 없습니다'), false);

            const retryCmBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('다시 시도'));
            assert.ok(retryCmBtn);
            await act(async () => {
                getReactProps(retryCmBtn).onClick();
            });
            await act(async () => {
                await new Promise(r => setTimeout(r, 25));
            });

            assert.equal(tracker.analysisCalls.length, 2);
            assert.equal(host.textContent.includes('사례분석 데이터를 불러오지 못했습니다'), false);
            assert.equal(host.textContent.includes('당해연도 누적 상담 실적(개별상담+자원조정)은 사례분석시스템에 올린 엑셀에서 자동 집계되며'), true);
            assert.equal(host.textContent.includes('4·5·6번'), false);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            delete globalThis.__reportsSpeedHook;
            dom.restore();
            graph.cleanup();
        }
    });

    it('enforces auth/scope, domain parity, cache invalidation, and summary-safe writes across server lightweight endpoints', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-speed-int-'));
        const dataDir = path.join(tmpDir, 'data');
        const attDir = path.join(tmpDir, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            { id: 'admin_1', username: 'admin_1', name: '김○○', password: 'AdminStrongPassword1!', role: 'admin', team: '증진팀', status: 'active' },
            { id: 'recovery_1', username: 'recovery_1', name: '이○○', password: 'StaffStrongPassword1!', role: 'user', team: '회복팀', status: 'active' },
            { id: 'suicide_1', username: 'suicide_1', name: '박○○', password: 'StaffStrongPassword1!', role: 'user', team: '자살예방센터', status: 'active' },
        ];
        const settings = {
            setupCompleted: true,
            orgName: '가상정신건강복지센터',
            orgShortName: '가상센터',
            suicideAccessScope: 'suicide_team',
            anonymizeDestroyedSuicide: true,
            teams: [
                { name: '증진팀', code: 'JJ', report: '나이' },
                { name: '회복팀', code: 'HB', report: '회복' },
                { name: '자살예방센터', code: 'JY', report: '자살' },
            ],
            regions: ['중리동', '관고동'],
        };

        const inlineDoc = 'data:application/pdf;base64,JVBERi0xLjQK';
        const inlineImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

        const referrals = [
            {
                referralId: 'ref_hb_1',
                refNo: 'HB-26-001',
                clientId: 'C-26-001',
                version: 1,
                name: '최○○',
                gender: '여성',
                age: 29,
                requestDate: '2026-11-12',
                referralPath: '보건소',
                requestAgency: '보건소',
                diagnosisName: '우울증',
                actionResult: '상담진행',
                closureStatus: '미종결',
                criLevel: 'b',
                region: '중리동',
                assignee: '이○○',
                team: '회복팀',
                officialDoc: { name: '공문1.pdf', content: inlineDoc, size: 120 },
                attachments: [{ id: 'att_r1', name: '요약.png', type: 'image/png', size: 90, content: inlineImg }],
                notes: [
                    { id: 'n1', content: '초기 상담 상세 기록 본문 '.repeat(30), author: '이○○', createdAt: '2026-11-12T03:00:00.000Z' },
                    { id: 'n2', content: '후속 점검 상세 기록 본문 '.repeat(30), author: '김○○', createdAt: '2026-11-20T05:00:00.000Z' },
                ],
            },
            {
                referralId: 'ref_jj_1',
                refNo: 'JJ-26-002',
                clientId: 'C-26-002',
                version: 1,
                name: '정○○',
                gender: '남성',
                age: 45,
                requestDate: '2026-11-15',
                referralPath: '경찰서',
                requestAgency: '경찰서',
                diagnosisName: '조현병',
                actionResult: '등록관리',
                closureStatus: '종결',
                criLevel: 'a',
                region: '관고동',
                assignee: '김○○',
                team: '증진팀',
                attachments: [],
                notes: [
                    { id: 'n3', content: '증진팀 면담 상세 본문 '.repeat(30), author: '김○○', createdAt: '2026-11-16T01:00:00.000Z' },
                ],
            },
        ];

        const unregistered = [
            {
                ...referrals[0],
                referralId: 'unreg_only_1',
                refNo: 'HB-26-901',
                clientId: 'C-26-901',
                isUnregistered: true,
            },
        ];

        const suicideAttempters = [
            {
                uid: '26-001',
                sn: '2026-1',
                version: 1,
                name: '최○○',
                receiptDate: '2026-11-08',
                gender: '여성',
                birthDate: '1995-04-10',
                age: 31,
                requestAgency: '경찰서',
                pic: '김○○',
                infoTarget: '자살시도자',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                region: '중리동',
                team: '자살예방센터',
                assignee: '박○○',
                attachments: [{ id: 'sa_att_1', name: '의뢰서.png', type: 'image/png', size: 95, content: inlineImg }],
                notes: [
                    { id: 'sn_1', content: '응급 개입 초기 상담 기록 '.repeat(25), author: '박○○', createdAt: '2026-11-08 10:00:00' },
                    { id: 'sn_2', content: '2차 유선 모니터링 상세 기록 '.repeat(25), author: '박○○', createdAt: '2026-11-11 15:00:00' },
                ],
            },
            {
                uid: '26-002',
                sn: '2026-2',
                version: 1,
                name: '정○○',
                receiptDate: '2026-11-09',
                gender: '남성',
                birthDate: '1988-08-20',
                age: 38,
                requestAgency: '소방',
                pic: '이○○',
                infoTarget: '자살시도자',
                processingStatus: '처리중',
                interventionStatus: '일반상담(미등록)',
                registrationStatus: '미등록',
                region: '관고동',
                team: '회복팀',
                assignee: '이○○',
                assignedStaffId: 'recovery_1',
                attachments: [],
                notes: [
                    { id: 'sn_3', content: '기존 배정 사례 상담 기록', author: '이○○', createdAt: '2026-11-09 11:00:00' },
                ],
            },
        ];

        const globalAnalysis = {
            counselorPerformance: [
                {
                    counselorName: '이○○',
                    department: '회복팀',
                    individualCount: 2,
                    resourceCount: 0,
                    generalCount: 0,
                    faceToFaceCount: 1,
                    visitCount: 1,
                    phoneCount: 1,
                    absentCount: 0,
                    allSessions: [
                        { date: '2026-11-04', type: 'phone', category: 'individual', memberName: '최○○', content: '장문 상담 기록 '.repeat(80) },
                        { date: '2026-11-18', type: 'visit', category: 'individual', memberName: '최○○', content: '장문 방문 기록 '.repeat(80) },
                    ],
                },
                {
                    counselorName: '김○○',
                    department: '증진팀',
                    individualCount: 1,
                    resourceCount: 0,
                    generalCount: 0,
                    faceToFaceCount: 0,
                    visitCount: 0,
                    phoneCount: 1,
                    absentCount: 0,
                    allSessions: [
                        { date: '2026-11-07', type: 'phone', category: 'individual', memberName: '정○○', content: '장문 상담 기록 '.repeat(80) },
                    ],
                },
            ],
            memberPerformance: [{ memberName: '최○○', totalCount: 2 }],
            ispExpiringMembers: [],
            ispPlans: [{ registrationNo: 'R-01', memberName: '최○○', registrant: '이○○', ispResultText: '장문 ISP 텍스트 '.repeat(80) }],
            briefingMembers: [
                {
                    registrationNo: 'R-01',
                    normalizedRegistrationNo: 'R-01',
                    name: '최○○',
                    mainCounselor: '이○○',
                    department: '회복팀',
                    sessions: [{ date: '2026-11-04', content: '브리핑 대용량 세션 '.repeat(200) }],
                },
            ],
            deregisteredRegNos: [],
            registrations: [
                { assignee: '이○○', name: '최○○', gender: '여성', program: '중증정신질환사업', birthDate: '1990-01-01', registeredDate: '2026-11-03', diagnosis: '우울증' },
                { assignee: '김○○', name: '정○○', gender: '남성', program: '중증정신질환사업', birthDate: '1985-05-05', registeredDate: '2026-11-06', diagnosis: '조현병' },
            ],
            caseMeeting: {
                contacts: {
                    '2026-11': {
                        adult: { phone: 2, visit: 1, online: 0, walkIn: 0 },
                        youth: { phone: 0, visit: 0, online: 0, walkIn: 0 },
                        suicide: { phone: 0, visit: 0, online: 0, walkIn: 0 },
                    },
                },
                roster: [
                    { assignee: '이○○', name: '최○○', gender: '여성', program: '중증정신질환사업', birthDate: '1990-01-01', date: '2026-11-03', diagnosis: '우울증' },
                    { assignee: '김○○', name: '정○○', gender: '남성', program: '중증정신질환사업', birthDate: '1985-05-05', date: '2026-11-06', diagnosis: '조현병' },
                ],
                discharges: [],
                emergencies: [],
            },
            briefingComments: {},
        };

        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(dataDir, 'Referrals.json'), JSON.stringify(referrals, null, 2));
        fs.writeFileSync(path.join(dataDir, 'UnregisteredCandidates.json'), JSON.stringify(unregistered, null, 2));
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify(suicideAttempters, null, 2));
        fs.writeFileSync(path.join(dataDir, 'GlobalCaseAnalysis.json'), JSON.stringify(globalAnalysis, null, 2));
        fs.writeFileSync(path.join(dataDir, 'PendingReferrals.json'), JSON.stringify([]));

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

        const utilGraph = transpileGraph(
            [
                'utils/clientIdentity.ts',
                'utils/performanceReport.ts',
                'utils/caseMeetingReport.ts',
                'utils/homeKeyStats.ts',
                'utils/workQueue.ts',
                'utils/date.ts',
            ],
            { 'types.mjs': 'export {};' },
            'speed-domain-parity-',
        );

        const loginAs = async (username, password) => {
            const res = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username, password }),
            });
            assert.equal(res.status, 200);
            const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
            return setCookies.map(c => c.split(';')[0]).filter(Boolean).join('; ');
        };

        try {
            await waitForHealth(baseUrl);
            const { buildPerformanceReport } = await utilGraph.importModule('utils/performanceReport.mjs');
            const { buildCaseManagementAuto, buildDepartmentSummaries } = await utilGraph.importModule('utils/caseMeetingReport.mjs');
            const { buildHomeKeyStats } = await utilGraph.importModule('utils/homeKeyStats.mjs');
            const { buildWorkQueue } = await utilGraph.importModule('utils/workQueue.mjs');

            const adminCookie = await loginAs('admin_1', 'AdminStrongPassword1!');
            const recoveryCookie = await loginAs('recovery_1', 'StaffStrongPassword1!');
            const suicideCookie = await loginAs('suicide_1', 'StaffStrongPassword1!');

            const fullAnalysisText = await (await fetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: adminCookie } })).text();
            const cmAnalysisText = await (await fetch(`${baseUrl}/api/analysis/current?view=case-meeting`, { headers: { Cookie: adminCookie } })).text();
            assert.ok(cmAnalysisText.length < fullAnalysisText.length * 0.25);

            const fullAnalysis = JSON.parse(fullAnalysisText).data;
            const cmAnalysis = JSON.parse(cmAnalysisText).data;
            assert.equal('briefingMembers' in cmAnalysis, false);
            assert.equal('ispPlans' in cmAnalysis, false);

            const autoFull = buildCaseManagementAuto({ source: fullAnalysis.caseMeeting, registrations: fullAnalysis.registrations, month: '2026-11' });
            const autoCm = buildCaseManagementAuto({ source: cmAnalysis.caseMeeting, registrations: cmAnalysis.registrations, month: '2026-11' });
            assert.deepEqual(autoCm, autoFull);

            const deptTeams = ['증진팀', '회복팀', '자살예방센터'];
            const deptSummaryFull = buildDepartmentSummaries(
                {
                    month: '2026-11',
                    teams: deptTeams,
                    users,
                    registrations: fullAnalysis.registrations,
                    source: fullAnalysis.caseMeeting,
                },
                {
                    month: '2026-11',
                    teams: deptTeams,
                    users,
                    counselorPerformance: fullAnalysis.counselorPerformance,
                    source: fullAnalysis.caseMeeting,
                },
            );
            const deptSummaryCm = buildDepartmentSummaries(
                {
                    month: '2026-11',
                    teams: deptTeams,
                    users,
                    registrations: cmAnalysis.registrations,
                    source: cmAnalysis.caseMeeting,
                },
                {
                    month: '2026-11',
                    teams: deptTeams,
                    users,
                    counselorPerformance: cmAnalysis.counselorPerformance,
                    source: cmAnalysis.caseMeeting,
                },
            );
            assert.deepEqual(deptSummaryCm, deptSummaryFull);

            const staffCmRes = await (await fetch(`${baseUrl}/api/analysis/current?view=case-meeting`, { headers: { Cookie: recoveryCookie } })).json();
            assert.equal(staffCmRes.data.registrations.length, 1);
            assert.equal(staffCmRes.data.registrations[0].assignee, '이○○');

            const addCommentRes = await fetch(`${baseUrl}/api/analysis/briefing-comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({ memberKey: 'reg:R-01', text: '캐시 무효화 검증 코멘트' }),
            });
            assert.equal(addCommentRes.status, 200);
            const refreshedFull = await (await fetch(`${baseUrl}/api/analysis/current`, { headers: { Cookie: adminCookie } })).json();
            assert.equal(refreshedFull.data.briefingComments['reg:R-01'].length, 1);

            const fullReferrals = await (await fetch(`${baseUrl}/api/referrals`, { headers: { Cookie: adminCookie } })).json();
            const summaryReferrals = await (await fetch(`${baseUrl}/api/referrals?view=summary`, { headers: { Cookie: adminCookie } })).json();
            const notesMeta = await (await fetch(`${baseUrl}/api/referrals?view=notes-meta`, { headers: { Cookie: adminCookie } })).json();
            assert.equal(notesMeta.every(entry => entry.notes.every(n => !('content' in n))), true);

            const staffNotesMeta = await (await fetch(`${baseUrl}/api/referrals?view=notes-meta&team=${encodeURIComponent('회복팀')}`, { headers: { Cookie: recoveryCookie } })).json();
            assert.equal(staffNotesMeta.length, 1);
            assert.equal(staffNotesMeta[0].refNo, 'HB-26-001');

            const mergedForPerf = summaryReferrals.map(r => {
                const matched = notesMeta.find(m => m.referralId === r.referralId || m.refNo === r.refNo);
                return matched
                    ? { ...r, notes: matched.notes.map((n, idx) => ({ id: `m_${idx}`, content: '', createdAt: n.createdAt, author: n.author })) }
                    : r;
            });
            const fullSa = await (await fetch(`${baseUrl}/api/suicideattempters`, { headers: { Cookie: adminCookie } })).json();
            const summarySa = await (await fetch(`${baseUrl}/api/suicideattempters?view=summary`, { headers: { Cookie: adminCookie } })).json();
            assert.equal(summarySa[0]._isSummary, true);
            assert.equal('notes' in summarySa[0], false);
            assert.equal(summarySa[0].noteCount, 2);
            assert.equal('content' in (summarySa[0].attachments[0] || {}), false);

            const perfFromFull = buildPerformanceReport({ referrals: fullReferrals, suicideAttempters: fullSa, from: '2026-11-01', to: '2026-11-30' });
            const perfFromSummaryMeta = buildPerformanceReport({ referrals: mergedForPerf, suicideAttempters: summarySa, from: '2026-11-01', to: '2026-11-30' });
            assert.deepEqual(perfFromSummaryMeta, perfFromFull);

            const homeStatsFull = buildHomeKeyStats({
                referrals: fullReferrals,
                suicideAttempters: fullSa,
                teams: ['증진팀', '회복팀', '자살예방센터'],
                today: '2026-11-25',
            });
            const homeStatsSummary = buildHomeKeyStats({
                referrals: summaryReferrals,
                suicideAttempters: summarySa,
                teams: ['증진팀', '회복팀', '자살예방센터'],
                today: '2026-11-25',
            });
            assert.deepEqual(homeStatsSummary, homeStatsFull);

            const wqFull = buildWorkQueue({
                referrals: fullReferrals,
                suicideAttempters: fullSa,
                today: '2026-11-25',
                users,
            });
            const wqSummary = buildWorkQueue({
                referrals: summaryReferrals,
                suicideAttempters: summarySa,
                today: '2026-11-25',
                users,
            });
            assert.deepEqual(wqSummary, wqFull);

            const forbiddenSaDetail = await fetch(`${baseUrl}/api/suicideattempters/26-001`, { headers: { Cookie: recoveryCookie } });
            assert.equal(forbiddenSaDetail.status, 403);
            const legacySaDetail = await fetch(`${baseUrl}/api/suicideattempters/26-002`, { headers: { Cookie: recoveryCookie } });
            assert.equal(legacySaDetail.status, 200);
            const fullSaDetail = await (await fetch(`${baseUrl}/api/suicideattempters/26-001`, { headers: { Cookie: suicideCookie } })).json();
            assert.equal(fullSaDetail.notes.length, 2);
            assert.equal(fullSaDetail.attachments[0].content, inlineImg);

            const putSummarySaRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({
                    ...summarySa.find(s => s.uid === '26-001'),
                    processingStatus: '서비스동의',
                }),
            });
            assert.equal(putSummarySaRes.status, 200);

            const summaryUnreg = await (await fetch(`${baseUrl}/api/unregistered?view=summary`, { headers: { Cookie: adminCookie } })).json();
            assert.equal(summaryUnreg[0]._isSummary, true);
            assert.equal('notes' in summaryUnreg[0], false);
            assert.equal('content' in (summaryUnreg[0].officialDoc || {}), false);

            const unregFallbackDetail = await (await fetch(`${baseUrl}/api/referrals/unreg_only_1`, { headers: { Cookie: adminCookie } })).json();
            assert.equal(unregFallbackDetail.notes.length, 2);

            const putSummaryUnregRes = await fetch(`${baseUrl}/api/unregistered`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
                body: JSON.stringify({
                    ...summaryUnreg[0],
                    actionResult: '모니터링중',
                }),
            });
            assert.equal(putSummaryUnregRes.status, 200);

            await new Promise(r => setTimeout(r, 150));

            const persistedSaDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'SuicideAttempters.json'), 'utf8'));
            const saOnDisk = persistedSaDisk.find(s => s.uid === '26-001');
            assert.equal(saOnDisk.processingStatus, '서비스동의');
            assert.equal(saOnDisk.notes.length, 2);
            assert.equal(saOnDisk.attachments[0].content, inlineImg);
            assert.equal('_isSummary' in saOnDisk, false);
            assert.equal('noteCount' in saOnDisk, false);
            assert.equal('attachmentCount' in saOnDisk, false);

            const persistedUnregDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'UnregisteredCandidates.json'), 'utf8'));
            assert.equal(persistedUnregDisk[0].actionResult, '모니터링중');
            assert.equal(persistedUnregDisk[0].notes.length, 2);
            assert.equal(persistedUnregDisk[0].attachments[0].content, inlineImg);
            assert.equal(persistedUnregDisk[0].officialDoc.content, inlineDoc);
            assert.equal('_isSummary' in persistedUnregDisk[0], false);
            assert.equal('noteCount' in persistedUnregDisk[0], false);
        } finally {
            serverProc.kill('SIGTERM');
            await new Promise(r => setTimeout(r, 200));
            if (!serverProc.killed) serverProc.kill('SIGKILL');
            utilGraph.cleanup();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
