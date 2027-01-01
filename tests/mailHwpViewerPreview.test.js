import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import * as esbuild from 'esbuild';
import CFB from 'cfb';
import { zipSync, strToU8 } from 'fflate';
import { previewHwp, previewHwpx } from '../server/mail-intake/hwpPreview.js';
import { previewHangulDocument } from '../server/mail-intake/documentParser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'mail-intake');

const FAKE_PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

function buildHwpRecord(tagId, level, payload) {
    const size = payload.length;
    if (size < 0xfff) {
        const header = Buffer.alloc(4);
        header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (size << 20)) >>> 0, 0);
        return Buffer.concat([header, payload]);
    }
    const header = Buffer.alloc(8);
    header.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (0xfff << 20)) >>> 0, 0);
    header.writeUInt32LE(size >>> 0, 4);
    return Buffer.concat([header, payload]);
}

function hwpParaHeader(level, paraShapeId = 0, divideType = 0) {
    const buf = Buffer.alloc(22, 0);
    buf.writeUInt16LE(paraShapeId, 8);
    buf[11] = divideType;
    return buildHwpRecord(66, level, buf);
}

function hwpParaText(level, text, ctrlId = null) {
    const chunks = [];
    if (ctrlId) {
        const ctrl = Buffer.alloc(16, 0);
        ctrl.writeUInt16LE(11, 0);
        ctrl.write(ctrlId.split('').reverse().join(''), 2, 'ascii');
        ctrl.writeUInt16LE(11, 14);
        chunks.push(ctrl);
    }
    chunks.push(Buffer.from(`${text}\r`, 'utf16le'));
    return buildHwpRecord(67, level, Buffer.concat(chunks));
}

function hwpParaCharShape(level, charShapeId) {
    const buf = Buffer.alloc(8, 0);
    buf.writeUInt32LE(charShapeId, 4);
    return buildHwpRecord(68, level, buf);
}

function hwpCtrlHeader(level, ctrlId) {
    const buf = Buffer.alloc(4);
    buf.write(ctrlId.split('').reverse().join(''), 0, 'ascii');
    return buildHwpRecord(71, level, buf);
}

function hwpTableHeader(level, rowCount, colCount) {
    const buf = Buffer.alloc(18 + rowCount * 2, 0);
    buf.writeUInt16LE(rowCount, 4);
    buf.writeUInt16LE(colCount, 6);
    return buildHwpRecord(77, level, buf);
}

function hwpCellListHeader(level, row, col, rowSpan, colSpan) {
    const buf = Buffer.alloc(46, 0);
    buf.writeInt16LE(1, 0);
    buf.writeUInt16LE(col, 8);
    buf.writeUInt16LE(row, 10);
    buf.writeUInt16LE(colSpan, 12);
    buf.writeUInt16LE(rowSpan, 14);
    buf.writeUInt32LE(12000, 16);
    buf.writeUInt32LE(2400, 20);
    return buildHwpRecord(72, level, buf);
}

function makeFakeMultiPageReferralHwpBuffer({ titleSuffix = '초판' } = {}) {
    const charShapeTitle = Buffer.alloc(52, 0);
    charShapeTitle.writeInt32LE(2000, 42);
    charShapeTitle.writeUInt32LE(2, 46);

    const charShapeBody = Buffer.alloc(52, 0);
    charShapeBody.writeInt32LE(1050, 42);
    charShapeBody.writeUInt32LE(0, 46);

    const paraShapeCenter = Buffer.alloc(42, 0);
    paraShapeCenter.writeUInt32LE(3 << 2, 0);

    const paraShapeLeft = Buffer.alloc(42, 0);
    paraShapeLeft.writeUInt32LE(1 << 2, 0);

    const extBuf = Buffer.from('png', 'utf16le');
    const binData1 = Buffer.alloc(6 + extBuf.length, 0);
    binData1.writeUInt16LE(1 | (1 << 4), 0);
    binData1.writeUInt16LE(1, 2);
    binData1.writeUInt16LE(3, 4);
    extBuf.copy(binData1, 6);

    const docInfo = Buffer.concat([
        buildHwpRecord(18, 0, binData1),
        buildHwpRecord(21, 0, charShapeTitle),
        buildHwpRecord(21, 0, charShapeBody),
        buildHwpRecord(25, 0, paraShapeCenter),
        buildHwpRecord(25, 0, paraShapeLeft),
    ]);

    const picPayload = Buffer.alloc(74, 0);
    picPayload.writeUInt16LE(1, 71);

    const section0 = Buffer.concat([
        hwpParaHeader(0, 0, 0),
        hwpParaText(1, `가짜 정신건강 상담 의뢰서 (${titleSuffix})`),
        hwpParaCharShape(1, 0),
        hwpParaHeader(0, 1, 0),
        hwpParaText(1, '', 'tbl '),
        hwpCtrlHeader(1, 'tbl '),
        hwpTableHeader(2, 2, 4),
        hwpCellListHeader(2, 0, 0, 1, 1),
        hwpParaHeader(2, 0, 0),
        hwpParaText(3, '성명'),
        hwpCellListHeader(2, 0, 1, 1, 1),
        hwpParaHeader(2, 1, 0),
        hwpParaText(3, '가짜한글이'),
        hwpCellListHeader(2, 0, 2, 1, 1),
        hwpParaHeader(2, 0, 0),
        hwpParaText(3, '연락처'),
        hwpCellListHeader(2, 0, 3, 1, 1),
        hwpParaHeader(2, 1, 0),
        hwpParaText(3, '010-2222-7777'),
        hwpCellListHeader(2, 1, 0, 1, 1),
        hwpParaHeader(2, 0, 0),
        hwpParaText(3, '주소'),
        hwpCellListHeader(2, 1, 1, 1, 3),
        hwpParaHeader(2, 1, 0),
        hwpParaText(3, '가짜시 창전동 테스트길 12 <script>alert("xss")</script>'),
        hwpParaHeader(0, 1, 0x04),
        hwpParaText(1, '2쪽 개인정보 제공 동의서 및 기관 직인', 'gso '),
        hwpCtrlHeader(1, 'gso '),
        buildHwpRecord(85, 2, picPayload),
    ]);

    const section1 = Buffer.concat([
        hwpParaHeader(0, 0, 0),
        hwpParaText(1, '3쪽 별첨 초기 상담 관찰 기록 (가짜 샘플)'),
        hwpParaCharShape(1, 0),
        hwpParaHeader(0, 1, 0),
        hwpParaText(1, '수면 불편감 호소로 방문상담 연계 요청함.'),
    ]);

    const cfb = CFB.utils.cfb_new();
    const fh = Buffer.alloc(256, 0);
    fh.write('HWP Document File', 0, 'latin1');
    fh.writeUInt32LE(0x05000300, 32);
    fh.writeUInt32LE(1, 36);

    CFB.utils.cfb_add(cfb, '/FileHeader', fh);
    CFB.utils.cfb_add(cfb, '/DocInfo', zlib.deflateRawSync(docInfo));
    CFB.utils.cfb_add(cfb, '/BodyText/Section0', zlib.deflateRawSync(section0));
    CFB.utils.cfb_add(cfb, '/BodyText/Section1', zlib.deflateRawSync(section1));
    CFB.utils.cfb_add(cfb, '/BinData/BIN0001.png', zlib.deflateRawSync(FAKE_PNG_1X1));
    return Buffer.from(CFB.write(cfb, { type: 'buffer' }));
}

function makeFakeSinglePageHwpBuffer() {
    const section0 = Buffer.concat([
        hwpParaHeader(0, 0, 0),
        hwpParaText(1, '단일 1쪽 가짜 한글 표지 문서'),
    ]);
    const cfb = CFB.utils.cfb_new();
    const fh = Buffer.alloc(256, 0);
    fh.write('HWP Document File', 0, 'latin1');
    fh.writeUInt32LE(0x05000300, 32);
    fh.writeUInt32LE(1, 36);
    CFB.utils.cfb_add(cfb, '/FileHeader', fh);
    CFB.utils.cfb_add(cfb, '/BodyText/Section0', zlib.deflateRawSync(section0));
    return Buffer.from(CFB.write(cfb, { type: 'buffer' }));
}

function makeFakeMultiPageHwpxBuffer() {
    return Buffer.from(
        zipSync({
            'META-INF/manifest.xml': strToU8('<manifest/>'),
            'Contents/header.xml': strToU8(
                `<hh:head>
                    <hh:refList>
                        <hh:charProperties>
                            <hh:charPr id="1" height="1900"><hh:bold/></hh:charPr>
                        </hh:charProperties>
                        <hh:paraProperties>
                            <hh:paraPr id="1"><hh:align horizontal="CENTER"/></hh:paraPr>
                        </hh:paraProperties>
                    </hh:refList>
                </hh:head>`,
            ),
            'Contents/content.hpf': strToU8(
                `<opf:package>
                    <opf:manifest>
                        <opf:item id="seal1" href="BinData/seal.png" media-type="image/png"/>
                        <opf:item id="evilsvg" href="BinData/evil.png" media-type="image/png"/>
                    </opf:manifest>
                </opf:package>`,
            ),
            'BinData/seal.png': new Uint8Array(FAKE_PNG_1X1),
            'BinData/evil.png': strToU8('<svg onload="alert(1)"></svg>'),
            'Contents/section0.xml': strToU8(
                `<?xml version="1.0" encoding="UTF-8"?>
                <hs:sec>
                    <hp:p paraPrIDRef="1"><hp:run charPrIDRef="1"><hp:t>응급실 사후관리 협조 의뢰서 (가짜 HWPX)</hp:t></hp:run></hp:p>
                    <hp:p><hp:run>
                        <hp:tbl rowCnt="2" colCnt="4">
                            <hp:tr>
                                <hp:tc><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>대상자명</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                                <hp:tc><hp:cellAddr colAddr="1" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>가짜박응급</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                                <hp:tc><hp:cellAddr colAddr="2" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>연락처</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                                <hp:tc><hp:cellAddr colAddr="3" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>010-9999-1234</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                            </hp:tr>
                            <hp:tr>
                                <hp:tc><hp:cellAddr colAddr="0" rowAddr="1"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>특이사항</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                                <hp:tc><hp:cellAddr colAddr="1" rowAddr="1"/><hp:cellSpan colSpan="3" rowSpan="1"/><hp:subList><hp:p><hp:run><hp:t>&lt;img src=x onerror=alert(9)&gt; &lt;script&gt;window.__xss=1&lt;/script&gt;</hp:t></hp:run></hp:p></hp:subList></hp:tc>
                            </hp:tr>
                        </hp:tbl>
                    </hp:run></hp:p>
                    <hp:p pageBreak="1">
                        <hp:run>
                            <hp:t>HWPX 2쪽 연계 동의 확인서</hp:t>
                            <hp:pic><hc:img binaryItemIDRef="seal1"/></hp:pic>
                            <hp:pic><hc:img binaryItemIDRef="evilsvg"/></hp:pic>
                        </hp:run>
                    </hp:p>
                </hs:sec>`,
            ),
            'Contents/section1.xml': strToU8(
                `<hs:sec><hp:p><hp:run><hp:t>HWPX 3쪽 의뢰 담당자 전달 메모</hp:t></hp:run></hp:p></hs:sec>`,
            ),
            'Contents/section2.xml': strToU8(
                `<hs:sec><hp:p><hp:run><hp:t>HWPX 4쪽 기관 안내문</hp:t></hp:run></hp:p></hs:sec>`,
            ),
        }),
    );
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
        scrollTo() {}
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
    assert.ok(props && typeof props.onChange === 'function', 'Expected React onChange handler');
    props.onChange({
        target: { value: nextValue, name: node.getAttribute('name') || '' },
        currentTarget: node,
        preventDefault() {},
        stopPropagation() {},
    });
}

async function bundleInboxComponents() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-hwp-viewer-bundle-'));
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

const modulesPromise = bundleInboxComponents();

describe('HWP·HWPX 구조 추출기 및 폭탄·SVG·암호 방어 단위 테스트', () => {
    it('압축 폭탄 HWP·HWPX는 maxOutputLength 한도에서 OUTPUT_LIMIT_EXCEEDED로 차단된다', async () => {
        const giantRecord = buildHwpRecord(67, 0, Buffer.alloc(256 * 1024, 0x41));
        const cfb = CFB.utils.cfb_new();
        const fh = Buffer.alloc(256, 0);
        fh.write('HWP Document File', 0, 'latin1');
        fh.writeUInt32LE(1, 36);
        CFB.utils.cfb_add(cfb, '/FileHeader', fh);
        CFB.utils.cfb_add(cfb, '/BodyText/Section0', zlib.deflateRawSync(giantRecord));
        const hwpBomb = Buffer.from(CFB.write(cfb, { type: 'buffer' }));

        assert.throws(() => previewHwp(hwpBomb, { maxOutputLength: 32 * 1024 }), /OUTPUT_LIMIT_EXCEEDED/);

        const bigXml = `<hs:sec><hp:p><hp:t>${'가'.repeat(90_000)}</hp:t></hp:p></hs:sec>`;
        const hwpxBomb = Buffer.from(
            zipSync({
                'META-INF/manifest.xml': strToU8('<manifest/>'),
                'Contents/section0.xml': strToU8(bigXml),
            }),
        );
        assert.throws(() => previewHwpx(hwpxBomb, { maxOutputLength: 32 * 1024 }), /OUTPUT_LIMIT_EXCEEDED/);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwp-bomb-preview-'));
        try {
            const bombPath = path.join(tmpDir, 'bomb.hwp');
            fs.writeFileSync(bombPath, hwpBomb);
            const res = await previewHangulDocument(bombPath, { maxOutputLength: 32 * 1024 });
            assert.equal(res.ok, false);
            assert.equal(res.reason, 'OUTPUT_LIMIT_EXCEEDED');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('위장된 SVG 바이너리는 삽입 이미지에서 배제되고 래스터 PNG만 data:image/png로 추출된다', () => {
        const parsed = previewHwpx(makeFakeMultiPageHwpxBuffer());
        assert.equal(parsed.ok, true);
        assert.equal(parsed.pageCount, 4);
        const page2Images = parsed.pages[1].blocks.filter((b) => b.kind === 'image');
        assert.equal(page2Images.length, 1, 'SVG 위장 파일(evil.png)은 래스터 매직바이트 검증에서 거부되어야 함');
        assert.match(page2Images[0].dataUrl, /^data:image\/png;base64,/);
    });
});

describe('메일 검토함 HWP·HWPX 왼쪽 크게 보기·장 넘기기·폴백·보안·캐시 회귀 테스트', () => {
    const originalFetch = globalThis.fetch;
    let serverProc;
    let baseUrl;
    let tmpDataDir;
    let tmpAttachDir;
    let outsideDir;
    let multi3HwpPath;
    let staffCookie;
    let otherCookie;
    let serverLogs = [];

    const staffUser = {
        id: 'u-hwp-staff',
        username: 'fake_hwp_staff',
        password: 'FakePassword1!',
        name: '가짜담당자',
        role: 'user',
        team: '자살예방센터',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-12',
    };

    const otherPlainUser = {
        id: 'u-hwp-other',
        username: 'fake_hwp_other',
        password: 'FakePassword1!',
        name: '가짜타직원',
        role: 'user',
        team: '회복팀',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-12',
    };

    const pendingGeneralItem = {
        id: 'mail-hwp-gen-1',
        externalIdx: 'mail-hwp-gen-1',
        source: 'mail',
        isWebsiteReferral: true,
        referralStatus: 'PENDING_STAFF_REVIEW',
        status: 'pending',
        name: '가짜한글이',
        assignedStaffId: 'u-hwp-staff',
        team: '자살예방센터',
        registrationDate: '2026-12-12',
        createdAt: '2026-12-12T01:00:00.000Z',
        attachments: [
            {
                id: 'mail-hwp-gen-1/multi3.hwp',
                name: '가짜의뢰서_3쪽.hwp',
                url: '/attachments/mail-hwp-gen-1/multi3.hwp',
                type: 'application/x-hwp',
            },
            {
                id: 'mail-hwp-gen-1/single1.hwp',
                name: '가짜표지_1쪽.hwp',
                url: '/attachments/mail-hwp-gen-1/single1.hwp',
                type: 'application/x-hwp',
            },
            {
                id: 'mail-hwp-gen-1/locked.hwp',
                name: '암호잠금_가짜내역.hwp',
                url: '/attachments/mail-hwp-gen-1/locked.hwp',
                type: 'application/x-hwp',
            },
            {
                id: 'mail-hwp-gen-1/dist.hwp',
                name: '배포용잠금_가짜공문.hwp',
                url: '/attachments/mail-hwp-gen-1/dist.hwp',
                type: 'application/x-hwp',
            },
            {
                id: 'mail-hwp-gen-1/broken.hwp',
                name: '손상된_가짜파일.hwp',
                url: '/attachments/mail-hwp-gen-1/broken.hwp',
                type: 'application/x-hwp',
            },
            {
                id: 'mail-hwp-gen-1/mail-body.txt',
                name: '[메일 본문].txt',
                url: '/attachments/mail-hwp-gen-1/mail-body.txt',
                type: 'text/plain',
            },
            {
                id: 'mail-hwp-gen-1/mail-original.eml',
                name: '[메일 원본].eml',
                url: '/attachments/mail-hwp-gen-1/mail-original.eml',
                type: 'message/rfc822',
            },
        ],
        mail: {
            mailKey: 'uid-hwp-gen-1',
            from: '가짜보건소 <hwp@example.test>',
            subject: '가짜 한글 의뢰서 송부',
            receivedAt: '2026-12-12T01:00:00.000Z',
            needsCheck: ['reason'],
            files: [
                { name: '가짜의뢰서_3쪽.hwp', format: 'hwp', analysed: true },
                { name: '가짜표지_1쪽.hwp', format: 'hwp', analysed: true },
                { name: '암호잠금_가짜내역.hwp', format: 'hwp', analysed: true, locked: true },
                { name: '배포용잠금_가짜공문.hwp', format: 'hwp', analysed: true, locked: true },
                { name: '손상된_가짜파일.hwp', format: 'hwp', analysed: false },
            ],
        },
    };

    const pendingSuicideItem = {
        id: 'mail-hwpx-sa-1',
        externalIdx: 'mail-hwpx-sa-1',
        source: 'mail',
        isWebsiteReferral: false,
        isSuicideCandidate: true,
        intakeTarget: 'suicide_attempter',
        referralStatus: 'PENDING_STAFF_REVIEW',
        status: 'pending',
        name: '가짜박응급',
        registrationDate: '2026-12-12',
        createdAt: '2026-12-12T01:30:00.000Z',
        attachments: [
            {
                id: 'mail-hwpx-sa-1/mail-body.txt',
                name: '[메일 본문].txt',
                url: '/attachments/mail-hwpx-sa-1/mail-body.txt',
                type: 'text/plain',
            },
            {
                id: 'mail-hwpx-sa-1/er-multi4.hwpx',
                name: '응급실협조공문_4쪽.hwpx',
                url: '/attachments/mail-hwpx-sa-1/er-multi4.hwpx',
                type: 'application/vnd.hancom.hwpx',
            },
            {
                id: 'mail-hwpx-sa-1/encrypted.hwpx',
                name: '암호잠금_응급기록.hwpx',
                url: '/attachments/mail-hwpx-sa-1/encrypted.hwpx',
                type: 'application/vnd.hancom.hwpx',
            },
        ],
        mail: {
            mailKey: 'uid-hwpx-sa-1',
            from: '가짜응급의료센터 <er@example.test>',
            subject: '가짜 자살시도 사후관리 의뢰 (HWPX)',
            receivedAt: '2026-12-12T01:30:00.000Z',
            suicideCandidate: true,
            matchedKeywords: ['자살시도'],
            matchedSources: ['첨부 문서'],
            needsCheck: [],
            files: [
                { name: '응급실협조공문_4쪽.hwpx', format: 'hwpx', analysed: true },
                { name: '암호잠금_응급기록.hwpx', format: 'hwpx', analysed: true, locked: true },
            ],
        },
    };

    before(async () => {
        const port = await getFreePort();
        baseUrl = `http://127.0.0.1:${port}`;
        tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-hwp-e2e-data-'));
        tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-hwp-e2e-att-'));
        outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-hwp-outside-'));

        const settings = {
            orgName: '가짜정신건강복지센터',
            orgShortName: '가짜센터',
            region: '창전동',
            setupCompleted: true,
            teams: [
                { name: '회복팀', code: 'HB' },
                { name: '자살예방센터', code: 'SA' },
            ],
            regions: ['창전동'],
            referralPaths: ['보건소'],
        };

        const surveyDraftReferral = {
            referralId: 'ref-survey-draft-1',
            refNo: 'SV-2026-001',
            name: '가짜설문대상',
            team: '회복팀',
            sourceSubmissionId: 'sub-hwp-restricted-1',
            isUnregisteredSurveyDraft: true,
            assignedStaffId: 'u-hwp-staff',
            attachments: [
                {
                    id: 'sub-hwp-restricted-1/survey.hwp',
                    name: '설문첨부.hwp',
                    url: '/attachments/sub-hwp-restricted-1/survey.hwp',
                },
            ],
        };

        fs.writeFileSync(path.join(tmpDataDir, 'Settings.json'), JSON.stringify(settings, null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Users.json'), JSON.stringify([staffUser, otherPlainUser], null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'Referrals.json'), JSON.stringify([surveyDraftReferral], null, 2));
        fs.writeFileSync(path.join(tmpDataDir, 'SuicideAttempters.json'), '[]');
        fs.writeFileSync(
            path.join(tmpDataDir, 'PendingReferrals.json'),
            JSON.stringify([pendingGeneralItem, pendingSuicideItem], null, 2),
        );

        const genDir = path.join(tmpAttachDir, 'mail-hwp-gen-1');
        const saDir = path.join(tmpAttachDir, 'mail-hwpx-sa-1');
        const surveyAttDir = path.join(tmpAttachDir, 'sub-hwp-restricted-1');
        fs.mkdirSync(genDir, { recursive: true });
        fs.mkdirSync(saDir, { recursive: true });
        fs.mkdirSync(surveyAttDir, { recursive: true });

        multi3HwpPath = path.join(genDir, 'multi3.hwp');
        fs.writeFileSync(multi3HwpPath, makeFakeMultiPageReferralHwpBuffer({ titleSuffix: '초판' }));
        fs.writeFileSync(path.join(genDir, 'single1.hwp'), makeFakeSinglePageHwpBuffer());
        fs.copyFileSync(path.join(FIXTURES_DIR, 'referral-form-encrypted.hwp'), path.join(genDir, 'locked.hwp'));
        fs.copyFileSync(path.join(FIXTURES_DIR, 'distribution.hwp'), path.join(genDir, 'dist.hwp'));
        fs.writeFileSync(path.join(genDir, 'broken.hwp'), Buffer.from('corrupted-not-hwp-bytes'));
        fs.writeFileSync(path.join(genDir, 'mail-body.txt'), '가짜 본문 비번: [마스킹됨]', 'utf8');
        fs.writeFileSync(path.join(genDir, 'mail-original.eml'), 'Subject: fake\r\n\r\nbody', 'utf8');

        const outsideSecretPath = path.join(outsideDir, 'outside-secret.hwp');
        fs.writeFileSync(outsideSecretPath, makeFakeSinglePageHwpBuffer());
        fs.symlinkSync(outsideSecretPath, path.join(genDir, 'escape-link.hwp'));

        fs.writeFileSync(path.join(saDir, 'mail-body.txt'), '응급실 가짜 본문', 'utf8');
        fs.writeFileSync(path.join(saDir, 'er-multi4.hwpx'), makeFakeMultiPageHwpxBuffer());
        fs.copyFileSync(path.join(FIXTURES_DIR, 'referral-form-encrypted.hwpx'), path.join(saDir, 'encrypted.hwpx'));

        fs.writeFileSync(path.join(surveyAttDir, 'survey.hwp'), makeFakeSinglePageHwpBuffer());

        serverProc = spawn(process.execPath, ['server.js'], {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                DATA_DIR: tmpDataDir,
                ATTACHMENTS_DIR: tmpAttachDir,
            },
            stdio: 'pipe',
        });
        serverProc.stdout.on('data', (chunk) => serverLogs.push(chunk.toString('utf8')));
        serverProc.stderr.on('data', (chunk) => serverLogs.push(chunk.toString('utf8')));

        await waitForServer(port);

        const loginStaffRes = await originalFetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: baseUrl },
            body: JSON.stringify({ username: 'fake_hwp_staff', password: 'FakePassword1!' }),
        });
        assert.equal(loginStaffRes.status, 200);
        staffCookie = (loginStaffRes.headers.get('set-cookie') || '').split(';')[0];

        const loginOtherRes = await originalFetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: baseUrl },
            body: JSON.stringify({ username: 'fake_hwp_other', password: 'FakePassword1!' }),
        });
        assert.equal(loginOtherRes.status, 200);
        otherCookie = (loginOtherRes.headers.get('set-cookie') || '').split(';')[0];
    });

    after(async () => {
        globalThis.fetch = originalFetch;
        await stopChild(serverProc);
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
        fs.rmSync(tmpAttachDir, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
    });

    it('비인증(401)·권한 없음(403)·경로 탈출·심링크 탈출 요청을 모두 차단한다', async () => {
        const unauthRes = await originalFetch(`${baseUrl}/attachments/mail-hwp-gen-1/multi3.hwp?preview=1`);
        assert.equal(unauthRes.status, 401);

        const traversalRes = await originalFetch(
            `${baseUrl}/attachments/..%2fdata/Users.json?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(traversalRes.status, 403);

        const symlinkRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/escape-link.hwp?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(symlinkRes.status, 403);

        const unauthorizedEmlRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/mail-original.eml?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(unauthorizedEmlRes.status, 403);

        const unauthorizedBodyRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/mail-body.txt?preview=1`,
            { headers: { Cookie: otherCookie } },
        );
        assert.equal(unauthorizedBodyRes.status, 403);

        const unauthorizedSurveyRes = await originalFetch(
            `${baseUrl}/attachments/sub-hwp-restricted-1/survey.hwp?preview=1`,
            { headers: { Cookie: otherCookie } },
        );
        assert.equal(unauthorizedSurveyRes.status, 403);
    });

    it('동일 HWP 재열람 시 캐시(HIT)를 재사용하고 파일 변경 시 즉시 무효화(MISS)한다', async () => {
        const firstRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/multi3.hwp?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(firstRes.status, 200);
        assert.equal(firstRes.headers.get('x-preview-cache'), 'MISS');
        const firstJson = await firstRes.json();
        assert.match(JSON.stringify(firstJson), /초판/);

        const secondRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/multi3.hwp?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(secondRes.status, 200);
        assert.equal(secondRes.headers.get('x-preview-cache'), 'HIT');

        await new Promise((r) => setTimeout(r, 25));
        fs.writeFileSync(multi3HwpPath, makeFakeMultiPageReferralHwpBuffer({ titleSuffix: '개정판' }));

        const updatedRes = await originalFetch(
            `${baseUrl}/attachments/mail-hwp-gen-1/multi3.hwp?preview=1`,
            { headers: { Cookie: staffCookie } },
        );
        assert.equal(updatedRes.status, 200);
        assert.equal(updatedRes.headers.get('x-preview-cache'), 'MISS');
        const updatedJson = await updatedRes.json();
        assert.match(JSON.stringify(updatedJson), /개정판/);
    });

    it('일반 의뢰 검토함에서 첫 첨부 HWP 자동 왼쪽 크게 보기·표/셀병합/이미지 렌더링·다중 장 넘기기(3장)가 동작한다', async () => {
        const { ReferralInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);

        globalThis.fetch = (input, init = {}) => {
            const raw = typeof input === 'string' ? input : String(input);
            if (raw.startsWith('/')) {
                return originalFetch(`${baseUrl}${raw}`, {
                    ...init,
                    headers: { ...(init.headers || {}), Cookie: staffCookie },
                });
            }
            return originalFetch(input, init);
        };

        const waitForTestId = async (testId) => {
            for (let attempt = 0; attempt < 50; attempt += 1) {
                const found = dom.mountNode.findByTestId(testId);
                if (found) return found;
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 35));
                });
            }
            return dom.mountNode.findByTestId(testId);
        };

        try {
            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [pendingGeneralItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: staffUser,
                        users: [staffUser],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('referral-inbox-row-header'));
            });

            const hwpDocBox = await waitForTestId('mail-document-hwp');
            assert.ok(hwpDocBox);
            assert.equal(dom.mountNode.findByTestId('mail-viewer-kind-badge').textContent, '한글(HWP) 문서');

            const hwpTable = hwpDocBox.findByTestId('mail-hwp-table');
            assert.ok(hwpTable);
            assert.match(hwpTable.textContent, /가짜한글이/);
            assert.match(hwpTable.textContent, /010-2222-7777/);
            assert.equal(dom.mountNode.findAll((n) => n.tagName === 'script').length, 0);

            const mergedTd = hwpTable
                .findAll((n) => n.tagName === 'td')
                .find((td) => td.textContent.includes('가짜시 창전동 테스트길 12'));
            assert.ok(mergedTd);
            assert.equal(mergedTd.getAttribute('colSpan') || String(getReactProps(mergedTd)?.colSpan || ''), '3');

            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '1 / 3장');
            assert.equal(getReactProps(dom.mountNode.findByTestId('mail-hwp-prev-page')).disabled, true);

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('mail-hwp-next-page'));
            });
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '2 / 3장');
            assert.match(dom.mountNode.findByTestId('mail-document-hwp').textContent, /2쪽 개인정보 제공 동의서/);
            assert.ok(dom.mountNode.findByTestId('mail-hwp-embedded-image'));

            await act(async () => {
                changeFieldValue(dom.mountNode.findByTestId('mail-hwp-page-select'), '3');
            });
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '3 / 3장');
            assert.match(dom.mountNode.findByTestId('mail-document-hwp').textContent, /3쪽 별첨 초기 상담 관찰 기록/);
            assert.equal(getReactProps(dom.mountNode.findByTestId('mail-hwp-next-page')).disabled, true);

            const singleHwpBtn = dom.mountNode
                .findAll((n) => n.getAttribute('data-testid') === 'mail-attachment-preview-btn')
                .find((n) => n.textContent.includes('가짜표지_1쪽.hwp'));
            await act(async () => {
                clickNode(singleHwpBtn);
            });
            await waitForTestId('mail-document-hwp');
            for (let i = 0; i < 8; i += 1) {
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 25));
                });
            }
            assert.match(dom.mountNode.findByTestId('mail-document-hwp').textContent, /단일 1쪽 가짜 한글 표지 문서/);
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-controls'), null);
        } finally {
            globalThis.fetch = originalFetch;
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('암호 잠금·배포용 잠금·깨진 HWP 파일은 암호 수집이나 로그 노출 없이 새 탭 열기/내려받기 폴백을 제공한다', async () => {
        const logStartIdx = serverLogs.length;
        const { ReferralInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);

        globalThis.fetch = (input, init = {}) => {
            const raw = typeof input === 'string' ? input : String(input);
            if (raw.startsWith('/')) {
                return originalFetch(`${baseUrl}${raw}`, {
                    ...init,
                    headers: { ...(init.headers || {}), Cookie: staffCookie },
                });
            }
            return originalFetch(input, init);
        };

        const waitForFallbackText = async (pattern) => {
            for (let attempt = 0; attempt < 170; attempt += 1) {
                const node = dom.mountNode.findByTestId('mail-document-hwp-fallback');
                if (node && pattern.test(node.textContent)) return node;
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 30));
                });
            }
            return dom.mountNode.findByTestId('mail-document-hwp-fallback');
        };

        try {
            await act(async () => {
                root.render(
                    React.createElement(ReferralInbox, {
                        pendingReferrals: [pendingGeneralItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onImport: () => {},
                        currentUser: staffUser,
                        users: [staffUser],
                        assignment: null,
                        onItemUpdated: () => {},
                    }),
                );
            });

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('referral-inbox-row-header'));
            });

            const clickAtt = async (label) => {
                const btn = dom.mountNode
                    .findAll((n) => n.getAttribute('data-testid') === 'mail-attachment-preview-btn')
                    .find((n) => n.textContent.includes(label));
                assert.ok(btn);
                await act(async () => {
                    clickNode(btn);
                });
            };

            await clickAtt('암호잠금_가짜내역.hwp');
            const lockedBox = await waitForFallbackText(/암호가 설정된 한글 문서/);
            assert.ok(lockedBox);
            assert.equal(
                dom.mountNode.findByTestId('mail-hwp-fallback-open').getAttribute('href'),
                '/attachments/mail-hwp-gen-1/locked.hwp',
            );
            assert.equal(
                dom.mountNode.findByTestId('mail-hwp-fallback-download').getAttribute('href'),
                '/attachments/mail-hwp-gen-1/locked.hwp?download=1',
            );

            await clickAtt('배포용잠금_가짜공문.hwp');
            const distBox = await waitForFallbackText(/배포용으로 잠긴 한글 문서/);
            assert.ok(distBox);

            await clickAtt('손상된_가짜파일.hwp');
            const brokenBox = await waitForFallbackText(/한글 문서를 화면용으로 변환하지 못했습니다/);
            assert.ok(brokenBox);

            assert.equal(serverLogs.slice(logStartIdx).join('').includes('1234'), false);
        } finally {
            globalThis.fetch = originalFetch;
            await act(async () => root.unmount());
            dom.restore();
        }
    });

    it('자살시도자 검토함에서 HWPX 왼쪽 크게 보기·다중 장 넘기기(4장)·XSS 방어·암호 HWPX 폴백이 동작한다', async () => {
        const { SuicideMailReviewInbox } = await modulesPromise;
        const dom = createInteractiveMiniDom();
        const root = createRoot(dom.mountNode);

        globalThis.fetch = (input, init = {}) => {
            const raw = typeof input === 'string' ? input : String(input);
            if (raw.startsWith('/')) {
                return originalFetch(`${baseUrl}${raw}`, {
                    ...init,
                    headers: { ...(init.headers || {}), Cookie: staffCookie },
                });
            }
            return originalFetch(input, init);
        };

        const waitForTestId = async (testId) => {
            for (let attempt = 0; attempt < 50; attempt += 1) {
                const found = dom.mountNode.findByTestId(testId);
                if (found) return found;
                await act(async () => {
                    await new Promise((r) => setTimeout(r, 35));
                });
            }
            return dom.mountNode.findByTestId(testId);
        };

        try {
            await act(async () => {
                root.render(
                    React.createElement(SuicideMailReviewInbox, {
                        candidates: [pendingSuicideItem],
                        mailIntakeEnabled: true,
                        onDismiss: () => {},
                        onRegisterToLedger: () => {},
                        currentUser: staffUser,
                        users: [staffUser],
                    }),
                );
            });

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('suicide-inbox-row-header'));
            });

            const hwpxDocBox = await waitForTestId('mail-document-hwp');
            assert.ok(hwpxDocBox);
            assert.equal(dom.mountNode.findByTestId('mail-viewer-kind-badge').textContent, '한글(HWPX) 문서');
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '1 / 4장');
            assert.match(hwpxDocBox.textContent, /응급실 사후관리 협조 의뢰서 \(가짜 HWPX\)/);
            assert.match(hwpxDocBox.textContent, /가짜박응급/);
            assert.equal(dom.mountNode.findAll((n) => n.tagName === 'script').length, 0);

            await act(async () => {
                clickNode(dom.mountNode.findByTestId('mail-hwp-next-page'));
            });
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '2 / 4장');
            assert.match(dom.mountNode.findByTestId('mail-document-hwp').textContent, /HWPX 2쪽 연계 동의 확인서/);
            assert.equal(
                dom.mountNode.findAll((n) => n.getAttribute('data-testid') === 'mail-hwp-embedded-image').length,
                1,
            );

            await act(async () => {
                changeFieldValue(dom.mountNode.findByTestId('mail-hwp-page-select'), '4');
            });
            assert.equal(dom.mountNode.findByTestId('mail-hwp-page-indicator').textContent, '4 / 4장');
            assert.match(dom.mountNode.findByTestId('mail-document-hwp').textContent, /HWPX 4쪽 기관 안내문/);

            const encHwpxBtn = dom.mountNode
                .findAll((n) => n.getAttribute('data-testid') === 'mail-attachment-preview-btn')
                .find((n) => n.textContent.includes('암호잠금_응급기록.hwpx'));
            await act(async () => {
                clickNode(encHwpxBtn);
            });
            const encFallback = await waitForTestId('mail-document-hwp-fallback');
            assert.ok(encFallback);
            assert.match(encFallback.textContent, /암호가 설정된 한글 문서/);
        } finally {
            globalThis.fetch = originalFetch;
            await act(async () => root.unmount());
            dom.restore();
        }
    });
});
