import { performance } from 'node:perf_hooks';
import { LiteParse, models } from '@llamaindex/liteparse';

const DEFAULT_MAX_PAGES = 30;
const OCR_MODEL = 'ocria-nano';
const MIN_TEXT_CHARS_PER_PAGE = 20;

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

/**
 * Converts a local document (PDF first) to markdown inside this process. Never throws: an unreadable
 * file comes back with `error` set and empty text, so a bad attachment cannot stop the mail cycle.
 * `needsManualReview` is set when no page came back or a page has almost no text, whether or not OCR ran.
 */
export async function parseDocument(filePath, { maxPages = DEFAULT_MAX_PAGES, ocrSetting = true } = {}) {
    const started = performance.now();
    const elapsedMs = () => Math.round(performance.now() - started);
    try {
        const config = buildParserConfig({ ocrSetting, installedModels: models.list(), maxPages });
        const result = await new LiteParse(config).parse(filePath);
        const pages = result.pages.map(page => ({ pageNum: page.pageNum, markdown: page.markdown || '' }));
        return {
            markdown: pages.map(page => page.markdown).join('\n\n'),
            pages,
            pageCount: result.totalPages,
            elapsedMs: elapsedMs(),
            usedOcr: config.ocrEnabled,
            needsManualReview: pagesNeedManualReview(pages),
        };
    } catch (err) {
        return { markdown: '', pages: [], pageCount: 0, elapsedMs: elapsedMs(), usedOcr: false, needsManualReview: true, error: err.message };
    }
}
