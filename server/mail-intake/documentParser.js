import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import {
    DEFAULT_TESSDATA_DIR,
    decodePngToGray,
    isLocalTessdataReady,
    recognizePngWithTesseract,
} from './tesseractOcr.js';

const DEFAULT_MAX_PAGES = 30;
const MAX_HANGUL_PREVIEW_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
const DEFAULT_HANGUL_PREVIEW_TIMEOUT_MS = 10_000;
export const MAX_CONCURRENT_HANGUL_WORKERS = 2;
export const HANGUL_WORKER_RESOURCE_LIMITS = Object.freeze({
    maxOldGenerationSizeMb: 192,
    maxYoungGenerationSizeMb: 48,
    stackSizeMb: 4,
});
const OCR_MODEL = 'ocria-nano';
const TESSERACT_BACKEND = 'tesseract';
const OCR_DPI = 200;
const MIN_TEXT_CHARS_PER_PAGE = 20;
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const PDF_PASSWORD_ERROR = /password/i;

let liteParse;
const loadLiteParse = () => (liteParse ??= import('@llamaindex/liteparse'));

/**
 * LiteParse settings for native PDF parsing. LiteParse's own OCR runs only when the locally
 * installed `ocria-nano` package is complete; `ocrServerUrl` and LiteParse's built-in Tesseract
 * backend (which can fetch remote tessdata) are never selected. When `ocria-nano` is absent,
 * sparse pages and image attachments are recognised via local `tesseract.js` (`./tesseractOcr.js`).
 */
export function buildParserConfig({ ocrSetting, installedModels, maxPages }) {
    const modelReady = installedModels.some(model => model.name === OCR_MODEL && model.complete);
    const ocr = ocrSetting && modelReady ? { ocrEnabled: true, ocrBackend: OCR_MODEL } : { ocrEnabled: false };
    return { outputFormat: 'markdown', maxPages, quiet: true, ...ocr };
}

function meaningfulTextLength(markdown = '') {
    return String(markdown)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/```[a-z0-9_-]*\s*```/gi, '')
        .replace(/\s/g, '')
        .length;
}

export function pagesNeedManualReview(pages) {
    return pages.length === 0 || pages.some(page => meaningfulTextLength(page.markdown) < MIN_TEXT_CHARS_PER_PAGE);
}

function detectFormat(filePath) {
    const head = Buffer.alloc(8);
    const fd = fs.openSync(filePath, 'r');
    let bytesRead = 0;
    try {
        bytesRead = fs.readSync(fd, head, 0, 8, 0);
    } finally {
        fs.closeSync(fd);
    }
    const slice = head.subarray(0, bytesRead);
    if (slice.length >= 8 && slice.equals(CFB_MAGIC)) return 'hwp';
    if (slice.length >= 4 && slice.subarray(0, 4).equals(ZIP_MAGIC)) return 'hwpx';
    if (slice.length >= 8 && slice.equals(PNG_MAGIC)) return 'png';
    if (slice.length >= 3 && slice.subarray(0, 3).equals(JPEG_MAGIC)) return 'jpg';
    return 'pdf';
}

async function openPdf(LiteParse, filePath, config, passwords) {
    for (const candidate of [null, ...passwords]) {
        try {
            const result = await new LiteParse(candidate ? { ...config, password: candidate.value } : config).parse(filePath);
            return {
                result,
                passwordSource: candidate?.source ?? null,
                passwordValue: candidate?.value,
            };
        } catch (err) {
            if (!PDF_PASSWORD_ERROR.test(err.message)) throw err;
        }
    }
    return null;
}

async function renderFilePageToPng(filePath, { password, pageNumbers = [1] } = {}) {
    const lib = await loadLiteParse();
    const renderer = new lib.LiteParse({
        dpi: OCR_DPI,
        quiet: true,
        ...(password ? { password } : {}),
    });
    return renderer.screenshot(filePath, pageNumbers);
}

async function parsePdf(filePath, { maxPages, ocrSetting, passwords, tessdataDir, signal }) {
    if (signal?.aborted) throw new Error('parse aborted');
    let lib;
    try {
        lib = await loadLiteParse();
    } catch {
        return { error: 'PDF_PARSER_UNAVAILABLE' };
    }
    const config = buildParserConfig({ ocrSetting, installedModels: lib.models.list(), maxPages });
    const opened = await openPdf(lib.LiteParse, filePath, { ...config, ocrEnabled: false }, passwords);
    if (!opened) return { locked: true, error: 'PDF_PASSWORD_NOT_FOUND' };

    let pages = opened.result.pages.map(page => ({ pageNum: page.pageNum, markdown: page.markdown || '' }));
    const sparsePages = pages.filter(page => meaningfulTextLength(page.markdown) < MIN_TEXT_CHARS_PER_PAGE);

    if (!ocrSetting || sparsePages.length === 0) {
        return { pages, pageCount: opened.result.totalPages, usedOcr: false, passwordSource: opened.passwordSource };
    }

    if (config.ocrEnabled) {
        const ocriaResult = await new lib.LiteParse(
            opened.passwordValue ? { ...config, password: opened.passwordValue } : config,
        ).parse(filePath);
        const ocriaPages = ocriaResult.pages.map(page => ({ pageNum: page.pageNum, markdown: page.markdown || '' }));
        return {
            pages: ocriaPages,
            pageCount: opened.result.totalPages,
            usedOcr: OCR_MODEL,
            passwordSource: opened.passwordSource,
        };
    }

    if (!isLocalTessdataReady(tessdataDir)) {
        return { pages, pageCount: opened.result.totalPages, usedOcr: false, passwordSource: opened.passwordSource };
    }

    const ocrByPage = new Map();
    for (const sparsePage of sparsePages) {
        if (signal?.aborted) throw new Error('parse aborted');
        let shots = await renderFilePageToPng(filePath, {
            password: opened.passwordValue,
            pageNumbers: [sparsePage.pageNum],
        });
        let pageBuffer = shots?.[0]?.imageBuffer ?? null;
        shots = null;
        if (!pageBuffer) continue;
        const text = await recognizePngWithTesseract(pageBuffer, { tessdataDir, signal });
        pageBuffer = null;
        if (text !== null) ocrByPage.set(sparsePage.pageNum, text);
    }
    pages = pages.map(page => (
        ocrByPage.has(page.pageNum)
            ? { pageNum: page.pageNum, markdown: ocrByPage.get(page.pageNum) || page.markdown }
            : page
    ));
    return {
        pages,
        pageCount: opened.result.totalPages,
        usedOcr: ocrByPage.size > 0 ? TESSERACT_BACKEND : false,
        passwordSource: opened.passwordSource,
    };
}

async function parseImage(filePath, format, { maxPages, ocrSetting, tessdataDir, signal }) {
    if (signal?.aborted) throw new Error('parse aborted');
    if (maxPages < 1) {
        return { pages: [], pageCount: 1, usedOcr: false };
    }
    if (!ocrSetting || !isLocalTessdataReady(tessdataDir)) {
        return { pages: [{ pageNum: 1, markdown: '' }], pageCount: 1, usedOcr: false };
    }

    const stat = fs.statSync(filePath);
    if (stat.size > MAX_IMAGE_FILE_BYTES) {
        throw new RangeError('IMAGE_FILE_TOO_LARGE');
    }

    let pngBuffer = null;
    if (format === 'png') {
        const raw = fs.readFileSync(filePath);
        if (decodePngToGray(raw)) pngBuffer = raw;
    }
    if (!pngBuffer) {
        const shots = await renderFilePageToPng(filePath, { pageNumbers: [1] });
        if (!shots[0]?.imageBuffer) throw new Error('IMAGE_RENDER_FAILED');
        decodePngToGray(shots[0].imageBuffer);
        pngBuffer = shots[0].imageBuffer;
    }

    const text = await recognizePngWithTesseract(pngBuffer, { tessdataDir, signal });
    if (text === null) {
        return { pages: [{ pageNum: 1, markdown: '' }], pageCount: 1, usedOcr: false };
    }
    return {
        pages: [{ pageNum: 1, markdown: text }],
        pageCount: 1,
        usedOcr: TESSERACT_BACKEND,
    };
}

let activeHangulWorkers = 0;
let peakActiveHangulWorkers = 0;
let nextHangulJobId = 0;
const MAX_JOBS_PER_POOLED_WORKER = 32;
const idleHangulWorkers = [];
const hangulWorkerWaitQueue = [];

export function getHangulWorkerStats() {
    return {
        active: activeHangulWorkers,
        idle: idleHangulWorkers.length,
        queued: hangulWorkerWaitQueue.length,
        peakActive: peakActiveHangulWorkers,
    };
}

function takeOrCreatePooledHangulWorker() {
    while (idleHangulWorkers.length > 0) {
        const candidate = idleHangulWorkers.pop();
        if (candidate && !candidate.dead) {
            return candidate;
        }
    }
    const worker = new Worker(new URL('./hangulWorker.js', import.meta.url), {
        workerData: { pooled: true },
        resourceLimits: { ...HANGUL_WORKER_RESOURCE_LIMITS },
    });
    const handle = { worker, jobsRun: 0, dead: false };
    worker.once('exit', () => {
        handle.dead = true;
    });
    worker.unref();
    return handle;
}

function recycleOrReturnHangulWorker(handle) {
    if (!handle || handle.dead) return;
    handle.jobsRun += 1;
    if (handle.jobsRun >= MAX_JOBS_PER_POOLED_WORKER || idleHangulWorkers.length >= MAX_CONCURRENT_HANGUL_WORKERS) {
        handle.dead = true;
        handle.worker.terminate().catch(() => {});
        return;
    }
    handle.worker.unref();
    idleHangulWorkers.push(handle);
}

function discardHangulWorker(handle) {
    if (!handle) return;
    handle.dead = true;
    handle.worker.terminate().catch(() => {});
}

function acquireHangulWorkerSlot({ timeoutMs, signal } = {}) {
    if (signal?.aborted) {
        return Promise.reject(new Error('parse aborted'));
    }
    if (activeHangulWorkers < MAX_CONCURRENT_HANGUL_WORKERS) {
        activeHangulWorkers += 1;
        if (activeHangulWorkers > peakActiveHangulWorkers) {
            peakActiveHangulWorkers = activeHangulWorkers;
        }
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        let timer = null;
        const entry = {
            grant() {
                cleanup();
                resolve();
            },
        };
        const removeFromQueue = () => {
            const idx = hangulWorkerWaitQueue.indexOf(entry);
            if (idx !== -1) hangulWorkerWaitQueue.splice(idx, 1);
        };
        const onAbort = () => {
            removeFromQueue();
            cleanup();
            reject(new Error('parse aborted'));
        };
        const cleanup = () => {
            if (timer) clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
        };
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            timer = setTimeout(() => {
                removeFromQueue();
                cleanup();
                reject(new Error(`parse timeout after ${timeoutMs}ms`));
            }, timeoutMs);
        }
        hangulWorkerWaitQueue.push(entry);
    });
}

function releaseHangulWorkerSlot() {
    const next = hangulWorkerWaitQueue.shift();
    if (next) {
        next.grant();
        return;
    }
    activeHangulWorkers = Math.max(0, activeHangulWorkers - 1);
}

async function runHangulWorker(workerPayload, { timeoutMs, signal } = {}) {
    const deadlineMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? performance.now() + timeoutMs : null;
    await acquireHangulWorkerSlot({ timeoutMs, signal });

    return new Promise((resolve, reject) => {
        let slotReleased = false;
        const freeSlotOnce = () => {
            if (slotReleased) return;
            slotReleased = true;
            releaseHangulWorkerSlot();
        };

        if (signal?.aborted) {
            freeSlotOnce();
            reject(new Error('parse aborted'));
            return;
        }
        const remainingTimeoutMs = deadlineMs === null ? null : Math.max(1, Math.round(deadlineMs - performance.now()));
        if (deadlineMs !== null && remainingTimeoutMs <= 0) {
            freeSlotOnce();
            reject(new Error(`parse timeout after ${timeoutMs}ms`));
            return;
        }

        let handle;
        try {
            handle = takeOrCreatePooledHangulWorker();
        } catch (spawnErr) {
            freeSlotOnce();
            reject(spawnErr);
            return;
        }

        const { worker } = handle;
        const jobId = (nextHangulJobId += 1);
        worker.ref();

        let settled = false;
        let timer = null;

        const onMessage = (msg) => {
            if (!msg || msg.jobId !== jobId) return;
            if (msg.ok) {
                finish(resolve, msg.doc, true);
            } else {
                finish(reject, new Error(msg.error || 'Hangul worker failed'), true);
            }
        };

        const onError = (err) => {
            finish(reject, err, false);
        };

        const onExit = (code) => {
            if (!settled) {
                finish(reject, new Error(`Hangul worker exited with code ${code}`), false);
            }
        };

        const cleanup = () => {
            if (timer) clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
            worker.off('message', onMessage);
            worker.off('error', onError);
            worker.off('exit', onExit);
        };

        const finish = (fn, val, reusable) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (reusable) {
                recycleOrReturnHangulWorker(handle);
            } else {
                discardHangulWorker(handle);
            }
            freeSlotOnce();
            fn(val);
        };

        const onAbort = () => {
            finish(reject, new Error('parse aborted'), false);
        };

        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }

        if (remainingTimeoutMs !== null) {
            timer = setTimeout(() => {
                finish(reject, new Error(`parse timeout after ${timeoutMs}ms`), false);
            }, remainingTimeoutMs);
        }

        worker.on('message', onMessage);
        worker.once('error', onError);
        worker.once('exit', onExit);
        worker.postMessage({ jobId, payload: workerPayload });
    });
}

async function parseHangul(filePath, format, { maxPages, passwords, maxOutputLength, maxTotalOutputLength, timeoutMs, signal }) {
    const doc = await runHangulWorker(
        { filePath, format, passwords, maxOutputLength, maxTotalOutputLength },
        { timeoutMs, signal },
    );
    if (doc.locked) return { locked: true, error: doc.reason };
    const pages = doc.sections.slice(0, maxPages).map((markdown, index) => ({ pageNum: index + 1, markdown }));
    return { pages, pageCount: doc.sections.length, passwordSource: doc.passwordSource ?? null };
}

/**
 * Converts a local PDF, HWP, HWPX, PNG or JPG file to markdown inside this process; the format is
 * read from the file's first bytes, not its name. Encrypted PDF, HWP or HWPX files are tried with
 * each of `passwords` ({ value, source }) in order; only the winning source is returned, never the
 * value. `usedOcr` reports `'tesseract'`, `'ocria-nano'`, or `false`. Never throws.
 */
export async function parseDocument(filePath, {
    maxPages = DEFAULT_MAX_PAGES,
    ocrSetting = true,
    passwords = [],
    tessdataDir = DEFAULT_TESSDATA_DIR,
    maxOutputLength,
    maxTotalOutputLength,
    timeoutMs,
    signal,
} = {}) {
    const started = performance.now();
    let format = 'pdf';
    let outcome;
    try {
        format = detectFormat(filePath);
        if (format === 'pdf') {
            outcome = await parsePdf(filePath, { maxPages, ocrSetting, passwords, tessdataDir, signal });
        } else if (format === 'png' || format === 'jpg') {
            outcome = await parseImage(filePath, format, { maxPages, ocrSetting, tessdataDir, signal });
        } else {
            outcome = await parseHangul(filePath, format, { maxPages, passwords, maxOutputLength, maxTotalOutputLength, timeoutMs, signal });
        }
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
        ...(outcome.error ? { error: docErrorString(outcome.error) } : {}),
    };
}

function docErrorString(err) {
    return typeof err === 'string' ? err : String(err);
}

export async function previewHangulDocument(
    filePath,
    {
        maxFileBytes = MAX_HANGUL_PREVIEW_FILE_BYTES,
        maxOutputLength,
        maxTotalOutputLength,
        maxImageBytes,
        timeoutMs = DEFAULT_HANGUL_PREVIEW_TIMEOUT_MS,
        signal,
    } = {},
) {
    try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            return { ok: false, format: 'unknown', locked: false, reason: 'PARSE_FAILED' };
        }
        if (stat.size > maxFileBytes) {
            return { ok: false, format: 'unknown', locked: false, reason: 'FILE_TOO_LARGE' };
        }
        const format = detectFormat(filePath);
        if (format !== 'hwp' && format !== 'hwpx') {
            return { ok: false, format: 'unknown', locked: false, reason: 'UNSUPPORTED_FORMAT' };
        }
        const result = await runHangulWorker(
            {
                mode: 'preview',
                filePath,
                format,
                maxOutputLength,
                maxTotalOutputLength,
                maxImageBytes,
            },
            { timeoutMs, signal },
        );
        return result;
    } catch (err) {
        const msg = err?.message || String(err);
        if (/OUTPUT_LIMIT_EXCEEDED|maxOutputLength/i.test(msg)) {
            return { ok: false, format: 'unknown', locked: false, reason: 'OUTPUT_LIMIT_EXCEEDED' };
        }
        return { ok: false, format: 'unknown', locked: false, reason: 'PARSE_FAILED' };
    }
}
