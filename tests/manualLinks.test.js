import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const src = fs.readFileSync(path.join(REPO_ROOT, 'utils/manualLinks.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-links-'));
const tmpFile = path.join(tmpDir, 'manualLinks.mjs');
fs.writeFileSync(tmpFile, outputText);
const { USER_MANUAL_URL, ADMIN_MANUAL_URL, MANUAL_LINKS, getVisibleManualLinks } = await import(
    pathToFileURL(tmpFile).href
);

describe('manual links configuration', () => {
    it('defines exact user and admin manual URLs with safe new-tab attributes', () => {
        assert.equal(USER_MANUAL_URL, 'https://ssams32.github.io/mentalhealt-manual/#part2');
        assert.equal(ADMIN_MANUAL_URL, 'https://ssams32.github.io/mentalhealt-manual/#part3');
        assert.equal(MANUAL_LINKS.length, 2);

        const [userLink, adminLink] = MANUAL_LINKS;
        assert.equal(userLink.id, 'user');
        assert.equal(userLink.label, '사용자 매뉴얼');
        assert.equal(userLink.href, USER_MANUAL_URL);
        assert.equal(userLink.target, '_blank');
        assert.equal(userLink.rel, 'noopener noreferrer');
        assert.equal(userLink.adminOnly, false);

        assert.equal(adminLink.id, 'admin');
        assert.equal(adminLink.label, '관리자 매뉴얼');
        assert.equal(adminLink.href, ADMIN_MANUAL_URL);
        assert.equal(adminLink.target, '_blank');
        assert.equal(adminLink.rel, 'noopener noreferrer');
        assert.equal(adminLink.adminOnly, true);
    });

    it('shows both user and admin manual links for admin role', () => {
        const links = getVisibleManualLinks('admin');
        assert.deepEqual(
            links.map((l) => l.id),
            ['user', 'admin'],
        );
    });

    it('shows only user manual link for non-admin roles', () => {
        for (const role of ['user', 'manager', 'staff', '', null, undefined]) {
            const links = getVisibleManualLinks(role);
            assert.deepEqual(
                links.map((l) => l.id),
                ['user'],
                `role=${String(role)} should only see user manual`,
            );
        }
    });
});

describe('header manual links wiring', () => {
    it('renders ManualLinksBar in App.tsx after login guard with new-tab anchor attributes', () => {
        const barSource = fs.readFileSync(
            path.join(REPO_ROOT, 'components/layout/ManualLinksBar.tsx'),
            'utf8',
        );
        assert.ok(barSource.includes('getVisibleManualLinks(currentUser.role)'));
        assert.ok(barSource.includes('target={link.target}'));
        assert.ok(barSource.includes('rel={link.rel}'));
        assert.ok(barSource.includes('href={link.href}'));

        const appSource = fs.readFileSync(path.join(REPO_ROOT, 'App.tsx'), 'utf8');
        const loginGuardIdx = appSource.indexOf('if (!currentUser)');
        const mountIdx = appSource.indexOf('<ManualLinksBar currentUser={currentUser} />');
        assert.ok(loginGuardIdx !== -1, 'App.tsx must guard on currentUser');
        assert.ok(mountIdx > loginGuardIdx, 'ManualLinksBar must mount only after login');
    });
});
