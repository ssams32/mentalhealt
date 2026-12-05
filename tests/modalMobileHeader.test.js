import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

function readComponent(relPath) {
    return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

describe('modal mobile header layout', () => {
    it('SuicideAttempterFormModal stacks header on mobile and keeps buttons single-line', () => {
        const src = readComponent('components/suicideAttempters/SuicideAttempterFormModal.tsx');
        const headerStart = src.indexOf('border-b border-slate-100');
        const formStart = src.indexOf('<form onSubmit={handleSubmit}');
        assert.ok(headerStart !== -1 && formStart > headerStart, 'header block not found');

        const header = src.slice(headerStart, formStart);
        assert.match(header, /\bflex-col\b[\s\S]*\bmd:flex-row\b/);
        assert.match(header, /\bbreak-keep\b/);
        assert.match(header, /\bflex-wrap\b/);

        const buttonMatches = header.match(/<button[\s\S]*?<\/button>/g) || [];
        const labeledButtons = buttonMatches.filter(b => /첨부파일 관리|삭제|취소|저장하기/.test(b));
        assert.equal(labeledButtons.length, 4);
        for (const btn of labeledButtons) {
            assert.match(btn, /\bshrink-0\b/, `missing shrink-0 in button: ${btn}`);
            assert.match(btn, /\bwhitespace-nowrap\b/, `missing whitespace-nowrap in button: ${btn}`);
        }
    });

    it('ReferralEditor stacks header on mobile, keeps buttons single-line, and clears modal close button', () => {
        const src = readComponent('components/referrals/ReferralEditor.tsx');
        const headerStart = src.indexOf('Header / Command Bar - Unified for Workspace or Modal');
        const inlineInfoStart = src.indexOf('Inline Basic Info in Header');
        assert.ok(headerStart !== -1 && inlineInfoStart > headerStart, 'header block not found');

        const header = src.slice(headerStart, inlineInfoStart);
        assert.match(header, /\bflex-col\b[\s\S]*\bmd:flex-row\b/);
        assert.match(header, /\bbreak-keep\b/);
        assert.match(header, /\bflex-wrap\b/);
        assert.match(header, /mode === 'modal' \? 'pr-10 md:pr-0' : ''/);
        assert.match(header, /mode === 'modal' \? 'md:pr-12' : ''/);

        const buttonMatches = header.match(/<button[\s\S]*?<\/button>/g) || [];
        const labeledButtons = buttonMatches.filter(b => /기록 삭제|취소|수동 저장/.test(b));
        assert.equal(labeledButtons.length, 3);
        for (const btn of labeledButtons) {
            assert.match(btn, /\bshrink-0\b/, `missing shrink-0 in button: ${btn}`);
            assert.match(btn, /\bwhitespace-nowrap\b/, `missing whitespace-nowrap in button: ${btn}`);
        }
    });
});
