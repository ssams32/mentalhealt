import { ImapFlow } from 'imapflow';

const FIRST_RUN_LOOKBACK_DAYS = 7;
const NETWORK_ERRORS = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
export const DEFAULT_IMAP_CONNECT_TIMEOUT_MS = 30 * 1000;
export const DEFAULT_IMAP_SOCKET_TIMEOUT_MS = 60 * 1000;
export const DEFAULT_IMAP_OPERATION_TIMEOUT_MS = 2 * 60 * 1000;

export function describeMailError(err) {
    if (err?.authenticationFailed) return 'AUTH_FAILED';
    if (err?.code === 'TOKEN_FAILED') return 'TOKEN_FAILED';
    if (err?.mailboxMissing || err?.serverResponseCode === 'NONEXISTENT') return 'MAILBOX_NOT_FOUND';
    if (NETWORK_ERRORS.has(err?.code)) return 'NETWORK';
    return 'MAIL_ERROR';
}

export function createImapMailSource({
    id,
    host,
    port,
    mailbox,
    getAuth,
    connectTimeoutMs = DEFAULT_IMAP_CONNECT_TIMEOUT_MS,
    socketTimeoutMs = DEFAULT_IMAP_SOCKET_TIMEOUT_MS,
    operationTimeoutMs = DEFAULT_IMAP_OPERATION_TIMEOUT_MS,
    ClientClass = ImapFlow,
}) {
    async function withClient(work) {
        let client = null;
        let timer = null;
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                if (client) {
                    try { client.close(); } catch {}
                }
                reject(Object.assign(new Error(`IMAP operation timed out after ${operationTimeoutMs}ms`), { code: 'ETIMEDOUT' }));
            }, operationTimeoutMs);
        });
        const task = (async () => {
            const auth = await getAuth();
            client = new ClientClass({
                host,
                port,
                secure: true,
                auth,
                logger: false,
                greetingTimeout: connectTimeoutMs,
                socketTimeout: socketTimeoutMs,
            });
            await client.connect();
            try {
                return await work(client);
            } finally {
                await client.logout().catch(() => client.close());
            }
        })();
        try {
            return await Promise.race([task, timeoutPromise]);
        } finally {
            clearTimeout(timer);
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
