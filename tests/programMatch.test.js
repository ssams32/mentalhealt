import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchedLicenseIds } from '../server/software/programMatch.js';

const license = (id, kind, name, version = null) => ({ id, kind, name, version });
const found = (programs, extra = {}) => ({ os: '', antivirus: [], programs: programs.map(p => (typeof p === 'string' ? { name: p, version: '' } : p)), ...extra });
const match = (licenses, report) => matchedLicenseIds(licenses, report).sort();

describe('matching what a computer has to the licence ledger', () => {
    it('finds Hangul and MS Office under the names their installers use', () => {
        const ledger = [license('h', 'HWP', '한글', '2022'), license('o', 'OFFICE', 'MS 오피스', '2019')];
        assert.deepEqual(match(ledger, found(['한컴오피스 2022', 'Microsoft Office Professional Plus 2019 - ko-kr', '7-Zip 23.01'])), ['h', 'o']);
        assert.deepEqual(match([license('h', 'HWP', '아래아 한글')], found(['Hancom Office 2020'])), ['h']);
        assert.deepEqual(match([license('o', 'OFFICE', '오피스 365')], found(['Microsoft 365 Apps for enterprise - ko-kr'])), ['o']);
    });

    it('does not connect a licence of another version or one that is not installed', () => {
        const ledger = [license('h', 'HWP', '한글', '2022'), license('o', 'OFFICE', 'MS 오피스', '2019')];
        assert.deepEqual(match(ledger, found(['한컴오피스 2018', 'LibreOffice 7.6'])), []);
        assert.deepEqual(match(ledger, found([])), []);
    });

    it('prefers the licence that names the version when two fit the same program', () => {
        const ledger = [license('any', 'OFFICE', 'MS 오피스'), license('2019', 'OFFICE', 'MS 오피스', '2019'), license('2021', 'OFFICE', 'MS 오피스', '2021')];
        assert.deepEqual(match(ledger, found(['Microsoft Office Professional Plus 2019'])), ['2019']);
        assert.deepEqual(match(ledger, found(['Microsoft Office Standard 2016'])), ['any']);
    });

    it('matches the operating system only against the system the computer reports', () => {
        const ledger = [license('w11', 'OS', '윈도우 11', 'Pro'), license('w10', 'OS', '윈도우 10')];
        assert.deepEqual(match(ledger, found(['Windows 10 Update Assistant'], { os: 'Microsoft Windows 11 Pro' })), ['w11']);
        assert.deepEqual(match(ledger, found([], { os: 'Microsoft Windows 10 Home' })), ['w10']);
        assert.deepEqual(match(ledger, found(['Windows 11 Installation Assistant'], { os: '' })), []);
    });

    it('finds the antivirus among the protection the computer reports or its programs', () => {
        const ledger = [license('v3', 'ANTIVIRUS', 'V3'), license('al', 'ANTIVIRUS', '알약')];
        assert.deepEqual(match(ledger, found([], { antivirus: ['AhnLab V3 Lite', 'Windows Defender'] })), ['v3']);
        assert.deepEqual(match(ledger, found(['ALYac', 'V3 Internet Security 9.0'])), ['al', 'v3']);
    });

    it('keeps different programs of the same kind apart', () => {
        const ledger = [license('zoom', 'OTHER', '줌'), license('acrobat', 'OTHER', 'Adobe Acrobat', 'Pro')];
        assert.deepEqual(match(ledger, found(['Zoom Workplace', 'Adobe Acrobat Pro (64-bit)'])), ['acrobat', 'zoom']);
    });

    it('matches Korean and English variants for Defender, V3 Lite, ALYac, Hangul NEO and M365', () => {
        const ledger = [
            license('def', 'ANTIVIRUS', '윈도우 디펜더'),
            license('v3l', 'ANTIVIRUS', 'V3', '라이트'),
            license('alyac', 'ANTIVIRUS', '이스트시큐리티 알약'),
            license('neo', 'HWP', '한글', '네오'),
            license('m365', 'OFFICE', 'MS 365'),
        ];
        const report = found(
            ['한컴오피스 NEO', 'Microsoft 365 Apps for business - ko-kr'],
            { antivirus: ['Microsoft Defender Antivirus', 'AhnLab V3 Lite', 'ALYac'] },
        );
        assert.deepEqual(match(ledger, report), ['alyac', 'def', 'm365', 'neo', 'v3l']);
    });
});
