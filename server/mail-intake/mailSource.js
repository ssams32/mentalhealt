import { ImapFlow } from 'imapflow';

const FIRST_RUN_LOOKBACK_DAYS = 7;
const NETWORK_ERRORS = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

/** Maps an IMAP or token error to a code shown to admins; never includes server text. */
export function describeMailError(err) {
    if (err?.authenticationFailed) return 'AUTH_FAILED';
    if (err?.code === 'TOKEN_FAILED') return 'TOKEN_FAILED';
    if (err?.mailboxMissing || err?.serverResponseCode === 'NONEXISTENT') return 'MAILBOX_NOT_FOUND';
    if (NETWORK_ERRORS.has(err?.code)) return 'NETWORK';
    return 'MAIL_ERROR';
}

/**
 * Reads raw mail from one folder (Gmail label or Outlook folder) over IMAP. `getAuth` returns
 * imapflow auth ({ user, pass } or { user, accessToken }). The cursor { mailbox, uidValidity, lastUid }
 * keeps each cycle to mail it has not returned before; on the first run, after a folder change or
 * when the server resets UIDs, it starts from the last FIRST_RUN_LOOKBACK_DAYS days.
 */
export function createImapMailSource({ id, host, port, mailbox, getAuth }) {
    async function withClient(work) {
        const client = new ImapFlow({ host, port, secure: true, auth: await getAuth(), logger: false });
        await client.connect();
        try {
            return await work(client);
        } finally {
            await client.logout().catch(() => client.close());
        }
    }

    return {
        id,
        testConnection: () => withClient(async (client) => {
            const status = await client.status(mailbox, { messages: true });
            return { messages: status.messages };
        }),
        fetchNew: (cursor) => withClient(async (client) => {
            const lock = await client.getMailboxLock(mailbox);
            try {
                const uidValidity = String(client.mailbox.uidValidity);
                const resume = cursor?.mailbox === mailbox && cursor.uidValidity === uidValidity;
                const since = new Date(Date.now() - FIRST_RUN_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
                const floor = resume ? cursor.lastUid : 0;
                const query = resume ? { uid: `${floor + 1}:*` } : { since };
                const uids = ((await client.search(query, { uid: true })) || []).filter(uid => uid > floor);
                const messages = [];
                if (uids.length > 0) {
                    for await (const message of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
                        messages.push({ uid: message.uid, raw: message.source });
                    }
                }
                return { messages, cursor: { mailbox, uidValidity, lastUid: Math.max(floor, ...uids) } };
            } finally {
                lock.release();
            }
        }),
    };
}
