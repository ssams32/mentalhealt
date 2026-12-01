import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RECORDS = 'MailIntake';
const STATE = 'MailIntakeState';

export function mailKeyFor(messageId) {
    return crypto.createHash('sha256').update(messageId).digest('hex').slice(0, 24);
}

/**
 * Mail records live in DATA_DIR/MailIntake.json; each mail's original and attachments live in
 * <dir>/<mailKey>/. Folder names are hashes so no sender or subject appears in a path.
 */
export function createMailStore({ dir, getData, persistData }) {
    const folder = (mailKey) => path.join(dir, mailKey);
    const list = () => getData(RECORDS, []);

    return {
        list,
        find: (mailKey) => list().find(record => record.mailKey === mailKey),
        async upsert(record) {
            const records = list();
            const exists = records.some(r => r.mailKey === record.mailKey);
            await persistData(RECORDS, exists ? records.map(r => (r.mailKey === record.mailKey ? record : r)) : [...records, record]);
        },
        cursor: () => getData(STATE, {}).cursor ?? null,
        async saveCursor(cursor) {
            await persistData(STATE, { ...getData(STATE, {}), cursor });
        },
        filePath: (mailKey, name) => path.join(folder(mailKey), name),
        writeFile(mailKey, name, content) {
            fs.mkdirSync(folder(mailKey), { recursive: true });
            fs.writeFileSync(path.join(folder(mailKey), name), content);
        },
        readFile: (mailKey, name) => fs.readFileSync(path.join(folder(mailKey), name)),
    };
}
