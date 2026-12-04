import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { readHwp, readHwpx } from './hwpReader.js';

const DEFAULT_MAX_PAGES = 30;
const OCR_MODEL = 'ocria-nano';
const MIN_TEXT_CHARS_PER_PAGE = 20;
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PDF_PASSWORD_ERROR = /password/i;

let liteParse;
const loadLiteParse = () => (liteParse ??= import('@llamaindex/liteparse'));

/**
 * LiteParse settings for this deployment. OCR runs only through the locally installed, fully
 * downloaded ocria-nano model; LiteParse's other engines (an OCR server, or Tesseract, which can
 * fetch language data) are never selected, so documents stay on the NAS.
 */
export function buildParserConfig({ ocrSetting, installedModels, maxPages }) {
    const modelReady = installedModels.some(model => model.name === OCR_MODEL && model.complete);
    const ocr = ocrSetting && modelReady ? { ocrEnabled: true, ocrBackend: OCR_MODEL } : { ocrEnabled: false };
    return { outputFormat: 'markdown', maxPages, quiet: true, ...ocr };
}

export function pagesNeedManualReview(pages) {
    return pages.length === 0 || pages.some(page => page.markdown.replace(/\s/g, '').length < MIN_TEXT_CHARS_PER_PAGE);
}

function detectFormat(filePath) {
    const head = Buffer.alloc(8);
    const fd = fs.openSync(filePath, 'r');
    try {
        fs.readSync(fd, head, 0, 8, 0);
    } finally {
        fs.closeSync(fd);
    }
    if (head.equals(CFB_MAGIC)) return 'hwp';
    if (head.subarray(0, 4).equals(ZIP_MAGIC)) return 'hwpx';
    return 'pdf';
}

async function openPdf(LiteParse, filePath, config, passwords) {
    for (const candidate of [null, ...passwords]) {
        try {
            const result = await new LiteParse(candidate ? { ...config, password: candidate.value } : config).parse(filePath);
            return { result, passwordSource: candidate?.source ?? null };
        } catch (err) {
            if (!PDF_PASSWORD_ERROR.test(err.message)) throw err;
        }
    }
    return null;
}

async function parsePdf(filePath, { maxPages, ocrSetting, passwords }) {
    let lib;
    try {
        lib = await loadLiteParse();
    } catch {
        return { error: 'PDF_PARSER_UNAVAILABLE' };
    }
    const config = buildParserConfig({ ocrSetting, installedModels: lib.models.list(), maxPages });
    const opened = await openPdf(lib.LiteParse, filePath, config, passwords);
    if (!opened) return { locked: true, error: 'PDF_PASSWORD_NOT_FOUND' };
    const pages = opened.result.pages.map(page => ({ pageNum: page.pageNum, markdown: page.markdown || '' }));
    return { pages, pageCount: opened.result.totalPages, usedOcr: config.ocrEnabled, passwordSource: opened.passwordSource };
}

function parseHangul(filePath, format, { maxPages, passwords }) {
    const doc = (format === 'hwp' ? readHwp : readHwpx)(fs.readFileSync(filePath), { passwords });
    if (doc.locked) return { locked: true, error: doc.reason };
    const pages = doc.sections.slice(0, maxPages).map((markdown, index) => ({ pageNum: index + 1, markdown }));
    return { pages, pageCount: doc.sections.length, passwordSource: doc.passwordSource ?? null };
}

/**
 * Converts a local PDF, HWP or HWPX file to text inside this process; the format is read from the
 * file's first bytes, not its name. An encrypted PDF, HWP or HWPX is tried with each of `passwords`
 * ({ value, source }) in order; only the winning source is returned, never the value.
 * Never throws: an unreadable or locked file comes back with `error` set and empty text.
 * `needsManualReview` is set when the file is locked, no page came back, or a page has almost no text.
 */
export async function parseDocument(filePath, { maxPages = DEFAULT_MAX_PAGES, ocrSetting = true, passwords = [] } = {}) {
    const started = performance.now();
    let format = 'pdf';
    let outcome;
    try {
        format = detectFormat(filePath);
        outcome = format === 'pdf'
            ? await parsePdf(filePath, { maxPages, ocrSetting, passwords })
            : parseHangul(filePath, format, { maxPages, passwords });
    } catch (err) {
        outcome = { error: err.message };
    }
    const pages = outcome.pages ?? [];
    return {
        format,
        markdown: pages.map(page => page.markdown).join('\n\n'),
        pages,
        pageCount: outcome.pageCount ?? 0,
        elapsedMs: Math.round(performance.now() - started),
        usedOcr: outcome.usedOcr ?? false,
        locked: outcome.locked ?? false,
        passwordSource: outcome.passwordSource ?? null,
        needsManualReview: Boolean(outcome.error) || pagesNeedManualReview(pages),
        ...(outcome.error ? { error: outcome.error } : {}),
    };
}
