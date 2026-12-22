import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/softwareView.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'software-view-')), 'softwareView.mjs');
fs.writeFileSync(tmpFile, outputText);
const { licenseState, pcRows, softwareAlerts, licenseForDetectedOs, SOFTWARE_KINDS } = await import(pathToFileURL(tmpFile).href);

const TODAY = '2026-12-02';
const license = (id, kind, name, extra = {}) => ({ id, kind, name, version: null, seats: null, expiresOn: null, ...extra });
const pc = (id, name) => ({ id, name });
const install = (licenseId, pcId) => ({ id: `${licenseId}@${pcId}`, licenseId, pcId });

describe('the state of one licence', () => {
    it('counts how many seats are used and how many are left', () => {
        assert.deepEqual(licenseState(license('o', 'OFFICE', '오피스', { seats: 10 }), 8, TODAY), { installed: 8, remaining: 2, over: false, expiry: 'none', daysLeft: null });
        assert.deepEqual(licenseState(license('o', 'OFFICE', '오피스', { seats: 2 }), 3, TODAY), { installed: 3, remaining: -1, over: true, expiry: 'none', daysLeft: null });
    });

    it('has nothing to count for a licence without a seat limit', () => {
        const state = licenseState(license('w', 'OS', '윈도우 11'), 30, TODAY);
        assert.deepEqual([state.remaining, state.over], [null, false]);
    });

    it('tells an expired licence from one that ends within 30 days and one that is fine', () => {
        const ends = expiresOn => { const s = licenseState(license('v', 'ANTIVIRUS', 'V3', { expiresOn }), 0, TODAY); return [s.expiry, s.daysLeft]; };
        assert.deepEqual(ends('2026-12-01'), ['expired', -1]);
        assert.deepEqual(ends('2026-12-02'), ['soon', 0]);
        assert.deepEqual(ends('2027-01-01'), ['soon', 30]);
        assert.deepEqual(ends('2027-01-02'), ['ok', 31]);
    });
});

describe('what each computer has', () => {
    const licenses = [license('w', 'OS', '윈도우 11'), license('v', 'ANTIVIRUS', 'V3'), license('h', 'HWP', '한글', { version: '2022' }), license('o', 'OFFICE', 'MS 오피스')];
    const pcs = [pc('p10', 'PC-10'), pc('p2', 'PC-2'), pc('p1', 'PC-1')];
    const installs = [install('w', 'p1'), install('v', 'p1'), install('h', 'p1'), install('w', 'p2'), install('gone', 'p2')];
    const rows = pcRows(pcs, licenses, installs);

    it('lists the computers by name, counting digits as numbers', () => {
        assert.deepEqual(rows.map(row => row.pc.name), ['PC-1', 'PC-2', 'PC-10']);
    });

    it('sorts what is installed by kind, ignoring installs of a licence that is gone', () => {
        assert.deepEqual(rows[0].byKind.OS.map(item => item.license.name), ['윈도우 11']);
        assert.deepEqual(rows[0].byKind.HWP.map(item => [item.license.name, item.installId]), [['한글', 'h@p1']]);
        assert.deepEqual([rows[0].byKind.OFFICE, rows[1].byKind.ANTIVIRUS, rows[2].byKind.OS], [[], [], []]);
        assert.deepEqual(Object.keys(rows[0].byKind), SOFTWARE_KINDS);
    });

    it('marks the computers that have no antivirus', () => {
        assert.deepEqual(rows.map(row => row.lacksAntivirus), [false, true, true]);
    });

    it('shows pc.os in the OS table cell when no OS install exists, prefers the licence name when installed, and shows "-" when neither exists', () => {
        const osLicense = license('w11', 'OS', '윈도우 11', { version: 'Pro' });
        const v3License = license('v3', 'ANTIVIRUS', 'V3');
        const tableRows = pcRows(
            [
                { id: 'p-auto', name: '김○○ PC', os: 'Windows 10 또는 11' },
                { id: 'p-licensed', name: '박○○ PC', os: 'Windows 10 또는 11' },
                { id: 'p-empty', name: '이○○ PC', os: '   ' },
            ],
            [osLicense, v3License],
            [install('w11', 'p-licensed'), install('v3', 'p-licensed')],
        );
        const byId = new Map(tableRows.map(row => [row.pc.id, row]));
        assert.equal(byId.get('p-auto').cells.OS, 'Windows 10 또는 11');
        assert.equal(byId.get('p-auto').cells.ANTIVIRUS, '없음');
        assert.equal(byId.get('p-auto').cells.HWP, '-');
        assert.equal(byId.get('p-licensed').cells.OS, '윈도우 11 Pro');
        assert.equal(byId.get('p-licensed').cells.ANTIVIRUS, 'V3');
        assert.equal(byId.get('p-empty').cells.OS, '-');
    });
});

describe('guessing which licence a detected system is', () => {
    const windows11 = license('w11', 'OS', '윈도우 11');
    const office = license('o', 'OFFICE', 'MS Office for Windows');

    it('picks the one Windows licence in the ledger for a Windows computer', () => {
        assert.equal(licenseForDetectedOs('Windows 10 또는 11', [windows11, office]), 'w11');
        assert.equal(licenseForDetectedOs('Windows 7', [license('w', 'OS', 'Windows 10 Pro')]), 'w');
    });

    it('picks nothing when there are two, none, or the computer runs something else', () => {
        assert.equal(licenseForDetectedOs('Windows 10 또는 11', [windows11, license('w10', 'OS', '윈도우 10')]), null);
        assert.equal(licenseForDetectedOs('Windows 10 또는 11', [office]), null);
        assert.equal(licenseForDetectedOs('macOS', [windows11]), null);
        assert.equal(licenseForDetectedOs('', [windows11]), null);
    });
});

describe('what needs attention', () => {
    it('gathers expired and soon-ending licences, over-installed ones and computers without antivirus', () => {
        const licenses = [
            license('v', 'ANTIVIRUS', 'V3', { expiresOn: '2026-12-20' }),
            license('h', 'HWP', '한글', { expiresOn: '2026-06-30' }),
            license('o', 'OFFICE', 'MS 오피스', { seats: 1 }),
            license('w', 'OS', '윈도우 11', { expiresOn: '2030-01-01', seats: 5 }),
        ];
        const pcs = [pc('p1', 'PC-1'), pc('p2', 'PC-2')];
        const installs = [install('v', 'p1'), install('o', 'p1'), install('o', 'p2'), install('w', 'p1')];
        const alerts = softwareAlerts(pcs, licenses, installs, TODAY);
        assert.deepEqual(
            [alerts.expired.map(l => l.name), alerts.expiringSoon.map(l => l.name), alerts.overInstalled.map(l => l.name), alerts.pcsWithoutAntivirus.map(p => p.name)],
            [['한글'], ['V3'], ['MS 오피스'], ['PC-2']],
        );
    });

    it('is empty when everything is in order', () => {
        const alerts = softwareAlerts([], [], [], TODAY);
        assert.deepEqual(Object.values(alerts).map(list => list.length), [0, 0, 0, 0]);
    });
});
