import express from 'express';
import crypto from 'crypto';
import { HttpError } from './mhisQueueService.js';
import {
    buildCollectorPackageZipBuffer,
    resolveCollectorServerBaseUrl,
} from './mhisCollectorPackage.js';
import { STATS_DOWNLOAD_JOB_TYPE } from './mhisTransferUtils.js';

function timingSafeTokenMatch(incoming, expected) {
    if (typeof incoming !== 'string' || typeof expected !== 'string') return false;
    const trimmedExpected = expected.trim();
    const trimmedIncoming = incoming.trim();
    if (!trimmedExpected || !trimmedIncoming) return false;
    const hashA = crypto.createHash('sha256').update(trimmedIncoming, 'utf8').digest();
    const hashB = crypto.createHash('sha256').update(trimmedExpected, 'utf8').digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function decodeStrictBase64ToBuffer(raw) {
    if (typeof raw !== 'string') {
        throw new HttpError(400, 'INVALID_FILE_PAYLOAD', '유효한 파일 데이터가 필요합니다.');
    }
    const cleaned = raw.replace(/\s+/g, '');
    if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
        throw new HttpError(400, 'INVALID_FILE_PAYLOAD', '유효한 base64 파일 데이터가 필요합니다.');
    }
    return Buffer.from(cleaned, 'base64');
}

function safeDecodeHeader(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function createMhisRouteHandlers(service) {
    return {
        enqueue: (body, context = {}) => {
            if (body && typeof body === 'object' && body.jobType !== undefined) {
                if (body.jobType === STATS_DOWNLOAD_JOB_TYPE) {
                    return service.enqueueStatsDownload({
                        ...body,
                        requestedBy: body.requestedBy ?? context.requestedBy ?? null,
                    });
                }
                if (body.jobType !== 'INTAKE_TRANSFER') {
                    throw new HttpError(400, 'INVALID_JOB_TYPE', '유효하지 않은 MHIS 작업 종류입니다.');
                }
            }
            return service.enqueueFromPopup(body);
        },
        getQueueJob: (queueId) => service.getQueueJobStatus(queueId),
        downloadStatsFile: (queueId, slot) => service.readUploadedStatsFile(queueId, slot),
        cancel: (queueId) => service.cancelQueuedTransfer(queueId),
        retry: (body) => service.retryFailedBeforeSave(body),
        resolveUncertain: (body) => service.resolveUncertainRow(body),
        getStatus: () => service.getSyncStatusSummary(),
        agentPop: () => service.popNextDueTransfer(),
        agentUpload: (params) => service.uploadStatsFile(params),
        agentReport: (body) => service.reportTransferResult(body),
        agentHeartbeat: (body) => {
            const hb = service.recordAgentHeartbeat({
                state: body?.state,
                mhisLoggedIn: body?.mhisLoggedIn,
                loggedIn: body?.loggedIn,
            });
            return {
                ok: true,
                state: hb.state,
                mhisLoggedIn: hb.mhisLoggedIn,
                lastHeartbeatAt: hb.lastHeartbeatAt,
            };
        },
    };
}

export function createMhisTransferRouter({
    service,
    requireAuth,
    requireAdmin,
    getAgentToken,
    collectorSourceDir,
    env = process.env,
} = {}) {
    if (!service) throw new Error('createMhisTransferRouter requires service');
    if (!requireAuth) throw new Error('createMhisTransferRouter requires requireAuth');

    const handlers = createMhisRouteHandlers(service);
    const router = express.Router();
    const rawUploadParser = express.raw({
        type: (req) => !req.is('application/json'),
        limit: '50mb',
    });

    const sendError = (res, err) => {
        if (err instanceof HttpError) {
            return res.status(err.statusCode).json({
                success: false,
                code: err.code,
                message: err.message,
                error: err.message,
            });
        }
        console.error('[MHIS_ROUTER_ERROR]', err instanceof Error ? err.message : 'Unknown error');
        return res.status(500).json({
            success: false,
            code: 'INTERNAL_SERVER_ERROR',
            message: 'MHIS 대기열 처리 중 오류가 발생했습니다.',
            error: 'MHIS 대기열 처리 중 오류가 발생했습니다.',
        });
    };

    const resolveConfiguredAgentToken = async () => {
        if (typeof getAgentToken === 'function') {
            return getAgentToken();
        }
        const currentEnv = typeof env === 'function' ? env() : env;
        return currentEnv?.MHIS_AGENT_TOKEN;
    };

    const requireAdminOnly =
        typeof requireAdmin === 'function'
            ? (req, res, next) =>
                  requireAdmin(req, res, () => {
                      if (!req.auth || req.auth.role !== 'admin') {
                          return res.status(403).json({
                              success: false,
                              code: 'ADMIN_REQUIRED',
                              message: '관리자 권한이 필요합니다.',
                              error: '관리자 권한이 필요합니다.',
                          });
                      }
                      return next();
                  })
            : (_req, res) =>
                  res.status(403).json({
                      success: false,
                      code: 'ADMIN_REQUIRED',
                      message: '관리자 권한이 필요합니다.',
                      error: '관리자 권한이 필요합니다.',
                  });

    const requireAgentAuth = async (req, res, next) => {
        try {
            const configuredToken = await resolveConfiguredAgentToken();
            const headerToken = req.headers['x-mhis-agent-token'];

            if (typeof headerToken === 'string' && headerToken.trim() !== '') {
                if (!configuredToken || !String(configuredToken).trim()) {
                    return res.status(503).json({
                        success: false,
                        code: 'AGENT_TOKEN_NOT_CONFIGURED',
                        message: '서버에 수집 토큰이 설정되지 않았습니다.',
                    });
                }
                if (timingSafeTokenMatch(headerToken, String(configuredToken))) {
                    req.mhisAgentAuthenticated = true;
                    return next();
                }
                return res.status(401).json({
                    success: false,
                    code: 'INVALID_AGENT_TOKEN',
                    message: '유효하지 않은 에이전트 인증 토큰입니다.',
                });
            }

            if (requireAdmin) {
                return requireAdmin(req, res, next);
            }
            return requireAuth(req, res, next);
        } catch (err) {
            return sendError(res, err);
        }
    };

    router.get('/collector/download', requireAdminOnly, async (req, res) => {
        try {
            const serverBaseUrl = resolveCollectorServerBaseUrl(req, env);
            if (!serverBaseUrl) {
                throw new HttpError(
                    400,
                    'INVALID_SERVER_HOST',
                    '접속 주소를 확인할 수 없어 수집 프로그램 패키지를 생성하지 못했습니다.',
                );
            }
            const agentToken = await resolveConfiguredAgentToken();
            const zipBuffer = buildCollectorPackageZipBuffer({
                collectorDir: collectorSourceDir,
                serverBaseUrl,
                agentToken: typeof agentToken === 'string' ? agentToken : '',
                includeConfig: true,
            });
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader(
                'Content-Disposition',
                'attachment; filename="mhis-stats-collector.zip"',
            );
            res.setHeader('Content-Length', String(zipBuffer.length));
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, no-transform');
            res.setHeader('Pragma', 'no-cache');
            return res.status(200).send(zipBuffer);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/queue', requireAuth, async (req, res) => {
        try {
            const requestedBy =
                req.auth?.id ??
                req.auth?.user?.id ??
                (typeof req.headers['x-user-id'] === 'string' ? req.headers['x-user-id'] : null);
            const result = await handlers.enqueue(req.body, { requestedBy });
            return res.status(201).json(result);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.get('/queue/:queueId', requireAuth, async (req, res) => {
        try {
            const job = await handlers.getQueueJob(req.params.queueId);
            return res.json(job);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.get('/queue/:queueId/files/:slot', requireAuth, async (req, res) => {
        try {
            const file = await handlers.downloadStatsFile(req.params.queueId, req.params.slot);
            const mimeType = file.fileName.endsWith('.xls')
                ? 'application/vnd.ms-excel'
                : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            res.setHeader('Content-Type', mimeType);
            res.setHeader(
                'Content-Disposition',
                `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
            );
            res.setHeader('Content-Length', String(file.buffer.length));
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Mhis-File-Sha256', file.sha256);
            return res.status(200).send(file.buffer);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/queue/:queueId/cancel', requireAuth, async (req, res) => {
        try {
            await handlers.cancel(req.params.queueId);
            return res.json({ ok: true });
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/rows/retry', requireAuth, async (req, res) => {
        try {
            const result = await handlers.retry(req.body);
            return res.json(result);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/rows/resolve-uncertain', requireAuth, async (req, res) => {
        try {
            await handlers.resolveUncertain(req.body);
            return res.json({ ok: true });
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.get('/status', requireAuth, async (_req, res) => {
        try {
            const summary = await handlers.getStatus();
            return res.json(summary);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/agent/pop', requireAgentAuth, async (_req, res) => {
        try {
            const popped = await handlers.agentPop();
            return res.json({ item: popped });
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/agent/upload', requireAgentAuth, rawUploadParser, async (req, res) => {
        try {
            let uploadParams;
            if (Buffer.isBuffer(req.body)) {
                uploadParams = {
                    queueId: String(req.query.queueId ?? req.headers['x-mhis-queue-id'] ?? '').trim(),
                    reportToken: String(
                        req.query.reportToken ?? req.headers['x-mhis-report-token'] ?? '',
                    ).trim(),
                    slot: req.query.slot
                        ? String(req.query.slot)
                        : safeDecodeHeader(req.headers['x-mhis-slot']),
                    fileName: req.query.fileName
                        ? String(req.query.fileName)
                        : safeDecodeHeader(req.headers['x-mhis-filename']),
                    fileBuffer: req.body,
                };
            } else if (req.body && typeof req.body === 'object') {
                uploadParams = {
                    queueId: req.body.queueId,
                    reportToken: req.body.reportToken,
                    slot: req.body.slot,
                    fileName: req.body.fileName,
                    fileBuffer: decodeStrictBase64ToBuffer(req.body.contentBase64),
                };
            } else {
                throw new HttpError(400, 'EMPTY_FILE', '업로드 파일 내용이 비어 있습니다.');
            }

            const result = await handlers.agentUpload(uploadParams);
            return res.status(200).json(result);
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/agent/report', requireAgentAuth, async (req, res) => {
        try {
            const out = await handlers.agentReport(req.body);
            if (out && typeof out === 'object') {
                return res.json({ ok: true, job: out });
            }
            return res.json({ ok: true });
        } catch (err) {
            return sendError(res, err);
        }
    });

    router.post('/agent/heartbeat', requireAgentAuth, (req, res) => {
        try {
            const out = handlers.agentHeartbeat(req.body);
            return res.json(out);
        } catch (err) {
            return sendError(res, err);
        }
    });

    return router;
}
