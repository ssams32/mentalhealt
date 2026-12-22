import fs from 'node:fs';
import path from 'node:path';
import { validateNotificationEmail } from '../../shared/notificationEmail.js';
import { writeFileAtomicSync } from '../storage/atomicWriteSync.js';

export const WATCHTOWER_NOTIFY_ENV_FILENAME = 'watchtower-notify.env';

export function getWatchtowerNotifyEnvPath(dataDir) {
    return path.join(dataDir, WATCHTOWER_NOTIFY_ENV_FILENAME);
}

export function syncWatchtowerNotifyEnvFile(dataDir, rawEmail) {
    const validated = validateNotificationEmail(rawEmail);
    if (!validated.ok) {
        const err = new Error(validated.error);
        err.status = 400;
        throw err;
    }
    const filePath = getWatchtowerNotifyEnvPath(dataDir);
    if (validated.email === '') {
        try {
            fs.unlinkSync(filePath);
        } catch (err) {
            if (!err || err.code !== 'ENOENT') {
                throw err;
            }
        }
        return { written: false, filePath };
    }
    writeFileAtomicSync(filePath, `WATCHTOWER_NOTIFICATION_EMAIL_TO=${validated.email}\n`, 'utf8');
    return { written: true, filePath };
}
