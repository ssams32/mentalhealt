import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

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
        }
        get firstChild() {
            return this.childNodes[0] || null;
        }
        get options() {
            return this.findAll((n) => n.tagName === 'option');
        }
        get nextSibling() {
            if (!this.parentNode) return null;
            const idx = this.parentNode.childNodes.indexOf(this);
            return this.parentNode.childNodes[idx + 1] || null;
        }
        set textContent(val) {
            this.childNodes = [];
            if (this.nodeType === 3) {
                this._text = String(val ?? '');
            } else if (val !== '' && val != null) {
                const textNode = new MiniNode('#text');
                textNode._text = String(val);
                textNode.ownerDocument = this.ownerDocument;
                this.appendChild(textNode);
            }
        }
        get textContent() {
            return this.nodeType === 3 ? this._text : this.childNodes.map((c) => c.textContent).join('');
        }
        set nodeValue(val) {
            this._text = String(val ?? '');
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
            const idx = this.childNodes.indexOf(ref);
            child.parentNode = this;
            if (idx === -1) this.childNodes.push(child);
            else this.childNodes.splice(idx, 0, child);
            return child;
        }
        removeChild(child) {
            const idx = this.childNodes.indexOf(child);
            if (idx !== -1) {
                this.childNodes.splice(idx, 1);
                child.parentNode = null;
            }
            return child;
        }
        setAttribute(key, val) {
            this.attributes.set(key, String(val));
        }
        setAttributeNS(_ns, key, val) {
            this.setAttribute(key, val);
        }
        removeAttribute(key) {
            this.attributes.delete(key);
        }
        getAttribute(key) {
            return this.attributes.get(key) ?? null;
        }
        findByTestId(testId) {
            if (this.nodeType === 1 && this.getAttribute('data-testid') === testId) return this;
            for (const child of this.childNodes) {
                const found = child.findByTestId?.(testId);
                if (found) return found;
            }
            return null;
        }
        findAll(predicate, acc = []) {
            if (this.nodeType === 1 && predicate(this)) acc.push(this);
            for (const child of this.childNodes) {
                if (child.findAll) child.findAll(predicate, acc);
            }
            return acc;
        }
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        }
        removeEventListener(type, fn) {
            if (!this._listeners.has(type)) return;
            this._listeners.set(
                type,
                this._listeners.get(type).filter((f) => f !== fn),
            );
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
    const saved = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

    const doc = {
        nodeType: 9,
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        defaultView: null,
        createElement(tag) {
            const node = new MiniNode(tag);
            node.ownerDocument = doc;
            return node;
        },
        createElementNS(ns, tag) {
            const node = new MiniNode(tag, ns);
            node.ownerDocument = doc;
            return node;
        },
        createTextNode(val) {
            const node = new MiniNode('#text');
            node._text = String(val);
            node.ownerDocument = doc;
            return node;
        },
        createComment(val) {
            const node = new MiniNode('#comment');
            node._text = String(val);
            node.ownerDocument = doc;
            return node;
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
        getComputedStyle: () => ({}),
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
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
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
    return key ? node[key] : null;
}

function clickNode(node) {
    let curr = node;
    let stopped = false;
    const baseEvent = {
        target: node,
        button: 0,
        stopPropagation() {
            stopped = true;
        },
        preventDefault() {},
    };
    while (curr && curr.nodeType === 1 && !stopped) {
        const props = getReactProps(curr);
        if (props && typeof props.onClick === 'function') {
            props.onClick({ ...baseEvent, currentTarget: curr });
        }
        curr = curr.parentNode;
    }
}

function changeFieldValue(node, nextValue) {
    node.value = nextValue;
    const props = getReactProps(node);
    assert.ok(props && typeof props.onChange === 'function', 'Expected React onChange handler on input');
    props.onChange({
        target: { value: nextValue, name: node.getAttribute('name') || '' },
        currentTarget: node,
        preventDefault() {},
        stopPropagation() {},
    });
}

async function bundleInboxComponents() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-split-bundle-'));
    const entryFile = path.join(tmpDir, 'entry.ts');
    const outFile = path.join(tmpDir, 'bundle.mjs');
    const apiStubFile = path.join(tmpDir, 'apiClientStub.ts');

    fs.writeFileSync(
        apiStubFile,
        `
        export const apiClient = {
            getWebsiteReferralsSummary: async () => ({ total: 1, unseen: 0, unregistered: 1, registered: 0, items: [] }),
            markWebsiteReferralsSeen: async () => ({ total: 1, unseen: 0, unregistered: 1, registered: 0, items: [] }),
            syncWebsiteReferrals: async () => ({ total: 1, unseen: 0, unregistered: 1, registered: 0, items: [] }),
            refreshMailIntake: async () => ({ ok: true }),
            assignPendingReferral: async () => ({ item: {} }),
        };
        `,
        'utf8',
    );

    fs.writeFileSync(
        entryFile,
        `
        export { default as ReferralInbox } from ${JSON.stringify(path.join(REPO_ROOT, 'components/home/ReferralInbox.tsx'))};
        export { default as SuicideMailReviewInbox } from ${JSON.stringify(path.join(REPO_ROOT, 'components/home/SuicideMailReviewInbox.tsx'))};
        export { default as MailDocumentViewer } from ${JSON.stringify(path.join(REPO_ROOT, 'components/home/MailDocumentViewer.tsx'))};
        export * from ${JSON.stringify(path.join(REPO_ROOT, 'components/home/MailDocumentViewer.tsx'))};
        `,
        'utf8',
    );

    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
    };

    try {
        await esbuild.build({
            entryPoints: [entryFile],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            external: Object.keys(resolvedUrls),
            plugins: [
                {
                    name: 'stub-api-client',
                    setup(build) {
                        build.onResolve({ filter: /services\/apiClient$/ }, () => ({ path: apiStubFile }));
                    },
                },
            ],
            logLevel: 'silent',
        });
        let bundled = fs.readFileSync(outFile, 'utf8');
        for (const [pkg, url] of Object.entries(resolvedUrls)) {
            bundled = bundled.replaceAll(`"${pkg}"`, JSON.stringify(url)).replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function makeFakeStaffUser(overrides = {}) {
    return {
        id: 'u-fake-staff',
        username: 'fake_staff',
        name: '가짜담당자',
        role: 'user',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-11',
        status: 'active',
        team: '자살예방센터',
        ...overrides,
    };
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close((err) => (err ? reject(err) : resolve(port)));
        });
        srv.on('error', reject);
    });
}

async function waitForServer(port, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/health`);
            if (res.ok) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Server on port ${port} did not become ready within ${timeoutMs}ms`);
}

async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (child.exitCode === null) {
        child.kill('SIGKILL');
    }
}

async function loadRealApiClient() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-real-apiclient-'));
    const outFile = path.join(tmpDir, 'apiClient.mjs');
    try {
        await esbuild.build({
            entryPoints: [path.join(REPO_ROOT, 'services/apiClient.ts')],
            bundle: true,
            format: 'esm',
            platform: 'node',
            outfile: outFile,
            define: { 'import.meta.env': '{}' },
            logLevel: 'silent',
        });
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const modulesPromise = bundleInboxComponents();
const realApiClientPromise = loadRealApiClient();

describe('메일 검토 좌우 분할 뷰어 및 수기 입력 회귀 테스트', () => {
    it('① PDF 첨부 클릭 시 왼쪽 뷰어가 iframe으로 표시하고 새 탭 열기 링크를 제공한다', async () => {
        const { ReferralInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);
        try {
            const item = {
                id: 'mail-pdf-click-1',
                externalIdx: 'mail-pdf-click-1',
                source: 'mail',
                isWebsiteReferral: true,
                name: '가짜홍길동',
                gender: '남성',
                age: 41,
                phone: '010-0000-1111',
                agency: '가짜보건소',
                registrationDate: '2026-12-11',
                createdAt: '2026-12-11T01:00:00.000Z',
                attachments: [
                    { name: '표지스캔.png', url: '/attachments/mail-pdf-click-1/cover.png', type: 'image/png' },
                    { name: '공문의뢰서.pdf', url: '/attachments/mail-pdf-click-1/official.pdf', type: 'application/pdf' },
                ],
                mail: {
                    from: '가짜보건소 <health@example.test>',
                    subject: '가짜 상담 의뢰 송부',
                    receivedAt: '2026-12-11T01:00:00.000Z',
                    needsCheck: [],
                    files: [
                        { name: '표지스캔.png', format: 'png', analysed: true },
                        { name: '공문의뢰서.pdf', format: 'pdf', analysed: true },
                    ],
                },
            };

            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [item],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: makeFakeStaffUser(),
                        users: [makeFakeStaffUser()],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            const headerRow = dom.mountNode.findByTestId('referral-inbox-row-header');
            assert.ok(headerRow);
            await act(async () => {
                clickNode(headerRow);
            });

            assert.ok(dom.mountNode.findByTestId('referral-mail-split-view'), '펼친 검토 행이 좌우 분할로 렌더링되어야 함');
            assert.ok(dom.mountNode.findByTestId('mail-document-image'), '처음에는 첫 첨부인 그림이 표시됨');

            const pdfButtons = dom.mountNode.findAll(
                (n) =>
                    n.getAttribute('data-testid') === 'mail-attachment-preview-btn' &&
                    n.textContent.includes('공문의뢰서.pdf'),
            );
            assert.equal(pdfButtons.length, 1);

            await act(async () => {
                clickNode(pdfButtons[0]);
            });

            const iframe = dom.mountNode.findByTestId('mail-document-iframe');
            assert.ok(iframe, 'PDF 첨부 클릭 후 iframe 뷰어가 표시되어야 함');
            assert.equal(iframe.getAttribute('src'), '/attachments/mail-pdf-click-1/official.pdf');
            assert.equal(dom.mountNode.findByTestId('mail-document-image'), null);

            const openNewTab = dom.mountNode.findByTestId('mail-viewer-open-new-tab');
            assert.ok(openNewTab, '뷰어 내 새 탭으로 열기 링크가 있어야 함');
            assert.equal(openNewTab.getAttribute('href'), '/attachments/mail-pdf-click-1/official.pdf');
            assert.equal(openNewTab.getAttribute('target'), '_blank');
        } finally {
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('② 그림 첨부 클릭 시(OCR이 모든 항목을 다 읽은 경우 포함) 왼쪽 뷰어가 img로 크게 표시한다', async () => {
        const { ReferralInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);
        try {
            const fullyReadItem = {
                id: 'mail-img-click-2',
                externalIdx: 'mail-img-click-2',
                source: 'mail',
                isWebsiteReferral: true,
                name: '가짜박완독',
                birthDate: '1990-03-15',
                age: 36,
                gender: '여성',
                phone: '010-2222-3333',
                address: '가짜시 창전동 100',
                agency: '가짜정신건강센터',
                requesterName: '가짜의뢰인',
                requesterPhone: '031-000-0000',
                requestDate: '2026-12-11',
                referralPath: '타기관',
                reason: '가짜 OCR 완독 대조용 의뢰 사유',
                registrationDate: '2026-12-11',
                createdAt: '2026-12-11T02:00:00.000Z',
                attachments: [
                    { name: '의뢰공문.pdf', url: '/attachments/mail-img-click-2/doc.pdf', type: 'application/pdf' },
                    { name: '스캔의뢰서.jpg', url: '/attachments/mail-img-click-2/scan.jpg', type: 'image/jpeg' },
                ],
                mail: {
                    from: '가짜센터 <center@example.test>',
                    subject: '가짜 완독 의뢰서',
                    receivedAt: '2026-12-11T02:00:00.000Z',
                    needsCheck: [],
                    files: [
                        { name: '의뢰공문.pdf', format: 'pdf', analysed: true },
                        { name: '스캔의뢰서.jpg', format: 'jpg', analysed: true },
                    ],
                },
            };

            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [fullyReadItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: makeFakeStaffUser(),
                        users: [makeFakeStaffUser()],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            const headerRow = dom.mountNode.findByTestId('referral-inbox-row-header');
            await act(async () => {
                clickNode(headerRow);
            });

            assert.ok(dom.mountNode.findByTestId('mail-document-iframe'));

            const imageButtons = dom.mountNode.findAll(
                (n) =>
                    n.getAttribute('data-testid') === 'mail-attachment-preview-btn' &&
                    n.textContent.includes('스캔의뢰서.jpg'),
            );
            assert.equal(imageButtons.length, 1);

            await act(async () => {
                clickNode(imageButtons[0]);
            });

            const img = dom.mountNode.findByTestId('mail-document-image');
            assert.ok(img, '그림 첨부 클릭 시 img 뷰어가 표시되어야 함');
            assert.equal(img.getAttribute('src'), '/attachments/mail-img-click-2/scan.jpg');
            assert.equal(dom.mountNode.findByTestId('mail-document-iframe'), null);

            const zoomInBtn = dom.mountNode.findAll((n) => n.getAttribute('aria-label') === '이미지 확대')[0];
            assert.ok(zoomInBtn, '그림 미리보기 시 확대 단추가 제공되어야 함');
        } finally {
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('③ TXT·EML 등 직접 미리보기 대상이 아닌 첨부는 새 탭 열기(_blank)로 유지하고 뷰어에서도 안내와 새 탭 열기 링크를 보여준다', async () => {
        const { ReferralInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);
        try {
            const textOnlyItem = {
                id: 'mail-txt-only-3',
                externalIdx: 'mail-txt-only-3',
                source: 'mail',
                isWebsiteReferral: true,
                name: '가짜최본문',
                registrationDate: '2026-12-11',
                createdAt: '2026-12-11T03:00:00.000Z',
                attachments: [
                    { name: '참고메모.txt', url: '/attachments/mail-txt-only-3/memo.txt', type: 'text/plain' },
                    { name: '[메일 본문].txt', url: '/attachments/mail-txt-only-3/mail-body.txt', type: 'text/plain' },
                    { name: '[메일 원본].eml', url: '/attachments/mail-txt-only-3/mail-original.eml', type: 'message/rfc822' },
                ],
                mail: {
                    from: '가짜행정복지센터 <dong@example.test>',
                    subject: '가짜 텍스트 의뢰',
                    receivedAt: '2026-12-11T03:00:00.000Z',
                    needsCheck: ['phone'],
                    files: [],
                },
            };

            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [textOnlyItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: makeFakeStaffUser(),
                        users: [makeFakeStaffUser()],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            const headerRow = dom.mountNode.findByTestId('referral-inbox-row-header');
            await act(async () => {
                clickNode(headerRow);
            });

            assert.equal(dom.mountNode.findByTestId('mail-document-iframe'), null);
            assert.equal(dom.mountNode.findByTestId('mail-document-image'), null);
            assert.equal(dom.mountNode.findByTestId('mail-document-hwp'), null);

            const emptyBox = dom.mountNode.findByTestId('mail-document-empty');
            assert.ok(emptyBox, 'PDF·그림·한글이 없을 때 안내 화면이 표시되어야 함');
            assert.match(emptyBox.textContent, /브라우저에서 바로 볼 수 있는 문서\(PDF·그림·한글\)가 없습니다/);

            const viewerExternalLinks = dom.mountNode.findAll(
                (n) => n.getAttribute('data-testid') === 'mail-viewer-external-link',
            );
            const txtViewerLink = viewerExternalLinks.find((n) => n.textContent.includes('참고메모.txt'));
            assert.ok(txtViewerLink, '뷰어 안내 영역에 TXT 새 탭으로 열기 링크가 있어야 함');
            assert.equal(txtViewerLink.getAttribute('href'), '/attachments/mail-txt-only-3/memo.txt');
            assert.equal(txtViewerLink.getAttribute('target'), '_blank');
            assert.equal(
                viewerExternalLinks.some((n) => n.textContent.includes('[메일 원본].eml')),
                false,
                'EML 원본은 뷰어 외부 링크 막대에 노출하지 않아야 함',
            );

            const detailExternalLinks = dom.mountNode.findAll(
                (n) => n.getAttribute('data-testid') === 'mail-attachment-external-link',
            );
            const txtDetailLink = detailExternalLinks.find((n) => n.textContent.includes('참고메모.txt'));
            assert.ok(txtDetailLink, '첨부 목록에서도 TXT는 a[target=_blank] 링크로 유지되어야 함');
            assert.equal(txtDetailLink.tagName, 'a');
            assert.equal(txtDetailLink.getAttribute('href'), '/attachments/mail-txt-only-3/memo.txt');
            assert.equal(txtDetailLink.getAttribute('target'), '_blank');
        } finally {
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('④ 행을 펼치면 TXT·EML을 건너뛰고 볼 수 있는 첫 첨부(PDF·그림·HWP·HWPX)가 자동으로 표시된다', async () => {
        const { SuicideMailReviewInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);
        try {
            const candidate = {
                id: 'mail-auto-first-4',
                name: '가짜정자동',
                registrationDate: '2026-12-11',
                createdAt: '2026-12-11T04:00:00.000Z',
                attachments: [
                    { name: '[메일 본문].txt', url: '/attachments/mail-auto-first-4/mail-body.txt' },
                    { name: '[메일 원본].eml', url: '/attachments/mail-auto-first-4/mail-original.eml' },
                    { name: '응급실스캔의뢰서.pdf', url: '/attachments/mail-auto-first-4/er-referral.pdf' },
                    { name: '추가메모스캔.webp', url: '/attachments/mail-auto-first-4/memo.webp' },
                ],
                mail: {
                    from: '가짜응급의료센터 <er@example.test>',
                    subject: '가짜 사후관리 협조 요청',
                    receivedAt: '2026-12-11T04:00:00.000Z',
                    suicideCandidate: true,
                    matchedKeywords: ['자살시도'],
                    matchedSources: ['첨부 문서'],
                    needsCheck: [],
                    files: [
                        { name: '응급실스캔의뢰서.pdf', format: 'pdf', analysed: true },
                    ],
                },
            };

            await act(async () => {
                root.render(
                    React.createElement(SuicideMailReviewInbox, {
                        candidates: [candidate],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onRegisterToLedger: () => {},
                        currentUser: makeFakeStaffUser(),
                        users: [makeFakeStaffUser()],
                    }),
                );
            });

            assert.equal(dom.mountNode.findByTestId('mail-document-viewer'), null, '펼치기 전에는 뷰어가 보이지 않아야 함');

            const cardHeader = dom.mountNode.findByTestId('suicide-inbox-row-header');
            await act(async () => {
                clickNode(cardHeader);
            });

            assert.ok(dom.mountNode.findByTestId('suicide-mail-split-view'), '자살시도자 검토함도 펼치면 좌우 분할이어야 함');
            const iframe = dom.mountNode.findByTestId('mail-document-iframe');
            assert.ok(iframe, 'TXT·EML을 건너뛰고 첫 미리보기 가능 파일인 PDF가 자동 표시되어야 함');
            assert.equal(iframe.getAttribute('src'), '/attachments/mail-auto-first-4/er-referral.pdf');
        } finally {
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('⑤ OCR이 못 읽은 칸을 왼쪽 원본을 보며 수기로 입력해 일반 의뢰와 자살시도자 대장에 등록까지 완료할 수 있다', async () => {
        const { ReferralInbox, SuicideMailReviewInbox } = await modulesPromise;
        const { apiClient: realApiClient } = await realApiClientPromise;
        const unnamedMailSync = await realApiClient.syncRequest(
            { id: 'mail-unnamed-check', source: 'mail', name: '', mail: { subject: '손글씨 스캔' } },
            [],
        );
        assert.equal(unnamedMailSync.alert, false, '성명을 못 읽은 메일은 예전처럼 홈 검토함에서 숨겨져야 함 (일반 메일 알람 방지, 2026-12-12 jun 결정)');
        const unnamedScraperSync = await realApiClient.syncRequest({ id: 'web-unnamed', source: 'website', name: '' }, []);
        assert.equal(unnamedScraperSync.alert, false, '성명이 비어 있는 일반 스크레이퍼 항목은 기존대로 제외 유지');
        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-manual-reg-data-'));
        const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-manual-reg-att-'));

        const settings = {
            orgName: '가짜정신건강복지센터',
            orgShortName: '가짜센터',
            region: '창전동',
            setupCompleted: true,
            teams: [
                { name: '회복팀', code: 'HB' },
                { name: '자살예방센터', code: 'SA' },
            ],
            regions: ['창전동', '중리동'],
            referralPaths: ['보건소', '경찰서', '기타'],
        };

        const users = [
            {
                id: 'u-sa-1',
                username: 'fake_sa_staff',
                password: 'FakePassword1!',
                name: '가짜담당자',
                role: 'user',
                team: '자살예방센터',
                status: 'active',
                createdDate: '2026-01-01',
                lastLogin: '2026-12-11',
            },
        ];

        const pendingGeneralItem = {
            id: 'mail-handwritten-gen-1',
            externalIdx: 'mail-handwritten-gen-1',
            source: 'mail',
            isWebsiteReferral: true,
            referralStatus: 'PENDING_STAFF_REVIEW',
            status: 'pending',
            name: '',
            birthDate: '',
            age: '',
            gender: '',
            phone: '',
            address: '',
            agency: '가짜보건소',
            requesterName: '',
            requesterPhone: '',
            requestDate: '2026-12-11',
            referralPath: '보건소',
            reason: '',
            registrationDate: '2026-12-11',
            createdAt: '2026-12-11T05:00:00.000Z',
            attachments: [
                {
                    id: 'mail-handwritten-gen-1/handwritten.png',
                    name: '손글씨스캔.png',
                    url: '/attachments/mail-handwritten-gen-1/handwritten.png',
                    type: 'image/png',
                },
            ],
            mail: {
                mailKey: 'uid-gen-1',
                from: '가짜보건소 <scan@example.test>',
                subject: '손글씨 의뢰서 스캔 송부',
                receivedAt: '2026-12-11T05:00:00.000Z',
                suicideCandidate: false,
                needsCheck: ['name', 'birthDate', 'phone', 'reason'],
                files: [{ name: '손글씨스캔.png', format: 'png', analysed: true, needsManualReview: true }],
            },
        };

        const pendingSuicideItem = {
            id: 'mail-handwritten-sa-1',
            externalIdx: 'mail-handwritten-sa-1',
            source: 'mail',
            isWebsiteReferral: false,
            isSuicideCandidate: true,
            intakeTarget: 'suicide_attempter',
            referralStatus: 'PENDING_STAFF_REVIEW',
            status: 'pending',
            name: '',
            birthDate: '',
            age: '',
            gender: '',
            phone: '',
            address: '',
            agency: '',
            requesterName: '',
            requestDate: '2026-12-11',
            reason: '',
            registrationDate: '2026-12-11',
            createdAt: '2026-12-11T05:30:00.000Z',
            attachments: [
                {
                    id: 'mail-handwritten-sa-1/er-scan.webp',
                    name: '응급실손글씨.webp',
                    url: '/attachments/mail-handwritten-sa-1/er-scan.webp',
                    type: 'image/webp',
                },
            ],
            mail: {
                mailKey: 'uid-sa-1',
                from: '가짜응급실 <er@example.test>',
                subject: '응급실 사후관리 의뢰 스캔',
                receivedAt: '2026-12-11T05:30:00.000Z',
                suicideCandidate: true,
                matchedKeywords: ['자살시도'],
                matchedSources: ['메일 제목'],
                needsCheck: ['name', 'birthDate', 'phone', 'agency', 'reason'],
                files: [{ name: '응급실손글씨.webp', format: 'webp', analysed: true, needsManualReview: true }],
            },
        };

        fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Referrals.json'), JSON.stringify([], null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'SuicideAttempters.json'), JSON.stringify([], null, 2));
        fs.writeFileSync(
            path.join(tmpDataDir, 'PendingReferrals.json'),
            JSON.stringify([pendingGeneralItem, pendingSuicideItem], null, 2),
        );

        fs.mkdirSync(path.join(tmpAttachDir, 'mail-handwritten-gen-1'), { recursive: true });
        fs.writeFileSync(
            path.join(tmpAttachDir, 'mail-handwritten-gen-1', 'handwritten.png'),
            Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'),
        );
        fs.mkdirSync(path.join(tmpAttachDir, 'mail-handwritten-sa-1'), { recursive: true });
        fs.writeFileSync(
            path.join(tmpAttachDir, 'mail-handwritten-sa-1', 'er-scan.webp'),
            Buffer.from('524946461a000000574542505650384c0d0000002f00000010071011118888fe0700', 'hex'),
        );

        const serverProc = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpDataDir,
                ATTACHMENTS_DIR: tmpAttachDir,
            },
            stdio: 'pipe',
        });

        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);

        try {
            await waitForServer(port);
            const baseUrl = `http://127.0.0.1:${port}`;

            const unauthAttRes = await fetch(`${baseUrl}/attachments/mail-handwritten-gen-1/handwritten.png`);
            assert.equal(unauthAttRes.status, 401, '비로그인 첨부 접근은 401로 차단되어야 함');

            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'fake_sa_staff', password: 'FakePassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookieHeader = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            assert.match(cookieHeader, /^mind_session=/);

            const authPngRes = await fetch(`${baseUrl}/attachments/mail-handwritten-gen-1/handwritten.png`, {
                headers: { Cookie: cookieHeader },
            });
            assert.equal(authPngRes.status, 200);
            assert.equal(authPngRes.headers.get('content-type'), 'image/png');

            const authWebpRes = await fetch(`${baseUrl}/attachments/mail-handwritten-sa-1/er-scan.webp`, {
                headers: { Cookie: cookieHeader },
            });
            assert.equal(authWebpRes.status, 200);
            assert.equal(authWebpRes.headers.get('content-type'), 'image/webp');

            let importedGeneralPayload = null;
            let registeredSuicidePayload = null;

            await act(async () => {
                root.render(
                    React.createElement(
                        'div',
                        null,
                        React.createElement(ReferralInbox, {
                            pendingReferrals: [pendingGeneralItem],
                            mailIntakeEnabled: true,
                            onDismiss: () => {},
                            onImport: (payload) => {
                                importedGeneralPayload = payload;
                            },
                            currentUser: makeFakeStaffUser(),
                            users: [makeFakeStaffUser()],
                            assignment: null,
                            onItemUpdated: () => {},
                        }),
                        React.createElement(SuicideMailReviewInbox, {
                            candidates: [pendingSuicideItem],
                            mailIntakeEnabled: true,
                            onDismiss: () => {},
                            onRegisterToLedger: (payload) => {
                                registeredSuicidePayload = payload;
                            },
                            currentUser: makeFakeStaffUser(),
                            users: [makeFakeStaffUser()],
                        }),
                    ),
                );
            });

            const generalHeader = dom.mountNode.findByTestId('referral-inbox-row-header');
            assert.ok(generalHeader);
            await act(async () => {
                clickNode(generalHeader);
            });

            const generalSplit = dom.mountNode.findByTestId('referral-mail-split-view');
            assert.ok(generalSplit);

            await act(async () => {
                changeFieldValue(generalSplit.findByTestId('mail-field-input-name'), '가짜김수기');
                changeFieldValue(generalSplit.findByTestId('mail-field-input-birthDate'), '1988-05-14');
                changeFieldValue(generalSplit.findByTestId('mail-field-input-gender'), '남성');
                changeFieldValue(generalSplit.findByTestId('mail-field-input-phone'), '010-5555-6666');
                changeFieldValue(generalSplit.findByTestId('mail-field-input-address'), '가짜시 창전동 12-3');
                changeFieldValue(generalSplit.findByTestId('mail-field-input-reason'), '가짜 손글씨 스캔 수기 입력 상담 의뢰');
            });

            await act(async () => {
                clickNode(generalSplit.findByTestId('referral-mail-register-btn'));
            });

            assert.ok(importedGeneralPayload, '신규 의뢰 등록 클릭 시 수기 입력값이 전달되어야 함');
            assert.equal(importedGeneralPayload.id, 'mail-handwritten-gen-1');
            assert.equal(importedGeneralPayload.name, '가짜김수기');
            assert.equal(importedGeneralPayload.birthDate, '1988-05-14');
            assert.ok(Number(importedGeneralPayload.age) > 0, '생년월일 입력 시 나이도 자동 계산되어야 함');
            assert.equal(importedGeneralPayload.gender, '남성');
            assert.equal(importedGeneralPayload.phone, '010-5555-6666');
            assert.equal(importedGeneralPayload.reason, '가짜 손글씨 스캔 수기 입력 상담 의뢰');

            const createRefRes = await fetch(`${baseUrl}/api/referrals`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: cookieHeader,
                },
                body: JSON.stringify({
                    pendingReferralId: importedGeneralPayload.id,
                    externalIdx: importedGeneralPayload.id,
                    name: importedGeneralPayload.name,
                    birthDate: importedGeneralPayload.birthDate,
                    age: Number(importedGeneralPayload.age),
                    gender: importedGeneralPayload.gender,
                    phone: importedGeneralPayload.phone,
                    address: importedGeneralPayload.address,
                    region: '창전동',
                    requestAgency: importedGeneralPayload.agency,
                    requestDate: importedGeneralPayload.requestDate,
                    referralPath: importedGeneralPayload.referralPath,
                    team: '회복팀',
                    assignee: '가짜담당자',
                    diagnosisName: '우울장애',
                    actionResult: '상담진행',
                    closureStatus: '미종결',
                    criLevel: 'c',
                    attachments: importedGeneralPayload.attachments,
                    notes: [
                        {
                            id: 'n-manual-1',
                            content: importedGeneralPayload.reason,
                            author: '가짜담당자',
                            createdAt: '2026-12-11',
                        },
                    ],
                }),
            });
            assert.equal(createRefRes.status, 201);
            const createdRefJson = await createRefRes.json();
            assert.equal(createdRefJson.success, true);
            assert.equal(createdRefJson.data.name, '가짜김수기');
            assert.equal(createdRefJson.data.phone, '010-5555-6666');

            const suicideHeader = dom.mountNode.findByTestId('suicide-inbox-row-header');
            await act(async () => {
                clickNode(suicideHeader);
            });

            const suicideSplit = dom.mountNode.findByTestId('suicide-mail-split-view');
            assert.ok(suicideSplit);

            await act(async () => {
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-name'), '가짜이대장');
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-birthDate'), '1992-08-20');
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-gender'), '여성');
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-phone'), '010-7777-8888');
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-agency'), '가짜응급의료센터');
                changeFieldValue(suicideSplit.findByTestId('mail-field-input-reason'), '가짜 응급실 손글씨 의뢰서 수기 입력');
            });

            await act(async () => {
                clickNode(suicideSplit.findByTestId('suicide-mail-register-btn'));
            });

            assert.ok(registeredSuicidePayload, '자살시도자 대장 등록 클릭 시 수기 입력값이 전달되어야 함');
            assert.equal(registeredSuicidePayload.id, 'mail-handwritten-sa-1');
            assert.equal(registeredSuicidePayload.name, '가짜이대장');
            assert.equal(registeredSuicidePayload.gender, '여성');
            assert.equal(registeredSuicidePayload.phone, '010-7777-8888');
            assert.equal(registeredSuicidePayload.agency, '가짜응급의료센터');

            const createSaRes = await fetch(`${baseUrl}/api/suicideattempters`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Origin: baseUrl,
                    Cookie: cookieHeader,
                },
                body: JSON.stringify({
                    uid: '2026-001',
                    pendingReferralId: registeredSuicidePayload.id,
                    name: registeredSuicidePayload.name,
                    birthDate: registeredSuicidePayload.birthDate,
                    age: Number(registeredSuicidePayload.age),
                    gender: registeredSuicidePayload.gender,
                    phoneNumber: registeredSuicidePayload.phone,
                    receiptDate: registeredSuicidePayload.requestDate,
                    requestAgency: registeredSuicidePayload.agency,
                    region: '창전동',
                    assignee: '가짜담당자',
                    processingStatus: '처리중',
                    interventionStatus: '일반상담(미등록)',
                    registrationStatus: '미등록',
                    attachments: registeredSuicidePayload.attachments,
                    notes: [
                        {
                            id: 'sa-manual-1',
                            content: registeredSuicidePayload.reason,
                            author: '가짜담당자',
                            createdAt: '2026-12-11',
                        },
                    ],
                }),
            });
            assert.equal(createSaRes.status, 200);
            const createdSaJson = await createSaRes.json();
            assert.equal(createdSaJson.record.name, '가짜이대장');

            const remainingCandidatesRes = await fetch(`${baseUrl}/api/pending-referrals/suicide-candidates`, {
                headers: { Cookie: cookieHeader },
            });
            assert.equal(remainingCandidatesRes.status, 200);
            const remainingCandidates = await remainingCandidatesRes.json();
            assert.equal(
                remainingCandidates.some((c) => c.id === 'mail-handwritten-sa-1'),
                false,
                '대장 등록 완료 후 검토 큐에서 해당 후보가 정리되어야 함',
            );
        } finally {
            await act(async () => root.unmount());
            dom.restore();
            await stopChild(serverProc);
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
            fs.rmSync(tmpAttachDir, { recursive: true, force: true });
        }
    });

    it('⑥ 여러 장 PDF(4장) 첨부는 인증된 메타 조회로 총 장수를 표시하고 이전·다음 장 및 장 선택으로 #page= 이동과 스크롤 영역을 제공하며 1장짜리 PDF 동작은 그대로 유지한다', async () => {
        const { ReferralInbox } = await modulesPromise;
        const { jsPDF } = await import(path.join(REPO_ROOT, 'node_modules/jspdf/dist/jspdf.node.min.js'));

        function makeFakePdfBuffer(totalPages) {
            const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
            for (let i = 1; i <= totalPages; i += 1) {
                if (i > 1) doc.addPage();
                doc.setFontSize(22);
                doc.text(`FAKE TEST REFERRAL PAGE ${i} OF ${totalPages}`, 48, 96);
            }
            return Buffer.from(doc.output('arraybuffer'));
        }

        const port = await getFreePort();
        const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-multipage-pdf-data-'));
        const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-multipage-pdf-att-'));

        const settings = {
            orgName: '가짜정신건강복지센터',
            orgShortName: '가짜센터',
            region: '창전동',
            setupCompleted: true,
            teams: [{ name: '자살예방센터', code: 'SA' }],
            regions: ['창전동'],
            referralPaths: ['보건소'],
        };

        const users = [
            {
                id: 'u-mpdf-1',
                username: 'fake_mpdf_staff',
                password: 'FakePassword1!',
                name: '가짜담당자',
                role: 'user',
                team: '자살예방센터',
                status: 'active',
                createdDate: '2026-01-01',
                lastLogin: '2026-12-12',
            },
        ];

        const pendingMultiPdfItem = {
            id: 'mail-multipage-test-1',
            externalIdx: 'mail-multipage-test-1',
            source: 'mail',
            isWebsiteReferral: true,
            referralStatus: 'PENDING_STAFF_REVIEW',
            status: 'pending',
            name: '가짜다중장',
            registrationDate: '2026-12-12',
            createdAt: '2026-12-12T01:00:00.000Z',
            attachments: [
                {
                    id: 'mail-multipage-test-1/multi4.pdf',
                    name: '다중장_가짜의뢰서.pdf',
                    url: '/attachments/mail-multipage-test-1/multi4.pdf',
                    type: 'application/pdf',
                },
                {
                    id: 'mail-multipage-test-1/single1.pdf',
                    name: '단일장_가짜표지.pdf',
                    url: '/attachments/mail-multipage-test-1/single1.pdf',
                    type: 'application/pdf',
                },
            ],
            mail: {
                mailKey: 'uid-mpdf-1',
                from: '가짜보건소 <multi@example.test>',
                subject: '가짜 다중 페이지 의뢰서 송부',
                receivedAt: '2026-12-12T01:00:00.000Z',
                needsCheck: [],
                files: [
                    { name: '다중장_가짜의뢰서.pdf', format: 'pdf', analysed: true },
                    { name: '단일장_가짜표지.pdf', format: 'pdf', analysed: true },
                ],
            },
        };

        fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Referrals.json'), '[]');
        fs.writeFileSync(path.join(tmpDataDir, 'SuicideAttempters.json'), '[]');
        fs.writeFileSync(path.join(tmpDataDir, 'PendingReferrals.json'), JSON.stringify([pendingMultiPdfItem], null, 2));

        fs.mkdirSync(path.join(tmpAttachDir, 'mail-multipage-test-1'), { recursive: true });
        fs.writeFileSync(path.join(tmpAttachDir, 'mail-multipage-test-1', 'multi4.pdf'), makeFakePdfBuffer(4));
        fs.writeFileSync(path.join(tmpAttachDir, 'mail-multipage-test-1', 'single1.pdf'), makeFakePdfBuffer(1));

        const serverProc = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpDataDir,
                ATTACHMENTS_DIR: tmpAttachDir,
            },
            stdio: 'pipe',
        });

        const originalFetch = globalThis.fetch;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);

        try {
            await waitForServer(port);
            const baseUrl = `http://127.0.0.1:${port}`;

            const unauthMetaRes = await originalFetch(
                `${baseUrl}/attachments/mail-multipage-test-1/multi4.pdf?meta=1`,
            );
            assert.equal(unauthMetaRes.status, 401, '비로그인 PDF 메타 조회도 401로 차단되어야 함');

            const loginRes = await originalFetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: baseUrl },
                body: JSON.stringify({ username: 'fake_mpdf_staff', password: 'FakePassword1!' }),
            });
            assert.equal(loginRes.status, 200);
            const cookieHeader = (loginRes.headers.get('set-cookie') || '').split(';')[0];
            assert.match(cookieHeader, /^mind_session=/);

            const authMultiMetaRes = await originalFetch(
                `${baseUrl}/attachments/mail-multipage-test-1/multi4.pdf?meta=1`,
                { headers: { Cookie: cookieHeader } },
            );
            assert.equal(authMultiMetaRes.status, 200);
            const authMultiMeta = await authMultiMetaRes.json();
            assert.equal(authMultiMeta.pageCount, 4);

            const authSingleMetaRes = await originalFetch(
                `${baseUrl}/attachments/mail-multipage-test-1/single1.pdf?meta=1`,
                { headers: { Cookie: cookieHeader } },
            );
            assert.equal(authSingleMetaRes.status, 200);
            const authSingleMeta = await authSingleMetaRes.json();
            assert.equal(authSingleMeta.pageCount, 1);

            globalThis.fetch = (input, init = {}) => {
                const raw = typeof input === 'string' ? input : String(input);
                if (raw.startsWith('/')) {
                    const mergedHeaders = { ...(init.headers || {}), Cookie: cookieHeader };
                    return originalFetch(`${baseUrl}${raw}`, { ...init, headers: mergedHeaders });
                }
                return originalFetch(input, init);
            };

            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [pendingMultiPdfItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: makeFakeStaffUser(),
                        users: [makeFakeStaffUser()],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            const headerRow = dom.mountNode.findByTestId('referral-inbox-row-header');
            await act(async () => {
                clickNode(headerRow);
            });

            const waitForPdfControls = async () => {
                for (let attempt = 0; attempt < 40; attempt += 1) {
                    const found = dom.mountNode.findByTestId('mail-pdf-page-controls');
                    if (found) return found;
                    await act(async () => {
                        await new Promise((r) => setTimeout(r, 40));
                    });
                }
                return dom.mountNode.findByTestId('mail-pdf-page-controls');
            };

            const controls = await waitForPdfControls();
            assert.ok(controls, '여러 장 PDF(4장)일 때 상단 장 넘기기 도구 모음이 표시되어야 함');

            const viewerBox = dom.mountNode.findByTestId('mail-document-viewer');
            const viewerClasses = (viewerBox.getAttribute('class') || '').split(/\s+/);
            assert.ok(viewerClasses.includes('h-[560px]'));
            assert.ok(viewerClasses.includes('lg:h-[720px]'));

            const initialIframe = dom.mountNode.findByTestId('mail-document-iframe');
            assert.ok(initialIframe);
            const iframeClasses = (initialIframe.getAttribute('class') || '').split(/\s+/);
            assert.ok(iframeClasses.includes('flex-1'));
            assert.ok(iframeClasses.includes('min-h-[380px]'));
            assert.equal(initialIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/multi4.pdf');

            const indicator = dom.mountNode.findByTestId('mail-pdf-page-indicator');
            const prevBtn = dom.mountNode.findByTestId('mail-pdf-prev-page');
            const nextBtn = dom.mountNode.findByTestId('mail-pdf-next-page');
            const pageSelect = dom.mountNode.findByTestId('mail-pdf-page-select');

            assert.equal(indicator.textContent, '1 / 4장');
            assert.equal(getReactProps(prevBtn).disabled, true, '1장에서는 이전 장 단추가 비활성화되어야 함');
            assert.equal(getReactProps(nextBtn).disabled, false, '1장에서는 다음 장 단추가 활성화되어야 함');

            await act(async () => {
                clickNode(nextBtn);
            });

            const afterNextIframe = dom.mountNode.findByTestId('mail-document-iframe');
            assert.equal(afterNextIframe, initialIframe, '장 이동 시 동일 iframe 인스턴스를 유지해 불필요한 재다운로드를 막아야 함');
            assert.equal(dom.mountNode.findByTestId('mail-pdf-page-indicator').textContent, '2 / 4장');
            assert.equal(afterNextIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/multi4.pdf#page=2');
            assert.equal(
                dom.mountNode.findByTestId('mail-viewer-open-new-tab').getAttribute('href'),
                '/attachments/mail-multipage-test-1/multi4.pdf#page=2',
            );
            assert.equal(getReactProps(dom.mountNode.findByTestId('mail-pdf-prev-page')).disabled, false);

            await act(async () => {
                changeFieldValue(pageSelect, '4');
            });

            assert.equal(dom.mountNode.findByTestId('mail-pdf-page-indicator').textContent, '4 / 4장');
            assert.equal(afterNextIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/multi4.pdf#page=4');
            assert.equal(getReactProps(dom.mountNode.findByTestId('mail-pdf-next-page')).disabled, true, '마지막 장에서는 다음 장 단추가 비활성화되어야 함');

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('mail-pdf-prev-page'));
            });
            assert.equal(dom.mountNode.findByTestId('mail-pdf-page-indicator').textContent, '3 / 4장');
            assert.equal(afterNextIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/multi4.pdf#page=3');

            await act(async () => {
                changeFieldValue(dom.mountNode.findByTestId('mail-pdf-page-select'), '1');
            });
            assert.equal(dom.mountNode.findByTestId('mail-pdf-page-indicator').textContent, '1 / 4장');
            assert.equal(afterNextIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/multi4.pdf#page=1');

            const singlePdfBtn = dom.mountNode
                .findAll((n) => n.getAttribute('data-testid') === 'mail-attachment-preview-btn')
                .find((n) => n.textContent.includes('단일장_가짜표지.pdf'));
            assert.ok(singlePdfBtn);

            await act(async () => {
                clickNode(singlePdfBtn);
            });

            const singleIframe = dom.mountNode.findByTestId('mail-document-iframe');
            assert.equal(singleIframe.getAttribute('src'), '/attachments/mail-multipage-test-1/single1.pdf');

            for (let attempt = 0; attempt < 20; attempt += 1) {
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 25));
                });
            }
            assert.equal(
                dom.mountNode.findByTestId('mail-pdf-page-controls'),
                null,
                '1장짜리 PDF는 장 넘기기 단추 없이 기존 단일 문서 표시를 그대로 유지해야 함',
            );
        } finally {
            globalThis.fetch = originalFetch;
            await act(async () => root.unmount());
            dom.restore();
            await stopChild(serverProc);
            fs.rmSync(tmpDataDir, { recursive: true, force: true });
            fs.rmSync(tmpAttachDir, { recursive: true, force: true });
        }
    });
});
