import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { transpileGraph, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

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
            return { width: 420, height: 240, top: 0, left: 0, right: 420, bottom: 240, x: 0, y: 0 };
        }
        getBBox() {
            return { x: 0, y: 0, width: 40, height: 14 };
        }
        get clientWidth() {
            return 420;
        }
        get clientHeight() {
            return 240;
        }
        get offsetWidth() {
            return 420;
        }
        get offsetHeight() {
            return 240;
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
            constructor(cb) {
                this._cb = cb;
            }
            observe(el) {
                if (typeof this._cb === 'function') {
                    this._cb([{ target: el, contentRect: { width: 420, height: 240 } }]);
                }
            }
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

function extractTableMatrix(tableNode) {
    const trs = tableNode.getElementsByTagName('tr');
    return trs.map(tr =>
        tr.children
            .filter(cell => cell.tagName === 'TH' || cell.tagName === 'TD')
            .map(cell => cell.textContent.trim()),
    );
}

function createStatsHarness() {
    return transpileGraph(
        [
            ...CASE_MEETING_VIEW_FILES,
            'shared/referralDomain.js',
            'shared/suicideAccess.js',
            'constants.ts',
            'utils/branchName.ts',
            'utils/excelSanitize.ts',
            'utils/reportsExport.ts',
            'utils/homeReferralVisibility.ts',
            'utils/homeKeyStats.ts',
            'components/reports/ReportsPrintSummary.tsx',
            'components/reports/PerformanceReportView.tsx',
            'components/reports/ReportsPage.tsx',
            'components/home/KeyStatsPanel.tsx',
            'components/home/HomePage.tsx',
        ],
        {
            'types.mjs': 'export {};',
            'utils/date.mjs': `export const todayKST = () => '2026-11-28';`,
            'services/orgConfig.mjs': `
                export const getOrgName = () => '가짜정신건강복지센터';
                export const getOrgShortName = () => '가짜센터';
                export const getSubTeamParent = () => '';
                export const getTeams = () => ['증진팀', '회복팀', '자살예방센터'];
                export const getOrgConfig = () => ({
                    homeWorkQueueVisible: false,
                    teams: [
                        { name: '증진팀', report: '나이' },
                        { name: '회복팀', report: '회복' },
                        { name: '자살예방센터', report: '자살' },
                    ],
                    subTeamParent: '',
                    subTeamReports: {},
                });
            `,
            'services/apiClient.mjs': `
                export const apiClient = {
                    logActivity: async () => {},
                    getIntakeAssignment: async () => null,
                    getMailIntakeEnabled: async () => ({ enabled: false }),
                    getPendingReferrals: async () => [],
                    getPendingSuicideMailCandidates: async () => [],
                    deletePendingReferral: async () => ({ success: true }),
                    getAnalysisCurrent: async () => ({ data: { registrations: [], caseMeeting: null, counselorPerformance: [] } }),
                    getUsers: async () => ({ users: [] }),
                    getSettings: async () => ({ teams: [] }),
                    getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                    saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                };
            `,
            'components/home/ReferralInbox.mjs': 'export default function ReferralInbox() { return null; }',
            'components/home/SuicideMailReviewInbox.mjs': 'export default function SuicideMailReviewInbox() { return null; }',
            'components/home/DismissedWebsiteReferrals.mjs': 'export default function DismissedWebsiteReferrals() { return null; }',
            'components/home/WorkQueuePanel.mjs': 'export default function WorkQueuePanel() { return null; }',
            'components/home/ReleaseNotesCard.mjs': 'export default function ReleaseNotesCard() { return null; }',
            '__pkg__/file-saver.mjs': 'export function saveAs() {} export default saveAs;',
            '__pkg__/html2canvas.mjs': 'export default async function html2canvas() { return { toDataURL: () => "" }; }',
        },
        'stats-person-dedup-',
    );
}

function readHomeTotalReferrals(HomePage, referrals, selectedTeam = 'all') {
    const html = renderToStaticMarkup(
        React.createElement(HomePage, {
            referrals,
            suicideAttempters: [],
            unregistered: [],
            trashCount: 0,
            currentUser: { id: 'u-1', name: '한○○', role: 'admin', team: '증진팀', status: 'active' },
            users: [],
            onNavigate: () => {},
            onImportReferral: () => {},
            selectedTeam,
            setSelectedTeam: () => {},
        }),
    );
    const match = html.match(/<div[^>]*>([\d,]+)<\/div><div[^>]*>전체 의뢰<\/div>/);
    assert.ok(match, `expected 전체 의뢰 stat card in HomePage HTML: ${html}`);
    const thisYearMatch = html.match(/올해<\/p><p[^>]*>(\d+)<span[^>]*>건/);
    assert.ok(thisYearMatch, `expected 올해 의뢰 현황 in KeyStatsPanel HTML: ${html}`);
    return {
        total: Number(match[1].replace(/,/g, '')),
        thisYear: Number(thisYearMatch[1]),
    };
}

function readReportsTotalReferrals(host) {
    const cards = host.getElementsByTagName('div');
    for (const card of cards) {
        const ps = card.children.filter(c => c.tagName === 'P');
        const h4s = card.children.filter(c => c.tagName === 'H4');
        if (ps.length === 1 && ps[0].textContent.trim() === '전체 의뢰' && h4s.length === 1) {
            return Number(h4s[0].textContent.trim());
        }
    }
    throw new Error('전체 의뢰 card not found in ReportsPage');
}

function makeFakeReferral(overrides) {
    return {
        referralId: 'ref-default',
        refNo: 'HB-26-001',
        name: '김○○',
        age: 34,
        phone: '010-0000-0101',
        gender: '남성',
        region: '창전동',
        requestDate: '2026-11-10',
        referralPath: '경찰서',
        diagnosisName: '우울증',
        criLevel: 'b',
        team: '회복팀',
        subTeam: '',
        actionResult: '등록관리',
        closureStatus: '미종결',
        assignee: '한○○',
        notes: [],
        ...overrides,
    };
}

describe('Statistics person-level deduplication & region table parity', () => {
    let graph;
    let HomePage;
    let ReportsPage;
    let CaseMeetingReportView;
    let buildRegionMonthTable;
    let buildRegionAgeTable;
    let buildCaseMeetingRegionTables;

    before(async () => {
        graph = createStatsHarness();
        ({ default: HomePage } = await graph.importModule('components/home/HomePage.mjs'));
        ({ default: ReportsPage } = await graph.importModule('components/reports/ReportsPage.mjs'));
        ({ default: CaseMeetingReportView } = await graph.importModule('components/reports/CaseMeetingReportView.mjs'));
        ({ buildRegionMonthTable, buildRegionAgeTable, buildCaseMeetingRegionTables } =
            await graph.importModule('utils/regionReportTables.mjs'));
    });

    after(() => {
        if (graph) graph.cleanup();
    });

    it('1. collapses same-day duplicate pair (2 records -> 1 statistical count) while preserving later-registered winner', async () => {
        const dom = createMiniDom();
        let root = null;
        let modalRoot = null;
        try {

            const sameDayPair = [
                makeFakeReferral({
                    referralId: 'ref-dup-early',
                    refNo: 'HB-26-101',
                    name: '김○○',
                    age: 34,
                    phone: '010-0000-0101',
                    requestDate: '2026-11-10',
                    region: '창전동',
                    team: '증진팀',
                    closureStatus: '미종결',
                    createdAt: '2026-11-10T09:00:00Z',
                }),
                makeFakeReferral({
                    referralId: 'ref-dup-late',
                    refNo: 'HB-26-102',
                    name: ' 김 ○○ ',
                    age: '34세',
                    phone: '01000000101',
                    requestDate: '2026.11.10',
                    region: '마장면',
                    team: '회복팀',
                    closureStatus: '종결',
                    createdAt: '2026-11-10T14:00:00Z',
                }),
            ];

            const homeStats = readHomeTotalReferrals(HomePage, sameDayPair);
            assert.equal(homeStats.total, 1);
            assert.equal(homeStats.thisYear, 1);

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: sameDayPair,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            assert.equal(readReportsTotalReferrals(host), 1);

            const chartTotals = host
                .getElementsByTagName('*')
                .filter(el => el.getAttribute('data-chart-total'));
            assert.ok(chartTotals.length > 0);
            for (const badge of chartTotals) {
                assert.equal(badge.textContent.trim(), '총 1건');
            }

            const monthMatrix = extractTableMatrix(dom.doc.getElementById('region-month-table'));
            const ageMatrix = extractTableMatrix(dom.doc.getElementById('region-age-table'));
            assert.equal(monthMatrix[monthMatrix.length - 1][monthMatrix[0].length - 1], '1');
            assert.equal(ageMatrix[ageMatrix.length - 1][ageMatrix[0].length - 1], '1');
            assert.equal(monthMatrix[1][0], '마장면');
            assert.equal(ageMatrix[1][0], '마장면');

            const caseTables = buildCaseMeetingRegionTables({ referrals: sameDayPair, month: '2026-11' });
            assert.equal(caseTables.regionMonth.totalRow.total, 1);
            assert.equal(caseTables.regionAge.totalRow.total, 1);

            const modalHost = dom.doc.createElement('div');
            dom.doc.body.appendChild(modalHost);
            modalRoot = createRoot(modalHost);
            await act(async () => {
                modalRoot.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: sameDayPair,
                        suicideAttempters: [],
                        onClose: () => {},
                    }),
                );
            });
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });
            const monthInput = modalHost
                .getElementsByTagName('input')
                .find(i => i.getAttribute('aria-label') === '보고 월');
            assert.ok(monthInput);
            await act(async () => {
                getReactProps(monthInput).onChange({ target: { value: '2026-11' } });
            });
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });
            const caseDocMonthTable = modalHost
                .getElementsByTagName('table')
                .find(t => t.getAttribute('aria-label') === '지역 / 월별 추이 분석');
            assert.equal(caseDocMonthTable, undefined);
            const caseDocChartTotals = modalHost
                .getElementsByTagName('*')
                .filter(el => el.getAttribute('data-chart-total'));
            assert.ok(caseDocChartTotals.length > 0);
            for (const badge of caseDocChartTotals) {
                assert.equal(badge.textContent.trim(), '총 1건');
            }
        } finally {
            if (root || modalRoot) {
                await act(async () => {
                    if (root) root.unmount();
                    if (modalRoot) modalRoot.unmount();
                });
            }
            dom.restore();
        }
    });

    it('2. counts different-day re-referrals separately (2 records -> 2 statistical counts)', async () => {
        const dom = createMiniDom();
        let root = null;
        try {

            const reReferralPair = [
                makeFakeReferral({
                    referralId: 'ref-re-1',
                    refNo: 'HB-26-201',
                    name: '이○○',
                    age: 29,
                    phone: '010-0000-0202',
                    requestDate: '2026-04-12',
                    region: '중리동',
                }),
                makeFakeReferral({
                    referralId: 'ref-re-2',
                    refNo: 'HB-26-202',
                    name: '이○○',
                    age: 29,
                    phone: '010-0000-0202',
                    requestDate: '2026-11-19',
                    region: '중리동',
                }),
            ];

            const homeStats = readHomeTotalReferrals(HomePage, reReferralPair);
            assert.equal(homeStats.total, 2);
            assert.equal(homeStats.thisYear, 2);

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: reReferralPair,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            assert.equal(readReportsTotalReferrals(host), 2);

            const monthMatrix = extractTableMatrix(dom.doc.getElementById('region-month-table'));
            const ageMatrix = extractTableMatrix(dom.doc.getElementById('region-age-table'));
            assert.equal(monthMatrix[monthMatrix.length - 1][monthMatrix[0].length - 1], '2');
            assert.equal(ageMatrix[ageMatrix.length - 1][ageMatrix[0].length - 1], '2');
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
        }
    });

    it('3. excludes undated records from both region-month and region-age tables so their totals match', async () => {
        const dom = createMiniDom();
        let root = null;
        try {

            const withUndatedMajang = [
                makeFakeReferral({
                    referralId: 'ref-dated-1',
                    refNo: 'HB-26-301',
                    name: '박○○',
                    age: 41,
                    phone: '010-0000-0301',
                    region: '마장면',
                    requestDate: '2026-05-14',
                }),
                makeFakeReferral({
                    referralId: 'ref-dated-2',
                    refNo: 'HB-26-302',
                    name: '최○○',
                    age: 52,
                    phone: '010-0000-0302',
                    region: '창전동',
                    requestDate: '2026-10-08',
                }),
                makeFakeReferral({
                    referralId: 'ref-undated-majang',
                    refNo: 'HB-26-303',
                    name: '정○○',
                    age: 46,
                    phone: '010-0000-0303',
                    region: '마장면',
                    requestDate: '',
                }),
            ];

            const monthTable = buildRegionMonthTable(withUndatedMajang, '2026');
            const ageTable = buildRegionAgeTable(withUndatedMajang, '2026');
            assert.equal(monthTable.totalRow.total, 2);
            assert.equal(ageTable.totalRow.total, 2);
            assert.equal(monthTable.data.find(r => r.region === '마장면').total, 1);
            assert.equal(ageTable.data.find(r => r.region === '마장면').total, 1);

            const onlyUndated = [withUndatedMajang[2]];
            assert.equal(buildRegionMonthTable(onlyUndated, '').totalRow.total, 0);
            assert.equal(buildRegionAgeTable(onlyUndated, '').totalRow.total, 0);
            assert.equal(buildRegionAgeTable(onlyUndated).totalRow.total, 0);

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: withUndatedMajang,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            const monthMatrix = extractTableMatrix(dom.doc.getElementById('region-month-table'));
            const ageMatrix = extractTableMatrix(dom.doc.getElementById('region-age-table'));
            const monthGrandTotal = monthMatrix[monthMatrix.length - 1][monthMatrix[0].length - 1];
            const ageGrandTotal = ageMatrix[ageMatrix.length - 1][ageMatrix[0].length - 1];
            assert.equal(monthGrandTotal, '2');
            assert.equal(ageGrandTotal, '2');

            const majangMonthRow = monthMatrix.find(row => row[0] === '마장면');
            const majangAgeRow = ageMatrix.find(row => row[0] === '마장면');
            assert.equal(majangMonthRow[majangMonthRow.length - 1], '1');
            assert.equal(majangAgeRow[majangAgeRow.length - 1], '1');
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
        }
    });

    it('4. keeps region-month total equal to region-age total across multi-year selection and period filters', async () => {
        const dom = createMiniDom();
        let root = null;
        try {

            const multiYearReferrals = [
                makeFakeReferral({ referralId: 'r-26-a1', refNo: 'HB-26-401', name: '강○○', age: 23, phone: '010-0000-0401', region: '창전동', requestDate: '2026-03-11' }),
                makeFakeReferral({ referralId: 'r-26-a2', refNo: 'HB-26-402', name: '강○○', age: 23, phone: '010-0000-0401', region: '창전동', requestDate: '2026-03-11' }),
                makeFakeReferral({ referralId: 'r-26-b', refNo: 'HB-26-403', name: '조○○', age: 67, phone: '010-0000-0403', region: '관고동', requestDate: '2026-11-05' }),
                makeFakeReferral({ referralId: 'r-26-c', refNo: 'HB-26-404', name: '윤○○', age: 38, phone: '010-0000-0404', region: '마장면', requestDate: '2026-11-21' }),
                makeFakeReferral({ referralId: 'r-25-a', refNo: 'HB-25-401', name: '장○○', age: 51, phone: '010-0000-0405', region: '설성면', requestDate: '2025-08-19' }),
                makeFakeReferral({ referralId: 'r-nodate', refNo: 'HB-26-405', name: '임○○', age: 44, phone: '010-0000-0406', region: '마장면', requestDate: '' }),
            ];

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: multiYearReferrals,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            const readRegionTotals = () => {
                const m = extractTableMatrix(dom.doc.getElementById('region-month-table'));
                const a = extractTableMatrix(dom.doc.getElementById('region-age-table'));
                return {
                    monthTotal: Number(m[m.length - 1][m[0].length - 1]),
                    ageTotal: Number(a[a.length - 1][a[0].length - 1]),
                    monthRegions: m.slice(1, -1).map(r => [r[0], Number(r[r.length - 1])]),
                    ageRegions: a.slice(1, -1).map(r => [r[0], Number(r[r.length - 1])]),
                };
            };

            const default2026 = readRegionTotals();
            assert.equal(default2026.monthTotal, 3);
            assert.equal(default2026.ageTotal, 3);
            assert.deepEqual(default2026.monthRegions, default2026.ageRegions);

            const yearSelect = host
                .getElementsByTagName('select')
                .find(s => s.getAttribute('aria-label') === '지역/월별 표 기준 연도');
            assert.ok(yearSelect);
            await act(async () => {
                getReactProps(yearSelect).onChange({ target: { value: '2025' } });
            });

            const selected2025 = readRegionTotals();
            assert.equal(selected2025.monthTotal, 1);
            assert.equal(selected2025.ageTotal, 1);
            assert.deepEqual(selected2025.monthRegions, selected2025.ageRegions);

            await act(async () => {
                getReactProps(yearSelect).onChange({ target: { value: '2026' } });
            });
            const dateInputs = host.getElementsByTagName('input').filter(i => i.getAttribute('type') === 'date');
            await act(async () => {
                getReactProps(dateInputs[0]).onChange({ target: { value: '2026-11-01' } });
                getReactProps(dateInputs[1]).onChange({ target: { value: '2026-11-30' } });
            });

            const nov2026 = readRegionTotals();
            assert.equal(nov2026.monthTotal, 2);
            assert.equal(nov2026.ageTotal, 2);
            assert.deepEqual(nov2026.monthRegions, nov2026.ageRegions);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
        }
    });

    it('5. keeps HomePage total referrals equal to ReportsPage total referrals under matching period and team conditions', async () => {
        const dom = createMiniDom();
        let root = null;
        try {

            const dataset = [
                makeFakeReferral({ referralId: 'p-1a', refNo: 'HB-26-501', name: '김○○', age: 34, phone: '010-0000-0501', team: '회복팀', requestDate: '2026-11-03' }),
                makeFakeReferral({ referralId: 'p-1b', refNo: 'HB-26-502', name: '김○○', age: 34, phone: '010-0000-0501', team: '회복팀', requestDate: '2026-11-03' }),
                makeFakeReferral({ referralId: 'p-2a', refNo: 'HB-26-503', name: '이○○', age: 27, phone: '010-0000-0502', team: '증진팀', requestDate: '2026-06-15' }),
                makeFakeReferral({ referralId: 'p-2b', refNo: 'HB-26-504', name: '이○○', age: 27, phone: '010-0000-0502', team: '증진팀', requestDate: '2026-11-18' }),
                makeFakeReferral({ referralId: 'p-3', refNo: 'HB-26-505', name: '박○○', age: 58, phone: '010-0000-0503', team: '회복팀', requestDate: '2026-09-09' }),
                makeFakeReferral({ referralId: 'p-4-2025', refNo: 'HB-25-501', name: '최○○', age: 49, phone: '010-0000-0504', team: '회복팀', requestDate: '2025-10-20' }),
            ];

            const homeAll = readHomeTotalReferrals(HomePage, dataset, 'all');
            const homeRecovery = readHomeTotalReferrals(HomePage, dataset, '회복팀');
            assert.equal(homeAll.total, 5);
            assert.equal(homeAll.thisYear, 4);
            assert.equal(homeRecovery.total, 3);

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: dataset,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            assert.equal(readReportsTotalReferrals(host), homeAll.total);

            const teamTabBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('팀별 분석'));
            await act(async () => {
                getReactProps(teamTabBtn).onClick();
            });
            const teamSelect = host
                .getElementsByTagName('select')
                .find(s => s.options.some(o => o.textContent === '전체 팀'));
            await act(async () => {
                getReactProps(teamSelect).onChange({ target: { value: '회복팀' } });
            });
            assert.equal(readReportsTotalReferrals(host), homeRecovery.total);

            const allTabBtn = host.getElementsByTagName('button').find(b => b.textContent.includes('일반 의뢰'));
            await act(async () => {
                getReactProps(allTabBtn).onClick();
            });
            const dateInputs = host.getElementsByTagName('input').filter(i => i.getAttribute('type') === 'date');
            await act(async () => {
                getReactProps(dateInputs[0]).onChange({ target: { value: '2026-01-01' } });
                getReactProps(dateInputs[1]).onChange({ target: { value: '2026-12-31' } });
            });
            assert.equal(readReportsTotalReferrals(host), homeAll.thisYear);
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
        }
    });
});
