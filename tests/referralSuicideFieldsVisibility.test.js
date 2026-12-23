import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

async function loadBundle() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'referral-suicide-visibility-'));
    const outFile = path.join(tmpDir, 'Bundle.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
        lodash: import.meta.resolve('lodash'),
    };
    try {
        await esbuild.build({
            stdin: {
                contents: [
                    "export { default as ReferralEditor } from './components/referrals/ReferralEditor';",
                    "export { hasEnteredSuicideFieldValues, shouldShowReferralSuicideFields } from './utils/suicideStats';",
                    "export { refreshOrgConfig } from './services/orgConfig';",
                ].join('\n'),
                resolveDir: REPO_ROOT,
                loader: 'ts',
            },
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
            bundled = bundled
                .replaceAll(`"${pkg}"`, JSON.stringify(url))
                .replaceAll(`'${pkg}'`, JSON.stringify(url));
        }
        fs.writeFileSync(outFile, bundled, 'utf8');
        return await import(pathToFileURL(outFile).href);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const {
    ReferralEditor,
    hasEnteredSuicideFieldValues,
    shouldShowReferralSuicideFields,
    refreshOrgConfig,
} = await loadBundle();

function createInteractiveMiniDom() {
    class MiniNode {
        constructor(tag, ns = null) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag.toUpperCase() : undefined;
            this.namespaceURI = ns || 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this._listeners = new Map();
            this._value = '';
            this.checked = false;
            this.disabled = false;
            this._selected = false;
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

        get lastChild() {
            return this.childNodes[this.childNodes.length - 1] || null;
        }

        get nextSibling() {
            if (!this.parentNode) return null;
            const idx = this.parentNode.childNodes.indexOf(this);
            return this.parentNode.childNodes[idx + 1] || null;
        }

        get children() {
            return this.childNodes.filter((c) => c.nodeType === 1);
        }

        get options() {
            return this.getElementsByTagName('option');
        }

        get selected() {
            return this._selected;
        }

        set selected(v) {
            const next = Boolean(v);
            if (next && this.parentNode && this.parentNode.tagName === 'SELECT') {
                for (const opt of this.parentNode.options) {
                    if (opt !== this) opt._selected = false;
                }
            }
            this._selected = next;
        }

        get value() {
            if (this.tagName === 'SELECT') {
                const selected = this.options.find((o) => o.selected);
                if (selected) return selected.getAttribute('value') ?? selected.textContent;
            }
            return this._value;
        }

        set value(v) {
            const str = String(v ?? '');
            this._value = str;
            if (this.tagName === 'SELECT') {
                for (const opt of this.options) {
                    const optVal = opt.getAttribute('value') ?? opt.textContent;
                    opt.selected = optVal === str;
                }
            }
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
            if (idx !== -1) this.childNodes.splice(idx, 1);
            child.parentNode = null;
            return child;
        }

        setAttribute(k, v) {
            const str = String(v);
            this.attributes.set(k, str);
            if (k === 'value') this.value = str;
            if (k === 'name') this.name = str;
            if (k === 'id') this.id = str;
        }

        setAttributeNS(_ns, k, v) {
            this.setAttribute(k, v);
        }

        focus() {
            if (this.ownerDocument) this.ownerDocument.activeElement = this;
        }

        blur() {}

        getBoundingClientRect() {
            return { width: 100, height: 40, top: 0, left: 0, right: 100, bottom: 40, x: 0, y: 0 };
        }

        getAttribute(k) {
            return this.attributes.has(k) ? this.attributes.get(k) : null;
        }

        hasAttribute(k) {
            return this.attributes.has(k);
        }

        removeAttribute(k) {
            this.attributes.delete(k);
        }

        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, new Set());
            this._listeners.get(type).add(fn);
        }

        removeEventListener(type, fn) {
            this._listeners.get(type)?.delete(fn);
        }

        dispatchEvent(evt) {
            evt.target = evt.target || this;
            let cur = this;
            while (cur) {
                evt.currentTarget = cur;
                const set = cur._listeners.get(evt.type);
                if (set) {
                    for (const fn of [...set]) {
                        fn.call(cur, evt);
                    }
                }
                if (!evt.bubbles) break;
                cur = cur.parentNode;
            }
            return true;
        }

        getElementsByTagName(tag) {
            const target = tag.toUpperCase();
            const out = [];
            const walk = (n) => {
                for (const c of n.childNodes) {
                    if (c.nodeType === 1) {
                        if (target === '*' || c.tagName === target) out.push(c);
                        walk(c);
                    }
                }
            };
            walk(this);
            return out;
        }

        findByTestId(testId) {
            return this.getElementsByTagName('*').find(
                (el) => el.getAttribute('data-testid') === testId,
            ) || null;
        }

        findSelectByName(name) {
            return this.getElementsByTagName('select').find(
                (el) => el.getAttribute('name') === name || el.name === name,
            ) || null;
        }
    }

    const doc = new MiniNode('#document');
    doc.nodeType = 9;
    doc.nodeName = '#document';
    const html = new MiniNode('html');
    const body = new MiniNode('body');
    html.ownerDocument = doc;
    body.ownerDocument = doc;
    doc.appendChild(html);
    html.appendChild(body);
    doc.documentElement = html;
    doc.body = body;
    doc.defaultView = null;

    doc.createElement = (tag) => {
        const el = new MiniNode(tag);
        el.ownerDocument = doc;
        return el;
    };
    doc.createElementNS = (ns, tag) => {
        const el = new MiniNode(tag, ns);
        el.ownerDocument = doc;
        return el;
    };
    doc.createTextNode = (txt) => {
        const n = new MiniNode('#text');
        n._text = String(txt ?? '');
        n.ownerDocument = doc;
        return n;
    };
    doc.createComment = (txt) => {
        const n = new MiniNode('#comment');
        n._text = String(txt ?? '');
        n.ownerDocument = doc;
        return n;
    };
    doc.getElementById = (id) =>
        body.getElementsByTagName('*').find((el) => el.getAttribute('id') === id) || null;

    const win = {
        document: doc,
        Node: MiniNode,
        Element: MiniNode,
        SVGElement: MiniNode,
        HTMLElement: MiniNode,
        HTMLIFrameElement: MiniNode,
        HTMLInputElement: MiniNode,
        HTMLSelectElement: MiniNode,
        HTMLTextAreaElement: MiniNode,
        Event: class MiniEvent {
            constructor(type, init = {}) {
                this.type = type;
                this.bubbles = Boolean(init.bubbles);
                this.cancelable = Boolean(init.cancelable);
            }
            preventDefault() {}
            stopPropagation() {}
        },
        navigator: { userAgent: 'node-test' },
        sessionStorage: {
            getItem() {
                return null;
            },
            setItem() {},
            removeItem() {},
        },
        addEventListener() {},
        removeEventListener() {},
        confirm: () => true,
        alert: () => {},
    };
    doc.defaultView = win;
    doc.activeElement = null;
    doc.querySelectorAll = () => [];

    const activeTimers = new Set();
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const trackedSetTimeout = (fn, ms, ...args) => {
        const id = realSetTimeout(() => {
            activeTimers.delete(id);
            fn(...args);
        }, ms);
        activeTimers.add(id);
        return id;
    };
    const trackedClearTimeout = (id) => {
        activeTimers.delete(id);
        return realClearTimeout(id);
    };

    const prevGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        Node: globalThis.Node,
        Element: globalThis.Element,
        SVGElement: globalThis.SVGElement,
        HTMLElement: globalThis.HTMLElement,
        HTMLIFrameElement: globalThis.HTMLIFrameElement,
        HTMLInputElement: globalThis.HTMLInputElement,
        HTMLSelectElement: globalThis.HTMLSelectElement,
        HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
        Event: globalThis.Event,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    };

    Object.assign(globalThis, {
        window: win,
        document: doc,
        Node: MiniNode,
        Element: MiniNode,
        SVGElement: MiniNode,
        HTMLElement: MiniNode,
        HTMLIFrameElement: MiniNode,
        HTMLInputElement: MiniNode,
        HTMLSelectElement: MiniNode,
        HTMLTextAreaElement: MiniNode,
        Event: win.Event,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        IS_REACT_ACT_ENVIRONMENT: true,
    });

    const mountNode = doc.createElement('div');
    body.appendChild(mountNode);

    return {
        doc,
        win,
        mountNode,
        cleanup() {
            for (const id of activeTimers) {
                realClearTimeout(id);
            }
            activeTimers.clear();
            for (const [k, v] of Object.entries(prevGlobals)) {
                if (v === undefined) delete globalThis[k];
                else globalThis[k] = v;
            }
        },
    };
}

function triggerSelectChange(selectEl, nextValue) {
    selectEl.value = nextValue;
    const propsKey = Object.keys(selectEl).find((k) => k.startsWith('__reactProps$'));
    if (propsKey && typeof selectEl[propsKey]?.onChange === 'function') {
        selectEl[propsKey].onChange({
            target: {
                name: selectEl.getAttribute('name') || selectEl.name,
                value: nextValue,
            },
            currentTarget: selectEl,
            preventDefault() {},
            stopPropagation() {},
        });
        return;
    }
    selectEl.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
}

const staffUsers = [
    {
        id: 'u-1',
        username: 'staff_jj',
        name: '김○○',
        role: 'user',
        team: '증진팀',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-23',
    },
    {
        id: 'u-2',
        username: 'staff_jy',
        name: '이○○',
        role: 'user',
        team: '자살예방센터',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-23',
    },
    {
        id: 'u-3',
        username: 'staff_nb',
        name: '박○○',
        role: 'user',
        team: '남부분소',
        status: 'active',
        createdDate: '2026-01-01',
        lastLogin: '2026-12-23',
    },
];

function makeReferral(overrides = {}) {
    return {
        refNo: '2026-0001',
        referralId: 'ref-test-0001',
        clientId: 'client-test-0001',
        name: '김○○',
        phone: '010-0000-0000',
        gender: '남성',
        age: 35,
        requestDate: '2026-12-20',
        referralPath: '기타',
        requestAgency: '가짜기관',
        diagnosisProtectionRequest: false,
        writtenRequest: false,
        phoneRequest: false,
        diagnosisName: '우울증',
        interventionContent: '',
        actionResult: '지속상담',
        closureStatus: '미종결',
        policeIntervention: false,
        criLevel: 'c',
        region: '가짜동',
        assignee: '김○○',
        reply: false,
        team: '증진팀',
        attachments: [],
        notes: [],
        ...overrides,
    };
}

async function configureOrgSettings(settings) {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        ok: true,
        json: async () => settings,
    });
    try {
        await refreshOrgConfig();
    } finally {
        globalThis.fetch = prevFetch;
    }
}

describe('의뢰 편집 자살 전용 항목 조건부 표시 회귀 검증', () => {
    it('판정 함수: 자살 대상 기준(담당팀·세부팀·자살구분·자살시도자 연동)과 기존 입력 값 보존을 정확히 판별한다', () => {
        const grouping = {
            teams: [
                { name: '증진팀', report: '청년' },
                { name: '회복팀', report: '회복' },
                { name: '자살예방센터', report: '자살' },
                { name: '위기대응팀', report: '자살' },
                { name: '아동청소년', report: '아동/청소년' },
                { name: '남부분소', report: '' },
            ],
            subTeamParent: '남부분소',
            subTeamReports: {
                회복: '회복',
                아청: '아동/청소년',
                자살: '자살',
                청년: '청년',
            },
        };

        // 일반 대상자: 미표시
        assert.equal(shouldShowReferralSuicideFields(null, grouping), false);
        assert.equal(shouldShowReferralSuicideFields({ team: '증진팀' }, grouping), false);
        assert.equal(shouldShowReferralSuicideFields({ team: '회복팀' }, grouping), false);
        assert.equal(shouldShowReferralSuicideFields({ team: '아동청소년' }, grouping), false);
        assert.equal(shouldShowReferralSuicideFields({ team: '남부분소', subTeam: '' }, grouping), false);
        assert.equal(shouldShowReferralSuicideFields({ team: '남부분소', subTeam: '회복' }, grouping), false);
        assert.equal(
            shouldShowReferralSuicideFields(
                {
                    team: '증진팀',
                    suicideCategory: '해당없음',
                    suicideRiskLevel: '미평가',
                    suicideLinkagePath: '미지정',
                },
                grouping,
            ),
            false,
        );
        assert.equal(
            hasEnteredSuicideFieldValues({
                suicideCategory: '해당없음',
                suicideRiskLevel: '미평가',
                suicideLinkagePath: '미지정',
            }),
            false,
        );

        // 자살예방 담당팀 / 기관 설정 자살 팀 / 세부팀 자살: 표시
        assert.equal(shouldShowReferralSuicideFields({ team: '자살예방센터' }, grouping), true);
        assert.equal(shouldShowReferralSuicideFields({ team: '자살예방팀' }, grouping), true);
        assert.equal(shouldShowReferralSuicideFields({ team: '자살예방사업팀' }, grouping), true);
        assert.equal(shouldShowReferralSuicideFields({ team: '위기대응팀' }, grouping), true);
        assert.equal(shouldShowReferralSuicideFields({ team: '남부분소', subTeam: '자살' }, grouping), true);

        // 자살시도자 대장 이전 / 메일 자살시도자 후보: 타 팀이어도 표시
        assert.equal(
            shouldShowReferralSuicideFields({ team: '회복팀', sourceSaUid: 'sa-2026-001' }, grouping),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields({ team: '회복팀', isSuicideCandidate: true }, grouping),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields({ team: '회복팀', intakeTarget: 'suicide_attempter' }, grouping),
            true,
        );

        // 기존 의뢰에 자살 구분·위험도·연계 경로 중 하나라도 값이 있으면 타 팀이어도 표시
        assert.equal(
            shouldShowReferralSuicideFields({ team: '회복팀', suicideCategory: '시도자' }, grouping),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields({ team: '증진팀', suicideCategory: '유족' }, grouping),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields({ team: '아동청소년', suicideCategory: '고위험군' }, grouping),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields(
                { team: '회복팀', suicideCategory: '해당없음', suicideRiskLevel: '고' },
                grouping,
            ),
            true,
        );
        assert.equal(
            shouldShowReferralSuicideFields(
                { team: '회복팀', suicideCategory: '해당없음', suicideLinkagePath: '병원 퇴원' },
                grouping,
            ),
            true,
        );
        assert.equal(hasEnteredSuicideFieldValues({ suicideRiskLevel: '중' }), true);
        assert.equal(hasEnteredSuicideFieldValues({ suicideLinkagePath: '경찰' }), true);
    });

    it('ReferralEditor 초기 렌더: 일반 의뢰에는 숨기고, 자살 대상 및 기존 자살 값 보유 의뢰에만 표시한다', () => {
        const renderEditor = (props) =>
            renderToStaticMarkup(
                React.createElement(ReferralEditor, {
                    currentUser: staffUsers[0],
                    users: staffUsers,
                    onSubmit: () => {},
                    showToast: () => {},
                    isEditing: true,
                    ...props,
                }),
            );

        // 일반 의뢰(증진팀·회복팀·기본값만 있는 경우) -> 숨김
        const normalHtml = renderEditor({ referralData: makeReferral({ team: '증진팀' }) });
        assert.equal(normalHtml.includes('data-testid="referral-suicide-fields-section"'), false);
        assert.equal(normalHtml.includes('자살 전용 항목 (선택)'), false);

        const defaultValuesOnlyHtml = renderEditor({
            referralData: makeReferral({
                team: '회복팀',
                suicideCategory: '해당없음',
                suicideRiskLevel: '미평가',
                suicideLinkagePath: '미지정',
            }),
        });
        assert.equal(defaultValuesOnlyHtml.includes('data-testid="referral-suicide-fields-section"'), false);

        // 자살예방센터 의뢰 -> 표시
        const suicideTeamHtml = renderEditor({ referralData: makeReferral({ team: '자살예방센터' }) });
        assert.equal(suicideTeamHtml.includes('data-testid="referral-suicide-fields-section"'), true);
        assert.equal(suicideTeamHtml.includes('자살 전용 항목 (선택)'), true);

        // 남부분소 세부 분류 자살 -> 표시, 회복 -> 숨김
        const nambuSuicideHtml = renderEditor({
            referralData: makeReferral({ team: '남부분소', subTeam: '자살' }),
        });
        assert.equal(nambuSuicideHtml.includes('data-testid="referral-suicide-fields-section"'), true);

        const nambuRecoveryHtml = renderEditor({
            referralData: makeReferral({ team: '남부분소', subTeam: '회복' }),
        });
        assert.equal(nambuRecoveryHtml.includes('data-testid="referral-suicide-fields-section"'), false);

        // 자살시도자 대장에서 이전된 의뢰(sourceSaUid) -> 타 팀이어도 표시
        const transferredSaHtml = renderEditor({
            referralData: makeReferral({ team: '회복팀', sourceSaUid: 'SA-2026-009' }),
        });
        assert.equal(transferredSaHtml.includes('data-testid="referral-suicide-fields-section"'), true);

        // 기존 의뢰에 자살 구분·위험도·연계 경로 값이 각각 들어 있는 경우 -> 타 팀이어도 표시
        const existingCategoryHtml = renderEditor({
            referralData: makeReferral({ team: '회복팀', suicideCategory: '고위험군' }),
        });
        assert.equal(existingCategoryHtml.includes('data-testid="referral-suicide-fields-section"'), true);

        const existingRiskHtml = renderEditor({
            referralData: makeReferral({ team: '회복팀', suicideRiskLevel: '고' }),
        });
        assert.equal(existingRiskHtml.includes('data-testid="referral-suicide-fields-section"'), true);

        const existingLinkageHtml = renderEditor({
            referralData: makeReferral({ team: '회복팀', suicideLinkagePath: '병원 퇴원' }),
        });
        assert.equal(existingLinkageHtml.includes('data-testid="referral-suicide-fields-section"'), true);

        // 신규 의뢰 작성 시작 시: 일반 팀 소속은 숨김, 자살예방센터 소속은 표시
        const newGeneralHtml = renderEditor({
            referralData: null,
            isEditing: false,
            currentUser: staffUsers[0],
        });
        assert.equal(newGeneralHtml.includes('data-testid="referral-suicide-fields-section"'), false);

        const newSuicideStaffHtml = renderEditor({
            referralData: null,
            isEditing: false,
            currentUser: staffUsers[1],
        });
        assert.equal(newSuicideStaffHtml.includes('data-testid="referral-suicide-fields-section"'), true);
    });

    it('신규 의뢰 작성 중 담당팀/세부 분류를 자살 대상으로 지정하면 즉시 나타나고, 기존 값 보유 의뢰는 수정 가능하게 유지된다', async () => {
        await configureOrgSettings({
            orgName: '테스트센터',
            orgShortName: '테스트',
            region: '테스트시',
            setupCompleted: true,
            teams: [
                { name: '증진팀', code: 'JJ', report: '청년' },
                { name: '회복팀', code: 'HB', report: '회복' },
                { name: '자살예방센터', code: 'JY', report: '자살' },
                { name: '남부분소', code: 'NB', report: '' },
            ],
            subTeams: ['회복', '아청', '자살', '청년'],
            subTeamParent: '남부분소',
            subTeamReports: {
                회복: '회복',
                아청: '아동/청소년',
                자살: '자살',
                청년: '청년',
            },
            regions: ['가짜동'],
            referralPaths: ['기타', '직접의뢰'],
        });

        const env = createInteractiveMiniDom();
        let root = null;
        try {
            root = createRoot(env.mountNode);

            // 1. 신규 의뢰(증진팀 직원이 작성 시작) -> 처음에는 숨김
            await act(async () => {
                root.render(
                    React.createElement(ReferralEditor, {
                        key: 'new-referral-test',
                        referralData: null,
                        currentUser: staffUsers[0],
                        users: staffUsers,
                        onSubmit: () => {},
                        showToast: () => {},
                        isEditing: false,
                    }),
                );
            });

            assert.equal(env.mountNode.findByTestId('referral-suicide-fields-section'), null);

            // 담당팀을 자살예방센터로 변경 -> 즉시 표시
            const teamSelect = env.mountNode.findSelectByName('team');
            assert.ok(teamSelect, '담당팀 select가 존재해야 합니다');
            await act(async () => {
                triggerSelectChange(teamSelect, '자살예방센터');
            });
            assert.ok(
                env.mountNode.findByTestId('referral-suicide-fields-section'),
                '자살예방센터 선택 시 자살 전용 항목 블록이 나타나야 합니다',
            );

            // 값 입력 없이 다시 증진팀으로 변경 -> 다시 숨김
            await act(async () => {
                triggerSelectChange(env.mountNode.findSelectByName('team'), '증진팀');
            });
            assert.equal(env.mountNode.findByTestId('referral-suicide-fields-section'), null);

            // 남부분소 선택 시에는 아직 숨김 -> 세부 분류를 자살로 선택하면 즉시 표시
            await act(async () => {
                triggerSelectChange(env.mountNode.findSelectByName('team'), '남부분소');
            });
            assert.equal(env.mountNode.findByTestId('referral-suicide-fields-section'), null);

            const subTeamSelect = env.mountNode.findSelectByName('subTeam');
            assert.ok(subTeamSelect, '남부분소 선택 시 세부 분류 select가 나타나야 합니다');
            await act(async () => {
                triggerSelectChange(subTeamSelect, '자살');
            });
            assert.ok(
                env.mountNode.findByTestId('referral-suicide-fields-section'),
                '남부분소 세부 분류 자살 선택 시 자살 전용 항목 블록이 나타나야 합니다',
            );

            // 자살 구분을 시도자로 지정한 뒤 타 팀(회복팀)으로 바꿔도 입력 값이 숨겨지지 않고 유지
            const categorySelect = env.mountNode.findByTestId('referral-suicide-category');
            assert.ok(categorySelect);
            await act(async () => {
                triggerSelectChange(categorySelect, '시도자');
            });
            await act(async () => {
                triggerSelectChange(env.mountNode.findSelectByName('team'), '회복팀');
            });
            assert.ok(
                env.mountNode.findByTestId('referral-suicide-fields-section'),
                '자살 구분이 지정된 의뢰는 타 팀으로 변경해도 숨겨지지 않아야 합니다',
            );

            // 2. 기존 회복팀 의뢰에 위험도('고')가 이미 들어 있는 경우 -> 표시 및 수정 가능
            await act(async () => {
                root.render(
                    React.createElement(ReferralEditor, {
                        key: 'existing-with-risk-test',
                        referralData: makeReferral({
                            refNo: '2026-0099',
                            team: '회복팀',
                            suicideCategory: '해당없음',
                            suicideRiskLevel: '고',
                            suicideLinkagePath: '미지정',
                        }),
                        currentUser: staffUsers[0],
                        users: staffUsers,
                        onSubmit: () => {},
                        showToast: () => {},
                        isEditing: true,
                    }),
                );
            });

            assert.ok(
                env.mountNode.findByTestId('referral-suicide-fields-section'),
                '기존 위험도 값이 있는 회복팀 의뢰는 자살 전용 항목이 숨겨지지 않아야 합니다',
            );
            const riskSelect = env.mountNode.findByTestId('referral-suicide-risk-level');
            assert.equal(riskSelect.value, '고');

            await act(async () => {
                triggerSelectChange(riskSelect, '중');
            });
            assert.ok(env.mountNode.findByTestId('referral-suicide-fields-section'));
            assert.equal(env.mountNode.findByTestId('referral-suicide-risk-level').value, '중');

            await act(async () => {
                triggerSelectChange(env.mountNode.findByTestId('referral-suicide-risk-level'), '미평가');
            });
            assert.equal(
                env.mountNode.findByTestId('referral-suicide-fields-section'),
                null,
                '기존 위험도를 기본값(미평가)으로 되돌리고 자살 조건이 모두 없어지면 블록이 숨겨져야 합니다',
            );
        } finally {
            if (root) {
                try {
                    await act(async () => {
                        root.unmount();
                    });
                } catch {
                    // ignore unmount error if render already threw
                }
            }
            env.cleanup();
        }
    });
});
