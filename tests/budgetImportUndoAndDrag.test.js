import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBudgetDomainModules() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-import-undo-drag-ts-'));
    const files = [
        'budgetYear.ts',
        'budgetTree.ts',
        'budgetImport.ts',
        'proposalMatch.ts',
        'reconcile.ts',
        'manualEntrySelection.ts',
        'manualProposalImport.ts',
    ];
    try {
        for (const file of files) {
            const srcPath = path.join(REPO_ROOT, 'components/budget', file);
            const raw = fs.readFileSync(srcPath, 'utf8');
            const rewritten = raw.replace(
                /(from\s+['"])(\.[^'"]+)(['"])/g,
                (_, pre, spec, post) => (spec.endsWith('.mjs') ? `${pre}${spec}${post}` : `${pre}${spec}.mjs${post}`)
            );
            const transpiled = ts.transpileModule(rewritten, {
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2022,
                },
                fileName: srcPath,
            }).outputText;
            fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, '.mjs')), transpiled, 'utf8');
        }
        const loaded = {};
        for (const file of files) {
            const key = file.replace(/\.ts$/, '');
            loaded[key] = await import(pathToFileURL(path.join(tmpDir, `${key}.mjs`)).href);
        }
        return loaded;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

async function loadManualEntryModalComponent() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-undo-drag-bundle-'));
    const outFile = path.join(tmpDir, 'BudgetPage.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        xlsx: import.meta.resolve('xlsx'),
    };
    try {
        await esbuild.build({
            entryPoints: [path.join(REPO_ROOT, 'components/budget/BudgetPage.tsx')],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            external: Object.keys(resolvedUrls),
            logLevel: 'silent',
        });
        let bundled = fs.readFileSync(outFile, 'utf8');
        for (const [pkg, url] of Object.entries(resolvedUrls)) {
            bundled = bundled.replaceAll(`"${pkg}"`, JSON.stringify(url)).replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        const mod = await import(pathToFileURL(outFile).href);
        return mod.ManualEntryModal;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function createInteractiveMiniDom() {
    class MiniIFrame {}
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag.toLowerCase() : undefined;
            this.namespaceURI = ns || 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this._listeners = new Map();
            this.value = '';
            this.attributeWrites = 0;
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
            const strVal = String(v);
            if (this.attributes.get(k) !== strVal) {
                this.attributeWrites += 1;
            }
            this.attributes.set(k, strVal);
        }
        setAttributeNS(_ns, k, v) {
            this.setAttribute(k, v);
        }
        removeAttribute(k) {
            if (this.attributes.has(k)) {
                this.attributeWrites += 1;
                this.attributes.delete(k);
            }
        }
        getAttribute(k) {
            return this.attributes.get(k) ?? null;
        }
        matchesSimple(token) {
            if (this.nodeType !== 1) return false;
            const trimmed = token.trim();
            if (!trimmed) return false;
            const attrMatch = /^([a-z0-9_-]+)?\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(trimmed);
            if (attrMatch) {
                const [, tagPart, attrName, attrVal] = attrMatch;
                if (tagPart && this.tagName !== tagPart.toLowerCase()) return false;
                if (!this.attributes.has(attrName)) return false;
                if (attrVal !== undefined && this.attributes.get(attrName) !== attrVal) return false;
                return true;
            }
            return this.tagName === trimmed.toLowerCase();
        }
        matches(selector) {
            return selector.split(',').some(part => this.matchesSimple(part));
        }
        closest(selector) {
            let curr = this;
            while (curr && curr.nodeType === 1) {
                if (curr.matches(selector)) return curr;
                curr = curr.parentNode;
            }
            return null;
        }
        findByTestId(testId) {
            if (this.nodeType === 1 && this.getAttribute('data-testid') === testId) return this;
            for (const c of this.childNodes) {
                const found = c.findByTestId?.(testId);
                if (found) return found;
            }
            return null;
        }
        findAll(predicate, acc = []) {
            if (this.nodeType === 1 && predicate(this)) acc.push(this);
            for (const c of this.childNodes) {
                if (c.findAll) c.findAll(predicate, acc);
            }
            return acc;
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
            return { width: 100, height: 32, top: 0, left: 0, right: 100, bottom: 32, x: 0, y: 0 };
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

    const winListeners = new Map();
    const doc = {
        nodeType: 9,
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        defaultView: null,
        elementFromPoint: () => null,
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
        confirm: () => true,
        getSelection: () => ({ removeAllRanges() {} }),
        getComputedStyle: () => ({}),
        addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
            if (!winListeners.has(type)) return;
            winListeners.set(type, winListeners.get(type).filter(f => f !== fn));
        },
        dispatchEvent(ev) {
            for (const fn of winListeners.get(ev.type) || []) {
                fn(ev);
            }
        },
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

    const mountNode = doc.createElement('div');
    doc.body.appendChild(mountNode);

    return {
        doc,
        win,
        mountNode,
        restore() {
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

function invokeReactHandler(node, propName, eventOverrides = {}) {
    let curr = node;
    let stopped = false;
    let defaultPrevented = false;
    const baseEvent = {
        target: node,
        button: 0,
        buttons: 1,
        clientX: 16,
        clientY: 16,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
            stopped = true;
        },
        preventDefault() {
            defaultPrevented = true;
        },
        ...eventOverrides,
    };
    while (curr && curr.nodeType === 1 && !stopped) {
        const props = getReactProps(curr);
        if (props && typeof props[propName] === 'function') {
            props[propName]({ ...baseEvent, currentTarget: curr });
        }
        if (propName === 'onMouseEnter') break;
        curr = curr.parentNode;
    }
    return { defaultPrevented, stopped };
}

const {
    budgetYear,
    budgetTree,
    manualEntrySelection,
    manualProposalImport,
} = await loadBudgetDomainModules();

const ManualEntryModal = await loadManualEntryModalComponent();

function makeFakeProposal(overrides = {}) {
    return {
        id: 'fake_prop_1',
        approvalNo: '20260315-001',
        type: '지출품의',
        description: '가짜 사무용품 구입',
        amount: 150000,
        balance: 0,
        resolutionLink: '',
        projectCode: 'P01',
        projectName: '가짜사업',
        fundingSource: '구비',
        budgetItem: '사무관리비',
        approvalStatus: '완료',
        writer: '가짜기안자',
        date: '2026-03-15',
        year: 2026,
        month: 3,
        quarter: 1,
        vendor: '가짜문구',
        department: '회계',
        sourceDocType: 'proposal',
        ...overrides,
    };
}

const fakeUser = {
    id: 'u-fake-1',
    username: 'fake_account',
    name: '가짜회계담당',
    role: 'admin',
    team: '회계팀',
    status: 'active',
    createdDate: '2026-01-01',
    lastLogin: '2026-12-11',
};

describe('회귀 1: 품의 가져오기 연도·부서 조건 해제, 부서명 표시·검색, 예산 과목 숨김·복구 동기화', () => {
    const configuredTeams = ['회계팀', '증진팀', '회복팀', '자살예방센터'];
    const proposalsAcrossYearsAndDepts = [
        makeFakeProposal({
            id: 'p_2025_jj',
            approvalNo: '20251105-001',
            date: '2025-11-05',
            year: 2025,
            department: '증진',
            budgetItem: '교육강사료',
            amount: 220000,
            description: '가짜 2025년 증진 강사료 품의',
        }),
        makeFakeProposal({
            id: 'p_2026_acc',
            approvalNo: '20260310-002',
            date: '2026-03-10',
            year: 2026,
            department: '회계',
            budgetItem: '사무관리비',
            amount: 145000,
            description: '가짜 2026년 회계 복사용지 품의',
        }),
        makeFakeProposal({
            id: 'p_2026_hb',
            approvalNo: '20260618-003',
            date: '2026-06-18',
            year: 2026,
            department: '회복',
            budgetItem: '프로그램운영비',
            amount: 98000,
            description: '가짜 2026년 회복 다과 품의',
        }),
        makeFakeProposal({
            id: 'p_2027_jy',
            approvalNo: '20270112-004',
            date: '2027-01-12',
            year: 2027,
            department: '자살예방센터',
            budgetItem: '홍보물제작비',
            amount: 310000,
            description: '가짜 2027년 예방 홍보물 품의',
        }),
        makeFakeProposal({
            id: 'r_2026_acc',
            approvalNo: '20260311-901',
            type: '지출결의',
            date: '2026-03-11',
            year: 2026,
            department: '회계',
            amount: 145000,
            sourceDocType: 'resolution',
        }),
        makeFakeProposal({
            id: 'm_2026_acc',
            approvalNo: 'MANUAL-99',
            type: '수기입력',
            date: '2026-03-12',
            year: 2026,
            department: '회계',
            amount: 30000,
        }),
    ];

    it('다른 연도(2025·2026·2027)·다른 부서 품의가 모두 날짜 내림차순으로 보이고 부서명 검색 및 "전체 품의 N건" 표시가 동작한다', () => {
        const candidates = manualProposalImport.buildProposalImportCandidates({
            transactions: proposalsAcrossYearsAndDepts,
            existingEntries: [],
            configuredTeams,
            fallbackDocType: 'proposal',
        });

        assert.deepEqual(
            candidates.map(c => c.proposal.approvalNo),
            ['20270112-004', '20260618-003', '20260310-002', '20251105-001']
        );

        const byTeamAlias = manualProposalImport.buildProposalImportCandidates({
            transactions: proposalsAcrossYearsAndDepts,
            existingEntries: [],
            configuredTeams,
            searchQuery: '회복팀',
        });
        assert.deepEqual(byTeamAlias.map(c => c.proposal.approvalNo), ['20260618-003']);

        const byShortDept = manualProposalImport.buildProposalImportCandidates({
            transactions: proposalsAcrossYearsAndDepts,
            existingEntries: [],
            configuredTeams,
            searchQuery: '자살',
        });
        assert.deepEqual(byShortDept.map(c => c.proposal.approvalNo), ['20270112-004']);

        const html = renderToStaticMarkup(
            React.createElement(ManualEntryModal, {
                isOpen: true,
                onClose: () => {},
                title: '회계 - 사무관리비',
                entries: [],
                onSave: async () => {},
                currentUser: fakeUser,
                proposalTransactions: proposalsAcrossYearsAndDepts,
                resolutionTransactions: [],
                budgetItem: '사무관리비',
                department: '회계',
                year: 2026,
                configuredTeams,
                initialImportOpen: true,
            })
        );

        assert.match(html, /data-testid="proposal-import-scope"[^>]*>전체 품의 4건</);
        assert.doesNotMatch(html, /2026년 · 회계/);
        assert.match(html, /data-testid="proposal-import-dept-20251105-001"[^>]*>증진</);
        assert.match(html, /data-testid="proposal-import-dept-20260310-002"[^>]*>회계</);
        assert.match(html, /data-testid="proposal-import-dept-20260618-003"[^>]*>회복</);
        assert.match(html, /data-testid="proposal-import-dept-20270112-004"[^>]*>자살예방센터</);
    });

    it('톱니바퀴(예산 과목 설정)에서 숨긴 과목을 다시 체크하면 연도 없는 hiddenItems에서 해제되고 기존 비숨김 계층 항목을 지우지 않고 트리에 복구된다', () => {
        let hidden = [];
        hidden = budgetYear.setBudgetItemHidden(hidden, '회계팀', '사무관리비', true);
        assert.deepEqual(hidden, ['회계_사무관리비']);
        assert.equal(budgetYear.isBudgetItemHidden(hidden, '회계', '사무관리비'), true);

        const initialTree = [
            {
                id: 'root-acc',
                name: '회계',
                type: 'root',
                amount: 0,
                children: [
                    { id: 'mok-office', name: '사무관리비', type: 'mok', amount: 0, children: [] },
                    { id: 'mok-keep', name: '공공요금', type: 'mok', amount: 0, children: [] },
                ],
            },
        ];

        const afterHide = budgetTree.syncHierarchyTreeWithPlans(
            initialTree,
            {},
            {
                normalizeDept: budgetYear.normalizeDepartmentName,
                normalizeItem: budgetYear.normalizeBudgetItem,
                toBaseKey: budgetYear.toBudgetKeyNoYear,
                stripYear: budgetYear.stripYearFromKey,
                getPlanYear: budgetYear.getPlanYear,
                legacyYear: budgetYear.LEGACY_PLAN_YEAR,
                hiddenBaseKeys: new Set(hidden),
            }
        );
        assert.deepEqual(afterHide.tree[0].children.map(c => c.name), ['공공요금']);

        hidden = budgetYear.setBudgetItemHidden(hidden, '회계', '사무관리비', false);
        assert.deepEqual(hidden, []);
        assert.equal(budgetYear.isBudgetItemHidden(hidden, '회계팀', '사무관리비'), false);

        const afterRestore = budgetTree.syncHierarchyTreeWithPlans(
            afterHide.tree,
            {
                '2026_회계_사무관리비': {
                    department: '회계',
                    budgetItem: '사무관리비',
                    budgetAmount: 0,
                    year: 2026,
                },
            },
            {
                normalizeDept: budgetYear.normalizeDepartmentName,
                normalizeItem: budgetYear.normalizeBudgetItem,
                toBaseKey: budgetYear.toBudgetKeyNoYear,
                stripYear: budgetYear.stripYearFromKey,
                getPlanYear: budgetYear.getPlanYear,
                legacyYear: budgetYear.LEGACY_PLAN_YEAR,
                hiddenBaseKeys: new Set(hidden),
            }
        );
        assert.deepEqual(afterRestore.tree[0].children.map(c => c.name), ['공공요금', '사무관리비']);
    });
});

describe('회귀 2: 품의 가져오기 후 취소(되돌리기) 동작', () => {
    it('모달 안에서 여러 건을 가져온 뒤 "가져온 내역 취소"를 누르면 가져온 내역만 빠지고 해당 품의가 다시 가져올 수 있음으로 돌아간다', () => {
        const env = createInteractiveMiniDom();
        let root;
        try {
            const p1 = makeFakeProposal({
                id: 'p_undo_1',
                approvalNo: '20260401-011',
                date: '2026-04-01',
                department: '회계',
                amount: 120000,
                description: '가짜 토너 구입',
            });
            const p2 = makeFakeProposal({
                id: 'p_undo_2',
                approvalNo: '20251215-012',
                date: '2025-12-15',
                year: 2025,
                department: '증진',
                amount: 85000,
                description: '가짜 전년도 인쇄비 품의',
            });
            const preExistingManual = {
                id: 'existing_manual_1',
                date: '2026-02-10',
                writer: '가짜회계담당',
                amount: 45000,
                description: '가짜 직접 입력 우편료',
                isPlaceholder: false,
            };

            root = createRoot(env.mountNode);
            act(() => {
                root.render(
                    React.createElement(ManualEntryModal, {
                        isOpen: true,
                        onClose: () => {},
                        title: '회계 - 사무관리비',
                        entries: [preExistingManual],
                        onSave: async () => {},
                        currentUser: fakeUser,
                        proposalTransactions: [p1, p2],
                        resolutionTransactions: [],
                        budgetItem: '사무관리비',
                        department: '회계',
                        year: 2026,
                        configuredTeams: ['회계팀', '증진팀'],
                        initialImportOpen: true,
                    })
                );
            });

            assert.equal(env.mountNode.findByTestId('undo-proposal-import'), null);

            const item1 = env.mountNode.findByTestId('proposal-import-item-20260401-011');
            const item2 = env.mountNode.findByTestId('proposal-import-item-20251215-012');
            assert.equal(item1.getAttribute('data-already-imported'), 'false');
            assert.equal(item2.getAttribute('data-already-imported'), 'false');

            act(() => {
                invokeReactHandler(item1, 'onClick');
                invokeReactHandler(item2, 'onClick');
            });

            const confirmBtn = env.mountNode.findByTestId('confirm-proposal-import');
            act(() => {
                invokeReactHandler(confirmBtn, 'onClick');
            });

            const undoBtn = env.mountNode.findByTestId('undo-proposal-import');
            assert.ok(undoBtn, '가져오기 확정 뒤 가져온 내역 취소 단추가 보여야 한다');
            assert.match(undoBtn.textContent, /가져온 내역 취소/);

            assert.equal(
                env.mountNode.findByTestId('proposal-import-item-20260401-011').getAttribute('data-already-imported'),
                'true'
            );
            assert.equal(
                env.mountNode.findByTestId('proposal-import-item-20251215-012').getAttribute('data-already-imported'),
                'true'
            );
            const chipsAfterImport = env.mountNode.findAll(n => (n.getAttribute('data-testid') || '').startsWith('imported-proposal-chip-'));
            assert.equal(chipsAfterImport.length, 2);

            act(() => {
                invokeReactHandler(undoBtn, 'onClick');
            });

            assert.equal(env.mountNode.findByTestId('undo-proposal-import'), null);
            assert.ok(env.mountNode.findByTestId('manual-entry-row-existing_manual_1'), '기존 수기 행은 유지되어야 한다');
            const chipsAfterUndo = env.mountNode.findAll(n => (n.getAttribute('data-testid') || '').startsWith('imported-proposal-chip-'));
            assert.equal(chipsAfterUndo.length, 0);

            assert.equal(
                env.mountNode.findByTestId('proposal-import-item-20260401-011').getAttribute('data-already-imported'),
                'false'
            );
            assert.equal(
                env.mountNode.findByTestId('proposal-import-item-20251215-012').getAttribute('data-already-imported'),
                'false'
            );
        } finally {
            if (root) act(() => root.unmount());
            env.restore();
        }
    });
});

describe('회귀 3: 마우스 드래그 범위 선택·해제 및 입력 칸 드래그 분리', () => {
    const visibleRows = [
        { id: 'empty_1', amount: 0, description: '', isPlaceholder: true },
        { id: 'm1', amount: 100000, description: '가짜 항목 1' },
        { id: 'm2', amount: 200000, description: '가짜 항목 2' },
        { id: 'm3', amount: 300000, description: '가짜 항목 3' },
        { id: 'm4', amount: 400000, description: '가짜 항목 4' },
        { id: 'm5', amount: 500000, description: '가짜 항목 5' },
    ];

    it('도메인 드래그 선택이 아래·위 범위 선택, 드래그 중 되돌림, 선택된 행 시작 시 범위 해제, 빈 행 무시를 정확히 처리한다', () => {
        assert.equal(
            manualEntrySelection.beginManualDragSelection(
                manualEntrySelection.createEmptyManualSelection(),
                visibleRows,
                'empty_1'
            ),
            null
        );

        let state = manualEntrySelection.createEmptyManualSelection();
        let session = manualEntrySelection.beginManualDragSelection(state, visibleRows, 'm2');
        assert.ok(session);
        assert.equal(session.shouldSelect, true);

        ({ state, session } = manualEntrySelection.applyManualDragSelection(state, session, visibleRows, 'm2'));
        ({ state, session } = manualEntrySelection.applyManualDragSelection(state, session, visibleRows, 'm5'));
        assert.deepEqual(Array.from(state.selectedIds).sort(), ['m2', 'm3', 'm4', 'm5']);

        ({ state, session } = manualEntrySelection.applyManualDragSelection(state, session, visibleRows, 'm4'));
        assert.deepEqual(Array.from(state.selectedIds).sort(), ['m2', 'm3', 'm4']);

        let deselectSession = manualEntrySelection.beginManualDragSelection(state, visibleRows, 'm3');
        assert.ok(deselectSession);
        assert.equal(deselectSession.shouldSelect, false);

        ({ state, session: deselectSession } = manualEntrySelection.applyManualDragSelection(state, deselectSession, visibleRows, 'm2'));
        assert.deepEqual(Array.from(state.selectedIds).sort(), ['m4']);
    });

    it('컴포넌트 DOM 이벤트에서 체크박스·비입력 칸 드래그는 범위 선택·해제를 수행하고 입력 칸 드래그는 무시한다', () => {
        const env = createInteractiveMiniDom();
        let root;
        try {
            const entries = [
                { id: 'd1', date: '2026-05-05', writer: '가짜A', amount: 100000, description: '가짜 내역 1', isPlaceholder: false },
                { id: 'd2', date: '2026-05-04', writer: '가짜A', amount: 200000, description: '가짜 내역 2', isPlaceholder: false },
                { id: 'd3', date: '2026-05-03', writer: '가짜A', amount: 300000, description: '가짜 내역 3', isPlaceholder: false },
                { id: 'd4', date: '2026-05-02', writer: '가짜A', amount: 400000, description: '가짜 내역 4', isPlaceholder: false },
            ];

            root = createRoot(env.mountNode);
            act(() => {
                root.render(
                    React.createElement(ManualEntryModal, {
                        isOpen: true,
                        onClose: () => {},
                        title: '회계 - 사무관리비',
                        entries,
                        onSave: async () => {},
                        currentUser: fakeUser,
                        proposalTransactions: [],
                        resolutionTransactions: [],
                        budgetItem: '사무관리비',
                        department: '회계',
                        year: 2026,
                    })
                );
            });

            const cb1 = env.mountNode.findByTestId('select-manual-entry-d1');
            const row2 = env.mountNode.findByTestId('manual-entry-row-d2');
            const row3 = env.mountNode.findByTestId('manual-entry-row-d3');
            const row4 = env.mountNode.findByTestId('manual-entry-row-d4');

            act(() => {
                invokeReactHandler(cb1, 'onMouseDown', { clientY: 100 });
                invokeReactHandler(row2, 'onMouseEnter', { clientY: 132 });
                invokeReactHandler(row3, 'onMouseEnter', { clientY: 164 });
                env.win.dispatchEvent({ type: 'mouseup' });
            });

            assert.equal(env.mountNode.findByTestId('manual-entry-row-d1').getAttribute('data-selected'), 'true');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d2').getAttribute('data-selected'), 'true');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d3').getAttribute('data-selected'), 'true');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d4').getAttribute('data-selected'), 'false');
            assert.match(env.mountNode.findByTestId('manual-selection-summary').textContent, /선택 3건 합계 600,000원/);

            const crosscheck2 = env.mountNode.findByTestId('resolution-crosscheck-d2');
            act(() => {
                invokeReactHandler(crosscheck2, 'onMouseDown', { clientY: 132 });
                invokeReactHandler(row3, 'onMouseEnter', { clientY: 164 });
                env.win.dispatchEvent({ type: 'mouseup' });
            });

            assert.equal(env.mountNode.findByTestId('manual-entry-row-d1').getAttribute('data-selected'), 'true');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d2').getAttribute('data-selected'), 'false');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d3').getAttribute('data-selected'), 'false');
            assert.match(env.mountNode.findByTestId('manual-selection-summary').textContent, /선택 1건 합계 100,000원/);

            const inputsInRow4 = row4.findAll(n => n.tagName === 'input');
            assert.ok(inputsInRow4.length >= 4);
            const descInput4 = inputsInRow4[3];
            act(() => {
                const downRes = invokeReactHandler(descInput4, 'onMouseDown', { clientY: 200 });
                assert.equal(downRes.defaultPrevented, false);
                invokeReactHandler(row3, 'onMouseEnter', { clientY: 164 });
                env.win.dispatchEvent({ type: 'mouseup' });
            });

            assert.equal(env.mountNode.findByTestId('manual-entry-row-d4').getAttribute('data-selected'), 'false');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d3').getAttribute('data-selected'), 'false');
            assert.equal(env.mountNode.findByTestId('manual-entry-row-d1').getAttribute('data-selected'), 'true');
        } finally {
            if (root) act(() => root.unmount());
            env.restore();
        }
    });
});

describe('회귀 4: 선택 토글 시 불필요한 전체 재계산 및 비선택 행 DOM 갱신 감소 검증', () => {
    it('indexVisibleSelectableEntries 생성 뒤 computeIndexedSelectionSummary는 토글 시 전체 행 amount를 다시 읽지 않고 선택된 id만 합산한다', () => {
        let amountReadCount = 0;
        const rows = Array.from({ length: 300 }, (_, i) => {
            const rawAmount = (i + 1) * 1000;
            return {
                id: `perf_${i}`,
                description: `가짜 행 ${i}`,
                isPlaceholder: false,
                get amount() {
                    amountReadCount += 1;
                    return rawAmount;
                },
            };
        });

        const index = manualEntrySelection.indexVisibleSelectableEntries(rows);
        assert.equal(index.selectableVisibleCount, 300);
        const readsDuringIndex = amountReadCount;
        assert.ok(readsDuringIndex >= 300);

        amountReadCount = 0;
        const summary = manualEntrySelection.computeIndexedSelectionSummary(
            new Set(['perf_0', 'perf_9', 'perf_199']),
            index
        );
        assert.equal(amountReadCount, 0, '인덱스 생성 후 선택 요약 재계산은 원본 행 배열을 다시 순회하지 않아야 한다');
        assert.equal(summary.count, 3);
        assert.equal(summary.totalAmount, 1000 + 10000 + 200000);
        assert.equal(summary.allVisibleSelected, false);
    });

    it('200건 모달에서 1개 행 선택을 토글할 때 나머지 199개 행과 품의 후보 200개 항목은 DOM 갱신이 0건이다', () => {
        const env = createInteractiveMiniDom();
        let root;
        try {
            const entries = Array.from({ length: 200 }, (_, i) => ({
                id: `row_${i}`,
                date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
                writer: '가짜담당',
                amount: (i + 1) * 5000,
                description: `가짜 수기 내역 ${i}`,
                isPlaceholder: false,
            }));
            const proposals = Array.from({ length: 200 }, (_, i) =>
                makeFakeProposal({
                    id: `cand_${i}`,
                    approvalNo: `20260701-${String(i).padStart(3, '0')}`,
                    amount: (i + 1) * 5000,
                    description: `가짜 품의 후보 ${i}`,
                })
            );

            const commits = [];
            root = createRoot(env.mountNode);
            act(() => {
                root.render(
                    React.createElement(
                        Profiler,
                        {
                            id: 'PerfModal',
                            onRender: (_id, phase, actualDuration, baseDuration) => {
                                commits.push({ phase, actualDuration, baseDuration });
                            },
                        },
                        React.createElement(ManualEntryModal, {
                            isOpen: true,
                            onClose: () => {},
                            title: '회계 - 사무관리비',
                            entries,
                            onSave: async () => {},
                            currentUser: fakeUser,
                            proposalTransactions: proposals,
                            resolutionTransactions: [],
                            budgetItem: '사무관리비',
                            department: '회계',
                            year: 2026,
                            initialImportOpen: true,
                        })
                    )
                );
            });

            const allRowNodes = entries.map(e => env.mountNode.findByTestId(`manual-entry-row-${e.id}`));
            const allCandidateNodes = proposals.map(p => env.mountNode.findByTestId(`proposal-import-item-${p.approvalNo}`));
            for (const n of [...allRowNodes, ...allCandidateNodes]) {
                n.attributeWrites = 0;
            }
            commits.length = 0;

            const targetCheckbox = env.mountNode.findByTestId('select-manual-entry-row_50');
            act(() => {
                invokeReactHandler(targetCheckbox, 'onClick');
            });

            const targetRow = env.mountNode.findByTestId('manual-entry-row-row_50');
            assert.equal(targetRow.getAttribute('data-selected'), 'true');
            assert.ok(targetRow.attributeWrites > 0);

            const untouchedRowWrites = allRowNodes
                .filter((_, idx) => idx !== 50)
                .reduce((sum, n) => sum + n.attributeWrites, 0);
            const candidateWrites = allCandidateNodes.reduce((sum, n) => sum + n.attributeWrites, 0);

            assert.equal(untouchedRowWrites, 0, '토글하지 않은 나머지 199개 수기 행은 다시 그려지지 않아야 한다');
            assert.equal(candidateWrites, 0, '수기 행 선택 토글 시 품의 가져오기 후보 목록은 다시 그려지지 않아야 한다');
            assert.equal(commits.length, 1);
            assert.ok(
                commits[0].actualDuration < commits[0].baseDuration,
                `메모이제이션으로 actualDuration(${commits[0].actualDuration.toFixed(2)}ms)이 전체 트리 baseDuration(${commits[0].baseDuration.toFixed(2)}ms)보다 작아야 한다`
            );
        } finally {
            if (root) act(() => root.unmount());
            env.restore();
        }
    });
});
