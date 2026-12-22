import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { transpileGraph, CASE_MEETING_VIEW_FILES } from './caseMeetingTranspile.js';

function createSizedMiniDom(rectWidth = 420, rectHeight = 240) {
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
        get offsetWidth() {
            return rectWidth;
        }
        get offsetHeight() {
            return rectHeight;
        }
        get clientWidth() {
            return rectWidth;
        }
        get clientHeight() {
            return rectHeight;
        }
        get children() {
            return this.childNodes.filter(c => c.nodeType === 1);
        }
        get options() {
            return this.getElementsByTagName('option');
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
        getBoundingClientRect() {
            return {
                width: rectWidth,
                height: rectHeight,
                top: 0,
                left: 0,
                right: rectWidth,
                bottom: rectHeight,
                x: 0,
                y: 0,
            };
        }
        getBBox() {
            return { x: 0, y: 0, width: 48, height: 14 };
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
            constructor(cb) {
                this._cb = cb;
            }
            observe(target) {
                if (typeof this._cb === 'function') {
                    this._cb([
                        {
                            target,
                            contentRect: { width: rectWidth, height: rectHeight },
                        },
                    ]);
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
            for (const id of activeTimers) globalThis.clearTimeout(id);
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

function getReactProps(el) {
    const key = Object.keys(el).find(k => k.startsWith('__reactProps$'));
    return key ? el[key] : null;
}

const LONG_LABEL_REFERRALS = [
    {
        refNo: 'ST-26-001',
        name: '가짜일',
        phone: '010-0000-1001',
        requestDate: '2026-11-01',
        referralPath: '읍면동 행정복지센터',
        diagnosisName: '구분하기 어려움',
        criLevel: 'c',
        team: '자살예방센터',
        subTeam: '',
        age: 42,
        gender: '여성',
        actionResult: '등록관리(기등록 포함)',
        closureStatus: '미종결',
        region: '창전동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-002',
        name: '가짜이',
        phone: '010-0000-1002',
        requestDate: '2026-11-03',
        referralPath: '읍면동 행정복지센터',
        diagnosisName: '구분하기 어려움',
        criLevel: 'c',
        team: '자살예방센터',
        subTeam: '',
        age: 45,
        gender: '여성',
        actionResult: '등록관리',
        closureStatus: '종결',
        region: '창전동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-003',
        name: '가짜삼',
        phone: '010-0000-1003',
        requestDate: '2026-11-05',
        referralPath: '읍면동 행정복지센터',
        diagnosisName: '구분하기 어려움',
        criLevel: 'b',
        team: '자살예방센터',
        subTeam: '',
        age: 48,
        gender: '남성',
        actionResult: '등록관리',
        closureStatus: '미종결',
        region: '중리동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-004',
        name: '가짜사',
        phone: '010-0000-1004',
        requestDate: '2026-11-08',
        referralPath: '읍면동 행정복지센터',
        diagnosisName: '아동기정신질환 및 정신건강문제',
        criLevel: 'b',
        team: '아동청소년',
        subTeam: '',
        age: 14,
        gender: '여성',
        actionResult: '서비스연계',
        closureStatus: '미종결',
        region: '관고동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-005',
        name: '가짜오',
        phone: '010-0000-1005',
        requestDate: '2026-11-10',
        referralPath: '지역사회복지관',
        diagnosisName: '아동기정신질환 및 정신건강문제',
        criLevel: 'c',
        team: '아동청소년',
        subTeam: '',
        age: 17,
        gender: '남성',
        actionResult: '서비스연계',
        closureStatus: '종결',
        region: '창전동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-006',
        name: '가짜육',
        phone: '010-0000-1006',
        requestDate: '2026-11-12',
        referralPath: '지역사회복지관',
        diagnosisName: '아동기정신질환 및 정신건강문제',
        criLevel: 'a',
        team: '회복팀',
        subTeam: '',
        age: 34,
        gender: '여성',
        actionResult: '치료연계',
        closureStatus: '미종결',
        region: '중리동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-007',
        name: '가짜칠',
        phone: '010-0000-1007',
        requestDate: '2026-11-15',
        referralPath: '지역사회복지관',
        diagnosisName: '우울증',
        criLevel: 'c',
        team: '회복팀',
        subTeam: '',
        age: 55,
        gender: '여성',
        actionResult: '지속상담',
        closureStatus: '미종결',
        region: '관고동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-008',
        name: '가짜팔',
        phone: '010-0000-1008',
        requestDate: '2026-11-18',
        referralPath: '정신보건기관',
        diagnosisName: '우울증',
        criLevel: 'c',
        team: '남부분소',
        subTeam: '회복',
        age: 68,
        gender: '남성',
        actionResult: '지속상담',
        closureStatus: '종결',
        region: '창전동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-009',
        name: '가짜구',
        phone: '010-0000-1009',
        requestDate: '2026-11-22',
        referralPath: '정신보건기관',
        diagnosisName: '구분하기 어려움',
        criLevel: 'd',
        team: '남부분소',
        subTeam: '',
        age: 26,
        gender: '여성',
        actionResult: '등록관리',
        closureStatus: '미종결',
        region: '중리동',
        assignee: '관리○○',
        notes: [],
    },
    {
        refNo: 'ST-26-010',
        name: '가짜십',
        phone: '010-0000-1010',
        requestDate: '2026-11-25',
        referralPath: '경찰서',
        diagnosisName: '불안장애',
        criLevel: 'a',
        team: '증진팀',
        subTeam: '',
        age: 41,
        gender: '남성',
        actionResult: '정보제공',
        closureStatus: '미종결',
        region: '관고동',
        assignee: '관리○○',
        notes: [],
    },
];

const FAKE_SUICIDE_ATTEMPTERS = [
    {
        uid: 'SA-ST-01',
        sn: 1,
        name: '시도일',
        receiptDate: '2026-11-03',
        gender: '여성',
        age: '34',
        region: '창전동',
        requestAgency: '가짜경찰서',
        pic: '담당일',
        infoTarget: '자살시도자',
        processingStatus: '서비스동의',
        interventionStatus: '자살위기지원서비스(등록_미등록)',
        registrationStatus: '기등록자',
        assignee: '관리○○',
        notes: [],
        attachments: [],
    },
    {
        uid: 'SA-ST-02',
        sn: 2,
        name: '시도이',
        receiptDate: '2026-11-09',
        gender: '여성',
        age: '29',
        region: '중리동',
        requestAgency: '가짜소방서',
        pic: '담당이',
        infoTarget: '자살시도자',
        processingStatus: '서비스동의',
        interventionStatus: '연계(등록)',
        registrationStatus: '기등록자',
        assignee: '관리○○',
        notes: [],
        attachments: [],
    },
    {
        uid: 'SA-ST-03',
        sn: 3,
        name: '시도삼',
        receiptDate: '2026-11-15',
        gender: '남성',
        age: '48',
        region: '관고동',
        requestAgency: '가짜경찰서',
        pic: '담당삼',
        infoTarget: '자살시도자',
        processingStatus: '개인정보파기',
        disposalReason: '서비스거부',
        interventionStatus: '일반상담(미등록)',
        registrationStatus: '미등록',
        assignee: '관리○○',
        notes: [],
        attachments: [],
    },
    {
        uid: 'SA-ST-04',
        sn: 4,
        name: '시도사',
        receiptDate: '2026-11-24',
        gender: '남성',
        age: '52',
        region: '창전동',
        requestAgency: '가짜병원',
        pic: '담당사',
        infoTarget: '자살시도자',
        processingStatus: '처리중',
        interventionStatus: '일반상담(미등록)',
        registrationStatus: '확인중',
        assignee: '관리○○',
        notes: [],
        attachments: [],
    },
];

describe('ReportCharts & ReportsPage Stitch v2 label/legend/header/region regression suite', () => {
    it('computes single-leader, partial-tie, and all-way-tie rank summaries accurately', async () => {
        const graph = transpileGraph(['components/reports/ReportCharts.tsx']);
        try {
            const { buildTopRankSummary, formatChartPercent } = await graph.importModule(
                'components/reports/ReportCharts.mjs',
            );

            assert.equal(formatChartPercent(4, 10), '40%');
            assert.equal(formatChartPercent(3, 8), '37.5%');
            assert.equal(formatChartPercent(0, 10), '0%');

            const single = buildTopRankSummary(
                [
                    { name: '읍면동 행정복지센터', value: 4 },
                    { name: '지역사회복지관', value: 3 },
                    { name: '경찰서', value: 3 },
                ],
                10,
            );
            assert.equal(single.label, '1위: 읍면동 행정복지센터 4건 (40%)');
            assert.deepEqual([...single.leaderNames], ['읍면동 행정복지센터']);

            const partialTie = buildTopRankSummary(
                [
                    { name: '가족', value: 4 },
                    { name: '본인', value: 4 },
                    { name: '경찰서', value: 2 },
                ],
                10,
            );
            assert.equal(partialTie.label, '1위: 가족 · 본인 각 4건 (40%)');
            assert.deepEqual([...partialTie.leaderNames], ['가족', '본인']);

            const allWayTie = buildTopRankSummary(
                [
                    { name: '회복', value: 1 },
                    { name: '세부팀 미지정', value: 1 },
                ],
                2,
            );
            assert.equal(allWayTie.label, '1위: 회복 · 세부팀 미지정 각 1건 (50%)');
            assert.equal(allWayTie.leaderNames.size, 0);
        } finally {
            graph.cleanup();
        }
    });

    it('renders full untruncated names, counts, percentages, totals, rank-1 chips, and preserves region table download buttons across tabs', async () => {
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
                    export const getSubTeamParent = () => '남부분소';
                    export const getOrgConfig = () => ({
                        teams: [
                            { name: '증진팀', report: '나이' },
                            { name: '회복팀', report: '회복' },
                            { name: '자살예방센터', report: '자살' },
                            { name: '아동청소년', report: '아동/청소년' },
                            { name: '남부분소', report: '분소' },
                        ],
                        subTeamParent: '남부분소',
                        subTeamReports: { 회복: '회복' },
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
                '__pkg__/file-saver.mjs': `export function saveAs() {}`,
                '__pkg__/html2canvas.mjs': `export default async function html2canvas() { return { toDataURL: () => '' }; }`,
            },
        );

        const dom = createSizedMiniDom(420, 240);
        let root = null;
        try {
            const { default: ReportsPage } = await graph.importModule('components/reports/ReportsPage.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            await act(async () => {
                root.render(
                    React.createElement(ReportsPage, {
                        referrals: LONG_LABEL_REFERRALS,
                        suicideAttempterReferrals: FAKE_SUICIDE_ATTEMPTERS,
                        sortedTeamTabs: ['증진팀', '회복팀', '자살예방센터', '아동청소년', '남부분소'],
                        users: [],
                        currentUser: { role: 'admin' },
                    }),
                );
            });

            const allNodes = () => host.getElementsByTagName('*');
            const findAttr = (attr, val) => allNodes().find(el => el.getAttribute(attr) === val);

            for (const title of [
                '의뢰 사유/경로 분석',
                '진단명 분포 (전문가용)',
                '팀별 의뢰 점유율',
                '연령대별 분포',
                '성별 분포',
                '위기 등급 현황',
                '조치결과 분석',
            ]) {
                const card = findAttr('data-report-card', title);
                assert.ok(card, `expected card ${title} to render`);
                assert.equal(
                    card.textContent.includes('…'),
                    false,
                    `card ${title} must not contain ellipsis truncation: ${card.textContent}`,
                );
                const totalEl = findAttr('data-chart-total', title);
                assert.ok(totalEl, `expected total badge on ${title}`);
                assert.equal(totalEl.textContent, '총 10건');
            }

            assert.equal(
                findAttr('data-chart-top', '의뢰 사유/경로 분석').textContent,
                '1위: 읍면동 행정복지센터 4건 (40%)',
            );
            assert.equal(
                findAttr('data-chart-top', '진단명 분포 (전문가용)').textContent,
                '1위: 구분하기 어려움 4건 (40%)',
            );
            assert.equal(
                findAttr('data-chart-top', '연령대별 분포').textContent,
                '1위: 40대 4건 (40%)',
            );
            assert.equal(
                findAttr('data-chart-top', '조치결과 분석').textContent,
                '1위: 등록관리 4건 (40%)',
            );

            const pathLegendText = findAttr('data-chart-legend', '의뢰 사유/경로 분석').textContent;
            assert.ok(pathLegendText.includes('읍면동 행정복지센터·4건 (40%)'));
            assert.ok(pathLegendText.includes('지역사회복지관·3건 (30%)'));
            assert.ok(pathLegendText.includes('정신보건기관·2건 (20%)'));
            assert.ok(pathLegendText.includes('경찰서·1건 (10%)'));

            const diagLegendText = findAttr('data-chart-legend', '진단명 분포 (전문가용)').textContent;
            assert.ok(diagLegendText.includes('구분하기 어려움·4건 (40%)'));
            assert.ok(diagLegendText.includes('아동기정신질환 및 정신건강문제·3건 (30%)'));
            assert.ok(diagLegendText.includes('우울증·2건 (20%)'));
            assert.ok(diagLegendText.includes('불안장애·1건 (10%)'));

            const svgTexts = host.getElementsByTagName('text').map(el => el.textContent).join(' | ');
            assert.ok(svgTexts.includes('40%'), `expected 40% slice label in SVG, got: ${svgTexts}`);
            assert.ok(svgTexts.includes('30%'), `expected 30% slice label in SVG, got: ${svgTexts}`);
            assert.ok(svgTexts.includes('등록관리'), `expected full bar tick 등록관리 in SVG, got: ${svgTexts}`);
            assert.ok(svgTexts.includes('10대 미만'), `expected full bar tick 10대 미만 in SVG, got: ${svgTexts}`);
            assert.ok(svgTexts.includes('4건 (40%)'), `expected count+percent bar label in SVG, got: ${svgTexts}`);
            assert.equal(svgTexts.includes('…'), false, `SVG labels must never truncate with ellipsis: ${svgTexts}`);

            const monthTableEl = dom.doc.getElementById('region-month-table');
            const ageTableEl = dom.doc.getElementById('region-age-table');
            assert.ok(monthTableEl, 'expected #region-month-table to remain rendered');
            assert.ok(ageTableEl, 'expected #region-age-table to remain rendered');

            const buttons = host.getElementsByTagName('button');
            const monthDlBtn = buttons.find(b => b.getAttribute('aria-label') === '지역 / 월별 추이 분석 엑셀 다운로드');
            const ageDlBtn = buttons.find(b => b.getAttribute('aria-label') === '지역 / 연령별 현황 엑셀 다운로드');
            assert.ok(monthDlBtn, 'expected region-month Excel download button to remain rendered');
            assert.ok(ageDlBtn, 'expected region-age Excel download button to remain rendered');

            const nambuTabBtn = buttons.find(b => b.textContent.includes('남부분소'));
            assert.ok(nambuTabBtn, 'expected branch tab button');
            await act(async () => {
                getReactProps(nambuTabBtn).onClick();
            });

            const subTeamCard = findAttr('data-report-card', '남부분소 세부 분류 현황');
            assert.ok(subTeamCard, 'expected branch sub-team card to render');
            assert.equal(subTeamCard.textContent.includes('…'), false);
            assert.equal(findAttr('data-chart-total', '남부분소 세부 분류 현황').textContent, '총 2건');
            assert.ok(
                findAttr('data-chart-legend', '남부분소 세부 분류 현황').textContent.includes('세부팀 미지정·1건 (50%)'),
            );

            const suicideTabBtn = host
                .getElementsByTagName('button')
                .find(b => b.textContent.includes('자살시도자'));
            assert.ok(suicideTabBtn, 'expected suicide tab button');
            await act(async () => {
                getReactProps(suicideTabBtn).onClick();
            });

            const procCard = dom.doc.getElementById('suicide-chart-processing');
            const regCard = dom.doc.getElementById('suicide-chart-registration');
            assert.ok(procCard, 'expected #suicide-chart-processing');
            assert.ok(regCard, 'expected #suicide-chart-registration');
            assert.equal(procCard.textContent.includes('…'), false);
            assert.equal(regCard.textContent.includes('…'), false);
            assert.equal(findAttr('data-chart-total', '처리구분별 분포').textContent, '총 4건');
            assert.equal(
                findAttr('data-chart-top', '처리구분별 분포').textContent,
                '1위: 서비스동의 2건 (50%)',
            );
            assert.ok(
                findAttr('data-chart-legend', '처리구분별 분포').textContent.includes('개인정보파기·1건 (25%)'),
            );
            assert.ok(
                findAttr('data-chart-legend', '등록 여부별 분포').textContent.includes('기등록자·2건 (50%)'),
            );
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
            graph.cleanup();
        }
    });

    it('wraps very long bar Y-axis labels across two tspans without truncating a single character', async () => {
        const graph = transpileGraph(['components/reports/ReportCharts.tsx']);
        const dom = createSizedMiniDom(520, 260);
        let root = null;
        try {
            const { ReportBarChart } = await graph.importModule('components/reports/ReportCharts.mjs');
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            const longBarData = [
                { name: '아동기정신질환 및 정신건강문제', value: 7 },
                { name: '자살위기지원서비스(등록_미등록)', value: 3 },
            ];

            await act(async () => {
                root.render(
                    React.createElement(ReportBarChart, {
                        title: '장문 항목 막대 검증',
                        data: longBarData,
                    }),
                );
            });

            const textNodes = host.getElementsByTagName('text');
            const combinedSvgText = textNodes.map(t => t.textContent).join(' | ');
            assert.equal(combinedSvgText.includes('…'), false);
            assert.ok(combinedSvgText.includes('아동기정신질환 및정신건강문제') || combinedSvgText.includes('아동기정신질환 및 정신건강문제'));
            assert.ok(combinedSvgText.includes('자살위기지원서비스(등록_미등록)'));
            assert.ok(combinedSvgText.includes('7건 (70%)'));
            assert.ok(combinedSvgText.includes('3건 (30%)'));

            const legendText = host
                .getElementsByTagName('*')
                .find(el => el.getAttribute('data-chart-legend') === '장문 항목 막대 검증').textContent;
            assert.ok(legendText.includes('아동기정신질환 및 정신건강문제·7건 (70%)'));
            assert.ok(legendText.includes('자살위기지원서비스(등록_미등록)·3건 (30%)'));
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
            graph.cleanup();
        }
    });

    it('renders identical v3.4.3 upgraded totals, rank-1 badges, center donut sum, 2-line Y-axis wrapping, and count+percent labels in fixedSize print/report mode', async () => {
        const graph = transpileGraph(['components/reports/ReportCharts.tsx']);
        const dom = createSizedMiniDom(0, 0);
        let root = null;
        try {
            const { ReportPieChart, ReportBarChart, AGE_BAR_CHART_COLOR } = await graph.importModule(
                'components/reports/ReportCharts.mjs',
            );
            const host = dom.doc.createElement('div');
            dom.doc.body.appendChild(host);
            root = createRoot(host);

            const donutData = [
                { name: '읍면동 행정복지센터', value: 4 },
                { name: '아동기정신질환 및 정신건강문제', value: 3 },
                { name: '구분하기 어려움', value: 2 },
                { name: '경찰서', value: 1 },
            ];
            const barData = [
                { name: '아동기정신질환 및 정신건강문제', value: 6 },
                { name: '30대', value: 3 },
                { name: '10대 미만', value: 1 },
            ];

            await act(async () => {
                root.render(
                    React.createElement(
                        'div',
                        null,
                        React.createElement(ReportPieChart, {
                            title: '사례회의 도넛 검증',
                            data: donutData,
                            fixedSize: { width: 310, height: 185 },
                            titleColor: '#1f3864',
                        }),
                        React.createElement(ReportBarChart, {
                            title: '사례회의 막대 검증',
                            data: barData,
                            color: AGE_BAR_CHART_COLOR,
                            fixedSize: { width: 580, height: 180 },
                            titleColor: '#1f3864',
                        }),
                    ),
                );
            });

            const allNodes = () => host.getElementsByTagName('*');
            const findAttr = (attr, val) => allNodes().find(el => el.getAttribute(attr) === val);

            assert.equal(host.getElementsByClassName('recharts-responsive-container').length, 0);
            const surfaces = host.getElementsByClassName('recharts-surface');
            assert.equal(surfaces.length, 2);
            assert.equal(Number(surfaces[0].getAttribute('width')), 310);
            assert.equal(Number(surfaces[1].getAttribute('width')), 580);

            assert.equal(host.textContent.includes('…'), false);
            assert.equal(findAttr('data-chart-total', '사례회의 도넛 검증').textContent, '총 10건');
            assert.equal(
                findAttr('data-chart-top', '사례회의 도넛 검증').textContent,
                '1위: 읍면동 행정복지센터 4건 (40%)',
            );
            assert.equal(findAttr('data-chart-total', '사례회의 막대 검증').textContent, '총 10건');
            assert.equal(
                findAttr('data-chart-top', '사례회의 막대 검증').textContent,
                '1위: 아동기정신질환 및 정신건강문제 6건 (60%)',
            );

            const donutCardText = findAttr('data-report-chart', '사례회의 도넛 검증').textContent;
            assert.ok(donutCardText.includes('합계'));
            assert.ok(donutCardText.includes('총 10건'));

            const donutLegend = findAttr('data-chart-legend', '사례회의 도넛 검증');
            assert.ok(donutLegend.textContent.includes('읍면동 행정복지센터 4건 (40%)'));
            assert.ok(donutLegend.textContent.includes('아동기정신질환 및 정신건강문제 3건 (30%)'));
            assert.ok(donutLegend.textContent.includes('구분하기 어려움 2건 (20%)'));
            assert.ok(donutLegend.textContent.includes('경찰서 1건 (10%)'));

            const leaderItems = allNodes().filter(el => el.getAttribute('data-legend-rank') === '1');
            assert.equal(leaderItems.length, 2);
            assert.equal(leaderItems[0].getAttribute('data-legend-item'), '읍면동 행정복지센터');
            assert.equal(leaderItems[1].getAttribute('data-legend-item'), '아동기정신질환 및 정신건강문제');

            const svgTexts = host.getElementsByTagName('text').map(t => t.textContent).join(' | ');
            assert.ok(svgTexts.includes('40%'));
            assert.ok(svgTexts.includes('30%'));
            assert.ok(svgTexts.includes('20%'));
            assert.ok(svgTexts.includes('10%'));
            assert.ok(svgTexts.includes('6건 (60%)'));
            assert.ok(svgTexts.includes('3건 (30%)'));
            assert.ok(svgTexts.includes('1건 (10%)'));
            assert.ok(
                svgTexts.includes('아동기정신질환 및정신건강문제') ||
                    svgTexts.includes('아동기정신질환 및 정신건강문제'),
            );
        } finally {
            if (root) {
                await act(async () => {
                    root.unmount();
                });
            }
            dom.restore();
            graph.cleanup();
        }
    });
});
