import { ImapFlow } from 'imapflow';

const FIRST_RUN_LOOKBACK_DAYS = 7;

/**
 * Reads raw mail from one Gmail label over IMAP. The cursor { uidValidity, lastUid } keeps each
 * cycle to mail it has not returned before; on the first run, or when Gmail resets the label's
 * UIDs, it starts from the last FIRST_RUN_LOOKBACK_DAYS days instead of the whole label.
 */
export function createImapMailSource({ host, port, user, password, mailbox }) {
    return {
        async fetchNew(cursor) {
            const client = new ImapFlow({ host, port, secure: true, auth: { user, pass: password }, logger: false });
            await client.connect();
            try {
                const lock = await client.getMailboxLock(mailbox);
                try {
                    const uidValidity = String(client.mailbox.uidValidity);
                    const resume = cursor?.uidValidity === uidValidity;
                    const since = new Date(Date.now() - FIRST_RUN_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
                    const query = resume ? { uid: `${cursor.lastUid + 1}:*` } : { since };
                    const floor = resume ? cursor.lastUid : 0;
                    const uids = ((await client.search(query, { uid: true })) || []).filter(uid => uid > floor);
                    const messages = [];
                    if (uids.length > 0) {
                        for await (const message of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
                            messages.push({ uid: message.uid, raw: message.source });
                        }
                    }
                    const lastUid = Math.max(floor, ...uids);
                    return { messages, cursor: { uidValidity, lastUid } };
                } finally {
                    lock.release();
                }
            } finally {
                await client.logout().catch(() => client.close());
            }
        },
    };
}
