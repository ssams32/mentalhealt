import path from 'node:path';
import { createAsyncRouter } from '../http/asyncRouter.js';
import { CYCLE_INTERVAL_MS, DEFAULT_FOLDER, PROVIDERS, PROVIDER_IDS, loadProviderCredentials } from './config.js';
import { createCredentialsStore, validateGmailCredentials } from './credentialsStore.js';
import { createMailStore } from './mailStore.js';
import { createImapMailSource, describeMailError } from './mailSource.js';
import { createOutlookTokenProvider } from './outlookToken.js';
import { runMailCycle } from './intake.js';
import { createReferralQueue } from './referralQueue.js';
import { parseDocument } from './documentParser.js';

const FIRST_RUN_DELAY_MS = 60 * 1000;
const MAX_FOLDER_LENGTH = 100;
export const REFRESH_COOLDOWN_MS = 2 * 60 * 1000;
export const DEFAULT_CYCLE_TIMEOUT_MS = 10 * 60 * 1000;

function withCycleTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(Object.assign(new Error(`mail cycle timed out after ${ms}ms`), { code: 'ETIMEDOUT' }));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function defaultSourceFactory(getCredentials, fetchImpl) {
    let outlookTokens = null;
    const getOutlookTokens = () => {
        if (!outlookTokens) {
            const outlook = getCredentials().outlook.values;
            outlookTokens = createOutlookTokenProvider({
                tenantId: outlook.OUTLOOK_TENANT_ID,
                clientId: outlook.OUTLOOK_CLIENT_ID,
                clientSecret: outlook.OUTLOOK_CLIENT_SECRET,
                fetch: fetchImpl,
            });
        }
        return outlookTokens;
    };
    const auth = {
        gmail: async () => {
            const gmail = getCredentials().gmail.values;
            return { user: gmail.GMAIL_IMAP_USER, pass: gmail.GMAIL_APP_PASSWORD };
        },
        outlook: async () => ({
            user: getCredentials().outlook.values.OUTLOOK_MAILBOX,
            accessToken: await getOutlookTokens().getToken(),
        }),
    };
    return (id, folder) => createImapMailSource({ id, host: PROVIDERS[id].host, port: PROVIDERS[id].port, mailbox: folder, getAuth: auth[id] });
}

function parseFolder(value) {
    const folder = typeof value === 'string' ? value.trim() : '';
    return folder && folder.length <= MAX_FOLDER_LENGTH && !/[\u0000-\u001f]/.test(folder) ? folder : null;
}

/**
 * Wires mail intake into the server. Authenticated routes: GET /enabled ({ enabled }), POST /refresh.
 * Admin routes: GET /status, PUT /settings ({ enabled }),
 * PUT /providers/:id ({ enabled, folder }), PUT/DELETE /providers/gmail/credentials,
 * POST /providers/:id/test, POST /run. Every five minutes the accounts that are switched on
 * and configured are read while mail intake is enabled.
 */
export function createMailIntake({
    dataDir,
    attachmentsDir,
    getData,
    persistData,
    requireAuth,
    requireAdmin,
    env = process.env,
    logger = console,
    fetch: fetchImpl = globalThis.fetch,
    createSource,
    parse = parseDocument,
    now = Date.now,
    cycleTimeoutMs = DEFAULT_CYCLE_TIMEOUT_MS,
    sourceTimeoutMs,
}) {
    const mailDir = path.join(dataDir, 'mail-intake');
    const credentialsStore = createCredentialsStore({ dir: mailDir, env });
    const getCredentials = () => loadProviderCredentials(env, { credentialsStore });
    const sourceFor = createSource ?? defaultSourceFactory(getCredentials, fetchImpl);
    const store = createMailStore({ dir: mailDir, getData, persistData });
    const queue = createReferralQueue({ getData, persistData, attachmentsDir, store });
    // 의뢰 내용 검수 기준이 생기기 전에 쌓인 일반 메일 대기 건을 시작할 때 한 번 정리한다.
    queue.cleanupStaleMailPending()
        .then((cleaned) => { if (cleaned > 0) logger.info(`[mail-intake] stale non-referral mail pending cleaned=${cleaned}`); })
        .catch((err) => logger.warn(`[mail-intake] stale mail cleanup failed: ${describeMailError(err)}`));
    let running = null;
    let lastRun = null;
    let lastFinishedAtMs = null;

    const isMasterEnabled = () => store.settings().mailIntakeEnabled !== false;
    const settingsOf = (id) => ({ enabled: false, folder: DEFAULT_FOLDER, ...store.settings()[id] });
    const activeIds = () => {
        if (!isMasterEnabled()) return [];
        const credentials = getCredentials();
        return PROVIDER_IDS.filter(id => credentials[id].configured && settingsOf(id).enabled);
    };
    const providerView = (id) => {
        const cred = getCredentials()[id];
        return {
            id,
            label: PROVIDERS[id].label,
            configured: cred.configured,
            missing: cred.missing,
            account: cred.account,
            source: cred.source,
            ...settingsOf(id),
            lastError: lastRun?.summary?.sourceErrors?.[id] ?? null,
        };
    };

    async function runOnce() {
        if (!isMasterEnabled()) return null;
        if (running) return running;
        const startedAt = new Date().toISOString();
        const sources = activeIds().map(id => sourceFor(id, settingsOf(id).folder));
        const cycleTask = runMailCycle({
            sources,
            store,
            parse,
            queue,
            logger,
            ...(sourceTimeoutMs !== undefined ? { sourceTimeoutMs } : {}),
        });
        running = withCycleTimeout(cycleTask, cycleTimeoutMs)
            .then(summary => {
                lastFinishedAtMs = now();
                lastRun = { startedAt, finishedAt: new Date().toISOString(), providers: sources.map(s => s.id), summary };
                return lastRun;
            })
            .catch(err => {
                lastFinishedAtMs = now();
                lastRun = { startedAt, finishedAt: new Date().toISOString(), error: describeMailError(err) };
                logger.error(`[mail-intake] cycle failed: ${lastRun.error}`);
                return lastRun;
            })
            .finally(() => { running = null; });
        return running;
    }

    const router = createAsyncRouter();
    router.get('/enabled', requireAuth ?? requireAdmin, (req, res) => {
        res.json({ enabled: isMasterEnabled() });
    });

    router.post('/refresh', requireAuth ?? requireAdmin, async (req, res) => {
        if (!isMasterEnabled()) {
            return res.json({ ok: true, enabled: false, ran: false, skipped: 'off' });
        }
        if (running) {
            const sharedRun = await running;
            return res.json({
                ok: true,
                enabled: true,
                ran: true,
                shared: true,
                throttled: false,
                fetched: sharedRun?.summary?.fetched ?? 0,
                processed: sharedRun?.summary?.processed ?? 0,
            });
        }
        if (activeIds().length === 0) {
            return res.json({ ok: true, enabled: true, ran: false, skipped: 'no_provider' });
        }
        if (lastFinishedAtMs !== null && now() - lastFinishedAtMs < REFRESH_COOLDOWN_MS) {
            return res.json({ ok: true, enabled: true, ran: false, throttled: true });
        }
        const completedRun = await runOnce();
        return res.json({
            ok: true,
            enabled: true,
            ran: true,
            throttled: false,
            fetched: completedRun?.summary?.fetched ?? 0,
            processed: completedRun?.summary?.processed ?? 0,
        });
    });

    router.use(requireAdmin);
    router.param('provider', (req, res, next, id) => (PROVIDERS[id] ? next() : res.status(404).json({ error: 'UNKNOWN_MAIL_PROVIDER' })));

    router.get('/status', (req, res) => {
        const counts = {};
        for (const record of store.list()) counts[record.status] = (counts[record.status] || 0) + 1;
        res.json({ enabled: isMasterEnabled(), providers: PROVIDER_IDS.map(providerView), intervalMinutes: CYCLE_INTERVAL_MS / 60000, running: Boolean(running), lastRun, counts });
    });

    router.put('/settings', async (req, res) => {
        if (typeof req.body?.enabled !== 'boolean') {
            return res.status(400).json({ error: 'INVALID_MAIL_INTAKE_SETTING' });
        }
        await store.saveSettings('mailIntakeEnabled', req.body.enabled);
        res.json({ enabled: isMasterEnabled() });
    });

    router.put('/providers/gmail/credentials', (req, res) => {
        const validation = validateGmailCredentials(req.body);
        if (!validation.ok) return res.status(400).json({ error: validation.error });
        const saved = credentialsStore.save({ user: validation.user, appPassword: validation.appPassword });
        res.json(saved);
    });

    router.delete('/providers/gmail/credentials', async (req, res) => {
        if (getCredentials().gmail.source === 'env') {
            return res.status(409).json({ error: 'MAIL_CREDENTIALS_MANAGED_BY_ENV' });
        }
        credentialsStore.remove();
        const currentSettings = settingsOf('gmail');
        if (currentSettings.enabled) {
            await store.saveSettings('gmail', { ...currentSettings, enabled: false });
        }
        res.json(providerView('gmail'));
    });

    router.put('/providers/:provider', async (req, res) => {
        const id = req.params.provider;
        const folder = parseFolder(req.body?.folder);
        if (!folder) return res.status(400).json({ error: 'INVALID_FOLDER' });
        const enabled = req.body?.enabled === true;
        const cred = getCredentials()[id];
        if (enabled && !cred.configured) {
            return res.status(409).json({ error: 'MAIL_ACCOUNT_NOT_CONFIGURED', missing: cred.missing });
        }
        await store.saveSettings(id, { enabled, folder });
        res.json(providerView(id));
    });

    router.post('/providers/:provider/test', async (req, res) => {
        const id = req.params.provider;
        const cred = getCredentials()[id];
        if (!cred.configured) {
            return res.status(409).json({ error: 'MAIL_ACCOUNT_NOT_CONFIGURED', missing: cred.missing });
        }
        try {
            const { messages } = await sourceFor(id, settingsOf(id).folder).testConnection();
            res.json({ ok: true, messages });
        } catch (err) {
            res.json({ ok: false, error: describeMailError(err) });
        }
    });

    router.post('/run', async (req, res) => {
        if (!isMasterEnabled()) return res.status(409).json({ error: 'MAIL_INTAKE_OFF' });
        if (activeIds().length === 0) return res.status(409).json({ error: 'MAIL_INTAKE_DISABLED' });
        res.json(await runOnce());
    });

    const tick = () => {
        if (!isMasterEnabled()) return null;
        return activeIds().length > 0 ? runOnce() : null;
    };

    function start() {
        setTimeout(() => {
            tick();
            setInterval(tick, CYCLE_INTERVAL_MS).unref();
        }, FIRST_RUN_DELAY_MS).unref();
        logger.info(`[mail-intake] accounts switched on in the admin page are checked every ${CYCLE_INTERVAL_MS / 60000} minutes`);
    }

    return { router, start, tick };
}
