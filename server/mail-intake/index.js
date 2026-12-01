import path from 'node:path';
import express from 'express';
import { CYCLE_INTERVAL_MS, DEFAULT_FOLDER, PROVIDERS, PROVIDER_IDS, loadProviderCredentials } from './config.js';
import { createMailStore } from './mailStore.js';
import { createImapMailSource, describeMailError } from './mailSource.js';
import { createOutlookTokenProvider } from './outlookToken.js';
import { runMailCycle } from './intake.js';
import { createReferralQueue } from './referralQueue.js';
import { parseDocument } from './documentParser.js';

const FIRST_RUN_DELAY_MS = 60 * 1000;
const MAX_FOLDER_LENGTH = 100;

function defaultSourceFactory(credentials, fetchImpl) {
    const gmail = credentials.gmail.values;
    const outlook = credentials.outlook.values;
    const outlookTokens = createOutlookTokenProvider({
        tenantId: outlook.OUTLOOK_TENANT_ID,
        clientId: outlook.OUTLOOK_CLIENT_ID,
        clientSecret: outlook.OUTLOOK_CLIENT_SECRET,
        fetch: fetchImpl,
    });
    const auth = {
        gmail: async () => ({ user: gmail.GMAIL_IMAP_USER, pass: gmail.GMAIL_APP_PASSWORD }),
        outlook: async () => ({ user: outlook.OUTLOOK_MAILBOX, accessToken: await outlookTokens.getToken() }),
    };
    return (id, folder) => createImapMailSource({ id, host: PROVIDERS[id].host, port: PROVIDERS[id].port, mailbox: folder, getAuth: auth[id] });
}

function parseFolder(value) {
    const folder = typeof value === 'string' ? value.trim() : '';
    return folder && folder.length <= MAX_FOLDER_LENGTH && !/[\u0000-\u001f]/.test(folder) ? folder : null;
}

/**
 * Wires mail intake into the server. Admin routes: GET /status, PUT /providers/:id
 * ({ enabled, folder }), POST /providers/:id/test, POST /run. Account secrets come only from the
 * environment; the admin page switches accounts on and picks the folder. Every five minutes the
 * accounts that are switched on and configured are read.
 */
export function createMailIntake({
    dataDir,
    attachmentsDir,
    getData,
    persistData,
    requireAdmin,
    env = process.env,
    logger = console,
    fetch: fetchImpl = globalThis.fetch,
    createSource,
    parse = parseDocument,
}) {
    const credentials = loadProviderCredentials(env);
    const sourceFor = createSource ?? defaultSourceFactory(credentials, fetchImpl);
    const store = createMailStore({ dir: path.join(dataDir, 'mail-intake'), getData, persistData });
    const queue = createReferralQueue({ getData, persistData, attachmentsDir, store });
    let running = null;
    let lastRun = null;

    const settingsOf = (id) => ({ enabled: false, folder: DEFAULT_FOLDER, ...store.settings()[id] });
    const activeIds = () => PROVIDER_IDS.filter(id => credentials[id].configured && settingsOf(id).enabled);
    const providerView = (id) => ({
        id,
        label: PROVIDERS[id].label,
        configured: credentials[id].configured,
        missing: credentials[id].missing,
        account: credentials[id].account,
        ...settingsOf(id),
        lastError: lastRun?.summary?.sourceErrors?.[id] ?? null,
    });

    async function runOnce() {
        if (running) return running;
        const startedAt = new Date().toISOString();
        const sources = activeIds().map(id => sourceFor(id, settingsOf(id).folder));
        running = runMailCycle({ sources, store, parse, queue, logger })
            .then(summary => { lastRun = { startedAt, finishedAt: new Date().toISOString(), providers: sources.map(s => s.id), summary }; return lastRun; })
            .catch(err => {
                lastRun = { startedAt, finishedAt: new Date().toISOString(), error: describeMailError(err) };
                logger.error(`[mail-intake] cycle failed: ${lastRun.error}`);
                return lastRun;
            })
            .finally(() => { running = null; });
        return running;
    }

    const router = express.Router();
    router.use(requireAdmin);
    router.param('provider', (req, res, next, id) => (PROVIDERS[id] ? next() : res.status(404).json({ error: 'UNKNOWN_MAIL_PROVIDER' })));

    router.get('/status', (req, res) => {
        const counts = {};
        for (const record of store.list()) counts[record.status] = (counts[record.status] || 0) + 1;
        res.json({ providers: PROVIDER_IDS.map(providerView), intervalMinutes: CYCLE_INTERVAL_MS / 60000, running: Boolean(running), lastRun, counts });
    });

    router.put('/providers/:provider', async (req, res) => {
        const id = req.params.provider;
        const folder = parseFolder(req.body?.folder);
        if (!folder) return res.status(400).json({ error: 'INVALID_FOLDER' });
        const enabled = req.body?.enabled === true;
        if (enabled && !credentials[id].configured) {
            return res.status(409).json({ error: 'MAIL_ACCOUNT_NOT_CONFIGURED', missing: credentials[id].missing });
        }
        await store.saveSettings(id, { enabled, folder });
        res.json(providerView(id));
    });

    router.post('/providers/:provider/test', async (req, res) => {
        const id = req.params.provider;
        if (!credentials[id].configured) {
            return res.status(409).json({ error: 'MAIL_ACCOUNT_NOT_CONFIGURED', missing: credentials[id].missing });
        }
        try {
            const { messages } = await sourceFor(id, settingsOf(id).folder).testConnection();
            res.json({ ok: true, messages });
        } catch (err) {
            res.json({ ok: false, error: describeMailError(err) });
        }
    });

    router.post('/run', async (req, res) => {
        if (activeIds().length === 0) return res.status(409).json({ error: 'MAIL_INTAKE_DISABLED' });
        res.json(await runOnce());
    });

    function start() {
        setTimeout(() => {
            const tick = () => { if (activeIds().length > 0) runOnce(); };
            tick();
            setInterval(tick, CYCLE_INTERVAL_MS).unref();
        }, FIRST_RUN_DELAY_MS).unref();
        logger.info(`[mail-intake] accounts switched on in the admin page are checked every ${CYCLE_INTERVAL_MS / 60000} minutes`);
    }

    return { router, start };
}
