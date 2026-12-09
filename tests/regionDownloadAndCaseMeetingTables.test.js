import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as XLSX from 'xlsx';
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

function extractTableMatrix(tableNode) {
    const trs = tableNode.getElementsByTagName('tr');
    return trs.map(tr =>
        tr.children
            .filter(cell => cell.tagName === 'TH' || cell.tagName === 'TD')
            .map(cell => cell.textContent.trim()),
    );
}

const FAKE_REFERRALS = [
    { referralId: 'ref-fake-01', refNo: 'HB-26-001', name: '가○○', region: '창전동', age: 8, requestDate: '2026-11-03', team: '증진팀', gender: '남성' },
    { referralId: 'ref-fake-02', refNo: 'HB-26-002', name: '나○○', region: '창전동', age: '17세', requestDate: '2026.11.7', team: '증진팀', gender: '여성' },
    { referralId: 'ref-fake-03', refNo: 'HB-26-003', name: '다○○', region: '창전동', age: 29, requestDate: '2026/11/11', team: '증진팀', gender: '남성' },
    { referralId: 'ref-fake-03', refNo: 'HB-26-003', name: '다○○', region: '창전동', age: 29, requestDate: '2026/11/11', team: '증진팀', gender: '남성' },
    { referralId: 'ref-fake-04', refNo: 'HB-26-004', name: '라○○', region: '중리동', age: 35, requestDate: '2026-11-14', team: '회복팀', gender: '여성' },
    { referralId: 'ref-fake-05', refNo: 'HB-26-005', name: '마○○', region: '중리동', age: 60, requestDate: '2026-11-16', team: '회복팀', gender: '남성' },
    { referralId: 'ref-fake-06', refNo: 'HB-26-006', name: '바○○', region: '중리동', age: 64, requestDate: '2026-11-18', team: '회복팀', gender: '여성' },
    { referralId: 'ref-fake-07', refNo: 'HB-26-007', name: '사○○', region: '관고동', age: 65, requestDate: '2026-11-20', team: '회복팀', gender: '남성' },
    { referralId: 'ref-fake-08', refNo: 'HB-26-008', name: '아○○', region: '관고동', age: 82, requestDate: '2026-11-22', team: '회복팀', gender: '여성' },
    { referralId: 'ref-fake-09', refNo: 'HB-26-009', name: '자○○', region: '기타', age: 44, requestDate: '2026-11-24', team: '회복팀', gender: '남성' },
    { referralId: 'ref-fake-10', refNo: 'HB-26-010', name: '차○○', region: '', age: '', requestDate: '2026-11-26', team: '자살예방센터', gender: '여성' },
    { referralId: 'ref-fake-11', refNo: 'HB-26-011', name: '카○○', region: '창전동', age: 52, requestDate: '2026-03-10', team: '회복팀', gender: '남성' },
    { referralId: 'ref-fake-12', refNo: 'HB-26-012', name: '타○○', region: '관고동', age: 23, requestDate: '2026-07-15', team: '증진팀', gender: '여성' },
    { referralId: 'ref-fake-13', refNo: 'HB-25-001', name: '파○○', region: '설성면', age: 40, requestDate: '2025-05-09', team: '회복팀', gender: '남성' },
];

describe('region report tables definition & filenames', () => {
    it('matches ReportsPage region/age/month definitions and Excel filenames on fake data', async () => {
        const graph = transpileGraph(['utils/clientIdentity.ts', 'utils/regionReportTables.ts']);
        try {
            const {
                REGION_AGE_GROUPS,
                REGION_MONTH_KEYS,
                classifyRegionAgeGroup,
                buildRegionMonthTable,
                buildRegionAgeTable,
                buildCaseMeetingRegionTables,
                buildRegionMonthExcelFileName,
                buildRegionAgeExcelFileName,
            } = await graph.importModule('utils/regionReportTables.mjs');

            assert.deepEqual(REGION_AGE_GROUPS, ['10대', '20대', '30대', '40대', '50대', '60대', '65세 이상', '아동', '미상']);
            assert.deepEqual(REGION_MONTH_KEYS, ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12']);

            assert.equal(classifyRegionAgeGroup(0), '아동');
            assert.equal(classifyRegionAgeGroup(9), '아동');
            assert.equal(classifyRegionAgeGroup(10), '10대');
            assert.equal(classifyRegionAgeGroup('19세'), '10대');
            assert.equal(classifyRegionAgeGroup(25), '20대');
            assert.equal(classifyRegionAgeGroup(38), '30대');
            assert.equal(classifyRegionAgeGroup(45), '40대');
            assert.equal(classifyRegionAgeGroup(59), '50대');
            assert.equal(classifyRegionAgeGroup(60), '60대');
            assert.equal(classifyRegionAgeGroup(64), '60대');
            assert.equal(classifyRegionAgeGroup(65), '65세 이상');
            assert.equal(classifyRegionAgeGroup(91), '65세 이상');
            assert.equal(classifyRegionAgeGroup(''), '미상');
            assert.equal(classifyRegionAgeGroup(null), '미상');
            assert.equal(classifyRegionAgeGroup('알수없음'), '미상');

            const caseTables = buildCaseMeetingRegionTables({ referrals: FAKE_REFERRALS, month: '2026-11' });
            assert.deepEqual(
                caseTables.regionMonth.data.map(r => r.region),
                ['관고동', '중리동', '창전동', '기타', '미상'],
            );
            assert.equal(caseTables.regionMonth.totalRow['03'], 1);
            assert.equal(caseTables.regionMonth.totalRow['07'], 1);
            assert.equal(caseTables.regionMonth.totalRow['11'], 10);
            assert.equal(caseTables.regionMonth.totalRow.total, 12);

            assert.deepEqual(
                caseTables.regionAge.data.map(r => r.region),
                ['관고동', '중리동', '창전동', '기타', '미상'],
            );
            const changjeon = caseTables.regionAge.data.find(r => r.region === '창전동');
            assert.equal(changjeon['아동'], 1);
            assert.equal(changjeon['10대'], 1);
            assert.equal(changjeon['20대'], 1);
            assert.equal(changjeon.total, 3);

            const jungri = caseTables.regionAge.data.find(r => r.region === '중리동');
            assert.equal(jungri['30대'], 1);
            assert.equal(jungri['60대'], 2);
            assert.equal(jungri.total, 3);

            const gwango = caseTables.regionAge.data.find(r => r.region === '관고동');
            assert.equal(gwango['65세 이상'], 2);
            assert.equal(gwango.total, 2);

            const unknownRegion = caseTables.regionAge.data.find(r => r.region === '미상');
            assert.equal(unknownRegion['미상'], 1);
            assert.equal(caseTables.regionAge.totalRow.total, 10);

            const novOnly = FAKE_REFERRALS.filter(r => r.refNo !== 'HB-26-003' || r === FAKE_REFERRALS[2]).filter(r =>
                String(r.requestDate).startsWith('2026-11') ||
                String(r.requestDate).startsWith('2026.11') ||
                String(r.requestDate).startsWith('2026/11'),
            );
            assert.deepEqual(buildRegionAgeTable(novOnly), caseTables.regionAge);
            assert.deepEqual(
                buildRegionMonthTable(FAKE_REFERRALS.filter((_, idx) => idx !== 3), '2026'),
                caseTables.regionMonth,
            );

            assert.equal(buildRegionMonthExcelFileName('2026', '2026'), '지역_월별추이_2026년');
            assert.equal(
                buildRegionAgeExcelFileName({
                    startDate: '',
                    endDate: '',
                    referrals: FAKE_REFERRALS.filter(r => String(r.requestDate).startsWith('2026')),
                    fallbackYear: '2026',
                }),
                '지역_연령별현황_2026년',
            );
            assert.equal(
                buildRegionAgeExcelFileName({
                    startDate: '2026-11-01',
                    endDate: '2026-11-30',
                    referrals: novOnly,
                    fallbackYear: '2026',
                }),
                '지역_연령별현황_2026년_11월',
            );
            assert.equal(
                buildRegionAgeExcelFileName({
                    startDate: '',
                    endDate: '',
                    referrals: FAKE_REFERRALS,
                    fallbackYear: '2026',
                }),
                '지역_연령별현황_2025-2026년',
            );
        } finally {
            graph.cleanup();
        }
    });
});

describe('ReportsPage Excel download buttons & CaseMeetingDocument parity', () => {
    it('renders both Excel download buttons, blocks empty export with notice, and matches CaseMeetingDocument preview & print tables cell-for-cell', async () => {
        globalThis.__savedDownloads = [];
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
                        getAnalysisCurrent: async () => ({ data: { registrations: [], caseMeeting: null, counselorPerformance: [] } }),
                        getUsers: async () => ({ users: [] }),
                        getSettings: async () => ({ teams: [] }),
                        getCaseMeetingReport: async () => ({ report: null, carryOver: null }),
                        saveCaseMeetingReport: async (_m, input) => ({ report: input }),
                    };
                `,
                'utils/date.mjs': `export const todayKST = () => '2026-12-09';`,
                'components/reports/PerformanceReportView.mjs': `export default function PerformanceReportView() { return null; }`,
                '__pkg__/file-saver.mjs': `
                    export function saveAs(blob, fileName) {
                        globalThis.__savedDownloads.push({ blob, fileName });
                    }
                `,
                '__pkg__/html2canvas.mjs': `export default async function html2canvas() { return { toDataURL: () => '' }; }`,
            },
        );

        const dom = createMiniDom();
        let root = null;
        let viewRoot = null;
        try {
            const { default: ReportsPage } = await graph.importModule('components/reports/ReportsPage.mjs');
            const { default: CaseMeetingReportView } = await graph.importModule('components/reports/CaseMeetingReportView.mjs');
            const { default: CaseMeetingDocument } = await graph.importModule('components/reports/CaseMeetingDocument.mjs');
            const { buildCaseMeetingReport, emptyCaseManagementNumbers } = await graph.importModule('utils/caseMeetingReport.mjs');
            const { buildCaseMeetingRegionTables } = await graph.importModule('utils/regionReportTables.mjs');

            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            const componentReferrals = FAKE_REFERRALS
                .filter(r => !String(r.requestDate).startsWith('2025'))
                .map(r => ({
                    ...r,
                    requestDate: String(r.requestDate)
                        .replace(/^(\d{4})[./](\d{1,2})[./](\d{1,2})$/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`),
                }));

            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: componentReferrals,
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            const monthTableEl = dom.doc.getElementById('region-month-table');
            const ageTableEl = dom.doc.getElementById('region-age-table');
            assert.ok(monthTableEl, 'expected #region-month-table to render');
            assert.ok(ageTableEl, 'expected #region-age-table to render');

            const buttons = host.getElementsByTagName('button');
            const monthDlBtn = buttons.find(b => b.getAttribute('aria-label') === '지역 / 월별 추이 분석 엑셀 다운로드');
            const ageDlBtn = buttons.find(b => b.getAttribute('aria-label') === '지역 / 연령별 현황 엑셀 다운로드');
            assert.ok(monthDlBtn, 'expected month Excel download button to render');
            assert.ok(ageDlBtn, 'expected age Excel download button to render');
            assert.equal(monthDlBtn.textContent, '📥');
            assert.equal(ageDlBtn.textContent, '📥');
            assert.equal(monthDlBtn.getAttribute('class'), 'text-xs text-slate-400 hover:text-slate-600');
            assert.equal(ageDlBtn.getAttribute('class'), 'text-xs text-slate-400 hover:text-slate-600');

            await act(async () => {
                getReactProps(monthDlBtn).onClick();
                getReactProps(ageDlBtn).onClick();
            });
            assert.equal(globalThis.__savedDownloads.length, 2);
            assert.equal(globalThis.__savedDownloads[0].fileName, '지역_월별추이_2026년.xlsx');
            assert.equal(globalThis.__savedDownloads[1].fileName, '지역_연령별현황_2026년.xlsx');

            for (const dl of globalThis.__savedDownloads) {
                const buf = new Uint8Array(await dl.blob.arrayBuffer());
                const wb = XLSX.read(buf, { type: 'array' });
                const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
                assert.equal(rows.length, 7, `${dl.fileName} should have header + 5 regions + total row`);
            }

            const dashboardMonthMatrix = extractTableMatrix(monthTableEl);

            const inputs = host.getElementsByTagName('input').filter(i => i.getAttribute('type') === 'date');
            assert.equal(inputs.length, 2);
            await act(async () => {
                getReactProps(inputs[0]).onChange({ target: { value: '2026-11-01' } });
                getReactProps(inputs[1]).onChange({ target: { value: '2026-11-30' } });
            });
            const dashboardAgeNovMatrix = extractTableMatrix(dom.doc.getElementById('region-age-table'));

            globalThis.__savedDownloads = [];
            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: [],
                        suicideAttempterReferrals: [],
                        sortedTeamTabs: [],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });
            const emptyButtons = host.getElementsByTagName('button');
            const emptyMonthBtn = emptyButtons.find(b => b.getAttribute('aria-label') === '지역 / 월별 추이 분석 엑셀 다운로드');
            const emptyAgeBtn = emptyButtons.find(b => b.getAttribute('aria-label') === '지역 / 연령별 현황 엑셀 다운로드');
            await act(async () => {
                getReactProps(emptyMonthBtn).onClick();
            });
            assert.equal(globalThis.__savedDownloads.length, 0);
            let alerts = host.getElementsByTagName('div').filter(d => d.getAttribute('role') === 'alert');
            assert.equal(alerts.length, 1);
            assert.ok(alerts[0].textContent.includes('내보낼 데이터가 없습니다.'));

            await act(async () => {
                const closeBtn = host.getElementsByTagName('button').find(b => b.getAttribute('aria-label') === '안내 닫기');
                getReactProps(closeBtn).onClick();
            });
            await act(async () => {
                getReactProps(emptyAgeBtn).onClick();
            });
            assert.equal(globalThis.__savedDownloads.length, 0);
            alerts = host.getElementsByTagName('div').filter(d => d.getAttribute('role') === 'alert');
            assert.equal(alerts.length, 1);
            assert.ok(alerts[0].textContent.includes('내보낼 데이터가 없습니다.'));

            const viewHost = dom.doc.createElement('div');
            dom.doc.body.appendChild(viewHost);
            viewRoot = createRoot(viewHost);
            await act(async () => {
                viewRoot.render(
                    React.createElement(CaseMeetingReportView, {
                        referrals: componentReferrals,
                        suicideAttempters: [],
                        onClose: () => {},
                    }),
                );
            });
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });

            const allTables = dom.doc.body.getElementsByTagName('table');
            const docMonthTables = allTables.filter(t => t.getAttribute('aria-label') === '지역 / 월별 추이 분석');
            const docAgeTables = allTables.filter(t => t.getAttribute('aria-label') === '지역 / 연령별 현황');
            assert.equal(docMonthTables.length, 2, 'expected region-month table in both editable dialog and print portal');
            assert.equal(docAgeTables.length, 2, 'expected region-age table in both editable dialog and print portal');

            for (const docMonthTable of docMonthTables) {
                const docMonthMatrix = extractTableMatrix(docMonthTable);
                assert.deepEqual(docMonthMatrix[0], dashboardMonthMatrix[0], 'month headers must match');
                assert.deepEqual(
                    docMonthMatrix.slice(1, -1),
                    dashboardMonthMatrix.slice(1, -1),
                    'every region row and 01..12 + total counts must match dashboard region-month table',
                );
                assert.deepEqual(
                    docMonthMatrix[docMonthMatrix.length - 1].slice(1),
                    dashboardMonthMatrix[dashboardMonthMatrix.length - 1].slice(1),
                    'grand total row numbers must match dashboard region-month table',
                );
            }

            for (const docAgeTable of docAgeTables) {
                const docAgeMatrix = extractTableMatrix(docAgeTable);
                assert.deepEqual(docAgeMatrix, dashboardAgeNovMatrix, 'region-age table must match dashboard cell-for-cell');
            }

            const computed = buildCaseMeetingReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                registrations: [],
                excelEmergencies: [],
                month: '2026-11',
                grouping: { teams: [], subTeamParent: '', subTeamReports: {} },
            });
            const regionTables = buildCaseMeetingRegionTables({ referrals: FAKE_REFERRALS, month: '2026-11' });
            const staticHtml = renderToStaticMarkup(
                React.createElement(CaseMeetingDocument, {
                    centerName: '가짜정신건강복지센터',
                    computed,
                    regionTables,
                    input: {
                        overview: { regularMeetings: '', advisoryMeetings: '', place: '', attendees: '', method: '' },
                        caseManagement: {
                            adult: emptyCaseManagementNumbers(),
                            youth: emptyCaseManagementNumbers(),
                            suicide: emptyCaseManagementNumbers(),
                        },
                        emergencyRefNos: [],
                        emergencyExcluded: [],
                        emergencyNotes: {},
                    },
                    photos: [],
                    editable: false,
                    onInput: () => {},
                    onPhoto: () => {},
                }),
            );
            const idx7 = staticHtml.indexOf('7. 응급개입 현황');
            const idxRegionMonth = staticHtml.indexOf('지역 / 월별 추이 분석 (2026년)');
            const idxRegionAge = staticHtml.indexOf('지역 / 연령별 현황 (11월)');
            const idxCharts = staticHtml.indexOf('분포 그래프');
            assert.ok(idx7 > 0 && idxRegionMonth > idx7 && idxRegionAge > idxRegionMonth && idxCharts > idxRegionAge);
        } finally {
            if (root || viewRoot) {
                await act(async () => {
                    if (root) root.unmount();
                    if (viewRoot) viewRoot.unmount();
                });
            }
            delete globalThis.__savedDownloads;
            dom.restore();
            graph.cleanup();
        }
    });
});
