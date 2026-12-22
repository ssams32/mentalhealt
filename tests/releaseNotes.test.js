import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, '..');

const src = fs.readFileSync(path.join(repoRoot, 'utils/releaseNotes.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-')), 'releaseNotes.mjs');
fs.writeFileSync(tmpFile, outputText);
const {
    APP_VERSION,
    RELEASE_NOTES,
    RELEASE_NOTES_PREVIEW_LIMIT,
    RELEASE_NOTES_START_NOTICE,
    getLatestReleaseNote,
} = await import(pathToFileURL(tmpFile).href);

describe('releaseNotes data and single source of truth', () => {
    it('exports a valid semver APP_VERSION matching the latest release note', () => {
        assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
        assert.equal(APP_VERSION, '3.4.13');
        assert.ok(Array.isArray(RELEASE_NOTES) && RELEASE_NOTES.length > 0);
        assert.equal(RELEASE_NOTES[0].version, APP_VERSION);
        assert.deepEqual(getLatestReleaseNote(), RELEASE_NOTES[0]);
    });

    it('contains valid version, YYYY-MM-DD date, and non-empty changes for every release note', () => {
        const seenVersions = new Set();
        for (const note of RELEASE_NOTES) {
            assert.match(note.version, /^\d+\.\d+\.\d+$/);
            assert.ok(!seenVersions.has(note.version), `duplicate version: ${note.version}`);
            seenVersions.add(note.version);
            assert.match(note.date, /^\d{4}-\d{2}-\d{2}$/);
            assert.ok(Array.isArray(note.changes) && note.changes.length > 0);
            for (const line of note.changes) {
                assert.equal(typeof line, 'string');
                assert.ok(line.trim().length > 0);
                assert.doesNotMatch(line, /\b[0-9a-f]{7,40}\b/);
            }
        }
    });

    it('includes the start notice and positive preview limit', () => {
        assert.equal(RELEASE_NOTES_START_NOTICE, 'v3.2.0부터 기록합니다');
        assert.ok(Number.isInteger(RELEASE_NOTES_PREVIEW_LIMIT) && RELEASE_NOTES_PREVIEW_LIMIT > 0);
    });

    it('wires Sidebar and ReleaseNotesCard to the same APP_VERSION without hardcoded v3.1.0', () => {
        const sidebarSrc = fs.readFileSync(path.join(repoRoot, 'components/layout/Sidebar.tsx'), 'utf8');
        const cardSrc = fs.readFileSync(path.join(repoRoot, 'components/home/ReleaseNotesCard.tsx'), 'utf8');
        const homeSrc = fs.readFileSync(path.join(repoRoot, 'components/home/HomePage.tsx'), 'utf8');

        assert.match(sidebarSrc, /import\s*\{[^}]*\bAPP_VERSION\b[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\/releaseNotes'/);
        assert.match(sidebarSrc, /v\{APP_VERSION\}\s+Pro/);
        assert.doesNotMatch(sidebarSrc, /v3\.1\.0/);

        assert.match(cardSrc, /import\s*\{[^}]*\bAPP_VERSION\b[^}]*\}\s*from\s*'\.\.\/\.\.\/utils\/releaseNotes'/);
        assert.match(cardSrc, /v\{APP_VERSION\}/);
        assert.match(cardSrc, /role="dialog"/);
        assert.match(cardSrc, /setIsModalOpen\(true\)/);
        assert.match(cardSrc, /setIsModalOpen\(false\)/);

        assert.match(homeSrc, /<ReleaseNotesCard\s*\/>/);
    });
});
