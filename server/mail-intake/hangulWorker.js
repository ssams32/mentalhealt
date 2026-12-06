import fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { readHwp, readHwpx } from './hwpReader.js';

try {
    const { filePath, format, passwords, maxOutputLength, maxTotalOutputLength } = workerData;
    const buffer = fs.readFileSync(filePath);
    const doc = (format === 'hwp' ? readHwp : readHwpx)(buffer, {
        passwords,
        maxOutputLength,
        maxTotalOutputLength,
    });
    parentPort.postMessage({ ok: true, doc });
} catch (err) {
    parentPort.postMessage({ ok: false, error: err?.message || String(err) });
}
