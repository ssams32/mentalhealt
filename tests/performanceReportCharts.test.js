import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

function transpileGraph(files, stubs = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-report-charts-'));
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

    for (const [relStub, stubCode] of Object.entries(stubs)) {
        const dest = path.join(tmpDir, relStub);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, stubCode);
    }

    for (const relFile of files) {
        const rawSrc = fs.readFileSync(path.join(repoRoot, relFile), 'utf8');
        const isTsx = relFile.endsWith('.tsx');
        const { outputText } = ts.transpileModule(rawSrc, {
            fileName: relFile,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2020,
                jsx: isTsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
            },
        });
        let rewritten = outputText.replace(
            /(from\s+['"])(\.[^'"]+)(['"])/g,
            (_, pre, spec, post) => {
                if (spec.endsWith('.mjs') || spec.endsWith('.js') || spec.endsWith('.json')) {
                    return `${pre}${spec}${post}`;
                }
                return `${pre}${spec}.mjs${post}`;
            }
        );
        for (const pkgStub of Object.keys(stubs)) {
            if (pkgStub.startsWith('__pkg__/')) {
                const pkgName = pkgStub.slice('__pkg__/'.length).replace(/\.mjs$/, '');
                const absStubUrl = pathToFileURL(path.join(tmpDir, pkgStub)).href;
                rewritten = rewritten.replaceAll(`'${pkgName}'`, `'${absStubUrl}'`).replaceAll(`"${pkgName}"`, `"${absStubUrl}"`);
            }
        }
        const outRel = relFile.replace(/\.tsx?$/, '.mjs').replace(/\.js$/, '.mjs');
        const dest = path.join(tmpDir, outRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, rewritten);
    }

    return {
        importModule: async (relOut) => import(pathToFileURL(path.join(tmpDir, relOut)).href),
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

function createZeroSizeDomEnvironment() {
    class MiniIFrame {}
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag : undefined;
            this.namespaceURI = ns || 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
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
        addEventListener() {}
        removeEventListener() {}
        getBoundingClientRect() {
            return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
        }
        getBBox() {
            return { x: 0, y: 0, width: 40, height: 14 };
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
            const out = [];
            for (const c of this.childNodes) {
                if (c.nodeType === 1) {
                    if (c.tagName === tag || tag === '*') out.push(c);
                    out.push(...c.querySelectorAll(tag));
                }
            }
            return out;
        }
        get innerHTML() {
            return this.childNodes.map(c => c.outerHTML).join('');
        }
        get outerHTML() {
            if (this.nodeType === 3) return this._text;
            if (this.nodeType === 8) return '';
            const attrs = [...this.attributes.entries()].map(([k, v]) => `${k}="${v}"`).join(' ');
            return `<${this.tagName}${attrs ? ' ' + attrs : ''}>${this.innerHTML}</${this.tagName}>`;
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
        addEventListener() {},
        removeEventListener() {},
    };
    doc.body.ownerDocument = doc;
    doc.documentElement.ownerDocument = doc;
    const win = {
        document: doc,
        HTMLIFrameElement: MiniIFrame,
        navigator: { userAgent: 'node' },
        addEventListener() {},
        removeEventListener() {},
        getComputedStyle: () => ({}),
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
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

const FAKE_REFERRALS = [
    {
        refNo: 'FAKE-01',
        name: '가짜대상일',
        requestDate: '2026-11-03',
        referralPath: '경찰서',
        team: '증진팀',
        criLevel: 'a',
        actionResult: '치료연계',
        diagnosisName: '우울증',
        region: '가짜동',
        age: 32,
        gender: '남성',
        assignee: '가짜담당일',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'FAKE-02',
        name: '가짜대상이',
        requestDate: '2026-11-12',
        referralPath: '경찰서',
        team: '증진팀',
        criLevel: 'c',
        actionResult: '지속상담',
        diagnosisName: '우울증',
        region: '가짜동',
        age: 38,
        gender: '여성',
        assignee: '가짜담당일',
        closureStatus: '미종결',
        notes: [],
    },
    {
        refNo: 'FAKE-03',
        name: '가짜대상삼',
        requestDate: '2026-11-21',
        referralPath: '보건소',
        team: '회복팀',
        criLevel: 'c',
        actionResult: '처리중',
        diagnosisName: '조현병',
        region: '나짜동',
        age: 54,
        gender: '여성',
        assignee: '가짜담당이',
        closureStatus: '미종결',
        notes: [],
    },
    {
        refNo: 'FAKE-04',
        name: '가짜대상사',
        requestDate: '2026-11-28',
        referralPath: '자가의뢰',
        team: '아동청소년',
        criLevel: 'b',
        actionResult: '서비스연계',
        diagnosisName: '불안장애',
        region: '다짜동',
        age: 16,
        gender: '남성',
        assignee: '가짜담당삼',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'FAKE-OUT-BEFORE',
        name: '기간밖이전',
        requestDate: '2026-10-31',
        referralPath: '소방서',
        team: '자살예방센터',
        criLevel: 'e',
        actionResult: '종결',
        diagnosisName: '치매',
        region: '외부동',
        age: 82,
        gender: '남성',
        assignee: '외부담당',
        closureStatus: '종결',
        notes: [],
    },
    {
        refNo: 'FAKE-OUT-AFTER',
        name: '기간밖이후',
        requestDate: '2026-12-01',
        referralPath: '주민센터',
        team: '자살예방센터',
        criLevel: 'd',
        actionResult: '종결',
        diagnosisName: '물질중독',
        region: '외부동',
        age: 24,
        gender: '여성',
        assignee: '외부담당',
        closureStatus: '종결',
        notes: [],
    },
];

describe('Performance report charts: data alignment and print SVG rendering', () => {
    it('builds chart distributions that match report section counts 1:1 and exclude out-of-period referrals', async () => {
        const graph = transpileGraph(['utils/performanceReport.ts'], { 'types.mjs': 'export {};' });
        try {
            const { buildPerformanceReport, buildPerformanceReportCharts, performanceReportToRows } =
                await graph.importModule('utils/performanceReport.mjs');

            const report = buildPerformanceReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                from: '2026-11-01',
                to: '2026-11-30',
            });
            const charts = buildPerformanceReportCharts(report);
            const findSection = (title) => report.sections.find(s => s.title === title);

            const expectedFromThreeColSection = (title) =>
                findSection(title)
                    .rows.slice(0, -1)
                    .map(row => ({ name: row[0], value: row[1] }));

            assert.deepEqual(charts.referralPath, expectedFromThreeColSection('의뢰경로별'));
            assert.deepEqual(charts.team, expectedFromThreeColSection('팀별'));
            assert.deepEqual(charts.crisisLevel, expectedFromThreeColSection('위기등급별'));
            assert.deepEqual(charts.diagnosis, expectedFromThreeColSection('진단명별'));

            const expectedAge = findSection('연령대·성별')
                .rows.slice(0, -1)
                .map(row => ({ name: row[0], value: row[row.length - 1] }));
            assert.deepEqual(charts.age, expectedAge);

            assert.deepEqual(charts.referralPath, [
                { name: '경찰서', value: 2 },
                { name: '보건소', value: 1 },
                { name: '자가의뢰', value: 1 },
            ]);
            assert.deepEqual(charts.age, [
                { name: '10대', value: 1 },
                { name: '30대', value: 2 },
                { name: '50대', value: 1 },
            ]);

            const serialized = JSON.stringify(charts);
            for (const outOfPeriodToken of ['소방서', '주민센터', '자살예방센터', '치매', '물질중독', '80대 이상', '20대']) {
                assert.equal(serialized.includes(outOfPeriodToken), false, `out-of-period token leaked: ${outOfPeriodToken}`);
            }

            const excelRows = performanceReportToRows(report, '가짜정신건강복지센터');
            assert.deepEqual(excelRows[0], ['가짜정신건강복지센터 실적 보고서']);
            assert.equal(excelRows.some(r => r[0] === '분포 그래프'), false);

            const emptyReport = buildPerformanceReport({
                referrals: FAKE_REFERRALS,
                suicideAttempters: [],
                from: '2026-09-01',
                to: '2026-09-30',
            });
            assert.deepEqual(buildPerformanceReportCharts(emptyReport), {
                referralPath: [],
                team: [],
                crisisLevel: [],
                diagnosis: [],
                age: [],
            });
        } finally {
            graph.cleanup();
        }
    });

    it('renders fixed-size Recharts SVGs inside the hidden 0x0 .print-only portal and modal preview', async () => {
        const graph = transpileGraph(
            [
                'utils/performanceReport.ts',
                'utils/excelSanitize.ts',
                'components/reports/ReportCharts.tsx',
                'components/reports/PerformanceReportView.tsx',
            ],
            {
                'types.mjs': 'export {};',
                'services/orgConfig.mjs': "export const getOrgName = () => '가짜정신건강복지센터';",
                'utils/date.mjs': "export const todayKST = () => '2026-12-07';",
                '__pkg__/file-saver.mjs': 'export const saveAs = () => {}; export default saveAs;',
            }
        );
        const env = createZeroSizeDomEnvironment();
        try {
            const { default: PerformanceReportView } = await graph.importModule(
                'components/reports/PerformanceReportView.mjs'
            );

            const mountNode = env.doc.createElement('div');
            env.doc.body.appendChild(mountNode);
            const root = createRoot(mountNode);

            await act(async () => {
                root.render(
                    React.createElement(PerformanceReportView, {
                        referrals: FAKE_REFERRALS,
                        suicideAttempters: [],
                        onClose: () => {},
                    })
                );
            });

            const printContainers = env.doc.body.getElementsByClassName('print-only');
            assert.equal(printContainers.length, 1);
            const printContainer = printContainers[0];
            assert.equal(
                (printContainer.getAttribute('class') || '').includes('performance-report-print'),
                true
            );

            const responsiveWrappers = printContainer.getElementsByClassName('recharts-responsive-container');
            assert.equal(responsiveWrappers.length, 0);

            const printChartSurfaces = printContainer
                .getElementsByClassName('recharts-surface')
                .filter(node => Number(node.getAttribute('width')) >= 200);
            assert.equal(printChartSurfaces.length, 5);

            for (const surface of printChartSurfaces) {
                assert.equal(surface.tagName, 'svg');
                assert.ok(Number(surface.getAttribute('width')) > 0);
                assert.ok(Number(surface.getAttribute('height')) > 0);
            }

            const printHtml = printContainer.innerHTML;
            for (const chartTitle of [
                '의뢰경로별 분포',
                '팀별 분포',
                '위기등급별 분포',
                '진단명별 분포',
                '연령대별 분포',
            ]) {
                assert.equal(printHtml.includes(`data-report-chart="${chartTitle}"`), true, `missing chart: ${chartTitle}`);
            }

            assert.equal(printHtml.includes('경찰서 50%'), true);
            assert.equal(printHtml.includes('증진팀 50%'), true);
            assert.equal(printHtml.includes('우울증 50%'), true);
            assert.equal(printHtml.includes('2건'), true);
            assert.equal(printHtml.includes('1건'), true);

            assert.equal(printHtml.includes('#0088FE'), true);
            assert.equal(printHtml.includes('#8884d8'), true);
            assert.equal(printHtml.includes('#FFBB28'), true);
            assert.equal(printHtml.includes('#10b981'), true);

            const previewChartSurfaces = mountNode
                .getElementsByClassName('recharts-surface')
                .filter(node => Number(node.getAttribute('width')) >= 200);
            assert.equal(previewChartSurfaces.length, 5);

            await act(async () => {
                root.unmount();
            });
        } finally {
            env.restore();
            graph.cleanup();
        }
    });
});
