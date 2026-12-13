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
import { hashPassword } from '../server/auth/passwordHash.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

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
        await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Server on port ${port} did not start within ${timeoutMs}ms`);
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

async function loadBundledSuicideInbox() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-inbox-bundle-'));
    const outFile = path.join(tmpDir, 'SuicideInbox.mjs');
    const resolvedUrls = {
        react: import.meta.resolve('react'),
        'react/jsx-runtime': import.meta.resolve('react/jsx-runtime'),
        'react-dom': import.meta.resolve('react-dom'),
        'lucide-react': import.meta.resolve('lucide-react'),
    };
    try {
        await esbuild.build({
            stdin: {
                contents: "export { default as SuicideMailReviewInbox } from './components/home/SuicideMailReviewInbox';",
                resolveDir: repoRoot,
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

function createMiniDom() {
    class MiniNode {
        constructor(tag) {
            this.nodeType = tag === '#text' ? 3 : tag === '#comment' ? 8 : 1;
            this.nodeName = tag.toUpperCase();
            this.tagName = this.nodeType === 1 ? tag.toLowerCase() : undefined;
            this.namespaceURI = 'http://www.w3.org/1999/xhtml';
            this.childNodes = [];
            this.parentNode = null;
            this.attributes = new Map();
            this.style = {};
            this._text = '';
            this.ownerDocument = null;
            this.classList = { add() {}, remove() {}, contains() { return false; } };
        }
        get firstChild() { return this.childNodes[0] || null; }
        get options() { return this.childNodes.filter((c) => c.tagName === 'option'); }
        get nextSibling() {
            if (!this.parentNode) return null;
            const i = this.parentNode.childNodes.indexOf(this);
            return this.parentNode.childNodes[i + 1] || null;
        }
        set textContent(v) {
            this.childNodes = [];
            if (this.nodeType === 3) this._text = String(v ?? '');
            else if (v !== '' && v != null) {
                const t = new MiniNode('#text');
                t._text = String(v);
                t.ownerDocument = this.ownerDocument;
                this.appendChild(t);
            }
        }
        get textContent() {
            return this.nodeType === 3 ? this._text : this.childNodes.map((c) => c.textContent).join('');
        }
        set nodeValue(v) { this._text = String(v ?? ''); }
        get nodeValue() { return this._text; }
        appendChild(c) {
            if (c.parentNode) c.parentNode.removeChild(c);
            c.parentNode = this;
            this.childNodes.push(c);
            return c;
        }
        insertBefore(c, ref) {
            if (!ref) return this.appendChild(c);
            if (c.parentNode) c.parentNode.removeChild(c);
            const i = this.childNodes.indexOf(ref);
            c.parentNode = this;
            if (i === -1) this.childNodes.push(c);
            else this.childNodes.splice(i, 0, c);
            return c;
        }
        removeChild(c) {
            const i = this.childNodes.indexOf(c);
            if (i !== -1) { this.childNodes.splice(i, 1); c.parentNode = null; }
            return c;
        }
        setAttribute(k, v) { this.attributes.set(k, String(v)); }
        setAttributeNS(_ns, k, v) { this.setAttribute(k, v); }
        removeAttribute(k) { this.attributes.delete(k); }
        getAttribute(k) { return this.attributes.get(k) ?? null; }
        findByTestId(id) {
            if (this.nodeType === 1 && this.getAttribute('data-testid') === id) return this;
            for (const c of this.childNodes) {
                const f = c.findByTestId?.(id);
                if (f) return f;
            }
            return null;
        }
        addEventListener() {}
        removeEventListener() {}
    }
    class MiniIFrame {}
    const keys = ['window', 'document', 'HTMLIFrameElement', 'SVGElement', 'HTMLElement', 'Element', 'Node', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    const doc = {
        nodeType: 9,
        documentElement: new MiniNode('html'),
        body: new MiniNode('body'),
        activeElement: null,
        createElement(t) { const n = new MiniNode(t); n.ownerDocument = doc; return n; },
        createElementNS(_ns, t) { const n = new MiniNode(t); n.ownerDocument = doc; return n; },
        createTextNode(v) { const n = new MiniNode('#text'); n._text = String(v); n.ownerDocument = doc; return n; },
        createComment(v) { const n = new MiniNode('#comment'); n._text = String(v); n.ownerDocument = doc; return n; },
        addEventListener() {},
        removeEventListener() {},
    };
    const win = { document: doc, HTMLIFrameElement: MiniIFrame, navigator: { userAgent: 'node' }, addEventListener() {}, removeEventListener() {} };
    doc.defaultView = win;
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLIFrameElement', { value: MiniIFrame, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'SVGElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Node', { value: MiniNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });
    const mountNode = doc.createElement('div');
    doc.body.appendChild(mountNode);
    return {
        mountNode,
        restore() {
            for (const [k, d] of saved.entries()) {
                if (d === undefined) delete globalThis[k];
                else Object.defineProperty(globalThis, k, d);
            }
        },
    };
}

function getReactProps(node) {
    const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
    return key ? node[key] : null;
}

describe('#10 suicide mail dismissal restoration, claim lock enforcement, unclaim/reassign, and duplicate block', () => {
    it('restores dismissed suicide mail candidates within scope and enforces claim lock + duplicate block on live server', async () => {
        const port = await getFreePort();
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-restore-claim-'));
        const dataDir = path.join(tmpRoot, 'data');
        const attDir = path.join(tmpRoot, 'attachments');
        fs.mkdirSync(dataDir, { recursive: true });
        fs.mkdirSync(attDir, { recursive: true });

        const users = [
            { id: 'u-admin', username: 'admin', password: hashPassword('Pass1234!'), name: '가짜관리자', role: 'admin', team: '증진팀', status: 'active' },
            { id: 'u-sa-a', username: 'sa_a', password: hashPassword('Pass1234!'), name: '가짜예방A', role: 'user', team: '자살예방팀', status: 'active' },
            { id: 'u-sa-b', username: 'sa_b', password: hashPassword('Pass1234!'), name: '가짜예방B', role: 'user', team: '자살예방팀', status: 'active' },
            { id: 'u-other', username: 'other_staff', password: hashPassword('Pass1234!'), name: '가짜회복직원', role: 'user', team: '회복팀', status: 'active' },
        ];
        fs.writeFileSync(path.join(dataDir, 'Users.json'), JSON.stringify(users, null, 2));
        fs.writeFileSync(
            path.join(dataDir, 'Settings.json'),
            JSON.stringify({
                setupCompleted: true,
                orgName: '가짜센터',
                suicideAccessScope: 'suicide_team',
                teams: [
                    { name: '증진팀', code: 'JJ' },
                    { name: '회복팀', code: 'HB' },
                    { name: '자살예방팀', code: 'SA' },
                ],
            }),
        );
        fs.writeFileSync(path.join(dataDir, 'SuicideAttempters.json'), JSON.stringify([]));
        fs.writeFileSync(
            path.join(dataDir, 'PendingReferrals.json'),
            JSON.stringify([
                {
                    id: 'sa_mail_restore_1',
                    source: 'mail',
                    isWebsiteReferral: false,
                    isSuicideCandidate: true,
                    intakeTarget: 'suicide_attempter',
                    name: '가짜복원후보',
                    createdAt: '2026-12-12T01:00:00.000Z',
                    mail: { suicideCandidate: true, subject: '응급실 의뢰 복원 테스트' },
                },
                {
                    id: 'sa_mail_claim_2',
                    source: 'mail',
                    isWebsiteReferral: false,
                    isSuicideCandidate: true,
                    intakeTarget: 'suicide_attempter',
                    name: '가짜선점후보',
                    createdAt: '2026-12-12T02:00:00.000Z',
                    mail: { suicideCandidate: true, subject: '경찰 의뢰 선점 테스트' },
                },
            ]),
        );

        const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
            env: {
                ...process.env,
                PORT: String(port),
                NODE_ENV: 'test',
                DATA_DIR: dataDir,
                ATTACHMENTS_DIR: attDir,
                SURVEY_TRACK_A_MODE: 'mock',
                VOICE_SYSTEM_ENABLED: 'false',
            },
            stdio: 'ignore',
        });

        try {
            await waitForServer(port);
            const origin = `http://127.0.0.1:${port}`;
            const login = async (username) => {
                const res = await fetch(`${origin}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: origin },
                    body: JSON.stringify({ username, password: 'Pass1234!' }),
                });
                assert.equal(res.status, 200);
                return (res.headers.get('set-cookie') || '').split(';')[0];
            };
            const call = async (cookie, method, route, body) => {
                const res = await fetch(`${origin}${route}`, {
                    method,
                    headers: {
                        Cookie: cookie,
                        Origin: origin,
                        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                    },
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });
                return { status: res.status, json: await res.json() };
            };

            const adminCookie = await login('admin');
            const saACookie = await login('sa_a');
            const saBCookie = await login('sa_b');
            const otherCookie = await login('other_staff');

            const dismissRes = await call(saACookie, 'DELETE', '/api/pending-referrals/sa_mail_restore_1');
            assert.equal(dismissRes.status, 200);

            const dismissedForSa = await call(saACookie, 'GET', '/api/pending-referrals/dismissed');
            assert.equal(dismissedForSa.status, 200);
            assert.equal(dismissedForSa.json.some((p) => p.id === 'sa_mail_restore_1'), true);

            const dismissedForOther = await call(otherCookie, 'GET', '/api/pending-referrals/dismissed');
            assert.equal(dismissedForOther.status, 200);
            assert.equal(dismissedForOther.json.some((p) => p.id === 'sa_mail_restore_1'), false);

            const registerWhileDismissed = await call(saACookie, 'POST', '/api/suicideattempters', {
                pendingReferralId: 'sa_mail_restore_1',
                name: '가짜복원후보',
                receiptDate: '2026-12-12',
                assignee: '가짜예방A',
            });
            assert.equal(registerWhileDismissed.status, 409);
            assert.equal(registerWhileDismissed.json.code, 'PENDING_DISMISSED');

            const restoreRes = await call(saACookie, 'POST', '/api/pending-referrals/sa_mail_restore_1/restore');
            assert.equal(restoreRes.status, 200);
            assert.ok(restoreRes.json.item.restoredAt);
            assert.equal(restoreRes.json.item.dismissedAt, undefined);

            const candidatesAfterRestore = await call(saACookie, 'GET', '/api/pending-referrals/suicide-candidates');
            assert.equal(candidatesAfterRestore.json.some((p) => p.id === 'sa_mail_restore_1'), true);

            const claimA = await call(saACookie, 'POST', '/api/intake-assignment/pending/sa_mail_claim_2/claim');
            assert.equal(claimA.status, 200);
            assert.equal(claimA.json.item.assignedStaffId, 'u-sa-a');

            const dismissByB = await call(saBCookie, 'DELETE', '/api/pending-referrals/sa_mail_claim_2');
            assert.equal(dismissByB.status, 409);
            assert.equal(dismissByB.json.code, 'CLAIMED_BY_OTHER');

            const registerByB = await call(saBCookie, 'POST', '/api/suicideattempters', {
                pendingReferralId: 'sa_mail_claim_2',
                name: '가짜선점후보',
                receiptDate: '2026-12-12',
                assignee: '가짜예방B',
            });
            assert.equal(registerByB.status, 409);
            assert.equal(registerByB.json.code, 'CLAIMED_BY_OTHER');

            const unclaimByB = await call(saBCookie, 'POST', '/api/intake-assignment/pending/sa_mail_claim_2/unclaim');
            assert.equal(unclaimByB.status, 403);

            const unclaimByA = await call(saACookie, 'POST', '/api/intake-assignment/pending/sa_mail_claim_2/unclaim');
            assert.equal(unclaimByA.status, 200);
            assert.equal(unclaimByA.json.item.assignedStaffId, undefined);

            const reassignToB = await call(adminCookie, 'POST', '/api/intake-assignment/pending/sa_mail_claim_2/reassign', {
                userId: 'u-sa-b',
            });
            assert.equal(reassignToB.status, 200);
            assert.equal(reassignToB.json.item.assignedStaffId, 'u-sa-b');
            assert.equal(reassignToB.json.item.assignedStaffName, '가짜예방B');

            const registerByBAuthorized = await call(saBCookie, 'POST', '/api/suicideattempters', {
                pendingReferralId: 'sa_mail_claim_2',
                name: '가짜선점후보',
                receiptDate: '2026-12-12',
                assignee: '가짜예방B',
            });
            assert.equal(registerByBAuthorized.status, 200);

            const duplicateRegister = await call(saBCookie, 'POST', '/api/suicideattempters', {
                pendingReferralId: 'sa_mail_claim_2',
                name: '가짜선점후보',
                receiptDate: '2026-12-12',
                assignee: '가짜예방B',
            });
            assert.equal(duplicateRegister.status, 409);
            assert.equal(duplicateRegister.json.code, 'DUPLICATE_PENDING_REGISTRATION');
        } finally {
            await stopChild(child);
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('disables register and dismiss buttons in SuicideMailReviewInbox when claimed by another staff member', async () => {
        const loaded = await loadBundledSuicideInbox();
        const env = createMiniDom();
        let root = null;
        try {
            let dismissCalled = 0;
            let registerCalled = 0;
            const currentUser = { id: 'u-sa-b', username: 'sa_b', name: '가짜예방B', role: 'user', team: '자살예방팀', status: 'active' };
            const users = [
                { id: 'u-sa-a', username: 'sa_a', name: '가짜예방A', role: 'user', team: '자살예방팀', status: 'active' },
                currentUser,
            ];
            const claimedCandidate = {
                id: 'sa_mail_locked_1',
                name: '가짜잠금대상',
                createdAt: '2026-12-12T03:00:00.000Z',
                assignedTeam: '자살예방팀',
                assignedStaffId: 'u-sa-a',
                assignedStaffName: '가짜예방A',
                mail: { suicideCandidate: true, subject: '선점 잠금 UI 검증' },
            };

            root = createRoot(env.mountNode);
            await act(async () => {
                root.render(
                    React.createElement(loaded.SuicideMailReviewInbox, {
                        candidates: [claimedCandidate],
                        mailIntakeEnabled: true,
                        onDismiss: () => { dismissCalled += 1; },
                        onRegisterToLedger: () => { registerCalled += 1; },
                        currentUser,
                        users,
                        assignment: {
                            settings: { managersCanAssignTeam: true, teamAssignerIds: [] },
                            teams: ['자살예방팀'],
                            me: { canAssignTeam: false, staffAssignTeams: [] },
                        },
                        suicideAccessScope: 'suicide_team',
                    }),
                );
            });

            const header = env.mountNode.findByTestId('suicide-inbox-row-header');
            assert.ok(header);
            await act(async () => {
                getReactProps(header).onClick();
            });

            const lockNotice = env.mountNode.findByTestId('suicide-claim-locked-notice');
            assert.ok(lockNotice);
            assert.match(lockNotice.textContent, /가짜예방A/);

            const dismissBtn = env.mountNode.findByTestId('suicide-mail-dismiss-btn');
            const registerBtn = env.mountNode.findByTestId('suicide-mail-register-btn');
            assert.equal(getReactProps(dismissBtn).disabled, true);
            assert.equal(getReactProps(registerBtn).disabled, true);

            await act(async () => {
                getReactProps(dismissBtn).onClick();
                getReactProps(registerBtn).onClick();
            });
            assert.equal(dismissCalled, 0);
            assert.equal(registerCalled, 0);
        } finally {
            if (root) {
                try {
                    act(() => root.unmount());
                } catch {}
            }
            loaded.cleanup();
            env.restore();
        }
    });
});
