import { MhisQueueService, HttpError, sanitizeMhisLogMeta } from './mhisQueueService.js';
import { createMhisStorageAdapter } from './mhisStorageAdapter.js';
import { createMhisTransferRouter, createMhisRouteHandlers } from './mhisTransferRouter.js';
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
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
    isValidIsoCalendarDate,
};

export function createMhisTransferSystem({
    getData,
    persistData,
    mutateReferrals,
    requireAuth,
    requireAdmin,
    maxBytes = 4000,
    byteEncoding = 'UTF-8',
    getAgentToken,
    statsTempDir,
}) {
    const storage = createMhisStorageAdapter({ getData, persistData, mutateReferrals });
    const service = new MhisQueueService(storage, maxBytes, byteEncoding, { statsTempDir });
    const router = createMhisTransferRouter({
        service,
        requireAuth,
        requireAdmin,
        getAgentToken,
    });
    return { storage, service, router };
}
