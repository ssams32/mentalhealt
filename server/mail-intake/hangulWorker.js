import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { readHwp, readHwpx } from './hwpReader.js';
import { previewHwp, previewHwpx } from './hwpPreview.js';

try {
    const {
        mode = 'text',
        filePath,
        format,
        passwords,
        maxOutputLength,
        maxTotalOutputLength,
        maxImageBytes,
    } = workerData;
    const buffer = fs.readFileSync(filePath);
    if (mode === 'preview') {
        const preview = (format === 'hwp' ? previewHwp : previewHwpx)(buffer, {
            maxOutputLength,
            maxTotalOutputLength,
            maxImageBytes,
        });
        parentPort.postMessage({ ok: true, doc: preview });
    } else {
        const doc = (format === 'hwp' ? readHwp : readHwpx)(buffer, {
            passwords,
            maxOutputLength,
            maxTotalOutputLength,
        });
        parentPort.postMessage({ ok: true, doc });
    }
} catch (err) {
    parentPort.postMessage({
        ok: false,
        code: err?.code || null,
        error: err?.message || String(err),
    });
}
