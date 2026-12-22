import fs from 'node:fs';
import path from 'node:path';

export function writeFileAtomicSync(filePath, content, options = 'utf8') {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const tmpPath = `${filePath}.${suffix}.tmp`;
    try {
        fs.writeFileSync(tmpPath, content, options);
        fs.renameSync(tmpPath, filePath);
    } catch (err) {
        try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
        throw err;
    }
}
