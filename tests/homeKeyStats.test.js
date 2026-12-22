import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/homeKeyStats.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'home-stats-')), 'homeKeyStats.mjs');
fs.writeFileSync(tmpFile, outputText);
const { buildHomeKeyStats } = await import(pathToFileURL(tmpFile).href);

const referral = (team, requestDate, closureStatus = '미종결', referralPath = '기관') => ({ team, requestDate, closureStatus, referralPath });
const attempter = (receiptDate, processingStatus) => ({ receiptDate, processingStatus });

const referrals = [
    referral('증진팀', '2026-12-01'),
    referral('증진팀', '2026-12-02', '종결', '본인'),
    referral('증진팀', '2026-03-10', '종결', '가족'),
    referral('증진팀', '2025-11-30', '미종결', '기관'),
    referral('회복팀', '2026.12.01', '미종결', '기관'),
    referral('회복팀', '2026-01-05', '종결', ''),
    referral('없는팀', '2026-12-01'),
];
const suicideAttempters = [
    attempter('2026-12-01', '서비스동의'),
    attempter('2026-12-02', '거부'),
    attempter('2026-06-10', '서비스동의'),
    attempter('2026-06-11', '서비스동의'),
    attempter('2025-12-20', '서비스동의'),
    attempter('', '서비스동의'),
];
const stats = buildHomeKeyStats({ referrals, suicideAttempters, teams: ['증진팀', '회복팀', '자살예방센터'], today: '2026-12-02' });

describe('home key statistics', () => {
    it('counts each team: open, closed, received this month and this year', () => {
        assert.deepEqual(stats.teams, [
            { team: '증진팀', ongoing: 2, closed: 2, thisMonth: 2, thisYear: 3 },
            { team: '회복팀', ongoing: 1, closed: 1, thisMonth: 1, thisYear: 2 },
            { team: '자살예방센터', ongoing: 0, closed: 0, thisMonth: 0, thisYear: 0 },
        ]);
    });

    it('counts the referrals of the year and of the month, whatever team they went to', () => {
        assert.deepEqual([stats.referrals.thisYear, stats.referrals.thisMonth], [6, 4]);
    });

    it('breaks the year down by referral path, largest first, with blanks as 미입력', () => {
        assert.deepEqual(stats.referrals.byPath, [
            { path: '기관', count: 3 },
            { path: '가족', count: 1 },
            { path: '미입력', count: 1 },
            { path: '본인', count: 1 },
        ]);
    });

    it('gives the consent rate of suicide attempters for the year and for the month', () => {
        assert.deepEqual(stats.consent.year, { referred: 4, consented: 3, rate: 75 });
        assert.deepEqual(stats.consent.month, { referred: 2, consented: 1, rate: 50 });
    });

    it('shows no rate when nobody was referred', () => {
        const empty = buildHomeKeyStats({ referrals: [], suicideAttempters: [], teams: ['증진팀'], today: '2026-12-02' });
        assert.deepEqual(empty.consent.year, { referred: 0, consented: 0, rate: null });
        assert.deepEqual(empty.referrals, { thisYear: 0, thisMonth: 0, byPath: [] });
        assert.deepEqual([empty.year, empty.month], [2026, 12]);
    });
});
