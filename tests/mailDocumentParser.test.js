import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument, buildParserConfig, pagesNeedManualReview } from '../server/mail-intake/documentParser.js';
import { extractReferral } from '../server/mail-intake/referralExtractor.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mail-intake');
const fixture = (name) => path.join(fixtures, name);

describe('parseDocument: text PDFs', () => {
    it('reads a Korean referral form table without OCR', async () => {
        const doc = await parseDocument(fixture('form-table.pdf'));
        assert.equal(doc.error, undefined);
        assert.equal(doc.pageCount, 1);
        assert.match(doc.markdown, /\| 성명 \| 홍길동/);
        assert.match(doc.markdown, /010-1234-5678/);
        const addressLine = doc.markdown.split('\n').find(line => line.includes('주소'));
        assert.ok(addressLine && addressLine.includes('이천시'), 'address label and value stay on one line');
        assert.equal(doc.usedOcr, false);
        assert.equal(doc.needsManualReview, false);
        assert.ok(doc.elapsedMs >= 0);
    });

    it('returns every page of a multi-page document', async () => {
        const doc = await parseDocument(fixture('contract-text.pdf'));
        assert.equal(doc.pageCount, 3);
        assert.equal(doc.pages.length, 3);
        assert.ok(doc.pages.every(page => page.markdown.trim().length > 0));
    });

    it('stops at maxPages', async () => {
        const doc = await parseDocument(fixture('contract-text.pdf'), { maxPages: 2 });
        assert.equal(doc.pages.length, 2);
        assert.equal(doc.pageCount, 3);
    });

    it('reports a broken file as an error instead of throwing', async () => {
        const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mail-parse-')), 'not-really.pdf');
        fs.writeFileSync(fake, 'this is plain text, not a pdf');
        const doc = await parseDocument(fake);
        assert.ok(doc.error, 'error message is set');
        assert.equal(doc.markdown, '');
    });
});

describe('buildParserConfig: OCR only with the installed local model', () => {
    const installed = [{ name: 'ocria-nano', complete: true }];

    it('keeps OCR off when the model is not installed', () => {
        assert.equal(buildParserConfig({ ocrSetting: true, installedModels: [], maxPages: 30 }).ocrEnabled, false);
    });

    it('keeps OCR off when the model download is incomplete', () => {
        const config = buildParserConfig({ ocrSetting: true, installedModels: [{ name: 'ocria-nano', complete: false }], maxPages: 30 });
        assert.equal(config.ocrEnabled, false);
    });

    it('keeps OCR off when the admin setting is off', () => {
        assert.equal(buildParserConfig({ ocrSetting: false, installedModels: installed, maxPages: 30 }).ocrEnabled, false);
    });

    it('uses the local ocria-nano engine when installed and enabled', () => {
        const config = buildParserConfig({ ocrSetting: true, installedModels: installed, maxPages: 30 });
        assert.equal(config.ocrEnabled, true);
        assert.equal(config.ocrBackend, 'ocria-nano');
    });

    it('keeps parser timing logs out of the server log', () => {
        assert.equal(buildParserConfig({ ocrSetting: false, installedModels: [], maxPages: 30 }).quiet, true);
    });

    it('never points at an OCR server and never selects Tesseract', () => {
        for (const ocrSetting of [true, false]) {
            for (const installedModels of [[], installed]) {
                const config = buildParserConfig({ ocrSetting, installedModels, maxPages: 30 });
                assert.equal('ocrServerUrl' in config, false);
                assert.notEqual(config.ocrBackend, 'tesseract');
            }
        }
    });
});

describe('parseDocument: scanned pages without OCR', () => {
    it('flags an image-only PDF for manual review when OCR is unavailable', async () => {
        const doc = await parseDocument(fixture('scan-image-only.pdf'), { ocrSetting: false });
        assert.equal(doc.usedOcr, false);
        assert.equal(doc.needsManualReview, true);
    });
});

describe('pagesNeedManualReview: judged from the extracted text only', () => {
    const page = (markdown) => ({ pageNum: 1, markdown });

    it('flags a page with almost no text, whether or not OCR ran', () => {
        assert.equal(pagesNeedManualReview([page('성명 홍길동 연락처 010-1234-5678 주소 이천시'), page('```\n```')]), true);
    });

    it('does not flag pages that all carry text', () => {
        assert.equal(pagesNeedManualReview([page('성명 홍길동 연락처 010-1234-5678 주소 이천시')]), false);
    });

    it('flags a result with no pages at all', () => {
        assert.equal(pagesNeedManualReview([]), true);
    });
});

describe('parseDocument: no pages returned', () => {
    it('flags the document for review when maxPages leaves nothing to read', async () => {
        const doc = await parseDocument(fixture('contract-text.pdf'), { maxPages: 0 });
        assert.equal(doc.pages.length, 0);
        assert.equal(doc.needsManualReview, true);
    });
});

describe('parseDocument: Hangul documents', () => {
    it('reads an HWP file, judging the format from its content rather than its name', async () => {
        const renamed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mail-parse-')), 'looks-like.pdf');
        fs.copyFileSync(fixture('referral-form.hwp'), renamed);
        const doc = await parseDocument(renamed);
        assert.equal(doc.format, 'hwp');
        assert.match(doc.markdown, /홍길동/);
        assert.equal(doc.locked, false);
        assert.equal(doc.usedOcr, false);
        assert.equal(doc.needsManualReview, false);
    });

    it('reads every HWPX section as a page and stops at maxPages', async () => {
        const doc = await parseDocument(fixture('referral-form.hwpx'), { maxPages: 2 });
        assert.equal(doc.format, 'hwpx');
        assert.equal(doc.pageCount, 11);
        assert.equal(doc.pages.length, 2);
        assert.match(doc.markdown, /010-1234-5678/);
    });

    it('flags a password-protected HWP as locked for review', async () => {
        const doc = await parseDocument(fixture('locked.hwp'), { passwords: [{ value: '1234', source: 'body' }] });
        assert.equal(doc.locked, true);
        assert.equal(doc.needsManualReview, true);
        assert.equal(doc.error, 'HWP_PASSWORD_PROTECTED');
    });

    for (const [fileName, format, expectedError] of [
        ['referral-form-encrypted.hwp', 'hwp', 'HWP_PASSWORD_PROTECTED'],
        ['referral-form-encrypted.hwpx', 'hwpx', 'HWPX_ENCRYPTED'],
    ]) {
        it(`decrypts ${fileName} with a matching candidate and feeds referral extraction`, async () => {
            const doc = await parseDocument(fixture(fileName), {
                passwords: [{ value: '0000', source: 'subject' }, { value: '1234', source: 'body' }],
            });
            assert.equal(doc.format, format);
            assert.equal(doc.locked, false);
            assert.equal(doc.error, undefined);
            assert.equal(doc.passwordSource, 'body');
            assert.equal(doc.needsManualReview, false);
            assert.match(doc.markdown, /홍길동/);
            assert.equal(JSON.stringify(doc).includes('1234'), false);

            const extracted = extractReferral({ documents: [{ source: fileName, text: doc.markdown }] });
            assert.equal(extracted.fields.name, '홍길동');
        });

        it(`keeps ${fileName} locked when no candidate opens it`, async () => {
            const doc = await parseDocument(fixture(fileName), {
                passwords: [{ value: '0000', source: 'subject' }],
            });
            assert.equal(doc.format, format);
            assert.equal(doc.locked, true);
            assert.equal(doc.needsManualReview, true);
            assert.equal(doc.passwordSource, null);
            assert.equal(doc.error, expectedError);
            assert.equal(doc.markdown, '');
            assert.equal(JSON.stringify(doc).includes('0000'), false);
        });
    }
});

describe('parseDocument: encrypted PDF', () => {
    it('reports a locked PDF when no candidate opens it', async () => {
        const doc = await parseDocument(fixture('form-table-locked.pdf'), { passwords: [{ value: '0000', source: 'body' }] });
        assert.equal(doc.locked, true);
        assert.equal(doc.needsManualReview, true);
        assert.equal(doc.error, 'PDF_PASSWORD_NOT_FOUND');
        assert.equal(doc.markdown, '');
    });

    it('opens it with the first candidate that works and says only where it came from', async () => {
        const doc = await parseDocument(fixture('form-table-locked.pdf'), {
            passwords: [{ value: '1111', source: 'body' }, { value: '900101', source: 'filename' }],
        });
        assert.equal(doc.locked, false);
        assert.equal(doc.passwordSource, 'filename');
        assert.match(doc.markdown, /홍길동/);
        assert.equal(JSON.stringify(doc).includes('900101'), false);
    });
});

describe('documentParser source', () => {
    it('does not use network modules', () => {
        for (const rel of ['../server/mail-intake/documentParser.js', '../server/mail-intake/tesseractOcr.js']) {
            const source = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
            assert.doesNotMatch(source, /from ['"](node:)?(http|https|net|tls|dns|dgram)['"]|\bfetch\(/);
        }
    });
});
