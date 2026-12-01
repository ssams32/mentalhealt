import path from 'node:path';
import express from 'express';
import { loadMailIntakeConfig } from './config.js';
import { createMailStore } from './mailStore.js';
import { createImapMailSource } from './mailSource.js';
import { runMailCycle } from './intake.js';
import { createReferralQueue } from './referralQueue.js';
import { parseDocument } from './documentParser.js';

const FIRST_RUN_DELAY_MS = 60 * 1000;

/**
 * Wires mail intake into the server: admin routes (GET /status, POST /run) and the five-minute
 * cycle. Nothing connects to the mailbox unless MAIL_INTAKE_ENABLED=true and both IMAP secrets are set.
 */
export function createMailIntake({
    dataDir,
    attachmentsDir,
    getData,
    persistData,
    requireAdmin,
    env = process.env,
    logger = console,
    createSource = createImapMailSource,
    parse = parseDocument,
}) {
    const config = loadMailIntakeConfig(env);
    const store = createMailStore({ dir: path.join(dataDir, 'mail-intake'), getData, persistData });
    const queue = createReferralQueue({ getData, persistData, attachmentsDir, store });
    let running = null;
    let lastRun = null;

    async function runOnce() {
        if (running) return running;
        const startedAt = new Date().toISOString();
        running = runMailCycle({ source: createSource(config), store, parse, queue, logger })
            .then(summary => { lastRun = { startedAt, finishedAt: new Date().toISOString(), summary }; return lastRun; })
            .catch(err => {
                lastRun = { startedAt, finishedAt: new Date().toISOString(), error: err.code || 'MAIL_CYCLE_FAILED' };
                logger.error(`[mail-intake] cycle failed: ${lastRun.error}`);
                return lastRun;
            })
            .finally(() => { running = null; });
        return running;
    }

    const router = express.Router();
    router.get('/status', requireAdmin, (req, res) => {
        const counts = {};
        for (const record of store.list()) counts[record.status] = (counts[record.status] || 0) + 1;
        res.json({ config: config.publicView(), running: Boolean(running), lastRun, counts });
    });
    router.post('/run', requireAdmin, async (req, res) => {
        if (!config.enabled) {
            return res.status(409).json({ error: 'MAIL_INTAKE_DISABLED', missing: config.missing });
        }
        res.json(await runOnce());
    });

    function start() {
        if (!config.enabled) {
            if (config.requested) logger.warn(`[mail-intake] not started, missing: ${config.missing.join(', ')}`);
            return;
        }
        setTimeout(() => {
            runOnce();
            setInterval(runOnce, config.intervalMs).unref();
        }, FIRST_RUN_DELAY_MS).unref();
        logger.info(`[mail-intake] scheduled every ${config.intervalMs / 60000} minutes`);
    }

    return { router, start };
}
