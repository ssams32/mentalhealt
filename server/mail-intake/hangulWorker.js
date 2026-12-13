import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { readHwp, readHwpx } from './hwpReader.js';
import { previewHwp, previewHwpx } from './hwpPreview.js';

function executeJob(payload) {
    const {
        mode = 'text',
        filePath,
        format,
        passwords,
        maxOutputLength,
        maxTotalOutputLength,
        maxImageBytes,
    } = payload;
    const buffer = fs.readFileSync(filePath);
    if (mode === 'preview') {
        return (format === 'hwp' ? previewHwp : previewHwpx)(buffer, {
            maxOutputLength,
            maxTotalOutputLength,
            maxImageBytes,
        });
    }
    return (format === 'hwp' ? readHwp : readHwpx)(buffer, {
        passwords,
        maxOutputLength,
        maxTotalOutputLength,
    });
}

if (workerData && workerData.pooled) {
    parentPort.on('message', (job) => {
        const jobId = job?.jobId;
        try {
            const doc = executeJob(job?.payload || {});
            parentPort.postMessage({ jobId, ok: true, doc });
        } catch (err) {
            parentPort.postMessage({
                jobId,
                ok: false,
                code: err?.code || null,
                error: err?.message || String(err),
            });
        }
    });
} else if (workerData) {
    try {
        const doc = executeJob(workerData);
        parentPort.postMessage({ ok: true, doc });
    } catch (err) {
        parentPort.postMessage({
            ok: false,
            code: err?.code || null,
            error: err?.message || String(err),
        });
    }
}
