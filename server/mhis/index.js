import { MhisQueueService, HttpError, sanitizeMhisLogMeta } from './mhisQueueService.js';
import { createMhisStorageAdapter } from './mhisStorageAdapter.js';
import { createMhisTransferRouter, createMhisRouteHandlers } from './mhisTransferRouter.js';
import {
    createMhisAgentTokenProvider,
    buildCollectorPackageZipBuffer,
    resolveCollectorServerBaseUrl,
    MHIS_AGENT_CONFIG_STORAGE_KEY,
    DEFAULT_COLLECTOR_SOURCE_DIR,
} from './mhisCollectorPackage.js';
import {
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
    isValidIsoCalendarDate,
} from './mhisTransferUtils.js';

export {
    MhisQueueService,
    HttpError,
    sanitizeMhisLogMeta,
    createMhisStorageAdapter,
    createMhisTransferRouter,
    createMhisRouteHandlers,
    createMhisAgentTokenProvider,
    buildCollectorPackageZipBuffer,
    resolveCollectorServerBaseUrl,
    MHIS_AGENT_CONFIG_STORAGE_KEY,
    DEFAULT_COLLECTOR_SOURCE_DIR,
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
    isValidIsoCalendarDate,
};

export function createMhisTransferSystem({
    getData,
    persistData,
    mutateReferrals,
    runWithSuicideLock,
    requireAuth,
    requireAdmin,
    maxBytes = 4000,
    byteEncoding = 'UTF-8',
    getAgentToken,
    statsTempDir,
    collectorSourceDir,
    env = process.env,
}) {
    const storage = createMhisStorageAdapter({
        getData,
        persistData,
        mutateReferrals,
        runWithSuicideLock,
    });
    const service = new MhisQueueService(storage, maxBytes, byteEncoding, { statsTempDir });
    const tokenProvider = createMhisAgentTokenProvider({
        getData,
        persistData,
        getAgentToken,
        env,
    });
    tokenProvider.bootstrap().catch((err) => {
        console.error(
            '[MHIS_TOKEN_BOOTSTRAP_ERROR]',
            err instanceof Error ? err.message : 'Token initialization failed',
        );
    });
    const router = createMhisTransferRouter({
        service,
        requireAuth,
        requireAdmin,
        getAgentToken: () => tokenProvider.resolveToken(),
        collectorSourceDir,
        env,
    });
    return { storage, service, router, tokenProvider };
}
