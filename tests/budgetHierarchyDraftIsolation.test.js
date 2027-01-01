import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBundledBudgetAndApi(apiBaseUrl) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-draft-iso-'));
    const outFile = path.join(tmpDir, 'BudgetBundle.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        xlsx: import.meta.resolve('xlsx'),
    };
    try {
        await esbuild.build({
            stdin: {
                contents: [
                    "export { BudgetPage } from './components/budget/BudgetPage';",
                    "export { apiClient } from './services/apiClient';",
                ].join('\n'),
                resolveDir: REPO_ROOT,
                loader: 'ts',
            },
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: {
                'import.meta.env': JSON.stringify({ VITE_API_BASE_URL: apiBaseUrl }),
                'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiBaseUrl),
            },
            external: Object.keys(resolvedUrls),
            logLevel: 'silent',
        });
        let bundled = fs.readFileSync(outFile, 'utf8');
        for (const [pkg, url] of Object.entries(resolvedUrls)) {
            bundled = bundled.replaceAll(`"${pkg}"`, JSON.stringify(url)).replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        const mod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
        return {
            ...mod,
            cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
        };
    } catch (err) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        throw err;
    }
}

function createInteractiveMiniDom() {
    class MiniIFrame {}
    class MiniStorage {
        constructor() {
            this.map = new Map();
        }
        getItem(k) {
            return this.map.has(k) ? this.map.get(k) : null;
        }
        setItem(k, v) {
            this.map.set(k, String(v));
        }
        removeItem(k) {
            this.map.delete(k);
        }
        clear() {
            this.map.clear();
        }
    }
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
            this.classList = {
                add() {},
                remove() {},
                contains() { return false; },
            };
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
            return this.nodeType === 3 ? this._text : this.childNodes.map((c) => c.textContent).join('');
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
            this.setAttribute(k, v);
        }
        removeAttribute(k) {
            this.attributes.delete(k);
        }
        getAttribute(k) {
            return this.attributes.get(k) ?? null;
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
            this._listeners.set(type, this._listeners.get(type).filter((f) => f !== fn));
        }
        blur() {}
        getBoundingClientRect() {
            return { width: 100, height: 32, top: 0, left: 0, right: 100, bottom: 32, x: 0, y: 0 };
        }
    }

    const keys = [
        'window',
        'document',
        'localStorage',
        'sessionStorage',
        'HTMLIFrameElement',
        'SVGElement',
        'HTMLElement',
        'Element',
        'Node',
        'ResizeObserver',
        'IS_REACT_ACT_ENVIRONMENT',
    ];
    const saved = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    const localStore = new MiniStorage();
    const sessionStore = new MiniStorage();

    const doc = {
        nodeType: 9,
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        defaultView: null,
        elementFromPoint: () => null,
        querySelectorAll: () => [],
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
        localStorage: localStore,
        sessionStorage: sessionStore,
        location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1' },
        HTMLIFrameElement: MiniIFrame,
        navigator: { userAgent: 'node' },
        confirm: () => true,
        getSelection: () => ({ removeAllRanges() {} }),
        getComputedStyle: () => ({}),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
    };
    doc.defaultView = win;

    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: localStore, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStore, configurable: true, writable: true });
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
        mountNode,
        localStore,
        restore() {
            for (const [k, desc] of saved.entries()) {
                if (desc === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, desc);
            }
        },
    };
}

function getReactProps(node) {
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
    return key ? node[key] : null;
}

async function createMockBudgetServer() {
    const initialTree = [
        {
            id: 'root-team-a',
            name: '증진팀',
            type: 'root',
            amount: 5000000,
            children: [
                {
                    id: 'mok-office',
                    name: '사무관리비',
                    originalName: '사무관리비',
                    type: 'mok',
                    amount: 5000000,
                    children: [],
                },
            ],
        },
        {
            id: 'root-team-b',
            name: '회복팀',
            type: 'root',
            amount: 0,
            children: [
                {
                    id: 'hang-team-b',
                    name: '회복사업그룹',
                    type: 'hang',
                    amount: 0,
                    children: [],
                },
            ],
        },
    ];
    const initialPlans = {
        '2026_증진_사무관리비': {
            department: '증진',
            budgetItem: '사무관리비',
            categoryGroup: '미지정',
            source: '',
            category1: '',
            projectName: '',
            category2: '사무관리비',
            budgetAmount: 5000000,
            manualEntries: [
                { id: 'man_1', date: '2026-04-10', description: '가짜 소모품', amount: 200000, approvalNo: '2026-001' },
            ],
            order: 0,
            year: 2026,
            version: 1,
        },
    };

    const state = {
        tree: structuredClone(initialTree),
        plans: structuredClone(initialPlans),
        transactions: [
            {
                id: 'tx_1',
                date: '2026-04-10',
                department: '증진팀',
                budgetItem: '사무관리비',
                description: '가짜 품의',
                amount: 200000,
                approvalNo: '2026-001',
                type: '품의',
                year: 2026,
                version: 1,
            },
        ],
        metadata: { uploadDate: '2026-04-10', uploader: '가짜관리자', recordCount: 1 },
        mappings: { groupRules: {}, rowOverrides: {} },
        versions: {
            BudgetPlans: 1,
            BudgetTransactions: 1,
            BudgetMetadata: 1,
            BudgetItemMappings: 1,
        },
        writeLog: [],
    };

    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const parsedUrl = new URL(req.url, 'http://127.0.0.1');
            const pathname = parsedUrl.pathname;
            const method = req.method || 'GET';
            const expectedHeader = req.headers['x-expected-version'];

            if (method !== 'GET') {
                state.writeLog.push({
                    method,
                    pathname,
                    expectedVersion: expectedHeader ?? null,
                });
            }

            const sendJson = (status, body, extraHeaders = {}) => {
                res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
                res.end(JSON.stringify(body));
            };

            if (method === 'GET' && pathname === '/api/budget/hierarchy') {
                const year = Number(parsedUrl.searchParams.get('year') || 2026);
                return sendJson(200, { year, tree: state.tree, sourceYear: year });
            }
            if (method === 'POST' && pathname === '/api/budget/hierarchy') {
                state.tree = JSON.parse(rawBody);
                return sendJson(200, { success: true });
            }
            if (method === 'GET' && pathname === '/api/budget/plans') {
                return sendJson(200, state.plans, { 'X-Resource-Version': String(state.versions.BudgetPlans) });
            }
            if (method === 'POST' && pathname === '/api/budget/plans') {
                if (expectedHeader !== undefined && Number(expectedHeader) !== state.versions.BudgetPlans) {
                    return sendJson(409, {
                        success: false,
                        code: 'VERSION_CONFLICT',
                        error: '다른 직원이 먼저 데이터를 수정했습니다.',
                        currentVersion: state.versions.BudgetPlans,
                    });
                }
                state.plans = JSON.parse(rawBody);
                state.versions.BudgetPlans += 1;
                return sendJson(200, { success: true, version: state.versions.BudgetPlans });
            }
            if (method === 'GET' && pathname === '/api/budget/transactions/years') {
                return sendJson(200, { years: [2026], countsByYear: { '2026': state.transactions.length } });
            }
            if (method === 'GET' && pathname === '/api/budget/transactions') {
                return sendJson(200, state.transactions, { 'X-Resource-Version': String(state.versions.BudgetTransactions) });
            }
            if (method === 'POST' && pathname === '/api/budget/transactions') {
                if (expectedHeader !== undefined && Number(expectedHeader) !== state.versions.BudgetTransactions) {
                    return sendJson(409, {
                        success: false,
                        code: 'VERSION_CONFLICT',
                        error: '다른 직원이 먼저 데이터를 수정했습니다.',
                        currentVersion: state.versions.BudgetTransactions,
                    });
                }
                state.transactions = JSON.parse(rawBody);
                state.versions.BudgetTransactions += 1;
                return sendJson(200, { success: true, version: state.versions.BudgetTransactions });
            }
            if (method === 'GET' && pathname === '/api/budget/metadata') {
                return sendJson(200, state.metadata, { 'X-Resource-Version': String(state.versions.BudgetMetadata) });
            }
            if (method === 'POST' && pathname === '/api/budget/metadata') {
                state.metadata = JSON.parse(rawBody);
                state.versions.BudgetMetadata += 1;
                return sendJson(200, { success: true, version: state.versions.BudgetMetadata });
            }
            if (method === 'GET' && pathname === '/api/budget/item-mappings') {
                return sendJson(200, state.mappings, { 'X-Resource-Version': String(state.versions.BudgetItemMappings) });
            }
            return sendJson(404, { error: 'not found' });
        });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    return {
        state,
        initialTree,
        initialPlans,
        apiBaseUrl: `http://127.0.0.1:${port}/api`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

describe('#18 budget hierarchy draft isolation, undo/cancel safety, and X-Expected-Version concurrency', () => {
    it('keeps server BudgetPlans/BudgetHierarchy untouched during rename/move, restores budget amount on Undo & Cancel, and commits atomically on Save', async () => {
        const mockServer = await createMockBudgetServer();
        const env = createInteractiveMiniDom();
        env.localStore.setItem('budget_selected_year', `2026@${new Date().getFullYear()}`);
        const loaded = await loadBundledBudgetAndApi(mockServer.apiBaseUrl);
        let root = null;
        try {
            const fakeAdmin = {
                id: 'admin-fake-1',
                username: 'admin_fake',
                name: '가짜관리자',
                role: 'admin',
                team: '증진팀',
                status: 'active',
            };

            root = createRoot(env.mountNode);
            await act(async () => {
                root.render(React.createElement(loaded.BudgetPage, { currentUser: fakeAdmin, showToast: () => {} }));
            });
            for (let i = 0; i < 40 && !env.mountNode.textContent.includes('5,000,000'); i += 1) {
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 25));
                });
            }

            await act(async () => {
                await new Promise((r) => setTimeout(r, 30));
            });
            mockServer.state.writeLog.length = 0;
            assert.equal(env.mountNode.textContent.includes('5,000,000'), true);
            assert.equal(env.mountNode.textContent.includes('사무관리비'), true);

            const toggleBtn = env.mountNode.findByTestId('toggle-hierarchy-edit-mode');
            assert.ok(toggleBtn);
            await act(async () => {
                getReactProps(toggleBtn).onClick();
            });

            const findNameInput = (val) =>
                env.mountNode.findAll((n) => n.tagName === 'input' && getReactProps(n)?.value === val)[0];

            const itemInput = findNameInput('사무관리비');
            assert.ok(itemInput, '사무관리비 이름 입력칸이 있어야 한다');

            await act(async () => {
                getReactProps(itemInput).onChange({ target: { value: '사무운영비' } });
            });
            await act(async () => {
                getReactProps(itemInput).onBlur();
                await new Promise((r) => setTimeout(r, 30));
            });

            assert.equal(mockServer.state.writeLog.length, 0, '저장 전 이름 변경 중에는 서버 쓰기 요청이 0건이어야 한다');
            assert.deepEqual(mockServer.state.plans, mockServer.initialPlans);
            assert.deepEqual(mockServer.state.tree, mockServer.initialTree);

            const amountInputsAfterRename = env.mountNode.findAll(
                (n) => n.tagName === 'input' && getReactProps(n)?.value === '5000000',
            );
            assert.equal(amountInputsAfterRename.length, 1, '이름 변경 직후에도 예산액 5,000,000원이 끊어지지 않아야 한다');

            const undoBtn = env.mountNode.findAll(
                (n) => n.tagName === 'button' && n.getAttribute('title') === '되돌리기 (Ctrl+Z)',
            )[0];
            assert.ok(undoBtn);
            await act(async () => {
                getReactProps(undoBtn).onClick();
            });

            assert.ok(findNameInput('사무관리비'), '되돌리기 후 과목명이 사무관리비로 복원되어야 한다');
            assert.equal(
                env.mountNode.findAll((n) => n.tagName === 'input' && getReactProps(n)?.value === '5000000').length,
                1,
                '되돌리기 후에도 예산액 5,000,000원이 0원으로 끊어지지 않아야 한다',
            );
            assert.equal(mockServer.state.writeLog.length, 0);

            const itemInputAgain = findNameInput('사무관리비');
            await act(async () => {
                getReactProps(itemInputAgain).onChange({ target: { value: '취소될과목명' } });
            });
            await act(async () => {
                getReactProps(itemInputAgain).onBlur();
            });

            const cancelBtn = env.mountNode.findAll(
                (n) => n.tagName === 'button' && n.textContent.trim() === '취소',
            )[0];
            assert.ok(cancelBtn);
            await act(async () => {
                getReactProps(cancelBtn).onClick();
                await new Promise((r) => setTimeout(r, 30));
            });

            assert.equal(env.mountNode.textContent.includes('사무관리비'), true);
            assert.equal(env.mountNode.textContent.includes('취소될과목명'), false);
            assert.equal(env.mountNode.textContent.includes('5,000,000'), true);
            assert.equal(mockServer.state.writeLog.length, 0, '편집 취소 시 서버 쓰기 요청이 0건이어야 한다');
            assert.deepEqual(mockServer.state.plans, mockServer.initialPlans);
            assert.deepEqual(mockServer.state.tree, mockServer.initialTree);

            await act(async () => {
                getReactProps(env.mountNode.findByTestId('toggle-hierarchy-edit-mode')).onClick();
            });

            const inputToSave = findNameInput('사무관리비');
            await act(async () => {
                getReactProps(inputToSave).onChange({ target: { value: '확정운영비' } });
            });
            await act(async () => {
                getReactProps(inputToSave).onBlur();
            });

            const targetTeamRow = env.mountNode.findAll(
                (n) => n.tagName === 'tr' && (n.textContent.includes('회복사업그룹') || n.findAll((c) => c.tagName === 'input' && getReactProps(c)?.value === '회복사업그룹').length > 0),
            )[0];
            assert.ok(targetTeamRow);
            await act(async () => {
                getReactProps(targetTeamRow).onDrop({
                    preventDefault() {},
                    dataTransfer: { getData: () => 'mok-office' },
                });
            });

            assert.equal(mockServer.state.writeLog.length, 0, '드래그 이동 직후 [저장] 전까지도 서버 쓰기는 0건이어야 한다');

            const saveBtn = env.mountNode.findAll(
                (n) => n.tagName === 'button' && n.textContent.includes('저장'),
            )[0];
            assert.ok(saveBtn);
            await act(async () => {
                await getReactProps(saveBtn).onClick();
                await new Promise((r) => setTimeout(r, 50));
            });

            assert.ok(mockServer.state.plans['2026_회복_확정운영비'], '저장 시 이동·변경된 키로 예산 계획이 반영되어야 한다');
            assert.equal(mockServer.state.plans['2026_회복_확정운영비'].budgetAmount, 5000000);
            assert.equal(mockServer.state.plans['2026_회복_확정운영비'].manualEntries.length, 1);
            assert.equal(mockServer.state.plans['2026_증진_사무관리비'], undefined);
            const plansWrite = mockServer.state.writeLog.find((w) => w.pathname === '/api/budget/plans');
            assert.ok(plansWrite);
            assert.equal(plansWrite.expectedVersion, '1', 'X-Expected-Version 헤더가 함께 전송되어야 한다');
        } finally {
            if (root) act(() => root.unmount());
            loaded.cleanup();
            env.restore();
            await mockServer.close();
        }
    });

    it('sends X-Expected-Version on saveBudgetPlans and saveBudgetTransactions and blocks stale concurrent overwrites with 409', async () => {
        const mockServer = await createMockBudgetServer();
        const clientA = await loadBundledBudgetAndApi(mockServer.apiBaseUrl);
        const clientB = await loadBundledBudgetAndApi(mockServer.apiBaseUrl);
        try {
            const plansA = await clientA.apiClient.getBudgetPlans();
            const plansB = await clientB.apiClient.getBudgetPlans();
            assert.equal(clientA.apiClient.getTrackedResourceVersion('/budget/plans'), 1);
            assert.equal(clientB.apiClient.getTrackedResourceVersion('/budget/plans'), 1);

            await clientA.apiClient.saveBudgetPlans({
                ...plansA,
                '2026_증진_사무관리비': { ...plansA['2026_증진_사무관리비'], budgetAmount: 7000000 },
            });
            assert.equal(clientA.apiClient.getTrackedResourceVersion('/budget/plans'), 2);

            await assert.rejects(
                () =>
                    clientB.apiClient.saveBudgetPlans({
                        ...plansB,
                        '2026_증진_사무관리비': { ...plansB['2026_증진_사무관리비'], budgetAmount: 3000000 },
                    }),
                (err) => err && err.status === 409 && err.code === 'VERSION_CONFLICT',
            );
            assert.equal(mockServer.state.plans['2026_증진_사무관리비'].budgetAmount, 7000000);

            const txsA = await clientA.apiClient.getBudgetTransactions();
            const txsB = await clientB.apiClient.getBudgetTransactions();
            await clientA.apiClient.saveBudgetTransactions([
                ...txsA,
                { id: 'tx_2', date: '2026-05-01', department: '증진팀', budgetItem: '사무관리비', amount: 50000, type: '수기입력', year: 2026 },
            ]);
            await assert.rejects(
                () => clientB.apiClient.saveBudgetTransactions(txsB),
                (err) => err && err.status === 409 && err.code === 'VERSION_CONFLICT',
            );
            assert.equal(mockServer.state.transactions.length, 2);
        } finally {
            clientA.cleanup();
            clientB.cleanup();
            await mockServer.close();
        }
    });
});
