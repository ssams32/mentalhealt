import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { transpileGraph } from './caseMeetingTranspile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

function createMockCanvasContext() {
  return {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    arc() {},
    fill() {},
    setLineDash() {},
    bezierCurveTo() {},
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
}

function createInteractiveMiniDom({
  reducedMotion = false,
  width = 1440,
  height = 900,
  enableCanvas = false,
} = {}) {
  let currentReducedMotion = reducedMotion;
  const mediaListeners = new Set();
  const canvasCtx = enableCanvas ? createMockCanvasContext() : null;
  let rafCount = 0;
  let nextRafId = 1;
  const cancelledRafIds = new Set();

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
      this.width = 0;
      this.height = 0;
      this.classList = {
        add() {},
        remove() {},
        contains() {
          return false;
        },
      };
    }

    get firstChild() {
      return this.childNodes[0] || null;
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return this.parentNode.childNodes[idx + 1] || null;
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
      return this.nodeType === 3
        ? this._text
        : this.childNodes.map((c) => c.textContent).join('');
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
      this._listeners.set(
        type,
        this._listeners.get(type).filter((f) => f !== fn)
      );
    }

    focus() {
      if (this.ownerDocument) {
        this.ownerDocument.activeElement = this;
      }
    }

    blur() {}

    getContext(kind) {
      return kind === '2d' ? canvasCtx : null;
    }

    getBoundingClientRect() {
      return { width: 100, height: 40, top: 0, left: 0, right: 100, bottom: 40, x: 0, y: 0 };
    }
  }

  class MiniIFrame {}
  const keys = [
    'window',
    'document',
    'HTMLIFrameElement',
    'SVGElement',
    'HTMLElement',
    'Element',
    'Node',
    'IS_REACT_ACT_ENVIRONMENT',
  ];
  const saved = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

  const doc = {
    nodeType: 9,
    hidden: false,
    documentElement: new MiniNode('html'),
    body: new MiniNode('body'),
    activeElement: null,
    defaultView: null,
    elementFromPoint: () => null,
    querySelectorAll: () => [],
    createElement(tag) {
      const n = new MiniNode(tag);
      n.ownerDocument = doc;
      return n;
    },
    createElementNS(ns, tag) {
      const n = new MiniNode(tag, ns);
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

  const mediaQueryList = {
    get matches() {
      return currentReducedMotion;
    },
    media: '(prefers-reduced-motion: reduce)',
    addEventListener(_event, fn) {
      mediaListeners.add(fn);
    },
    removeEventListener(_event, fn) {
      mediaListeners.delete(fn);
    },
  };

  const win = {
    document: doc,
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1' },
    HTMLIFrameElement: MiniIFrame,
    navigator: { userAgent: 'node' },
    getSelection: () => ({ removeAllRanges() {} }),
    getComputedStyle: () => ({}),
    matchMedia: () => mediaQueryList,
    requestAnimationFrame() {
      rafCount += 1;
      const id = nextRafId;
      nextRafId += 1;
      return id;
    },
    cancelAnimationFrame(id) {
      cancelledRafIds.add(id);
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };
  doc.defaultView = win;

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLIFrameElement', {
    value: MiniIFrame,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'SVGElement', {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: MiniNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: MiniNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });

  const mountNode = doc.createElement('div');
  doc.body.appendChild(mountNode);

  return {
    mountNode,
    doc,
    getRafCount: () => rafCount,
    getCancelledRafIds: () => cancelledRafIds,
    setReducedMotion(nextValue) {
      currentReducedMotion = nextValue;
      for (const fn of mediaListeners) {
        fn({ matches: nextValue });
      }
    },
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

describe('LoginScreen interactive UI & authentication contract', () => {
  it('renders org name, short name title, version, and contains no external asset URLs or fake auth banner', async () => {
    const rawSource = fs.readFileSync(
      path.join(repoRoot, 'components/auth/LoginScreen.tsx'),
      'utf8'
    );
    const nonSvgUrls = rawSource
      .match(/https?:\/\/[^\s'"`>]+/g)
      ?.filter((u) => u !== 'http://www.w3.org/2000/svg') ?? [];
    assert.deepEqual(nonSvgUrls, []);
    assert.equal(rawSource.includes('mh-auth-complete'), false);
    assert.equal(rawSource.includes('authenticatedUser'), false);

    const graph = transpileGraph(['components/auth/LoginScreen.tsx', 'utils/releaseNotes.ts'], {
      'types.mjs': 'export {};',
      'services/apiClient.mjs': 'export const apiClient = { login: async () => ({}) };',
      'services/orgConfig.mjs': [
        "export const getOrgShortName = () => '가상구';",
        "export const getOrgName = () => '가상구 정신건강복지센터';",
      ].join('\n'),
    });

    try {
      const { default: LoginScreen, normalizeLoginUsername } = await graph.importModule(
        'components/auth/LoginScreen.mjs'
      );
      const { APP_VERSION } = await graph.importModule('utils/releaseNotes.mjs');

      assert.equal(normalizeLoginUsername('  staff01@center.example  '), 'staff01');
      assert.equal(normalizeLoginUsername('staff02'), 'staff02');
      assert.equal(normalizeLoginUsername('@center.example'), '');
      assert.equal(normalizeLoginUsername('   '), '');

      const html = renderToStaticMarkup(
        React.createElement(LoginScreen, { onLogin: () => {}, users: [] })
      );
      assert.equal(html.includes('가상구 의뢰관리 대장'), true);
      assert.equal(html.includes('가상구 정신건강복지센터'), true);
      assert.equal(html.includes(`v${APP_VERSION}`), true);
      assert.match(html, /@media \(max-width: 767px\)[\s\S]*?justify-content: center;/);
      assert.match(html, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none;/);
    } finally {
      graph.cleanup();
    }
  });

  it('preserves empty-input, @-normalized login success, failure response, and error exception paths', async () => {
    const loginCalls = [];
    let nextLoginImpl = async () => ({ success: false });

    globalThis.__loginScreenTestBridge = {
      login: async (username, password) => {
        loginCalls.push({ username, password });
        return nextLoginImpl(username, password);
      },
    };

    const graph = transpileGraph(['components/auth/LoginScreen.tsx'], {
      'types.mjs': 'export {};',
      'services/apiClient.mjs':
        'export const apiClient = { login: (u, p) => globalThis.__loginScreenTestBridge.login(u, p) };',
      'services/orgConfig.mjs': [
        "export const getOrgShortName = () => '가상구';",
        "export const getOrgName = () => '가상구 정신건강복지센터';",
      ].join('\n'),
    });

    const env = createInteractiveMiniDom();
    const origConsoleError = console.error;
    console.error = () => {};
    let root = null;

    try {
      const { default: LoginScreen } = await graph.importModule('components/auth/LoginScreen.mjs');
      const onLoginResults = [];

      root = createRoot(env.mountNode);
      await act(async () => {
        root.render(
          React.createElement(LoginScreen, {
            onLogin: (user, options) => onLoginResults.push({ user, options }),
          })
        );
      });

      const getUsernameInput = () =>
        env.mountNode.findAll((n) => n.tagName === 'input' && n.getAttribute('id') === 'mh-username')[0];
      const getPasswordInput = () =>
        env.mountNode.findAll((n) => n.tagName === 'input' && n.getAttribute('id') === 'mh-password')[0];
      const getForm = () => env.mountNode.findAll((n) => n.tagName === 'form')[0];
      const getAlertText = () => {
        const alertNode = env.mountNode.findAll((n) => n.getAttribute('role') === 'alert')[0];
        return alertNode ? alertNode.textContent : '';
      };

      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 0);
      assert.equal(getAlertText(), '아이디와 비밀번호를 모두 입력해 주세요.');
      assert.equal(env.doc.activeElement, getUsernameInput());

      await act(async () => {
        getReactProps(getUsernameInput()).onChange({ target: { value: '@invalid.example' } });
        getReactProps(getPasswordInput()).onChange({ target: { value: 'fake-pass-1' } });
      });
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 0);
      assert.equal(getAlertText(), '아이디와 비밀번호를 모두 입력해 주세요.');

      await act(async () => {
        getReactProps(getUsernameInput()).onChange({ target: { value: 'staff_a' } });
        getReactProps(getPasswordInput()).onChange({ target: { value: '' } });
      });
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 0);
      assert.equal(getAlertText(), '아이디와 비밀번호를 모두 입력해 주세요.');
      assert.equal(env.doc.activeElement, getPasswordInput());

      nextLoginImpl = async () => ({ success: false });
      await act(async () => {
        getReactProps(getUsernameInput()).onChange({ target: { value: 'staff_a@virtual.center' } });
        getReactProps(getPasswordInput()).onChange({ target: { value: 'wrong-pass' } });
      });
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 1);
      assert.deepEqual(loginCalls[0], { username: 'staff_a', password: 'wrong-pass' });
      assert.equal(onLoginResults.length, 0);
      assert.equal(getAlertText(), '아이디 또는 비밀번호를 확인해 주세요.');

      nextLoginImpl = async () => {
        throw new Error('일시적으로 로그인 요청이 제한되었습니다.');
      };
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 2);
      assert.equal(onLoginResults.length, 0);
      assert.equal(getAlertText(), '일시적으로 로그인 요청이 제한되었습니다.');

      nextLoginImpl = async () => {
        throw {};
      };
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 3);
      assert.equal(
        getAlertText(),
        '로그인 중 오류가 발생했습니다. 아이디 또는 비밀번호를 확인해 주세요.'
      );

      const mockUser = {
        id: 'u-anon-1',
        username: 'staff_a',
        name: '김○○',
        role: 'staff',
        team: '증진팀',
      };
      nextLoginImpl = async () => ({
        success: true,
        user: mockUser,
        passwordChangeRecommended: true,
      });
      await act(async () => {
        await getReactProps(getForm()).onSubmit({ preventDefault() {} });
      });
      assert.equal(loginCalls.length, 4);
      assert.equal(onLoginResults.length, 1);
      assert.deepEqual(onLoginResults[0], {
        user: mockUser,
        options: { passwordChangeRecommended: true },
      });
      assert.equal(getAlertText(), '');
    } finally {
      if (root) {
        await act(async () => {
          root.unmount();
        });
      }
      console.error = origConsoleError;
      env.restore();
      delete globalThis.__loginScreenTestBridge;
      graph.cleanup();
    }
  });

  it('stops requestAnimationFrame loop when prefers-reduced-motion is enabled', async () => {
    const graph = transpileGraph(['components/auth/LoginScreen.tsx'], {
      'types.mjs': 'export {};',
      'services/apiClient.mjs': 'export const apiClient = { login: async () => ({}) };',
      'services/orgConfig.mjs': [
        "export const getOrgShortName = () => '가상구';",
        "export const getOrgName = () => '가상구 정신건강복지센터';",
      ].join('\n'),
    });

    const reducedEnv = createInteractiveMiniDom({ reducedMotion: true, enableCanvas: true });
    let reducedRoot = null;
    try {
      const { default: LoginScreen } = await graph.importModule('components/auth/LoginScreen.mjs');
      reducedRoot = createRoot(reducedEnv.mountNode);
      await act(async () => {
        reducedRoot.render(React.createElement(LoginScreen, { onLogin: () => {} }));
      });
      assert.equal(reducedEnv.getRafCount(), 0);
    } finally {
      if (reducedRoot) {
        await act(async () => {
          reducedRoot.unmount();
        });
      }
      reducedEnv.restore();
    }

    const activeEnv = createInteractiveMiniDom({ reducedMotion: false, enableCanvas: true });
    let activeRoot = null;
    try {
      const { default: LoginScreen } = await graph.importModule('components/auth/LoginScreen.mjs');
      activeRoot = createRoot(activeEnv.mountNode);
      await act(async () => {
        activeRoot.render(React.createElement(LoginScreen, { onLogin: () => {} }));
      });
      assert.equal(activeEnv.getRafCount(), 1);

      activeEnv.setReducedMotion(true);
      assert.equal(activeEnv.getRafCount(), 1);
      assert.equal(activeEnv.getCancelledRafIds().has(1), true);
    } finally {
      if (activeRoot) {
        await act(async () => {
          activeRoot.unmount();
        });
      }
      activeEnv.restore();
      graph.cleanup();
    }
  });
});
