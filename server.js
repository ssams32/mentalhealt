/*
 * Copyright (c) 2026 이천시정신건강복지센터. All Rights Reserved.
 * 의뢰관리 전용 의뢰관리시스템 백엔드 서버
 */
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { fileURLToPath } from 'url';

// --- Track A1 & A2: Authentication & Authorization Modules ---
import { SessionRepository } from './server/auth/sessionRepository.js';
import { AuthService } from './server/auth/authService.js';
import { createAuthMiddleware } from './server/auth/authMiddleware.js';
import { createAuthRouter } from './server/auth/authRouter.js';
import { verifyStateChangingOrigin } from './server/auth/csrfProtection.js';
import { hashPassword, verifyPassword, withHashedPassword } from './server/auth/passwordHash.js';
import { isPlaceholderInitPassword, validatePasswordPolicy } from './server/auth/passwordPolicy.js';
import { createCorsOptions } from './server/config/corsPolicy.js';
import { getEffectiveVoiceCapabilities, hasOnlineSurveyAccess, isPermissionFlagGranted } from './server/permissions/voiceCapabilities.js';
import { createReferralMutationEngine, restoreCacheInPlace } from './server/referralMutationEngine.js';
import { createActivityLog, referralChangeEntries } from './server/activity/activityLog.js';
import { requireVoiceCapability, requireRole } from './server/permissions/permissionMiddleware.js';
import { filterAnalysisForUser, mergeAnalysisComments, validateIncomingCaseAnalysis } from './server/caseAnalysisFilter.js';

// --- Track A7 & Voice Management: Authenticated Audio Streaming & Call Management ---
import { VoiceCallRepository, createVoiceCallRouter } from './server/voice-calls/index.js';
import {
    PrivateAudioAccessService,
    AuditEventSink,
    createAudioStreamingRouter
} from './server/audio-streaming/index.js';

import {
    parseVoiceAccessConfig,
    validateVoiceAccessConfig,
    VoiceAccessRepository,
    VoiceAccessAuthorizer,
    GRANT_STATUS,
    buildDefaultGrantForUser,
} from './server/voice-access/index.js';

// --- Track B: Internal Survey Administration & Import ---
import {
    SurveyKeyProvider,
    SurveyDecryptionService,
    SurveyPayloadValidator,
    SurveyImportRepository,
    SurveyImportService,
    SurveyAssignmentRepository,
    SurveyExportService,
    SurveyReportGenerator,
    SurveyReferralService,
    TrackAClient,
    createSurveyImportRouter,
    MockTrackAApi,
    validateTrackABaseUrl,
    SurveyAutoImportScheduler
} from './server/survey/index.js';

// --- Track C: External Homepage API Engine ---
import { createExternalApiEngine, startExternalApiEngine } from './server/external-api/index.js';
import { createMailIntake } from './server/mail-intake/index.js';
import { previewHangulDocument } from './server/mail-intake/documentParser.js';
import { createBoundedPreviewCache } from './server/mail-intake/previewCache.js';
import { notifyCriEscalations } from './server/referrals/criEscalation.js';
import { createIntakeAssignment } from './server/intake-assignment/index.js';
import { createCaseMeetingReports } from './server/reports/caseMeetingReports.js';

// --- In-App Internal Notifications ---
import {
    InternalNotificationRepository,
    createNotificationRouter
} from './server/notifications/index.js';
import { getNextKstPurgeTime, canAccessReferralAttachment } from './server/survey/kstUtils.js';
import { wrapAsyncTarget, safeDecodeURIComponent } from './server/http/asyncRouter.js';
import {
    todayKst,
    resolveReferralRefNoYearYY,
    toKstDateString,
    classifyReferralPath,
    isWebsiteReferralItem,
    isSuicideMailCandidateItem,
    isSpamReferralProbe,
} from './shared/referralDomain.js';

// --- Backup Targets: 데이터 관리에서 백업 대상 지정 + 실행 ---
import { createBackupService, createBackupRouter, getBackupTargetsFromEnv } from './server/backup/index.js';
// --- Stage 1: JSON 자산관리 (server/assets) ---
import { createAssetRouter, createPhotoStore } from './server/assets/index.js';
import { createSoftwareRouter } from './server/software/softwareRouter.js';
import { createMhisTransferSystem } from './server/mhis/index.js';
import { createMhisRouter } from './server/mhis/mhisRouter.js';
import { inTeam } from './server/referrals/teamFilter.js';
import {
    authorizeReferralRead,
    isOnlineSurveyRecord,
    isUnregisteredSurveyDraft,
    resolveStaffIdForAssignee,
} from './server/referrals/referralAccess.js';
import { mutatePendingReferrals } from './server/referrals/pendingReferralsMutex.js';
import { setBranchTeamSource, setOrgSettingsSource } from './server/permissions/canonicalDepartment.js';
import { TEAM_NAME_FIELDS, renameTeamsIn, teamRenamesOf, renameSettingsFields, renameIntakeAssignmentSettings } from './server/settings/teamRename.js';
import { withReportGroups, reportGroupsError } from './server/settings/reportGroups.js';
import { validateNotificationEmail } from './shared/notificationEmail.js';
import {
    DESTROYED_PII_FIELDS,
    INVALID_SUICIDE_ASSIGNEE_MESSAGE,
    applyAutomaticSuicideClosedDate,
    canReverseDestroyedSuicideStatus,
    canViewSuicideOverview,
    isEligibleSuicideAssigneeName,
    isLegacyPicNameRecord,
    maskDestroyedSuicideRecordForExport,
    migrateLegacySuicidePicFields,
    normalizeAnonymizeDestroyedSuicide,
    shouldMaskDestroyedSuicideRecord,
} from './shared/suicideAccess.js';
import { createSuicideShareRouter } from './server/suicide-share/suicideShareRouter.js';
import { syncWatchtowerNotifyEnvFile } from './server/settings/watchtowerNotify.js';
import { createWatchtowerUpdateRouter } from './server/system/watchtowerUpdate.js';
import { createOcroMiddleware } from './server/ocro/ocroRouter.js';
import { createOcroFeedbackRouter, validateOcroFeedbackUrl } from './server/ocro/ocroFeedbackRouter.js';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Auto-load .env if available in Node 20+
try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
        process.loadEnvFile(envPath);
    }
} catch (ignore) {}

const app = express();
wrapAsyncTarget(app);

process.on('unhandledRejection', (reason) => {
    console.error('❌ [UNHANDLED_REJECTION]:', reason && reason.stack ? reason.stack : reason);
});
// [포트 설정] 프론트엔드 8888, 백엔드 8889 체계 확정
const PORT = process.env.PORT || 8889;
const SERVER_VERSION = '3.1.2';
const START_TIME = new Date().toISOString();
const OPTIMIZATION_VERSION = 'v5.5.2-strict';
const ISP_POLICY_VERSION = 'isp-policy-v8-actual-intervention-total';
const ANALYSIS_CACHE_VERSION = 'v3.1.3';

// [Health Check] For Docker/NAS health checks
app.get('/api/health', (req, res) => {
    res.json({
        success: true,
        status: 'ok',
        service: 'icheon-center-backend',
        port: PORT,
        startedAt: START_TIME,
        optimizationVersion: OPTIMIZATION_VERSION,
        uptime: process.uptime(),
        version: SERVER_VERSION,
        timestamp: new Date().toISOString()
    });
});

// Middleware
// [성능 개선] Gzip/Deflate 네트워크 압축 (4MB JSON -> 300KB로 10배 이상 압축 전송)
// [무결성 하드닝] A7: Range 스트리밍 및 바이너리 오디오는 압축(Content-Encoding 변조) 제외
app.use(compression({
    filter: (req, res) => {
        const reqUrl = req.originalUrl || req.url || req.path || '';
        if ((req.path && req.path.includes('/audio')) || /^\/ocro(?:\/|\?|$)/.test(reqUrl)) {
            return false;
        }
        const cacheControl = res.getHeader('Cache-Control');
        if (typeof cacheControl === 'string' && /no-transform/i.test(cacheControl)) {
            return false;
        }
        return compression.filter(req, res);
    }
}));
app.use(cors(createCorsOptions()));
app.use('/api', verifyStateChangingOrigin);
app.use(express.json({ limit: '200mb' }));

const SERVER_ERROR_MESSAGE = '서버에서 처리하지 못했습니다. 잠시 후 다시 시도하고, 계속되면 관리자에게 알려 주세요.';

// 500 responses keep their error code for the screen but never expose internal error text (paths, stack hints);
// the original message goes to the server log instead.
app.use((req, res, next) => {
    const sendJson = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode === 500 && body && typeof body === 'object') {
            const original = body.error?.message || body.error || body.message;
            console.error(`[500] ${req.method} ${req.originalUrl}:`, original);
            const sanitized = { ...body };
            if (typeof sanitized.error === 'string') sanitized.error = SERVER_ERROR_MESSAGE;
            if (sanitized.error && typeof sanitized.error === 'object') sanitized.error = { ...sanitized.error, message: SERVER_ERROR_MESSAGE };
            if (typeof sanitized.message === 'string') sanitized.message = SERVER_ERROR_MESSAGE;
            delete sanitized.details;
            delete sanitized.stack;
            return sendJson(sanitized);
        }
        return sendJson(body);
    };
    next();
});

// Serve built frontend (Priority: root dist > upload/imhc/dist)
const FRONTEND_DIST = process.env.FRONTEND_DIST ||
    (fs.existsSync(path.join(__dirname, 'dist')) ? path.join(__dirname, 'dist') : path.join(__dirname, 'upload', 'imhc', 'dist'));

const frontendStaticMiddleware = express.static(FRONTEND_DIST, {
    setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
});
app.use((req, res, next) => {
    if (/^\/ocro(?:\/|\?|$)/.test(req.originalUrl || req.url || '')) {
        return next();
    }
    return frontendStaticMiddleware(req, res, next);
});

// Global Request Logger
app.use((req, res, next) => {
    console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
    next();
});

// Error handling middleware for catch-all
app.use((err, req, res, next) => {
    if (err && (err.status === 413 || err.type === 'entity.too.large')) {
        return res.status(413).json({
            success: false,
            code: 'PAYLOAD_TOO_LARGE',
            error: '업로드 데이터가 허용 크기를 초과했습니다.'
        });
    }
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        console.error('❌ [JSON PARSE ERROR]:', err.message);
        return res.status(400).json({
            error: {
                code: 'INVALID_JSON',
                message: '잘못된 JSON 형식입니다.'
            }
        });
    }
    console.error('❌ [SERVER ERROR]:', err.stack);
    res.status(500).json({ success: false, error: "Internal Server Error", message: err.message });
});

// ==========================================
// 1. Explicit Mode Resolution (Default: 'mock')
// ==========================================
const rawSurveyTrackAMode = (process.env.SURVEY_TRACK_A_MODE || 'mock').trim().toLowerCase();
const VALID_SURVEY_TRACK_A_MODES = ['mock', 'staging', 'production'];
if (!VALID_SURVEY_TRACK_A_MODES.includes(rawSurveyTrackAMode)) {
    console.error(`❌ [FATAL_CONFIG_ERROR] Invalid SURVEY_TRACK_A_MODE: "${process.env.SURVEY_TRACK_A_MODE}". Must be one of: 'mock', 'staging', 'production'.`);
    throw new Error(`[FATAL] Invalid SURVEY_TRACK_A_MODE: "${process.env.SURVEY_TRACK_A_MODE}". Must be 'mock', 'staging', or 'production'.`);
}
const surveyTrackAMode = rawSurveyTrackAMode;

// Physical separation of data directories by execution mode
const BASE_DATA_ROOT = path.join(__dirname, 'app', 'data');
const BASE_ATTACHMENTS_ROOT = path.resolve(__dirname, 'docker', 'Data', 'attachments');

const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(BASE_DATA_ROOT, surveyTrackAMode);

const ATTACHMENTS_DIR = process.env.ATTACHMENTS_DIR
    ? path.resolve(process.env.ATTACHMENTS_DIR)
    : path.join(BASE_ATTACHMENTS_ROOT, surveyTrackAMode);

// Isolation safety enforcement: Staging mode must NEVER open or point to production data/attachments!
if (surveyTrackAMode === 'staging') {
    const normDataDir = DATA_DIR.replace(/\\/g, '/').toLowerCase();
    const normAttDir = ATTACHMENTS_DIR.replace(/\\/g, '/').toLowerCase();
    if (normDataDir.includes('/production') || normAttDir.includes('/production')) {
        throw new Error('[FATAL_ISOLATION_ERROR] Staging mode must never open production JSON data files or attachment directories.');
    }
}

console.log('==========================================');
console.log('🚀 [SERVER STARTUP]');
console.log('🔒 SURVEY_TRACK_A_MODE:', surveyTrackAMode);
console.log('📂 DATA_DIR:', DATA_DIR);
console.log('📂 ATTACHMENTS_DIR:', ATTACHMENTS_DIR);
console.log('🔗 ABSOLUTE_PATH:', path.resolve(DATA_DIR));
console.log('==========================================');

if (!fs.existsSync(DATA_DIR)) {
    console.log('⚠️ [SYSTEM] DATA_DIR not found, creating:', DATA_DIR);
    fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(ATTACHMENTS_DIR)) {
    fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
}

// Bootstrap initial users and data for mock mode if newly initialized
const usersJsonPath = path.join(DATA_DIR, 'Users.json');
const rootUsersJsonPath = path.join(BASE_DATA_ROOT, 'Users.json');
if (!fs.existsSync(usersJsonPath) && fs.existsSync(rootUsersJsonPath) && surveyTrackAMode === 'mock') {
    try {
        fs.copyFileSync(rootUsersJsonPath, usersJsonPath);
        console.log(`📋 [SYSTEM] Bootstrapped baseline Users.json for ${surveyTrackAMode} environment.`);
    } catch (ignore) {}
}

// ==========================================
// 💾 IN-MEMORY CACHE & ASYNC PERSISTENCE
// ==========================================

const memoryCache = {};
const committedSnapshots = {};
const saveQueue = {};

const restoreValueInPlace = (target, snapshot) => {
    if (!target || typeof target !== 'object' || !snapshot || typeof snapshot !== 'object') return;
    if (Array.isArray(target) && Array.isArray(snapshot)) {
        target.length = 0;
        for (let i = 0; i < snapshot.length; i++) {
            target.push(snapshot[i]);
        }
    } else if (!Array.isArray(target) && !Array.isArray(snapshot)) {
        for (const k of Object.keys(target)) {
            delete target[k];
        }
        Object.assign(target, snapshot);
    }
};

const getData = (filename, defaultValue = []) => {
    if (Object.prototype.hasOwnProperty.call(memoryCache, filename)) {
        return memoryCache[filename];
    }

    const filePath = path.join(DATA_DIR, `${filename}.json`);
    if (fs.existsSync(filePath)) {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            if (content.trim() === '') {
                 if (['Referrals', 'Users', 'SuicideAttempters'].includes(filename)) {
                     console.error(`❌ [CRITICAL ERROR] ${filename}.json is empty on disk — refusing to treat it as an empty dataset.`);
                     throw new Error(`Data Corruption Detected in ${filename}.json (empty file). Restore from backups before continuing.`);
                 }
                 console.warn(`⚠️ [SERVER] ${filename}.json is empty on disk.`);
                 const fallbackClone = structuredClone(defaultValue);
                 committedSnapshots[filename] = structuredClone(fallbackClone);
                 memoryCache[filename] = fallbackClone;
                 return memoryCache[filename];
            }
            const data = JSON.parse(content);
            committedSnapshots[filename] = structuredClone(data);
            memoryCache[filename] = data;

            if (Array.isArray(data) && data.length > 0) {
                const lastItem = data[data.length - 1];
                console.log(`✅ [LOAD] ${filename}.json: ${data.length} items loaded.`);
                if (lastItem.requestDate && lastItem.requestDate.includes('2026-05')) {
                    console.log('✅ [CONFIRMED] Latest May data is present in the loaded file.');
                }
            }

            return memoryCache[filename];
        } catch (e) {
            console.error(`❌ [CRITICAL ERROR] Failed to parse ${filename}.json:`, e);
            throw new Error(`Data Corruption Detected in ${filename}.json. Manual intervention required.`);
        }
    }

    memoryCache[filename] = structuredClone(defaultValue);
    return memoryCache[filename];
};

// In-Memory Idempotency Store for mutations
const idempotencyStore = new Map();
const cleanIdempotencyStore = () => {
    if (idempotencyStore.size > 2000) {
        const keys = Array.from(idempotencyStore.keys()).slice(0, 500);
        keys.forEach(k => idempotencyStore.delete(k));
    }
};

const hashPayload = (obj) => {
    return crypto.createHash('sha256').update(JSON.stringify(obj || {})).digest('hex');
};

const TEAM_CODES = {
    '정신건강증진팀': 'HB',
    '예방관리팀': 'YP',
    '중독관리팀': 'JD',
    '지역복지팀': 'ET',
    '기획홍보팀': 'GH',
    '아동청소년팀': 'AD',
    '위기관리팀': 'WG',
    '남부분소': 'NB',
    '증진팀': 'JJ',
    '회복팀': 'HB',
    '자살예방센터': 'JY',
    '아동청소년': 'AC'
};

// Helper: Create a backup of a file before overwriting
const PRE_SAVE_BACKUP_MIN_INTERVAL_MS = 60 * 1000;
const lastPreSaveBackupAt = {};

const createBackup = async (filename, { force = false } = {}) => {
    const sourcePath = path.join(DATA_DIR, `${filename}.json`);
    if (!fs.existsSync(sourcePath)) {
        return;
    }

    const nowMs = Date.now();
    if (!force && lastPreSaveBackupAt[filename] && nowMs - lastPreSaveBackupAt[filename] < PRE_SAVE_BACKUP_MIN_INTERVAL_MS) {
        return;
    }
    lastPreSaveBackupAt[filename] = nowMs;
    const backupDir = path.join(DATA_DIR, 'backups', todayKst());
    if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
    }

    const backupPath = path.join(backupDir, `${filename}_${Date.now()}.json.bak`);

    try {
        await fs.promises.copyFile(sourcePath, backupPath);
        const parentDir = path.join(DATA_DIR, 'backups');
        const folders = fs.readdirSync(parentDir).sort();
        if (folders.length > 7) {
            for (let i = 0; i < folders.length - 7; i++) {
                const oldDir = path.join(parentDir, folders[i]);
                fs.rmSync(oldDir, { recursive: true, force: true });
            }
        }
    } catch (e) {
        console.error(`Backup failed for ${filename}:`, e);
    }
};

const fileLocks = {};
const writeGenerations = {};

const persistData = async (filename, data) => {
    const incomingSnapshot = structuredClone(data);
    const generation = (writeGenerations[filename] || 0) + 1;
    writeGenerations[filename] = generation;
    memoryCache[filename] = data;

    if (!fileLocks[filename]) {
        fileLocks[filename] = Promise.resolve();
    }

    const currentLock = fileLocks[filename];
    const writeOperation = async () => {
        if (
            filename.startsWith('Budget') ||
            filename.startsWith('Asset_') ||
            filename === 'Referrals' ||
            filename === 'SuicideAttempters' ||
            filename === 'Users' ||
            filename === 'GlobalCaseAnalysis' ||
            filename === 'CaseAnalysisSavedResults'
        ) {
            try {
                await createBackup(filename);
            } catch (e) {
                console.error(`Pre-save backup failed: ${e}`);
            }
        }
        const filePath = path.join(DATA_DIR, `${filename}.json`);
        const dataToSave = JSON.stringify(incomingSnapshot, null, 2);
        let retries = 3;
        let lastErr = null;

        for (let i = 0; i < retries; i++) {
            const tempPath = `${filePath}.tmp.${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            try {
                const fh = await fs.promises.open(tempPath, 'w');
                try {
                    await fh.writeFile(dataToSave, 'utf8');
                    await fh.sync();
                } finally {
                    await fh.close();
                }
                const written = await fs.promises.readFile(tempPath, 'utf8');
                if (!written || written.length === 0) throw new Error("Empty file write detected");
                JSON.parse(written);
                await fs.promises.rename(tempPath, filePath);
                committedSnapshots[filename] = structuredClone(incomingSnapshot);
                if (writeGenerations[filename] === generation) {
                    memoryCache[filename] = structuredClone(incomingSnapshot);
                }
                return true;
            } catch (e) {
                lastErr = e;
                console.error(`Attempt ${i + 1} failed saving to ${filePath}:`, e.message);
                if (fs.existsSync(tempPath)) {
                    try { await fs.promises.unlink(tempPath); } catch (ignore) { }
                }
                if (i < retries - 1) {
                    await new Promise(r => setTimeout(r, Math.pow(2, i) * 100));
                }
            }
        }
        if (writeGenerations[filename] === generation) {
            const hasCommitted = Object.prototype.hasOwnProperty.call(committedSnapshots, filename);
            if (hasCommitted) {
                const rollbackSnapshot = structuredClone(committedSnapshots[filename]);
                restoreValueInPlace(data, rollbackSnapshot);
                memoryCache[filename] = structuredClone(committedSnapshots[filename]);
            } else {
                delete memoryCache[filename];
            }
        }
        throw lastErr || new Error(`Failed to persist ${filename} after ${retries} attempts`);
    };

    const nextLock = currentLock.then(writeOperation, writeOperation);
    fileLocks[filename] = nextLock;
    return nextLock;
};

// Legacy compatibility wrapper: triggers async save
const saveData = (filename, data) => {
    persistData(filename, data).catch(e => {
        console.error(`Async save failed for ${filename}:`, e);
    });
    return true;
};

// ==========================================
// 🛡️ REFERRALS INTEGRITY GUARD & CONCURRENCY CONTROL (F1, F5, F6)
// Scope: Strictly single Node.js process. Does not coordinate across multiple instances.
// ==========================================

const MAX_NOTE_CONTENT_LENGTH = 100000; // 100,000 characters
const MAX_NOTES_COUNT = 1000;           // 1,000 notes per record

const validateNotes = (notes) => {
    if (notes === undefined || notes === null) return { valid: true };
    if (!Array.isArray(notes)) {
        return { valid: false, error: 'notes는 배열이어야 합니다.' };
    }
    if (notes.length > MAX_NOTES_COUNT) {
        return { valid: false, error: `notes 개수가 최대 허용치(${MAX_NOTES_COUNT}개)를 초과했습니다.` };
    }
    for (let i = 0; i < notes.length; i++) {
        const item = notes[i];
        if (item && typeof item === 'object') {
            if (typeof item.content === 'string' && item.content.length > MAX_NOTE_CONTENT_LENGTH) {
                return { valid: false, error: `note 내용 길이가 최대 허용치(${MAX_NOTE_CONTENT_LENGTH}자)를 초과했습니다.` };
            }
        }
    }
    return { valid: true };
};

const isStoredOnDisk = (attachment) =>
    typeof attachment?.url === 'string' && attachment.url.startsWith('/attachments/');

const withoutStoredFileContent = (attachments) => Array.isArray(attachments)
    ? attachments.map(a => (a && a.content && isStoredOnDisk(a) ? (({ content, ...rest }) => rest)(a) : a))
    : attachments;

const referralAuditLogger = async (entry = {}) => {
    try {
        const auditEntry = {
            id: `audit_referral_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            category: 'referrals',
            actorType: 'user',
            actorUserId: String(entry.actorUserId || 'system'),
            targetId: String(entry.targetId || '-'), // Stable ID or count:N ONLY, Zero PII
            action: String(entry.action || 'REFERRAL_EVENT'),
            timestamp: new Date().toISOString(),
            result: entry.result || 'SUCCESS',
            reasonCode: entry.reasonCode || null
        };
        const currentLogs = getData('AuditEntries', []);
        currentLogs.push(auditEntry);
        if (currentLogs.length > 5000) currentLogs.shift();
        await persistData('AuditEntries', currentLogs);
    } catch (ignore) {}
};

// Allowlist for PUT /api/referrals (F3): Only approved mutable fields are merged
const REFERRAL_ALLOWLIST = new Set([
    // Demographics & Request details
    'name', 'phone', 'gender', 'age', 'birthDate', 'address', 'team', 'subTeam',
    'assignee', 'assignedStaffId', 'assignedUserId', 'requestDate', 'referralPath',
    'requestAgency', 'requestorName', 'requesterName', 'agency', 'agencyPhone',
    'requesterPhone', 'requesterFax', 'requesterEmail',
    // Clinical & Action Status
    'diagnosisProtectionRequest', 'writtenRequest', 'phoneRequest', 'diagnosisName',
    'interventionContent', 'actionResult', 'closureStatus', 'registrationStatus',
    'policeIntervention', 'criLevel', 'region', 'reply', 'replyStatus',
    'isUnregistered', 'isWebsiteReferral', 'referralStatus', 'nextContactDate',
    'suicideCategory', 'suicideRiskLevel', 'suicideLinkagePath',
    // Guardian & Consent
    'medicalInsurance', 'disabilityStatus', 'guardianPresence', 'guardianName',
    'guardianRelation', 'guardianPhone', 'guardianNotes', 'consentToReferral',
    'consentNotes', 'problem', 'reason',
    // Attachments & Notes
    'attachments', 'officialDoc', 'notes', 'latestNote', 'latestNoteDate',
    // Website Integration Metadata
    'isSeen', 'websiteReferralSeenAt', 'externalReceivedAt',
    'firstScrapedAt', 'lastSyncedAt',
    // MHIS Transfer Immutable Time & Cross-Ledger Link Fields
    'counselingTime', 'counselingDurationMinutes', 'sourceSaUid'
]);

const SUICIDE_ATTEMPTER_ALLOWLIST = new Set([
    'sn',
    'requestAgency',
    'requesterInfo',
    'remarks',
    'pic',
    'name',
    'receiptDate',
    'gender',
    'birthDate',
    'age',
    'notes',
    'infoTarget',
    'processingStatus',
    'disposalReason',
    'interventionStatus',
    'registrationStatus',
    'region',
    'team',
    'assignee',
    'attachments',
    'phoneNumber',
    'address',
    'privacyAcquisitionDate',
    'nextContactDate',
    'closedDate',
    'absenceStartDate',
    'absenceTargetCount',
    'absenceCompletedCount',
    'absencePeriodDays',
    'disposalProofMethods',
    'disposalProofOther',
    'suicideRiskLevel',
    'suicideLinkagePath',
    'counselingTime',
    'counselingDurationMinutes',
    'sourcePendingId',
    'externalIdx',
    'createdAt',
]);

const SUICIDE_TRANSIENT_SUMMARY_KEYS = new Set([
    '_isSummary',
    'noteCount',
    'attachmentCount',
    'latestNote',
    'latestNoteAuthor',
    'latestNoteDate',
    'allowEmptyNotes',
]);

function sanitizeSuicideAttempterFields(raw, { keepTransientSummaryKeys = false, keepUid = false } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
        if (val === undefined) continue;
        if (keepUid && key === 'uid') {
            out[key] = val;
            continue;
        }
        if (SUICIDE_ATTEMPTER_ALLOWLIST.has(key)) {
            out[key] = val;
            continue;
        }
        if (keepTransientSummaryKeys && SUICIDE_TRANSIENT_SUMMARY_KEYS.has(key)) {
            out[key] = val;
        }
    }
    return out;
}

let suicideRegistrationQueue = Promise.resolve();
const suicideLockStorage = new AsyncLocalStorage();

const runWithSuicideLock = async (task) => {
    if (suicideLockStorage.getStore() === true) {
        return task();
    }
    const previous = suicideRegistrationQueue;
    let release;
    suicideRegistrationQueue = new Promise((resolve) => {
        release = resolve;
    });
    await previous;
    try {
        return await suicideLockStorage.run(true, task);
    } finally {
        release();
    }
};

const suicideRegistrationLock = (req, res, next) => {
    if (suicideLockStorage.getStore() === true) {
        return next();
    }
    const previous = suicideRegistrationQueue;
    let release;
    suicideRegistrationQueue = new Promise((resolve) => {
        release = resolve;
    });
    let released = false;
    const releaseOnce = () => {
        if (released) return;
        released = true;
        release();
    };
    previous.then(() => {
        res.once('finish', releaseOnce);
        res.once('close', releaseOnce);
        suicideLockStorage.run(true, () => next());
    });
};

// Immutable identifier contract for PUT /api/referrals/:id (MAJOR-3).
// These four identifiers can never be changed via PUT. Any payload value that is
// semantically different from the stored value is rejected with an explicit 400
// (uniform contract for all four). Same-value input is accepted as a no-op.
const IMMUTABLE_IDENTIFIERS = [
    { key: 'referralId', code: 'REFERRAL_ID_CHANGE_NOT_ALLOWED' },
    { key: 'refNo', code: 'REFNO_CHANGE_NOT_ALLOWED' },
    { key: 'sourceSubmissionId', code: 'SOURCE_SUBMISSION_ID_CHANGE_NOT_ALLOWED' },
    { key: 'externalReferralId', code: 'EXTERNAL_REFERRAL_ID_CHANGE_NOT_ALLOWED' },
    { key: 'sourceSaUid', code: 'SOURCE_SA_UID_CHANGE_NOT_ALLOWED' }
];

// Semantic identifier equality: null/undefined/'' all mean "absent".
// Object/array payloads are never valid identifier values.
const isSameIdentifierValue = (incoming, current) => {
    if (incoming === current) return true;
    if ((incoming !== null && typeof incoming === 'object') ||
        (current !== null && typeof current === 'object')) return false;
    const norm = (v) => (v === undefined || v === null) ? '' : String(v);
    return norm(incoming) === norm(current);
};

/**
 * Referrals mutation entry point (production).
 * The engine implementation lives in ./server/referralMutationEngine.js (extracted
 * verbatim so test harnesses can drive it directly without the HTTP server).
 * Behavior is identical: same mutex, snapshot, verification, rollback, persist.
 */
const activityLog = createActivityLog({ getData, persistData });
const { mutateReferrals } = createReferralMutationEngine({
    getData,
    persistData,
    referralAuditLogger,
    onCommitted: async ({ actorUserId, before, after }) => {
        await activityLog.record(actorUserId, referralChangeEntries(before, after));
        await notifyCriEscalations({
            before,
            after,
            actorUserId,
            users: getData('Users', []),
            branchTeam: getOrgSettings().subTeamParent,
            notificationRepository: internalNotificationRepository,
        });
    },
});
app.use('/api', activityLog.routeRecorder);

// ==========================================
// 🔐 TRACK A1/A2: AUTHENTICATION & SESSIONS
// ==========================================
const sessionRepository = new SessionRepository(getData, persistData);
const authService = new AuthService(sessionRepository, () => getData('Users', []), async (userId, passwordHash) => {
    const users = getData('Users', []);
    const user = users.find(u => u && u.id === userId);
    if (!user) return;
    user.password = passwordHash;
    await persistData('Users', users);
});
const { requireAuth, optionalAuth, requireAdmin } = createAuthMiddleware(authService);
const authRouter = createAuthRouter(authService, requireAuth, {
    recordAccess: (userId, action, details) => activityLog.record(userId, [{ kind: 'access', action, details }]),
    getUserOcroPrefs: () => getData('UserOcroPrefs', {}),
    persistUserOcroPrefs: (prefs) => persistData('UserOcroPrefs', prefs),
    getUsers: () => getData('Users', []),
    // [P0-D2] 최초 관리자 bootstrap — Users.json이 비어있을 때만 login 경유로 생성.
    // 초기 비밀번호는 ADMIN_INIT_PASSWORD 환경변수만 사용 ('1234' 하드코딩 fallback 금지).
    // 미설정 시 fail-closed: 503 반환, 서버는 정상 기동.
    ensureInitialAdmin: async () => {
        const users = getData('Users', []);
        if (users.length > 0) return { created: false };
        const initPassword = process.env.ADMIN_INIT_PASSWORD;
        if (isPlaceholderInitPassword(initPassword)) {
            console.error('[Bootstrap] ADMIN_INIT_PASSWORD 미설정 또는 예시 플레이스홀더 값 — 초기 관리자 생성 불가 (fail-closed)');
            return { blocked: true };
        }
        const adminUser = {
            id: "admin",
            username: "admin",
            name: "시스템관리자",
            password: hashPassword(initPassword),
            role: "admin",
            status: "active",
            team: "증진팀",
            createdDate: todayKst(),
            lastLogin: ""
        };
        try {
            await persistData('Users', [adminUser]);
        } catch (e) {
            console.error('[Bootstrap] 초기 관리자 저장 실패:', e && e.message);
            // fail-closed: persistData는 디스크 쓰기 전에 memoryCache를 갱신하므로,
            // 저장 실패 시 phantom 관리자를 캐시에서도 제거한다. 제거하지 않으면
            // 재시도 로그인이 미저장 관리자를 기준으로 진행하게 된다.
            // 참조 동등성(=== adminUser)으로 우리가 만든 phantom일 때만 제거한다.
            if (getData('Users', [])[0] === adminUser) {
                memoryCache['Users'] = [];
            }
            return { blocked: true, reason: 'PERSIST_FAILED' };
        }
        console.log('[Bootstrap] 초기 관리자 계정 생성됨 (Users 비어있음)');
        return { created: true };
    }
});

app.use('/api/auth', authRouter);

// ==========================================
// 📁 ATTACHMENTS (Protected Internal File Access)
// ==========================================
// [Fix] Legacy URL Rewrite Middleware
app.use('/attachments', (req, res, next) => {
    const url = safeDecodeURIComponent(req.url, null);
    if (url === null) {
        return res.status(400).json({ success: false, error: '잘못된 첨부파일 URL 형식입니다.' });
    }
    if (url.includes('이천센터의뢰관리 파일저장소')) {
        req.url = req.url.replace(/이천센터의뢰관리 파일저장소\/의뢰관리 첨부파일/, 'legacy')
            .replace(/이천센터의뢰관리 파일저장소/, 'legacy');
    }
    next();
});

// Protect /attachments with session authentication and cache prevention
app.use('/attachments', requireAuth, (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
});

// Capability inspection endpoint (Minimal UI helper only; server enforces checks per request)
app.get('/api/auth/capabilities', requireAuth, (req, res) => {
    const caps = getEffectiveVoiceCapabilities(req.auth);
    res.json({ capabilities: caps });
});

// Periodic session cleanup (every 6 hours)
setInterval(() => {
    sessionRepository.cleanupExpiredSessions().catch(err => {
        console.error('Session cleanup error:', err);
    });
}, 6 * 60 * 60 * 1000);

// ==========================================
// 🎧 TRACK A7: AUTHENTICATED AUDIO STREAMING
// ==========================================
const isProduction = process.env.NODE_ENV === 'production';
let privateAudioDir = process.env.PRIVATE_AUDIO_DIR;

if (!privateAudioDir) {
    if (isProduction) {
        console.error('⚠️ [OPERATIONAL WARNING] PRIVATE_AUDIO_DIR is not configured in production. Audio streaming subsystem is DISABLED.');
        privateAudioDir = null;
    } else {
        privateAudioDir = path.resolve(DATA_DIR, '..', 'private-audio');
        if (!fs.existsSync(privateAudioDir)) {
            fs.mkdirSync(privateAudioDir, { recursive: true });
        }
    }
}

const voiceCallRepository = new VoiceCallRepository(getData, persistData);
const privateAudioAccessService = new PrivateAudioAccessService({
    privateAudioRoot: privateAudioDir
});
const audioStreamingAuditSink = new AuditEventSink();

const voiceAccessConfig = parseVoiceAccessConfig(process.env);
const voiceAccessValidation = validateVoiceAccessConfig(voiceAccessConfig);
const voiceAccessSyncRepo = new VoiceAccessRepository({
    dataDir: voiceAccessConfig.dataDir || path.join(DATA_DIR, 'voice-access')
});

const hasVoiceAiAccess = (user) => {
    if (!user) return false;
    const perms = user.permissions;
    if (Array.isArray(perms)) return perms.includes('VOICE_RECORDING_AI_ACCESS') || perms.includes('voiceCalls');
    if (perms && typeof perms === 'object') {
        if (perms.VOICE_RECORDING_AI_ACCESS !== undefined) {
            return isPermissionFlagGranted(perms.VOICE_RECORDING_AI_ACCESS);
        }
        return isPermissionFlagGranted(perms.voiceCalls);
    }
    return false;
};

const syncVoiceAccessGrantForUser = async (targetUser, granted, actorUserId = 'system') => {
    if (!targetUser || !targetUser.id) return;
    try {
        const activeGrant = await voiceAccessSyncRepo.findActiveByUserId(targetUser.id, { includeExpired: true });
        if (granted) {
            const desired = buildDefaultGrantForUser(targetUser, actorUserId);
            if (activeGrant) {
                await voiceAccessSyncRepo.saveGrantAtomic(
                    {
                        ...activeGrant,
                        status: GRANT_STATUS.ACTIVE,
                        capabilities: desired.capabilities,
                        scope: desired.scope,
                        expiresAt: null,
                        reason: 'Synchronized voice access permission',
                    },
                    { expectedVersion: activeGrant.version }
                );
            } else {
                const existingById = await voiceAccessSyncRepo.findById(desired.id);
                if (existingById) {
                    await voiceAccessSyncRepo.saveGrantAtomic(
                        {
                            ...existingById,
                            ...desired,
                            version: existingById.version,
                        },
                        { expectedVersion: existingById.version }
                    );
                } else {
                    await voiceAccessSyncRepo.saveGrantAtomic(desired);
                }
            }
        } else if (activeGrant) {
            await voiceAccessSyncRepo.saveGrantAtomic(
                {
                    ...activeGrant,
                    status: GRANT_STATUS.REVOKED,
                    reason: 'Synchronized voice access revocation',
                },
                { expectedVersion: activeGrant.version }
            );
        }
    } catch (syncErr) {
        console.error('[VOICE_ACCESS_SYNC] Failed to sync VoiceSystemAccessGrants:', syncErr.message);
    }
};

let voiceAccessAuthorizer = null;
if (voiceAccessConfig.enabled && voiceAccessValidation.valid) {
    voiceAccessAuthorizer = new VoiceAccessAuthorizer({
        repository: voiceAccessSyncRepo,
        mode: voiceAccessConfig.mode,
        userLookup: (uid) => getData('Users', []).find(u => u && String(u.id) === String(uid)) || null,
    });
}

const voiceAuditLogger = (entry = {}) => {
    try {
        const auditEntry = {
            id: `audit_voice_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            category: 'voice_ai',
            actorType: 'user',
            actorUserId: String(entry.actorUserId || 'system'),
            targetId: String(entry.targetId || entry.targetUserId || '-'),
            action: String(entry.action || 'VOICE_AI_EVENT'),
            timestamp: new Date().toISOString(),
            result: entry.result || 'SUCCESS',
            reasonCode: entry.reasonCode || null
        };
        console.log(`[VOICE_AUDIT] ${auditEntry.action} actor=${auditEntry.actorUserId} target=${auditEntry.targetId} result=${auditEntry.result}`);
        const currentLogs = getData('AuditEntries', []);
        currentLogs.push(auditEntry);
        if (currentLogs.length > 5000) currentLogs.shift();
        saveData('AuditEntries', currentLogs);
    } catch (ignore) {}
};

const surveyAuditLogger = (entry = {}) => {
    try {
        const auditEntry = {
            id: `audit_survey_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            category: 'online_survey',
            actorType: 'user',
            actorUserId: String(entry.actorUserId || 'system'),
            targetId: String(entry.targetId || entry.targetUserId || '-'),
            action: String(entry.action || 'ONLINE_SURVEY_EVENT'),
            timestamp: new Date().toISOString(),
            result: entry.result || 'SUCCESS',
            reasonCode: entry.reasonCode || null
        };
        console.log(`[SURVEY_AUDIT] ${auditEntry.action} actor=${auditEntry.actorUserId} target=${auditEntry.targetId} result=${auditEntry.result}`);
        const currentLogs = getData('AuditEntries', []);
        currentLogs.push(auditEntry);
        if (currentLogs.length > 5000) currentLogs.shift();
        saveData('AuditEntries', currentLogs);
    } catch (ignore) {}
};

const audioStreamingRouter = createAudioStreamingRouter({
    requireAuth,
    voiceCallRepository,
    privateAudioAccessService,
    auditEventSink: audioStreamingAuditSink,
    voiceAccessAuthorizer
});

const voiceCallRouter = createVoiceCallRouter({
    requireAuth,
    voiceCallRepository,
    privateAudioDir,
    joyCallIncomingDir: process.env.JOYCALL_INCOMING_DIR || (privateAudioDir ? path.resolve(privateAudioDir, '..', 'incoming-voice') : null),
    getData,
    persistData,
    auditLogger: voiceAuditLogger,
    voiceAccessAuthorizer,
    voiceSystemEnabled: Boolean(voiceAccessConfig.enabled && voiceAccessValidation.valid)
});

app.use('/api/voice-calls', audioStreamingRouter);
app.use('/api/voice-calls', voiceCallRouter);

// ==========================================
// 📋 TRACK B: INTERNAL SURVEY IMPORT & MANAGEMENT
// ==========================================
console.log(`🔒 [SURVEY_CONFIG] Active execution mode: SURVEY_TRACK_A_MODE=${surveyTrackAMode}`);

// 2. Production Mode Fail-Closed Validation
if (surveyTrackAMode === 'production') {
    const requiredProductionEnvVars = [
        'TRACK_A_BASE_URL',
        'TRACK_B_SERVICE_SECRET',
        'TRACK_B_WORKER_ID',
        'SURVEY_PRIVATE_KEY_PATH',
        'TRACK_A_REQUEST_TIMEOUT_MS',
        'TRACK_A_MAX_BATCH_SIZE',
        'TRACK_A_DEFAULT_LEASE_SECONDS'
    ];

    const missingVars = requiredProductionEnvVars.filter(varName => !process.env[varName] || !process.env[varName].trim());
    if (missingVars.length > 0) {
        console.error(`❌ [FATAL_CONFIG_ERROR] Production mode requires all mandatory variables. Missing or empty: ${missingVars.join(', ')}`);
        throw new Error(`[FATAL] Missing required production environment variables: ${missingVars.join(', ')}. Server fail-closed.`);
    }

    const rawBatchSizeStr = process.env.TRACK_A_MAX_BATCH_SIZE;
    const trimmedBatchStr = typeof rawBatchSizeStr === 'string' ? rawBatchSizeStr.trim() : '';
    const numBatchSize = Number(trimmedBatchStr);
    const isStrictInteger = trimmedBatchStr !== '' && /^\d+$/.test(trimmedBatchStr) && Number.isInteger(numBatchSize);
    if (!isStrictInteger || numBatchSize < 1 || numBatchSize > 100) {
        console.error(`❌ [FATAL_CONFIG_ERROR] Production mode requires TRACK_A_MAX_BATCH_SIZE to be an integer between 1 and 100.`);
        throw new Error(`[FATAL] Invalid TRACK_A_MAX_BATCH_SIZE in production mode. Must be integer between 1 and 100. Server fail-closed.`);
    }
}

// 3. Staging Mode Validation
if (surveyTrackAMode === 'staging') {
    const requiredStagingEnvVars = [
        'TRACK_A_BASE_URL',
        'TRACK_B_SERVICE_SECRET',
        'TRACK_B_WORKER_ID',
        'SURVEY_PRIVATE_KEY_PATH',
        'TRACK_A_DEFAULT_LEASE_SECONDS'
    ];
    const missingStagingVars = requiredStagingEnvVars.filter(varName => !process.env[varName] || !process.env[varName].trim());
    if (missingStagingVars.length > 0) {
        console.error(`❌ [FATAL_CONFIG_ERROR] Staging mode requires all mandatory variables. Missing or empty: ${missingStagingVars.join(', ')}`);
        throw new Error(`[FATAL] Missing required staging environment variables: ${missingStagingVars.join(', ')}. Server fail-closed.`);
    }

    const leaseSec = Number(process.env.TRACK_A_DEFAULT_LEASE_SECONDS);
    if (isNaN(leaseSec) || leaseSec !== 600) {
        console.error(`❌ [FATAL_CONFIG_ERROR] Staging mode requires TRACK_A_DEFAULT_LEASE_SECONDS=600 (got ${process.env.TRACK_A_DEFAULT_LEASE_SECONDS})`);
        throw new Error(`[FATAL] Staging mode requires TRACK_A_DEFAULT_LEASE_SECONDS=600. Server fail-closed.`);
    }
}

// 4. Key Provider Initialization and Permissions Validation
const surveyPrivateKeyPath = process.env.SURVEY_PRIVATE_KEY_PATH || (surveyTrackAMode === 'mock' ? path.join(__dirname, '.mock_survey_private_key') : null);

const surveyKeyProvider = new SurveyKeyProvider({
    secretPath: surveyPrivateKeyPath
});

if (surveyTrackAMode === 'production' || surveyTrackAMode === 'staging') {
    // Fail closed if key file missing, unreadable, or invalid PEM format. Never fallback to Mock!
    try {
        surveyKeyProvider.validateKeyFilePermissions();
        console.log(`🔑 [SURVEY_CONFIG] Survey private key verified at: ${surveyPrivateKeyPath}`);
    } catch (keyErr) {
        console.error(`❌ [FATAL_KEY_ERROR] ${keyErr.message}`);
        throw new Error(`[FATAL] Survey private key is unavailable or unreadable in ${surveyTrackAMode} mode: ${keyErr.message}. Server fail-closed and will NOT fallback to mock.`);
    }
} else {
    // Mock mode: If secret file does not exist, initialize synthetic test key
    if (!fs.existsSync(surveyKeyProvider.secretPath)) {
        surveyKeyProvider.generateSyntheticTestKey('test_key_v1');
        console.log(`🌱 [SURVEY_CONFIG] Mock mode: initialized in-memory synthetic RSA key (test_key_v1).`);
    }
}

const surveyDecryptionService = new SurveyDecryptionService({
    keyProvider: surveyKeyProvider
});

const surveyPayloadValidator = new SurveyPayloadValidator({
    sbqrApproved: process.env.SBQR_GATE_APPROVED === 'true',
    getCampaign: (code) => surveyRepository.findCampaignByCode(code)
});

const surveyAssignmentRepository = new SurveyAssignmentRepository({
    getData,
    persistData
});

const internalNotificationRepository = new InternalNotificationRepository({
    getData,
    persistData
});

const surveyRepository = new SurveyImportRepository({
    getData,
    persistData,
    assignmentRepository: surveyAssignmentRepository,
    sourceEnvironment: surveyTrackAMode,
    attachmentsDir: ATTACHMENTS_DIR,
    auditLogger: surveyAuditLogger,
    getDefaultRegion: () => getOrgSettings().region
});

// Common parameters
const trackABaseUrl = process.env.TRACK_A_BASE_URL || process.env.TRACK_A_COLLECTION_API_URL;
const trackBServiceSecret = process.env.TRACK_B_SERVICE_SECRET || process.env.TRACK_B_INTERNAL_PULL_TOKEN;
const trackBWorkerId = process.env.TRACK_B_WORKER_ID || (surveyTrackAMode === 'mock' ? 'track-b-mock-worker' : 'track-b-worker-1');
const trackARequestTimeoutMs = Number(process.env.TRACK_A_REQUEST_TIMEOUT_MS) || 10000;
const trackADefaultLeaseSeconds = Number(process.env.TRACK_A_DEFAULT_LEASE_SECONDS) || 600;
let trackAMaxBatchSize = 50;
if (surveyTrackAMode === 'production') {
    trackAMaxBatchSize = Number(process.env.TRACK_A_MAX_BATCH_SIZE.trim());
} else {
    const rawBatchStr = typeof process.env.TRACK_A_MAX_BATCH_SIZE === 'string' ? process.env.TRACK_A_MAX_BATCH_SIZE.trim() : '';
    const parsedBatch = Number(rawBatchStr);
    if (rawBatchStr !== '' && /^\d+$/.test(rawBatchStr) && Number.isInteger(parsedBatch) && parsedBatch >= 1 && parsedBatch <= 100) {
        trackAMaxBatchSize = parsedBatch;
    } else {
        trackAMaxBatchSize = 50;
    }
}

// Validate Track A URL for staging and production
if (surveyTrackAMode === 'staging' || surveyTrackAMode === 'production') {
    try {
        validateTrackABaseUrl(trackABaseUrl, surveyTrackAMode);
        console.log(`🌐 [SURVEY_CONFIG] TRACK_A_BASE_URL validated (${surveyTrackAMode}): ${trackABaseUrl}`);
    } catch (urlErr) {
        console.error(`❌ [FATAL_URL_ERROR] ${urlErr.message}`);
        throw new Error(`[FATAL] Invalid TRACK_A_BASE_URL: ${urlErr.message}. Server fail-closed.`);
    }
}

// 5. Explicit Client Selection strictly controlled by SURVEY_TRACK_A_MODE
let externalSurveyApiClient;
if (surveyTrackAMode === 'mock') {
    externalSurveyApiClient = new MockTrackAApi({
        workerId: trackBWorkerId,
        isProduction: false
    });
    console.log(`🧪 [SURVEY_CONFIG] MockTrackAApi client active (mode=mock).`);
} else {
    // staging or production
    externalSurveyApiClient = new TrackAClient({
        baseUrl: trackABaseUrl,
        serviceSecret: trackBServiceSecret,
        workerId: trackBWorkerId,
        timeoutMs: trackARequestTimeoutMs,
        defaultLeaseSeconds: trackADefaultLeaseSeconds
    });
    console.log(`🌐 [SURVEY_CONFIG] TrackAClient active (mode=${surveyTrackAMode}, url=${trackABaseUrl}, workerId=${trackBWorkerId}, lease=${trackADefaultLeaseSeconds}s).`);
}

const surveyReportGenerator = new SurveyReportGenerator({
    getInstitutionName: () => getOrgSettings().orgName
});
const surveyReferralService = new SurveyReferralService({
    getData,
    persistData,
    attachmentsDir: ATTACHMENTS_DIR,
    reportGenerator: surveyReportGenerator,
    getUsers: () => getData('Users', []),
    teamCodeOf: teamName => getTeamCodeForRefNo(teamName),
    defaultTeam: () => getOrgSettings().teams[0].name,
    sourceEnvironment: surveyTrackAMode,
    mutateReferrals
});

const surveyImportService = new SurveyImportService({
    repository: surveyRepository,
    decryptionService: surveyDecryptionService,
    validator: surveyPayloadValidator,
    externalApiClient: externalSurveyApiClient,
    referralService: surveyReferralService,
    assignmentRepository: surveyAssignmentRepository,
    notificationRepository: internalNotificationRepository,
    workerId: trackBWorkerId,
    defaultLeaseSeconds: trackADefaultLeaseSeconds,
    maxBatchSize: trackAMaxBatchSize,
    sourceEnvironment: surveyTrackAMode
});

const surveyExportService = new SurveyExportService();

const surveyAutoImportScheduler = new SurveyAutoImportScheduler({
    surveyImportService,
    repository: surveyRepository,
    externalApiClient: externalSurveyApiClient,
    keyProvider: surveyKeyProvider,
    auditLogger: surveyAuditLogger
});

const surveyImportRouter = createSurveyImportRouter({
    requireAuth,
    surveyImportService,
    surveyRepository,
    surveyAssignmentRepository,
    notificationRepository: internalNotificationRepository,
    surveyExportService,
    referralService: surveyReferralService,
    autoImportScheduler: surveyAutoImportScheduler,
    getUsers: () => getData('Users', []),
    keyProvider: surveyKeyProvider,
    externalApiClient: externalSurveyApiClient,
    attachmentsDir: ATTACHMENTS_DIR,
    trackABaseUrl,
    trackBServiceSecret,
    trackBWorkerId,
    surveyTrackAMode,
    auditLogger: surveyAuditLogger
});

// Track C: External Homepage API Engine — 엔진 생성
const externalApiEngine = await createExternalApiEngine({
    getData,
    persistData,
    requireAuth,
    requireAdmin,
    auditLogger: referralAuditLogger,
    dataDir: DATA_DIR,
});

const notificationRouter = createNotificationRouter({
    requireAuth,
    notificationRepository: internalNotificationRepository
});

app.use('/api/surveys', surveyImportRouter);
app.use('/api/external-api', externalApiEngine.engineRouter);
const mailIntake = createMailIntake({ dataDir: DATA_DIR, attachmentsDir: ATTACHMENTS_DIR, getData, persistData, requireAuth, requireAdmin });
app.use('/api/mail-intake', mailIntake.router);
app.use('/api/intake-assignment', createIntakeAssignment({
    getData,
    persistData,
    requireAuth,
    requireAdmin,
    getTeams: () => (getOrgSettings().teams || []).map(team => team.name),
    getSuicideAccessScope: () => getOrgSettings().suicideAccessScope,
    notificationRepository: internalNotificationRepository,
}).router);
app.use('/api/notifications', notificationRouter);
app.use('/api/case-meeting-reports', createCaseMeetingReports({ getData, persistData, requireAuth }).router);

// 백업 대상 지정/실행 (대상은 BACKUP_TARGET_N_* 환경변수로만 등록됨)
const backupService = createBackupService({ dataDir: DATA_DIR, attachmentsDir: ATTACHMENTS_DIR, privateAudioDir });
app.use('/api/backup', createBackupRouter({ backupService, requireAdmin }));
app.use('/api/system/manual-update', createWatchtowerUpdateRouter({ requireAdmin }));
app.use('/ocro', createOcroMiddleware({ requireAuth, authService }));
app.use('/api/ocro/feedback', createOcroFeedbackRouter({
    requireAuth,
    getOrgSettings: () => getOrgSettings(),
}));

// Stage 1: JSON 자산관리 API (기존 /api/pcassets와 별개 경로, 기존 라우트 미변경)
const assetRouter = createAssetRouter({ requireAuth, requireAdmin, getData, persistData, photoStore: createPhotoStore(path.join(ATTACHMENTS_DIR, 'asset-photos')) });
app.use('/api/assets-v2', assetRouter);
app.use('/api/software', createSoftwareRouter({ requireAuth, getData, persistData }));

const mhisTransferSystem = createMhisTransferSystem({
    getData,
    persistData,
    mutateReferrals,
    runWithSuicideLock,
    requireAuth,
    requireAdmin,
});
app.use('/api/mhis', mhisTransferSystem.router);
app.use('/api/mhis', createMhisRouter({
    requireAuth,
    requireAdmin,
    getData,
    persistData,
    getBranchTeam: () => getOrgSettings().subTeamParent,
    getSurveySubmissions: () => surveyRepository.getSurveySubmissions(),
    auditLogger: referralAuditLogger,
}));
backupService.startAutoBackupTimer();

// Start autonomous background survey synchronization (60s initial delay, 5m cycle)
surveyAutoImportScheduler.start();

// Track C: External Homepage API Engine — 스케줄러 기동
startExternalApiEngine(externalApiEngine);
mailIntake.start();

// Startup workflow recovery for pending deletions or lease reacquisition
surveyImportService.recoverPendingWorkflows('startup_recovery').catch(err => {
    console.error('⚠️ [SURVEY_STARTUP_RECOVERY_ERROR]:', err.message);
});

// In development/local mock mode, if SurveySubmissions is empty, auto-import seeded synthetic records
// STRICT ENFORCEMENT: Never seed synthetic records in staging or production mode!
if (surveyTrackAMode === 'mock' && process.env.NODE_ENV !== 'production') {
    const existingSubs = surveyRepository.getSurveySubmissions();
    if (existingSubs.length === 0 && typeof externalSurveyApiClient.seedDefaultSyntheticSubmissions === 'function') {
        const pubKey = surveyKeyProvider.getPublicKey ? surveyKeyProvider.getPublicKey('test_key_v1') : '';
        if (pubKey) {
            externalSurveyApiClient.seedDefaultSyntheticSubmissions(pubKey);
            surveyImportService.runManualImport({ actorId: 'system_dev_seed', limit: 10 }).then(async (summary) => {
                console.log(`🌱 [SURVEY_SEED] Auto-imported ${summary.imported} synthetic submissions with draft referrals & PDF reports.`);
                try {
                    await surveyRepository.assignStaff({
                        submissionId: 'sub-demo-002',
                        targetUserId: 'admin',
                        assignedDepartmentId: '증진팀',
                        actorId: 'system',
                        assignmentPriority: 'NORMAL',
                        reason: '신규 접수 배정'
                    });
                    await surveyReferralService.updateReferralAssignee('sub-demo-002', 'admin', '증진팀', 'system', '신규 접수 배정');
                } catch (ignore) {}
            }).catch(e => console.warn('🌱 [SURVEY_SEED] Notice:', e.message));
        }
    }
}


// --- UTILITIES ---
const normalizeMemberRegistrationNo = (raw) => {
    if (raw == null) return '';
    let str = String(raw).trim();
    if (str.includes('.') || str.includes('e')) {
        const num = Number(str);
        if (!isNaN(num)) str = String(BigInt(Math.floor(num)));
    }
    return str.replace(/[^a-zA-Z0-9]/g, '');
};

function normalizeKeyText(value) {
  return String(value ?? '').trim().replace(/\s+/g, '');
}

function buildMemberEvaluationKey(member) {
  const memberId = member?.memberId ?? member?.id;
  if (memberId !== undefined && memberId !== null && String(memberId).trim()) {
    return `id:${String(memberId).trim()}`;
  }

  const reg = normalizeMemberRegistrationNo(
    member?.memberRegistrationNo ??
    member?.registrationNo ??
    member?.memberNo ??
    member?.회원등록번호
  );

  const name = normalizeKeyText(
    member?.memberName ??
    member?.name ??
    member?.clientName ??
    member?.targetName ??
    member?.회원명 ??
    member?.이름
  );

  return `mp:${reg || 'no-reg'}:${name || 'no-name'}`;
}

const normalizePersonName = (value) => {
    if (value == null) return null;
    const text = String(value).trim().replace(/\s+/g, '');
    return text || null;
};

// Trash Auto-Cleanup
const cleanupTrash = () => {
    try {
        const trash = getData('Trash', []);
        if (!trash || trash.length === 0) return;
        const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
        const filtered = trash.filter(item => {
            if (!item.deletedAt) return true;
            return new Date(item.deletedAt).getTime() > thirtyDaysAgo;
        });
        if (filtered.length < trash.length) {
            const purgedCount = trash.length - filtered.length;
            saveData('Trash', filtered);
            referralAuditLogger({
                actorUserId: 'system',
                targetId: `count:${purgedCount}`,
                action: 'TRASH_PURGE',
                result: 'SUCCESS',
                reasonCode: 'RETENTION_EXPIRED'
            });
        }
    } catch (e) {
        console.error('Trash cleanup error:', e);
    }
};

cleanupTrash();
setInterval(cleanupTrash, 24 * 60 * 60 * 1000);

const CASE_ANALYSIS_FILE = 'CaseAnalysisSavedResults';

const normalizeSavedAnalysisList = (raw) => {
    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (Array.isArray(raw?.data)) list = raw.data;
    else if (Array.isArray(raw?.list)) list = raw.list;
    else if (Array.isArray(raw?.value)) list = raw.value;

    return list
        .filter(item => item && (item.id || item._id))
        .map((item, idx) => ({
            id: String(item.id || item._id || `id_${idx}`),
            name: String(item.name || item.title || `저장된 분석 ${idx + 1}`),
            createdAt: String(item.createdAt || item.created_at || new Date().toISOString()),
            data: item.data || {}
        }));
};

// ==========================================
// API ENDPOINTS
// ==========================================

const DEFAULT_ORG_SETTINGS = {
    orgName: '',
    orgShortName: '',
    region: '',
    setupCompleted: false,
    teams: [
        { name: '증진팀', code: 'JJ' },
        { name: '회복팀', code: 'HB' },
        { name: '자살예방센터', code: 'JY' },
        { name: '아동청소년', code: 'AC' },
    ],
    subTeams: [],
    subTeamParent: '',
    regions: [],
    referralPaths: ['가족', '경찰서', '소방', '의료기관', '기타', '본인', '읍면동 행정복지센터', '의뢰기관', '정신보건기관', '보건소', '지역사회복지관', '지인', '게이트키퍼'],
    budgetDocType: 'proposal',
    notificationEmail: '',
    suicideAccessScope: 'suicide_team',
    anonymizeDestroyedSuicide: false,
};

// 신규 설치 vs 기존 운영 판단: 데이터 파일이 하나라도 있으면 기존 운영으로 간주
const hasExistingOrgData = () => {
    try {
        for (const f of ['Referrals', 'Users', 'SuicideAttempters', 'BudgetPlans']) {
            const p = path.join(DATA_DIR, `${f}.json`);
            if (fs.existsSync(p)) {
                const c = fs.readFileSync(p, 'utf8').trim();
                if (c && c !== '[]' && c !== '{}') return true;
            }
        }
    } catch (e) { /* 폴백: 기존 운영으로 간주하지 않음 */ }
    return false;
};

let pendingSettingsSeed = null;

const getOrgSettings = () => {
    const existing = getData('Settings', null);
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        const normalized = withReportGroups(existing);
        return {
            ...normalized,
            budgetDocType: normalized.budgetDocType === 'resolution' ? 'resolution' : 'proposal',
            notificationEmail: typeof normalized.notificationEmail === 'string' ? normalized.notificationEmail.trim() : '',
            ocroFeedbackUrl: typeof normalized.ocroFeedbackUrl === 'string' ? normalized.ocroFeedbackUrl.trim() : '',
            suicideAccessScope: normalized.suicideAccessScope === 'all_staff' ? 'all_staff' : 'suicide_team',
            anonymizeDestroyedSuicide: normalized.anonymizeDestroyedSuicide === true,
        };
    }
    // 깊은 복사로 기본값 공유 참조 방지. 값은 constants.ts와 100% 동일해야 함.
    const copy = JSON.parse(JSON.stringify(DEFAULT_ORG_SETTINGS));
    copy.setupCompleted = hasExistingOrgData();
    const seedPromise = persistData('Settings', copy)
        .catch(e => {
            console.error('Async save failed for Settings:', e);
        })
        .finally(() => {
            if (pendingSettingsSeed === seedPromise) {
                pendingSettingsSeed = null;
            }
        });
    pendingSettingsSeed = seedPromise;
    console.log(`🏢 [SETTINGS] 기본 기관 설정 시드 완료 (setupCompleted=${copy.setupCompleted})`);
    return withReportGroups(copy);
};

setBranchTeamSource(() => getOrgSettings().subTeamParent);
setOrgSettingsSource(() => getOrgSettings());

// refNo용 팀 코드 조회: 설정 → 레거시 TEAM_CODES 맵 → 'ET'
// (시드된 설정의 팀/코드가 기존 TEAM_CODES와 동일하므로 기존 동작과 100% 동일)
const getTeamCodeForRefNo = (teamName) => {
    try {
        const s = getOrgSettings();
        const t = (s.teams || []).find(t => t && t.name === teamName);
        if (t && t.code) return t.code;
    } catch (e) { /* 폴백 */ }
    return (typeof TEAM_CODES !== 'undefined' && TEAM_CODES[teamName]) || 'ET';
};

app.get('/api/settings', optionalAuth, async (req, res) => {
    try {
        const s = getOrgSettings();
        const seedPromise = pendingSettingsSeed;
        if (seedPromise) {
            await seedPromise;
        }
        if (!req.auth || !req.auth.id) {
            return res.json({
                setupCompleted: !!s.setupCompleted,
                orgName: s.orgName || '',
                orgShortName: s.orgShortName || '',
            });
        }
        const ocroFeedbackConfigured = Boolean(s.ocroFeedbackUrl);
        if (req.auth.role === 'admin') {
            return res.json({ ...s, ocroFeedbackConfigured });
        }
        res.json({ ...s, ocroFeedbackUrl: '', ocroFeedbackConfigured });
    } catch (e) {
        console.error('GET /api/settings error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// 설정 수정: 관리자 전용. teams가 비게 되는 변경은 거부 (드롭다운 붕괴 방지)
app.put('/api/settings', requireAdmin, async (req, res) => {
    try {
        const body = req.body || {};
        const current = getOrgSettings();
        if (body.teams !== undefined) {
            if (!Array.isArray(body.teams) || body.teams.length === 0) {
                return res.status(400).json({ success: false, error: '팀은 최소 1개 이상이어야 합니다.' });
            }
            for (const t of body.teams) {
                if (!t || typeof t.name !== 'string' || !t.name.trim() || typeof t.code !== 'string' || !t.code.trim()) {
                    return res.status(400).json({ success: false, error: '팀 이름과 코드는 필수입니다.' });
                }
            }
        }
        if (body.surveyPublicUrl !== undefined) {
            const raw = typeof body.surveyPublicUrl === 'string' ? body.surveyPublicUrl.trim() : null;
            if (raw === null) {
                return res.status(400).json({ success: false, error: '설문 배포 주소 형식이 올바르지 않습니다.' });
            }
            if (raw) {
                let parsed;
                try { parsed = new URL(raw); } catch {
                    return res.status(400).json({ success: false, error: '설문 배포 주소는 https://로 시작하는 전체 주소여야 합니다.' });
                }
                const isLocal = ['localhost', '127.0.0.1'].includes(parsed.hostname);
                if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
                    return res.status(400).json({ success: false, error: '설문 배포 주소는 https://로 시작해야 합니다.' });
                }
            }
            body.surveyPublicUrl = raw;
        }
        if (body.ocroFeedbackUrl !== undefined) {
            const feedbackUrlCheck = validateOcroFeedbackUrl(body.ocroFeedbackUrl);
            if (!feedbackUrlCheck.ok) {
                return res.status(400).json({ success: false, error: feedbackUrlCheck.error });
            }
            body.ocroFeedbackUrl = feedbackUrlCheck.url;
        }
        if (body.homeWorkQueueVisible !== undefined && typeof body.homeWorkQueueVisible !== 'boolean') {
            return res.status(400).json({ success: false, error: '홈 화면 "오늘 할 일" 표시 설정은 켜기 또는 끄기여야 합니다.' });
        }
        if (body.budgetDocType !== undefined && body.budgetDocType !== 'proposal' && body.budgetDocType !== 'resolution') {
            return res.status(400).json({ success: false, error: '예산에 올릴 문서는 품의서(proposal) 또는 결의서(resolution)여야 합니다.' });
        }
        if (body.suicideAccessScope !== undefined && body.suicideAccessScope !== 'suicide_team' && body.suicideAccessScope !== 'all_staff') {
            return res.status(400).json({ success: false, error: '자살시도자 담당 범위는 자살예방팀만(suicide_team) 또는 전 직원(all_staff)이어야 합니다.' });
        }
        if (body.anonymizeDestroyedSuicide !== undefined && typeof body.anonymizeDestroyedSuicide !== 'boolean') {
            return res.status(400).json({ success: false, error: '파기된 자살시도자 익명 처리 설정은 켜기 또는 끄기여야 합니다.' });
        }
        if (body.notificationEmail !== undefined) {
            const emailCheck = validateNotificationEmail(body.notificationEmail);
            if (!emailCheck.ok) {
                return res.status(400).json({ success: false, error: emailCheck.error });
            }
            body.notificationEmail = emailCheck.email;
        }
        if (body.subTeams !== undefined && !Array.isArray(body.subTeams)) {
            return res.status(400).json({ success: false, error: '세부팀 목록 형식이 올바르지 않습니다.' });
        }
        if (body.caseMeetingAutoDetail !== undefined && typeof body.caseMeetingAutoDetail !== 'boolean') {
            return res.status(400).json({ success: false, error: '사례회의 다영역 부서 자동 감지 설정은 켜기 또는 끄기여야 합니다.' });
        }
        if (body.caseMeetingDetailTeams !== undefined) {
            if (!Array.isArray(body.caseMeetingDetailTeams) || body.caseMeetingDetailTeams.some(item => typeof item !== 'string')) {
                return res.status(400).json({ success: false, error: '사례회의 세부 내역 표시 부서 목록 형식이 올바르지 않습니다.' });
            }
            body.caseMeetingDetailTeams = [...new Set(body.caseMeetingDetailTeams.map(item => item.trim()).filter(Boolean))];
        }
        const groupsError = reportGroupsError(body);
        if (groupsError) return res.status(400).json({ success: false, error: groupsError });
        let renames;
        try {
            renames = teamRenamesOf(current, { teams: body.teams || [], subTeams: (body.subTeams || []).filter(row => row && typeof row === 'object') });
        } catch (renameError) {
            return res.status(400).json({ success: false, error: renameError.message });
        }
        if (body.teams !== undefined) body.teams = body.teams.map(t => ({ name: t.name.trim(), code: t.code.trim(), ...(t.report !== undefined && { report: t.report }) }));
        if (body.subTeams !== undefined) body.subTeams = body.subTeams.map(row => String((row && typeof row === 'object' ? row.name : row) || '').trim()).filter(Boolean);
        const merged = renameSettingsFields({ ...current, ...body, setupCompleted: true }, renames);
        const previousNotificationEmail = typeof current.notificationEmail === 'string' ? current.notificationEmail.trim() : '';
        const shouldSyncNotifyEnv = body.notificationEmail !== undefined;
        if (shouldSyncNotifyEnv) {
            try {
                syncWatchtowerNotifyEnvFile(DATA_DIR, merged.notificationEmail);
            } catch (notifyErr) {
                console.error('watchtower-notify.env write error:', notifyErr);
                return res.status(500).json({
                    success: false,
                    error: '알림 메일 설정 파일을 저장하지 못했습니다.',
                });
            }
        }
        const counts = {};
        try {
            if (renames.teams.length > 0 || renames.subTeams.length > 0) {
                await mutateReferrals({
                    opType: 'TEAM_RENAME',
                    actorUserId: req.auth?.id || 'admin',
                }, async (refs) => {
                    const refResult = renameTeamsIn({ Referrals: refs }, renames, merged.subTeamParent);
                    if (refResult.changed.Referrals) {
                        restoreCacheInPlace(refs, refResult.changed.Referrals);
                        counts.Referrals = refResult.counts.Referrals;
                    }
                });

                const otherTables = Object.fromEntries(
                    Object.keys(TEAM_NAME_FIELDS)
                        .filter(table => table !== 'Referrals' && table !== 'PendingReferrals' && table !== 'SuicideAttempters')
                        .map(table => [table, getData(table, [])])
                );
                const { changed: otherChanged, counts: otherCounts } = renameTeamsIn(otherTables, renames, merged.subTeamParent);
                Object.assign(counts, otherCounts);
                for (const [table, rows] of Object.entries(otherChanged)) {
                    await persistData(table, rows);
                }

                await runWithSuicideLock(async () => {
                    const saResult = renameTeamsIn(
                        { SuicideAttempters: getData('SuicideAttempters', []) },
                        renames,
                        merged.subTeamParent,
                    );
                    if (saResult.changed.SuicideAttempters) {
                        counts.SuicideAttempters = saResult.counts.SuicideAttempters;
                        await persistData('SuicideAttempters', saResult.changed.SuicideAttempters);
                    }
                });

                await mutatePendingReferrals({ getData, persistData }, (pendingList) => {
                    const pendingRenamed = renameTeamsIn({ PendingReferrals: pendingList }, renames, merged.subTeamParent);
                    if (!pendingRenamed.changed.PendingReferrals) {
                        return { persist: false, nextList: pendingList, result: 0 };
                    }
                    counts.PendingReferrals = pendingRenamed.counts.PendingReferrals;
                    return { persist: true, nextList: pendingRenamed.changed.PendingReferrals, result: pendingRenamed.counts.PendingReferrals };
                });

                const rawIntake = getData('IntakeAssignmentSettings', null);
                const intakeRenamed = renameIntakeAssignmentSettings(rawIntake, renames);
                if (intakeRenamed.changed) {
                    await persistData('IntakeAssignmentSettings', intakeRenamed.settings);
                    counts.IntakeAssignmentSettings = 1;
                }
            }
            await persistData('Settings', merged);
        } catch (persistErr) {
            if (shouldSyncNotifyEnv) {
                try {
                    syncWatchtowerNotifyEnvFile(DATA_DIR, previousNotificationEmail);
                } catch (rollbackErr) {
                    console.error('watchtower-notify.env rollback error:', rollbackErr);
                }
            }
            throw persistErr;
        }
        res.json({
            success: true,
            settings: {
                ...withReportGroups(merged),
                ocroFeedbackConfigured: Boolean(merged.ocroFeedbackUrl),
            },
            renamed: counts,
        });
    } catch (e) {
        console.error('PUT /api/settings error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

app.post('/api/setup', optionalAuth, async (req, res) => {
    try {
        const current = getOrgSettings();
        if (current.setupCompleted) {
            return res.status(403).json({ success: false, error: '이미 초기 설정이 완료되었습니다.' });
        }
        const existingUsers = getData('Users', []);
        const hasExistingUsers = Array.isArray(existingUsers) && existingUsers.length > 0;
        if (hasExistingUsers && req.auth?.role !== 'admin') {
            return res.status(403).json({
                success: false,
                code: 'SETUP_ADMIN_AUTH_REQUIRED',
                error: '이미 계정이 존재합니다. 관리자로 로그인한 뒤 초기 설정을 진행해 주세요.',
            });
        }
        const { orgName, orgShortName, region, teams, subTeams, subTeamParent, regions, referralPaths, admin } = req.body || {};
        if (!orgName || !String(orgName).trim()) {
            return res.status(400).json({ success: false, error: '기관명은 필수입니다.' });
        }
        if (!Array.isArray(teams) || teams.length === 0 || teams.some(t => !t || !t.name || !t.code)) {
            return res.status(400).json({ success: false, error: '팀 목록( 이름+코드 )은 최소 1개 이상 필수입니다.' });
        }
        if (!admin || !admin.username || !String(admin.username).trim() || !admin.password) {
            return res.status(400).json({ success: false, error: '관리자 계정(ID/비밀번호)은 필수입니다.' });
        }
        const targetUsername = String(admin.username).trim();
        const targetPassword = String(admin.password);
        const targetName = String(admin.name || '시스템관리자').trim() || '시스템관리자';
        const setupPwCheck = validatePasswordPolicy(targetPassword);
        if (!setupPwCheck.valid) {
            return res.status(400).json({ success: false, error: setupPwCheck.message, reasons: setupPwCheck.reasons });
        }
        const nextUsers = Array.isArray(existingUsers) ? existingUsers.map(u => (u ? { ...u } : u)) : [];
        const matchedIndex = nextUsers.findIndex(u => u && (u.id === targetUsername || u.username === targetUsername));
        if (matchedIndex !== -1) {
            const existingRole = (!nextUsers[matchedIndex].role || nextUsers[matchedIndex].role === 'staff') ? 'user' : nextUsers[matchedIndex].role;
            if (existingRole !== 'admin') {
                return res.status(409).json({ success: false, error: '해당 아이디는 이미 일반 직원 계정으로 사용 중입니다.' });
            }
        }
        const settings = {
            orgName: String(orgName).trim(),
            orgShortName: String(orgShortName || orgName).trim(),
            region: String(region || '').trim(),
            setupCompleted: true,
            teams: teams.map(t => ({ name: String(t.name).trim(), code: String(t.code).trim().toUpperCase() })),
            subTeams: Array.isArray(subTeams) ? subTeams.map(String) : [],
            subTeamParent: typeof subTeamParent === 'string' ? subTeamParent.trim() : '',
            regions: Array.isArray(regions) ? regions.map(String) : [],
            referralPaths: Array.isArray(referralPaths) ? referralPaths.map(String) : [],
        };
        const hashedPassword = hashPassword(targetPassword);
        const rotatedUserIds = [];
        if (matchedIndex !== -1) {
            const prevUser = nextUsers[matchedIndex];
            nextUsers[matchedIndex] = {
                ...prevUser,
                username: targetUsername,
                password: hashedPassword,
                name: targetName,
                role: 'admin',
                team: settings.teams[0].name,
                status: 'active',
            };
            rotatedUserIds.push(prevUser.id);
        } else {
            if (nextUsers.length === 1 && nextUsers[0] && req.auth?.id && nextUsers[0].id === req.auth.id && nextUsers[0].role === 'admin') {
                nextUsers[0] = {
                    ...nextUsers[0],
                    password: hashedPassword,
                    team: settings.teams[0].name,
                };
                rotatedUserIds.push(nextUsers[0].id);
            }
            nextUsers.push({
                id: targetUsername,
                username: targetUsername,
                password: hashedPassword,
                name: targetName,
                role: 'admin',
                team: settings.teams[0].name,
                status: 'active',
                createdDate: todayKst(),
            });
        }
        await persistData('Users', nextUsers);
        await persistData('Settings', settings);
        for (const uid of rotatedUserIds) {
            await sessionRepository.revokeSessionsByUserId(uid);
        }
        console.log(`🏢 [SETUP] 초기 설정 완료: ${settings.orgName}`);
        res.json({ success: true });
    } catch (e) {
        console.error('POST /api/setup error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

const ALLOWED_USER_ROLES = ['admin', 'staff', 'user', 'manager'];
const normalizeUserRole = (role) => (!role || role === 'staff') ? 'user' : role;

const getConfiguredTeamNameSet = (extraAllowed = []) => {
    const names = new Set(
        ((getOrgSettings()?.teams || [])).map(t => String(t?.name || '').trim()).filter(Boolean)
    );
    if (Array.isArray(extraAllowed)) {
        for (const item of extraAllowed) {
            const trimmed = typeof item === 'string' ? item.trim() : '';
            if (trimmed) names.add(trimmed);
        }
    }
    return names;
};

const parseAssignedBusinessesPayload = (raw, allowedTeams) => {
    if (!Array.isArray(raw)) {
        return { ok: false, error: '담당 사업 목록은 배열이어야 합니다.' };
    }
    const seen = new Set();
    const assignedBusinesses = [];
    for (const item of raw) {
        if (typeof item !== 'string') {
            return { ok: false, error: '담당 사업 이름은 문자열이어야 합니다.' };
        }
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        if (allowedTeams && allowedTeams.size > 0 && !allowedTeams.has(trimmed)) {
            return { ok: false, error: '기관 설정에 등록된 팀/사업만 선택할 수 있습니다.' };
        }
        seen.add(trimmed);
        assignedBusinesses.push(trimmed);
    }
    return { ok: true, assignedBusinesses };
};

app.get('/api/users', requireAuth, (req, res) => {
    const users = getData('Users', []);
    const safeUsers = users.map(({ password, ...u }) => ({
        ...u,
        role: normalizeUserRole(u.role),
    }));
    res.json(safeUsers);
});

const isLastActiveAdmin = (users, user) =>
    user?.role === 'admin' && (user.status || 'active') === 'active'
    && users.filter(u => u && u.role === 'admin' && (u.status || 'active') === 'active').length === 1;

app.post('/api/users', requireAdmin, async (req, res) => {
    const newUser = req.body || {};
    const users = getData('Users', []);
    if (!newUser.id || !newUser.password) {
        return res.status(400).json({ success: false, error: "id and password are required" });
    }
    const createPwCheck = validatePasswordPolicy(String(newUser.password));
    if (!createPwCheck.valid) {
        return res.status(400).json({ success: false, error: createPwCheck.message, reasons: createPwCheck.reasons });
    }
    if (newUser.role && !ALLOWED_USER_ROLES.includes(newUser.role)) {
        return res.status(400).json({ success: false, error: "Invalid role" });
    }
    if (users.find(u => u.id === newUser.id)) {
        return res.status(400).json({ success: false, error: "Duplicate ID" });
    }
    let normalizedAssigned;
    if (newUser.assignedBusinesses !== undefined) {
        const bizCheck = parseAssignedBusinessesPayload(newUser.assignedBusinesses, getConfiguredTeamNameSet());
        if (!bizCheck.ok) {
            return res.status(400).json({ success: false, error: bizCheck.error });
        }
        normalizedAssigned = bizCheck.assignedBusinesses;
    }
    users.push(withHashedPassword({
        ...newUser,
        ...(normalizedAssigned !== undefined ? { assignedBusinesses: normalizedAssigned } : {}),
        role: normalizeUserRole(newUser.role),
        status: newUser.status || 'active',
        createdDate: newUser.createdDate || todayKst()
    }));
    await persistData('Users', users);
    res.json({ success: true });
});

app.put('/api/users', requireAdmin, async (req, res) => {
    try {
        const updatedUser = req.body || {};
        const users = getData('Users', []);
        const index = users.findIndex(u => u.id === updatedUser.id);
        if (index !== -1) {
            const prevUser = users[index];
            const { password: _ignoredPassword, ...changes } = updatedUser;
            if (changes.role !== undefined && !ALLOWED_USER_ROLES.includes(changes.role)) {
                return res.status(400).json({ success: false, error: "역할은 직원·매니저·관리자 중 하나여야 합니다." });
            }
            if (changes.role !== undefined) {
                changes.role = normalizeUserRole(changes.role);
            }
            if (changes.assignedBusinesses !== undefined) {
                const bizCheck = parseAssignedBusinessesPayload(
                    changes.assignedBusinesses,
                    getConfiguredTeamNameSet(prevUser.assignedBusinesses)
                );
                if (!bizCheck.ok) {
                    return res.status(400).json({ success: false, error: bizCheck.error });
                }
                changes.assignedBusinesses = bizCheck.assignedBusinesses;
            }
            const merged = { ...prevUser, ...changes, id: prevUser.id, role: normalizeUserRole(changes.role !== undefined ? changes.role : prevUser.role) };
            if (isLastActiveAdmin(users, prevUser) && (merged.role !== 'admin' || (merged.status && merged.status !== 'active'))) {
                return res.status(409).json({ success: false, error: "마지막 관리자 계정은 역할을 바꾸거나 비활성화할 수 없습니다." });
            }
            users[index] = merged;
            await persistData('Users', users);
            const roleChanged = normalizeUserRole(prevUser.role) !== merged.role;
            const statusChanged = (prevUser.status || 'active') !== (merged.status || 'active');
            const teamChanged = (prevUser.team || '') !== (merged.team || '');
            if (roleChanged || statusChanged) {
                await sessionRepository.revokeSessionsByUserId(prevUser.id);
            }
            const prevHadVoice = hasVoiceAiAccess(prevUser);
            const nextHadVoice = hasVoiceAiAccess(merged);
            if ((merged.status || 'active') !== 'active') {
                await syncVoiceAccessGrantForUser(merged, false, req.auth?.id || 'admin');
            } else if (prevHadVoice !== nextHadVoice) {
                await syncVoiceAccessGrantForUser(merged, nextHadVoice, req.auth?.id || 'admin');
            } else if ((roleChanged || teamChanged) && nextHadVoice) {
                await syncVoiceAccessGrantForUser(merged, true, req.auth?.id || 'admin');
            }
            const { password: _omit, ...safeUser } = merged;
            return res.json({ success: true, user: safeUser });
        }
        res.status(404).json({ success: false, error: "User not found" });
    } catch (err) {
        console.error('PUT /api/users error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.patch('/api/users/:id/assigned-businesses', requireAdmin, async (req, res) => {
    try {
        const userId = req.params.id;
        const users = getData('Users', []);
        const index = users.findIndex(u => u && u.id === userId);
        if (index === -1) {
            return res.status(404).json({ success: false, error: '사용자를 찾을 수 없습니다.' });
        }
        const bizCheck = parseAssignedBusinessesPayload(req.body?.assignedBusinesses, getConfiguredTeamNameSet());
        if (!bizCheck.ok) {
            return res.status(400).json({ success: false, error: bizCheck.error });
        }
        const prevUser = users[index];
        const updatedUser = {
            ...prevUser,
            assignedBusinesses: bizCheck.assignedBusinesses,
        };
        users[index] = updatedUser;
        await persistData('Users', users);
        const { password: _omit, ...safeUser } = updatedUser;
        return res.json({
            success: true,
            user: {
                ...safeUser,
                role: normalizeUserRole(safeUser.role),
            },
        });
    } catch (err) {
        console.error('PATCH /api/users/:id/assigned-businesses error:', err);
        return res.status(500).json({ success: false, error: '담당 사업 설정 저장 중 오류가 발생했습니다.' });
    }
});

// Admin-controlled Voice Recording AI access grant/revoke
app.patch('/api/users/:id/voice-access', requireAuth, async (req, res) => {
    try {
        if (!req.auth || req.auth.role !== 'admin') {
            voiceAuditLogger({
                actorUserId: req.auth?.id || 'unknown',
                targetUserId: req.params.id,
                action: 'VOICE_AI_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: 'ADMIN_REQUIRED'
            });
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '관리자만 사용자 권한을 변경할 수 있습니다.'
                }
            });
        }

        if (!req.body || typeof req.body.granted !== 'boolean') {
            voiceAuditLogger({
                actorUserId: req.auth?.id || 'unknown',
                targetUserId: req.params.id,
                action: 'VOICE_AI_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: 'INVALID_GRANTED_VALUE'
            });
            return res.status(400).json({
                error: {
                    code: 'INVALID_GRANTED_VALUE',
                    message: 'granted 값은 true 또는 false여야 합니다.'
                }
            });
        }

        const granted = req.body.granted;
        const targetId = req.params.id;
        const users = getData('Users', []);
        const targetIndex = users.findIndex(u => u && String(u.id) === String(targetId));

        if (targetIndex === -1) {
            return res.status(404).json({
                error: {
                    code: 'USER_NOT_FOUND',
                    message: '대상 사용자를 찾을 수 없습니다.'
                }
            });
        }

        const targetUser = users[targetIndex];

        if (targetUser.status !== 'active') {
            return res.status(400).json({
                error: {
                    code: 'USER_NOT_ACTIVE',
                    message: '비활성 또는 정지된 사용자에게는 권한을 부여할 수 없습니다.'
                }
            });
        }

        // Safe immutable permissions clone (preserves all other keys including voiceCalls)
        let updatedPermissions;
        if (Array.isArray(targetUser.permissions)) {
            if (granted) {
                updatedPermissions = targetUser.permissions.includes('VOICE_RECORDING_AI_ACCESS')
                    ? [...targetUser.permissions]
                    : [...targetUser.permissions, 'VOICE_RECORDING_AI_ACCESS'];
            } else {
                updatedPermissions = targetUser.permissions.filter(p => p !== 'VOICE_RECORDING_AI_ACCESS');
            }
        } else if (typeof targetUser.permissions === 'object' && targetUser.permissions !== null) {
            updatedPermissions = {
                ...targetUser.permissions,
                VOICE_RECORDING_AI_ACCESS: granted
            };
        } else {
            updatedPermissions = {
                VOICE_RECORDING_AI_ACCESS: granted
            };
        }

        // Atomic update: construct cloned user and cloned array without mutating existing records in place
        const updatedUser = {
            ...targetUser,
            permissions: updatedPermissions
        };

        const updatedUsers = [
            ...users.slice(0, targetIndex),
            updatedUser,
            ...users.slice(targetIndex + 1)
        ];

        await persistData('Users', updatedUsers);
        await syncVoiceAccessGrantForUser(updatedUser, granted, req.auth.id);

        const auditAction = granted ? 'VOICE_AI_PERMISSION_GRANTED' : 'VOICE_AI_PERMISSION_REVOKED';
        voiceAuditLogger({
            actorUserId: req.auth.id,
            targetUserId: updatedUser.id,
            action: auditAction,
            result: 'SUCCESS',
            reasonCode: granted ? 'ADMIN_GRANTED' : 'ADMIN_REVOKED'
        });

        const { password, ...safeUser } = updatedUser;
        return res.json({
            success: true,
            message: granted
                ? '음성 녹음 분석(AI) 사용 권한을 부여했습니다.'
                : '음성 녹음 분석(AI) 사용 권한을 회수했습니다.',
            user: safeUser
        });
    } catch (err) {
        console.error('PATCH /api/users/:id/voice-access error:', err);
        res.status(500).json({
            error: {
                code: 'INTERNAL_ERROR',
                message: '권한 변경 처리 중 오류가 발생했습니다.'
            }
        });
    }
});

// Admin-controlled Online Survey access grant/revoke
app.patch('/api/users/:id/online-survey-access', requireAuth, async (req, res) => {
    try {
        if (!req.auth || req.auth.role !== 'admin') {
            surveyAuditLogger({
                actorUserId: req.auth?.id || 'unknown',
                targetUserId: req.params.id,
                action: 'ONLINE_SURVEY_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: 'ADMIN_REQUIRED'
            });
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '관리자만 사용자 권한을 변경할 수 있습니다.'
                }
            });
        }

        if (!req.body || typeof req.body.granted !== 'boolean') {
            surveyAuditLogger({
                actorUserId: req.auth?.id || 'unknown',
                targetUserId: req.params.id,
                action: 'ONLINE_SURVEY_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: 'INVALID_GRANTED_VALUE'
            });
            return res.status(400).json({
                error: {
                    code: 'INVALID_GRANTED_VALUE',
                    message: 'granted 값은 true 또는 false여야 합니다.'
                }
            });
        }

        const granted = req.body.granted;
        const targetId = req.params.id;
        const users = getData('Users', []);
        const targetIndex = users.findIndex(u => u && String(u.id) === String(targetId));

        if (targetIndex === -1) {
            return res.status(404).json({
                error: {
                    code: 'USER_NOT_FOUND',
                    message: '대상 사용자를 찾을 수 없습니다.'
                }
            });
        }

        const targetUser = users[targetIndex];

        if (targetUser.status !== 'active') {
            return res.status(400).json({
                error: {
                    code: 'USER_NOT_ACTIVE',
                    message: '비활성 또는 정지된 사용자에게는 권한을 부여할 수 없습니다.'
                }
            });
        }

        // Safe immutable permissions clone (preserves all other keys including VOICE_RECORDING_AI_ACCESS, voiceCalls, etc.)
        let updatedPermissions;
        if (Array.isArray(targetUser.permissions)) {
            if (granted) {
                updatedPermissions = targetUser.permissions.includes('ONLINE_SURVEY_ACCESS')
                    ? [...targetUser.permissions]
                    : [...targetUser.permissions, 'ONLINE_SURVEY_ACCESS'];
            } else {
                updatedPermissions = targetUser.permissions.filter(p => p !== 'ONLINE_SURVEY_ACCESS');
            }
        } else if (typeof targetUser.permissions === 'object' && targetUser.permissions !== null) {
            updatedPermissions = {
                ...targetUser.permissions,
                ONLINE_SURVEY_ACCESS: granted
            };
        } else {
            updatedPermissions = {
                ONLINE_SURVEY_ACCESS: granted
            };
        }

        // Atomic update: construct cloned user and cloned array without mutating existing records in place
        const updatedUser = {
            ...targetUser,
            permissions: updatedPermissions
        };

        const updatedUsers = [
            ...users.slice(0, targetIndex),
            updatedUser,
            ...users.slice(targetIndex + 1)
        ];

        await persistData('Users', updatedUsers);

        const auditAction = granted ? 'ONLINE_SURVEY_PERMISSION_GRANTED' : 'ONLINE_SURVEY_PERMISSION_REVOKED';
        surveyAuditLogger({
            actorUserId: req.auth.id,
            targetUserId: updatedUser.id,
            action: auditAction,
            result: 'SUCCESS',
            reasonCode: granted ? 'ADMIN_GRANTED' : 'ADMIN_REVOKED'
        });

        const { password, ...safeUser } = updatedUser;
        return res.json({
            success: true,
            message: granted
                ? '온라인 설문 사용 권한을 부여했습니다.'
                : '온라인 설문 사용 권한을 회수했습니다.',
            user: safeUser
        });
    } catch (err) {
        console.error('PATCH /api/users/:id/online-survey-access error:', err);
        res.status(500).json({
            error: {
                code: 'INTERNAL_ERROR',
                message: '권한 변경 처리 중 오류가 발생했습니다.'
            }
        });
    }
});

app.delete('/api/users/:id', requireAuth, async (req, res) => {
    if (!req.auth || req.auth.role !== 'admin') {
        return res.status(403).json({ success: false, error: "관리자만 사용자 권한을 변경할 수 있습니다." });
    }
    const userId = req.params.id;
    const users = getData('Users', []);
    if (userId === 'admin') {
        return res.status(403).json({ success: false, error: "Cannot delete the default admin account." });
    }
    const target = users.find(u => u.id === userId);
    if (target && isLastActiveAdmin(users, target)) {
        return res.status(409).json({ success: false, error: "마지막 관리자 계정은 삭제할 수 없습니다." });
    }
    const filteredUsers = users.filter(u => u.id !== userId);
    await persistData('Users', filteredUsers);
    await sessionRepository.revokeSessionsByUserId(userId);
    await syncVoiceAccessGrantForUser({ id: userId }, false, req.auth?.id || 'admin');
    res.json({ success: true });
});

const SUMMARY_KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const SUMMARY_KOREAN_TS_RE = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2}):(\d{2})/;

function parseSummaryNoteTimeMs(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return NaN;
    const km = text.match(SUMMARY_KOREAN_TS_RE);
    if (km) {
        const [, y, mo, d, mer, h, mi, s] = km;
        const h24 = (Number(h) % 12) + (mer === '오후' ? 12 : 0);
        return new Date(Number(y), Number(mo) - 1, Number(d), h24, Number(mi), Number(s)).getTime();
    }
    return new Date(text).getTime();
}

function toSummaryNoteDateKey(raw) {
    const text = String(raw ?? '').trim();
    if (/T\d{2}:\d{2}/.test(text)) {
        const time = new Date(text).getTime();
        if (!Number.isNaN(time)) return new Date(time + SUMMARY_KST_OFFSET_MS).toISOString().slice(0, 10);
    }
    const m = text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

function summarizeAttachmentMeta(a) {
    if (!a || typeof a !== 'object') return a;
    const meta = {
        id: a.id,
        name: a.name,
        size: a.size,
        type: a.type,
        uploadedAt: a.uploadedAt,
    };
    if (a.url) meta.url = a.url;
    if (a.fileHash) meta.fileHash = a.fileHash;
    return meta;
}

function summarizeReferralRecord(r) {
    const { notes, attachments, officialDoc, ...rest } = r;
    const safeNotes = Array.isArray(notes) ? notes : [];
    const safeAttachments = Array.isArray(attachments) ? attachments : [];
    let latestByTime = null;
    let latestTimeMs = -Infinity;
    let latestByDateKey = null;
    let maxDateKey = '';
    for (const note of safeNotes) {
        if (!note || typeof note !== 'object') continue;
        const rawTs = note.createdAt ?? note.date ?? '';
        const tMs = parseSummaryNoteTimeMs(rawTs);
        if (!Number.isNaN(tMs) && tMs > latestTimeMs) {
            latestTimeMs = tMs;
            latestByTime = note;
        }
        const dKey = toSummaryNoteDateKey(rawTs);
        if (dKey && dKey >= maxDateKey) {
            maxDateKey = dKey;
            latestByDateKey = note;
        }
    }
    const fallbackFirstNote = safeNotes[0] || null;
    const resolvedLatestNote = r.latestNote || (latestByTime ? latestByTime.content : (fallbackFirstNote ? fallbackFirstNote.content : ''));
    const resolvedLatestNoteDate = safeNotes.length > 0
        ? ((latestByDateKey ? (latestByDateKey.createdAt || latestByDateKey.date) : '') || (fallbackFirstNote ? (fallbackFirstNote.createdAt || fallbackFirstNote.date) : '') || r.latestNoteDate || '')
        : (Array.isArray(notes) ? '' : (r.latestNoteDate || ''));
    return {
        ...rest,
        _isSummary: true,
        noteCount: safeNotes.length,
        latestNote: resolvedLatestNote || '',
        latestNoteDate: resolvedLatestNoteDate || '',
        attachmentCount: safeAttachments.length,
        attachments: safeAttachments.map(summarizeAttachmentMeta),
        ...(officialDoc ? { officialDoc: summarizeAttachmentMeta(officialDoc) } : {}),
    };
}

function maskSuicideRecordForActor(rawRecord, req) {
    if (!rawRecord || typeof rawRecord !== 'object') return rawRecord;
    const migrated = migrateLegacySuicidePicFields(rawRecord);
    const withVersion = {
        ...migrated,
        version: Number(migrated.version) || 1,
    };
    if (req?.auth?.role === 'admin') {
        return withVersion;
    }
    const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(getOrgSettings()?.anonymizeDestroyedSuicide);
    return maskDestroyedSuicideRecordForExport(withVersion, anonymizeDestroyed);
}

function summarizeSuicideAttempterRecord(rawSa) {
    const sa = migrateLegacySuicidePicFields(rawSa);
    const { notes, attachments, ...rest } = sa;
    const safeNotes = Array.isArray(notes) ? notes : [];
    const safeAttachments = Array.isArray(attachments) ? attachments : [];
    let latestByDateKey = null;
    let maxDateKey = '';
    for (const note of safeNotes) {
        if (!note || typeof note !== 'object') continue;
        const rawTs = note.createdAt ?? note.date ?? '';
        const dKey = toSummaryNoteDateKey(rawTs);
        if (dKey && dKey >= maxDateKey) {
            maxDateKey = dKey;
            latestByDateKey = note;
        }
    }
    const lastNote = safeNotes.length > 0 ? safeNotes[safeNotes.length - 1] : null;
    const resolvedLatestNoteDate = safeNotes.length > 0
        ? ((latestByDateKey ? (latestByDateKey.createdAt || latestByDateKey.date) : '') || (lastNote ? (lastNote.createdAt || lastNote.date) : '') || '')
        : '';
    return {
        ...rest,
        version: Number(sa.version) || 1,
        _isSummary: true,
        noteCount: safeNotes.length,
        latestNote: lastNote?.content || '',
        latestNoteAuthor: lastNote?.author || '',
        latestNoteDate: resolvedLatestNoteDate || '',
        attachmentCount: safeAttachments.length,
        attachments: safeAttachments.map(summarizeAttachmentMeta),
    };
}

function mergePreservingSummaryProtectedFields(current, changes, { stripLatestNoteFields = false } = {}) {
    const isSummaryPayload = changes._isSummary === true
        || (typeof changes.noteCount === 'number' && !Array.isArray(changes.notes))
        || (typeof changes.noteCount === 'number' && changes.noteCount > 0 && Array.isArray(changes.notes) && changes.notes.length === 0 && !changes.allowEmptyNotes);
    const transientKeys = new Set([
        '_isSummary',
        'noteCount',
        'attachmentCount',
        'latestNoteAuthor',
        ...(stripLatestNoteFields ? ['latestNote', 'latestNoteDate'] : []),
    ]);
    const summaryProtected = new Set(['notes', 'attachments', 'officialDoc', 'latestNote', 'latestNoteDate']);

    const merged = { ...current };
    for (const [key, val] of Object.entries(changes)) {
        if (val === undefined) continue;
        if (transientKeys.has(key)) continue;
        if (isSummaryPayload && summaryProtected.has(key)) continue;
        merged[key] = val;
    }

    if (!isSummaryPayload && Array.isArray(merged.attachments) && Array.isArray(current.attachments)) {
        const existingById = new Map(
            current.attachments
                .filter(a => a && typeof a === 'object' && a.id)
                .map(a => [a.id, a])
        );
        merged.attachments = merged.attachments.map(att => {
            if (!att || typeof att !== 'object' || !att.id) return att;
            const prev = existingById.get(att.id);
            if (!prev) return att;
            const copy = { ...att };
            if (copy.url === undefined && prev.url !== undefined) copy.url = prev.url;
            if (copy.fileHash === undefined && prev.fileHash !== undefined) copy.fileHash = prev.fileHash;
            if (copy.notes === undefined && prev.notes !== undefined) copy.notes = prev.notes;
            if (copy.content === undefined && prev.content !== undefined && !copy.url) copy.content = prev.content;
            if (copy.data === undefined && prev.data !== undefined && !copy.url) copy.data = prev.data;
            return copy;
        });
    }

    if (!isSummaryPayload && merged.officialDoc && typeof merged.officialDoc === 'object' && current.officialDoc && typeof current.officialDoc === 'object') {
        if (merged.officialDoc.id === current.officialDoc.id && merged.officialDoc.content === undefined && current.officialDoc.content !== undefined && !merged.officialDoc.url) {
            merged.officialDoc = { ...merged.officialDoc, content: current.officialDoc.content };
        }
    }

    return merged;
}

app.get('/api/referrals', requireAuth, (req, res) => {
    try {
        let referrals = getData('Referrals', []);
        const { team, closureStatus, registrationStatus, view, source, includeOnlineSurveys } = req.query;

        const requestedSource = String(source || '').toUpperCase();
        if (requestedSource === 'ONLINE_SURVEY') {
            referrals = referrals.filter(isOnlineSurveyRecord);
        } else if (includeOnlineSurveys !== 'true') {
            referrals = referrals.filter(r => !isUnregisteredSurveyDraft(r));
        }

        const users = getData('Users', []);
        const user = users.find(u => u.id === req.auth?.id) || req.auth || {};
        const role = user.role || 'user';
        const userTeam = user.team;
        const canSelectAllTeams = role === 'admin' || (role === 'manager' && user?.permissions?.referrals?.read !== false);

        let effectiveTeam = team;

        if (effectiveTeam && effectiveTeam !== 'all') {
            const branchTeam = getOrgSettings().subTeamParent;
            referrals = referrals.filter(r => inTeam(r, effectiveTeam, branchTeam));
        }

        if (closureStatus && closureStatus !== 'all') {
            if (closureStatus === 'ongoing') {
                referrals = referrals.filter(r => r.closureStatus === '미종결');
            } else if (closureStatus === 'closed') {
                referrals = referrals.filter(r => r.closureStatus !== '미종결');
            }
        }

        if (registrationStatus && registrationStatus !== 'all') {
            referrals = referrals.filter(r => (r.registrationStatus || (r.isUnregistered ? '미등록' : '확인중')) === registrationStatus);
        }

        // [Track B: Default Sort: Unclosed/Ongoing first, Completed/Closed to bottom]
        referrals.sort((a, b) => {
            // 1. 종결 및 등록관리 완료 여부 최우선 판정 (완료된 건은 무조건 뒤로)
            const aCompleted = Boolean(
                (a.closureStatus && a.closureStatus !== '미종결') ||
                (a.actionResult && (a.actionResult.includes('등록관리') || a.actionResult.includes('종결')))
            );
            const bCompleted = Boolean(
                (b.closureStatus && b.closureStatus !== '미종결') ||
                (b.actionResult && (b.actionResult.includes('등록관리') || b.actionResult.includes('종결')))
            );
            if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

            // 2. 미완료(진행중) 중에서만 미등록 우선
            if (!aCompleted) {
                const isUnregA = Boolean(a.registrationStatus === '미등록' || a.isUnregistered === true);
                const isUnregB = Boolean(b.registrationStatus === '미등록' || b.isUnregistered === true);
                if (isUnregA !== isUnregB) return isUnregA ? -1 : 1;
            }

            // 3. 접수일자 내림차순
            const dateA = a.requestDate ? new Date(a.requestDate).getTime() : 0;
            const dateB = b.requestDate ? new Date(b.requestDate).getTime() : 0;
            if (dateA !== dateB) return dateB - dateA;

            // 4. 의뢰번호 내림차순
            return (b.refNo || '').localeCompare(a.refNo || '');
        });

        if (view === 'notes-meta') {
            const notesMeta = [];
            for (const r of referrals) {
                if (!r || !Array.isArray(r.notes) || r.notes.length === 0) continue;
                notesMeta.push({
                    ...(r.referralId ? { referralId: r.referralId } : {}),
                    ...(r.refNo ? { refNo: r.refNo } : {}),
                    ...(r.clientId ? { clientId: r.clientId } : {}),
                    notes: r.notes
                        .filter(n => n && typeof n === 'object')
                        .map(n => ({
                            createdAt: n.createdAt ?? n.date ?? '',
                            author: n.author ?? '',
                        })),
                });
            }
            return res.json(notesMeta);
        }

        if (view === 'summary') {
            return res.json(referrals.map(summarizeReferralRecord));
        }

        res.json(referrals);
    } catch (err) {
        console.error('❌ GET /api/referrals error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/referrals/:id', requireAuth, (req, res) => {
    try {
        const { id } = req.params;
        const referrals = getData('Referrals', []);
        const matchesId = (r) => r && (r.referralId === id || r.refNo === id || r.clientId === id || r.sourceSubmissionId === id);
        const target = referrals.find(matchesId) || getData('UnregisteredCandidates', []).find(matchesId);
        if (!target) {
            return res.status(404).json({ success: false, error: 'Referral not found' });
        }
        const users = getData('Users', []);
        const actor = users.find(u => u && u.id === req.auth?.id) || req.auth;
        const access = authorizeReferralRead({
            actor,
            referral: target,
            users,
            submissions: surveyRepository.getSurveySubmissions(),
            branchTeam: getOrgSettings().subTeamParent,
            enforceTeamScope: false,
        });
        if (!access.allowed) {
            return res.status(access.status || 403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: access.message,
                },
            });
        }
        res.json(target);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==========================================
// 📅 AUTOMATIC 30-DAY RETENTION SCHEDULER (Asia/Seoul 03:30 Daily)
// ==========================================
let retentionPurgeRunning = false;
let retentionPurgeTimer = null;

export function scheduleNextRetentionPurge(surveyRepo, auditLogFn) {
    if (!surveyRepo || typeof surveyRepo.purgeExpiredSubmissions !== 'function') return null;

    const now = new Date();
    let nextRunDate;
    try {
        nextRunDate = getNextKstPurgeTime(now);
    } catch (e) {
        console.error('[RetentionScheduler] Failed to calculate next KST purge time:', e);
        return null;
    }
    const delayMs = Math.max(nextRunDate.getTime() - now.getTime(), 1000);

    retentionPurgeTimer = setTimeout(async () => {
        if (retentionPurgeRunning) {
            console.warn('[RetentionScheduler] Previous purge still running, skipping cycle.');
            scheduleNextRetentionPurge(surveyRepo, auditLogFn);
            return;
        }

        retentionPurgeRunning = true;
        const startMs = Date.now();
        try {
            const summary = await surveyRepo.purgeExpiredSubmissions({
                actorId: 'scheduler_retention_30d',
                retentionDays: 30
            });
            const durationMs = Date.now() - startMs;
            if (typeof auditLogFn === 'function') {
                auditLogFn({
                    actorUserId: 'scheduler_retention_30d',
                    action: 'AUTOMATIC_SURVEY_RETENTION_EXECUTED',
                    result: 'SUCCESS',
                    processedCount: summary.totalProcessed || 0,
                    purgedCount: summary.purgedCount || 0,
                    retainedAttachmentCount: summary.retainedSharedPdfCount || 0,
                    orphanDeletedCount: summary.deletedOrphanPdfCount || 0,
                    failedCount: summary.failedCount || 0,
                    durationMs
                });
            }
        } catch (err) {
            console.error('[RetentionScheduler] Error during automatic 30-day purge:', err);
            if (typeof auditLogFn === 'function') {
                auditLogFn({
                    actorUserId: 'scheduler_retention_30d',
                    action: 'AUTOMATIC_SURVEY_RETENTION_FAILED',
                    result: 'FAILED',
                    reasonCode: err.code || err.message || 'PURGE_UNHANDLED_EXCEPTION',
                    durationMs: Date.now() - startMs
                });
            }
        } finally {
            retentionPurgeRunning = false;
            // Schedule next daily cycle
            scheduleNextRetentionPurge(surveyRepo, auditLogFn);
        }
    }, delayMs);

    if (retentionPurgeTimer && typeof retentionPurgeTimer.unref === 'function') {
        retentionPurgeTimer.unref();
    }

    return { nextRunDate, delayMs };
}

// Schedule automatic 30-day retention purge (Daily at 03:30 Asia/Seoul)
// Initialized after surveyRepository, surveyAuditLogger, and scheduler declarations are fully evaluated
scheduleNextRetentionPurge(surveyRepository, surveyAuditLogger);

const recentUploadedAttachments = new Map();
const RECENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT_UPLOADS = 2000;

const recordRecentAttachmentUpload = (safeFolder, safeFile, uploaderId) => {
    if (!safeFolder || !safeFile || !uploaderId) return;
    const nowMs = Date.now();
    for (const [k, v] of recentUploadedAttachments) {
        if (nowMs - v.uploadedAt > RECENT_UPLOAD_TTL_MS) {
            recentUploadedAttachments.delete(k);
        }
    }
    while (recentUploadedAttachments.size >= MAX_RECENT_UPLOADS) {
        const oldestKey = recentUploadedAttachments.keys().next().value;
        if (oldestKey === undefined) break;
        recentUploadedAttachments.delete(oldestKey);
    }
    recentUploadedAttachments.set(`${safeFolder}/${safeFile}`, {
        uploaderId: String(uploaderId),
        uploadedAt: nowMs,
    });
};

const getRecentAttachmentUpload = (safeFolder, safeFile) => {
    const key = `${safeFolder}/${safeFile}`;
    const entry = recentUploadedAttachments.get(key);
    if (!entry) return null;
    if (Date.now() - entry.uploadedAt > RECENT_UPLOAD_TTL_MS) {
        recentUploadedAttachments.delete(key);
        return null;
    }
    return entry;
};

const isUnlinkedDraftFolderName = (folderName) =>
    /^(?:temp|draft|new-sa|default|unsorted|C-?\d+(?:_[a-z0-9]+)?)(?:$|[-_])/i.test(String(folderName || ''));

const matchesAttachmentUrl = (rawUrl, safeFolder, safeFile) => {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const cleanUrl = rawUrl.split('?')[0];
    if (
        cleanUrl === `/attachments/${safeFolder}/${encodeURIComponent(safeFile)}` ||
        cleanUrl === `/attachments/${safeFolder}/${safeFile}`
    ) {
        return true;
    }
    if (!cleanUrl.startsWith('/attachments/')) return false;
    const parts = cleanUrl.split('/');
    if (parts.length < 4) return false;
    return safeDecodeURIComponent(parts[2], '') === safeFolder && safeDecodeURIComponent(parts[3], '') === safeFile;
};

const findConnectedAttachmentOwners = (safeFolder, safeFile) => {
    const referrals = getData('Referrals', []);
    const connectedReferral = referrals.find(r =>
        r && (
            r.referralId === safeFolder ||
            r.refNo === safeFolder ||
            r.clientId === safeFolder ||
            r.sourceSubmissionId === safeFolder ||
            r.sourceSurveyId === safeFolder
        )
    ) || referrals.find(r =>
        r && (
            (Array.isArray(r.attachments) && r.attachments.some(a => a && matchesAttachmentUrl(a.url, safeFolder, safeFile))) ||
            (r.officialDoc && matchesAttachmentUrl(r.officialDoc.url, safeFolder, safeFile))
        )
    ) || null;

    const connectedPendingReferral = getData('PendingReferrals', []).find(p =>
        p && (
            p.id === safeFolder ||
            p.externalIdx === safeFolder ||
            (Array.isArray(p.attachments) && p.attachments.some(a => a && matchesAttachmentUrl(a.url, safeFolder, safeFile)))
        )
    ) || null;

    const connectedUnregistered = getData('UnregisteredCandidates', []).find(u =>
        u && (
            u.referralId === safeFolder ||
            u.refNo === safeFolder ||
            u.clientId === safeFolder ||
            (Array.isArray(u.attachments) && u.attachments.some(a => a && matchesAttachmentUrl(a.url, safeFolder, safeFile))) ||
            (u.officialDoc && matchesAttachmentUrl(u.officialDoc.url, safeFolder, safeFile))
        )
    ) || null;

    const connectedSuicideAttempter = getData('SuicideAttempters', []).find(sa =>
        sa && (
            String(sa.uid || '') === safeFolder ||
            String(sa.id || '') === safeFolder ||
            (Array.isArray(sa.attachments) && sa.attachments.some(a => a && matchesAttachmentUrl(a.url, safeFolder, safeFile)))
        )
    ) || null;

    const submissions = surveyRepository.getSurveySubmissions();
    const connectedSurvey = submissions.find(s =>
        s && (
            s.submissionId === safeFolder ||
            s.internalSurveyId === safeFolder ||
            s.attachmentId === safeFile ||
            (s.attachment && s.attachment.id === safeFile) ||
            (s.attachment && (
                matchesAttachmentUrl(s.attachment.url, safeFolder, safeFile) ||
                s.attachment.url?.includes(encodeURIComponent(safeFile))
            ))
        )
    ) || null;

    return {
        connectedReferral,
        connectedPendingReferral,
        connectedUnregistered,
        connectedSuicideAttempter,
        connectedSurvey,
    };
};

const withResolvedReferralAssignee = (referral) => {
    if (!referral) return null;
    if (referral.assignedStaffId || referral.assignedUserId || referral.assigneeId || referral.managerId) {
        return referral;
    }
    const resolvedId = resolveStaffIdForAssignee(referral.assignee, getData('Users', []), referral.team);
    return resolvedId ? { ...referral, assignedStaffId: resolvedId } : referral;
};

const isDestroyedCaseRecord = (record) =>
    Boolean(record && (record.processingStatus === '개인정보파기' || record.isDestroyed === true));

const authorizeLedgerAttachmentRead = (req, targetRecord) => {
    if (!targetRecord) {
        return { allowed: false, reasonCode: 'OBJECT_AUTHORIZATION_FAILED' };
    }
    if (isDestroyedCaseRecord(targetRecord)) {
        return { allowed: false, reasonCode: 'RECORD_PERSONAL_INFO_DESTROYED' };
    }
    const users = getData('Users', []);
    const actor = users.find(u => u && u.id === req.auth?.id) || req.auth;
    const resolvedTeam = typeof targetRecord.team === 'string' && targetRecord.team.trim()
        ? targetRecord.team.trim()
        : (typeof targetRecord.assignedTeam === 'string' ? targetRecord.assignedTeam.trim() : '');
    const resolvedStaffId =
        targetRecord.assignedStaffId
        || targetRecord.assignedUserId
        || targetRecord.assigneeId
        || targetRecord.managerId
        || targetRecord.claimedBy
        || resolveStaffIdForAssignee(
            targetRecord.assignee || targetRecord.assignedStaffName || targetRecord.claimedByName,
            users,
            resolvedTeam,
        )
        || '';
    return authorizeReferralRead({
        actor,
        referral: {
            ...targetRecord,
            team: resolvedTeam,
            assignedStaffId: resolvedStaffId,
        },
        users,
        submissions: surveyRepository.getSurveySubmissions(),
        branchTeam: getOrgSettings().subTeamParent,
        enforceTeamScope: true,
    });
};
// [P0-D6] 첨부파일 경로 검증 헬퍼 — GET /attachments와 DELETE /api/deleteFile이 공유.
// traversal 문자 검사 → basename+sanitize → path.resolve prefix 검증 → symlink(realpath) 검증.
// 반환: { ok:true, safeFolder, safeFile, resolvedPath } 또는 { ok:false, reason }
function validateAttachmentPath(folder, file) {
    if (!folder || !file ||
        folder.includes('..') || file.includes('..') ||
        folder.includes('/') || folder.includes('\\') ||
        file.includes('/') || file.includes('\\')) {
        return { ok: false, reason: 'PATH_TRAVERSAL' };
    }
    const safeFolder = path.basename(folder).replace(/[^a-z0-9가-힣_\-]/gi, '_').substring(0, 100);
    const safeFile = path.basename(file);
    if (!safeFolder || !safeFile) {
        return { ok: false, reason: 'EMPTY' };
    }
    const base = path.resolve(ATTACHMENTS_DIR);
    const resolvedPath = path.resolve(base, safeFolder, safeFile);
    if (!resolvedPath.startsWith(base + path.sep)) {
        return { ok: false, reason: 'PREFIX' };
    }
    // symlink 방어: 실제 경로를 해소해 다시 prefix 검증 (파일이 없을 때는 skip — 존재 검사는 호출자 몫)
    try {
        const real = fs.realpathSync(resolvedPath);
        let realBase;
        try { realBase = fs.realpathSync(base); } catch { realBase = base; }
        if (real !== realBase && !real.startsWith(realBase + path.sep)) {
            return { ok: false, reason: 'SYMLINK_ESCAPE' };
        }
    } catch (e) { /* ENOENT 등 — 호출자가 존재 여부를 판단 */ }
    return { ok: true, safeFolder, safeFile, resolvedPath };
}

const pdfPageCountCache = new Map();
const MAX_HANGUL_PREVIEW_CACHE_ENTRIES = 64;
const MAX_HANGUL_PREVIEW_CACHE_BYTES = 32 * 1024 * 1024;
const hangulPreviewCache = createBoundedPreviewCache({
    maxEntries: MAX_HANGUL_PREVIEW_CACHE_ENTRIES,
    maxTotalBytes: MAX_HANGUL_PREVIEW_CACHE_BYTES,
});
let liteParseModulePromise = null;

async function readHangulPreviewCached(resolvedPath) {
    const stat = await fs.promises.stat(resolvedPath);
    const cacheKey = `${resolvedPath}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cachedValue = hangulPreviewCache.get(cacheKey);
    if (cachedValue !== undefined) {
        return { preview: cachedValue, cached: true };
    }
    hangulPreviewCache.invalidatePrefix(`${resolvedPath}:`);
    const preview = await previewHangulDocument(resolvedPath);
    hangulPreviewCache.set(cacheKey, preview);
    return { preview, cached: false };
}

async function readPdfPageCount(resolvedPath) {
    try {
        const stat = await fs.promises.stat(resolvedPath);
        const cacheKey = `${resolvedPath}:${stat.size}:${stat.mtimeMs}`;
        if (pdfPageCountCache.has(cacheKey)) {
            return pdfPageCountCache.get(cacheKey);
        }
        liteParseModulePromise ??= import('@llamaindex/liteparse');
        const { LiteParse } = await liteParseModulePromise;
        const parsed = await new LiteParse({
            ocrEnabled: false,
            maxPages: 1,
            quiet: true,
        }).parse(resolvedPath);
        const pageCount = Number.isInteger(parsed?.totalPages) && parsed.totalPages > 0 ? parsed.totalPages : null;
        if (pageCount !== null) {
            if (pdfPageCountCache.size >= 256) {
                const oldestKey = pdfPageCountCache.keys().next().value;
                if (oldestKey !== undefined) pdfPageCountCache.delete(oldestKey);
            }
            pdfPageCountCache.set(cacheKey, pageCount);
        }
        return pageCount;
    } catch {
        return null;
    }
}

app.get('/attachments/:folder/:file', requireAuth, async (req, res) => {
    try {
        if (!req.auth || req.auth.status !== 'active') {
            return res.status(403).json({ error: { code: 'ACCOUNT_INACTIVE', message: '비활성화된 계정은 첨부파일을 조회할 수 없습니다.' } });
        }

        const { folder, file } = req.params;
        // 1. Path traversal security checks (공유 헬퍼 — DELETE /api/deleteFile과 동일 정책)
        const pathCheck = validateAttachmentPath(folder, file);
        if (!pathCheck.ok) {
            if (typeof surveyAuditLogger === 'function') {
                surveyAuditLogger({
                    actorUserId: req.auth?.id || 'unknown',
                    action: 'ATTACHMENT_ACCESS_DENIED',
                    result: 'DENIED',
                    reasonCode: pathCheck.reason === 'PATH_TRAVERSAL' ? 'PATH_TRAVERSAL_ATTEMPT' : 'PATH_TRAVERSAL_DETECTED'
                });
            }
            return res.status(403).json({ error: { code: 'FORBIDDEN', message: '잘못된 경로입니다.' } });
        }
        const { safeFolder, safeFile, resolvedPath } = pathCheck;

        const currentUserId = String(req.auth?.id || req.auth?.userId || '');
        const userRole = (req.auth?.role || req.auth?.userRole || 'user').toLowerCase();
        const isAdmin = userRole === 'admin';

        const {
            connectedReferral,
            connectedPendingReferral,
            connectedUnregistered,
            connectedSuicideAttempter,
            connectedSurvey,
        } = findConnectedAttachmentOwners(safeFolder, safeFile);

        let isAuthorized = false;
        let denialReason = 'OBJECT_AUTHORIZATION_FAILED';

        const lowerSafeFile = safeFile.toLowerCase();
        const isRawMailOriginal = lowerSafeFile === 'mail-original.eml' || lowerSafeFile.endsWith('.eml');
        const isMailBodyFile = lowerSafeFile === 'mail-body.txt';
        const hasDestroyedOwner =
            isDestroyedCaseRecord(connectedSuicideAttempter)
            || isDestroyedCaseRecord(connectedReferral)
            || isDestroyedCaseRecord(connectedUnregistered);

        if (hasDestroyedOwner) {
            denialReason = 'RECORD_PERSONAL_INFO_DESTROYED';
        } else if (isAdmin) {
            isAuthorized = true;
        } else if (isRawMailOriginal) {
            denialReason = 'MAIL_RAW_ORIGINAL_ADMIN_ONLY';
        } else if (isMailBodyFile) {
            if (connectedPendingReferral && isSuicideMailCandidateItem(connectedPendingReferral) && !canAccessSuicideScope(req)) {
                denialReason = 'SUICIDE_SCOPE_DENIED';
            } else {
                const targetRecord = connectedReferral || connectedPendingReferral;
                const explicitAssignedId = String(
                    targetRecord?.assignedStaffId ||
                    targetRecord?.assignedUserId ||
                    targetRecord?.assigneeId ||
                    ''
                ).trim();
                const targetTeam = typeof targetRecord?.team === 'string' ? targetRecord.team.trim() : '';
                const resolvedAssignedId = explicitAssignedId || (
                    resolveStaffIdForAssignee(targetRecord?.assignee, getData('Users', []), targetTeam) || ''
                );
                const actorTeam = typeof req.auth?.team === 'string' ? req.auth.team.trim() : '';
                const isAssignedStaff = Boolean(currentUserId && resolvedAssignedId && resolvedAssignedId === currentUserId);
                const isAssignedTeamManager = userRole === 'manager' && Boolean(targetTeam && actorTeam && targetTeam === actorTeam);
                if (isAssignedStaff || isAssignedTeamManager) {
                    isAuthorized = true;
                } else {
                    denialReason = 'MAIL_BODY_ACCESS_RESTRICTED';
                }
            }
        } else if (connectedSurvey || isUnregisteredSurveyDraft(connectedReferral)) {
            const hasSurveyPerm = hasOnlineSurveyAccess(req.auth);
            const surveyAssigneeId = connectedSurvey?.assignedUserId || connectedReferral?.assignedStaffId || connectedReferral?.assignedUserId || '';
            const isSurveyAssigned = Boolean(currentUserId && surveyAssigneeId && String(surveyAssigneeId) === currentUserId);
            const isRegisteredReferralAssignee = Boolean(
                connectedReferral &&
                !isUnregisteredSurveyDraft(connectedReferral) &&
                canAccessReferralAttachment({ authUser: req.auth, referral: withResolvedReferralAssignee(connectedReferral) }).allowed
            );
            if (hasSurveyPerm && (isSurveyAssigned || isRegisteredReferralAssignee)) {
                isAuthorized = true;
            } else if (!hasSurveyPerm) {
                denialReason = 'SURVEY_ATTACHMENT_PERMISSION_DENIED';
            } else {
                denialReason = 'SURVEY_ATTACHMENT_NOT_ASSIGNED';
            }
        } else if (
            connectedSuicideAttempter ||
            (connectedPendingReferral && isSuicideMailCandidateItem(connectedPendingReferral))
        ) {
            const actor = resolveActorUser(req);
            if (
                canAccessSuicideScope(req) ||
                (connectedSuicideAttempter && isLegacyAssignedToSuicideRecord(connectedSuicideAttempter, actor))
            ) {
                isAuthorized = true;
            } else {
                denialReason = 'SUICIDE_SCOPE_DENIED';
            }
        } else if (connectedReferral || connectedUnregistered || connectedPendingReferral) {
            const targetLedgerRecord = connectedReferral || connectedUnregistered || connectedPendingReferral;
            const access = authorizeLedgerAttachmentRead(req, targetLedgerRecord);
            const recentUpload = getRecentAttachmentUpload(safeFolder, safeFile);
            if (access.allowed || (recentUpload && recentUpload.uploaderId === currentUserId)) {
                isAuthorized = true;
            } else {
                denialReason = access.reasonCode || 'TEAM_SCOPE_DENIED';
            }
        } else {
            const recentUpload = getRecentAttachmentUpload(safeFolder, safeFile);
            if (recentUpload && recentUpload.uploaderId === currentUserId) {
                isAuthorized = true;
            } else {
                denialReason = 'UNLINKED_DRAFT_NOT_OWNER';
            }
        }

        if (!isAuthorized) {
            if (typeof surveyAuditLogger === 'function') {
                surveyAuditLogger({
                    actorUserId: currentUserId || 'unknown',
                    action: 'ATTACHMENT_ACCESS_DENIED',
                    attachmentId: safeFile,
                    folder: safeFolder,
                    result: 'DENIED',
                    reasonCode: denialReason
                });
            }
            return res.status(403).json({ error: { code: 'FORBIDDEN', message: '해당 첨부파일에 접근할 권한이 없습니다.' } });
        }

        let resolvedStat = null;
        try {
            resolvedStat = fs.existsSync(resolvedPath) ? fs.statSync(resolvedPath) : null;
        } catch {
            resolvedStat = null;
        }
        if (!resolvedStat || !resolvedStat.isFile()) {
            return res.status(404).json({ error: { code: 'NOT_FOUND', message: '첨부파일을 찾을 수 없습니다.' } });
        }

        const ext = path.extname(safeFile).toLowerCase();
        if (req.query.meta === '1' || req.query.meta === 'true') {
            const pageCount = ext === '.pdf' ? await readPdfPageCount(resolvedPath) : null;
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            return res.json({ pageCount });
        }

        if (req.query.preview === '1' || req.query.preview === 'true') {
            if (typeof surveyAuditLogger === 'function') {
                surveyAuditLogger({
                    actorUserId: currentUserId || 'unknown',
                    action: 'ATTACHMENT_VIEWED',
                    attachmentId: safeFile,
                    folder: safeFolder,
                    linkedReferralId: connectedReferral?.referralId || null,
                    linkedSurveyId: connectedSurvey?.submissionId || null,
                    result: 'SUCCESS'
                });
            }
            activityLog.record(currentUserId, [{
                menu: '첨부파일',
                action: '열람',
                target: connectedReferral ? [connectedReferral.refNo, connectedReferral.name].filter(Boolean).join(' ') : (connectedSurvey?.submissionId || safeFolder),
                details: safeFile.replace(/^\d+_/, '')
            }]).catch(err => console.error('❌ attachment preview log failed:', err.message));

            const { preview, cached } = await readHangulPreviewCached(resolvedPath);
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('X-Preview-Cache', cached ? 'HIT' : 'MISS');
            return res.json(preview);
        }

        const isDownload = req.query.download === 'true' || req.query.download === '1';
        const action = isDownload ? 'ATTACHMENT_DOWNLOADED' : 'ATTACHMENT_VIEWED';
        if (typeof surveyAuditLogger === 'function') {
            surveyAuditLogger({
                actorUserId: currentUserId || 'unknown',
                action,
                attachmentId: safeFile,
                folder: safeFolder,
                linkedReferralId: connectedReferral?.referralId || null,
                linkedSurveyId: connectedSurvey?.submissionId || null,
                result: 'SUCCESS'
            });
        }

        activityLog.record(currentUserId, [{
            menu: '첨부파일',
            action: isDownload ? '다운로드' : '열람',
            target: connectedReferral ? [connectedReferral.refNo, connectedReferral.name].filter(Boolean).join(' ') : (connectedSurvey?.submissionId || safeFolder),
            details: safeFile.replace(/^\d+_/, '')
        }]).catch(err => console.error('❌ attachment view log failed:', err.message));

        const mimeType = ext === '.pdf' ? 'application/pdf'
            : (ext === '.png' ? 'image/png'
            : (ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
            : (ext === '.gif' ? 'image/gif'
            : (ext === '.webp' ? 'image/webp'
            : (ext === '.bmp' ? 'image/bmp' : 'application/octet-stream')))));

        const stream = fs.createReadStream(resolvedPath);
        stream.on('error', (streamErr) => {
            if (!res.headersSent) {
                res.status(500).json({ error: { code: 'ATTACHMENT_ERROR', message: streamErr.message } });
            } else {
                res.destroy();
            }
        });
        res.on('close', () => {
            if (!stream.destroyed) {
                stream.destroy();
            }
        });
        stream.once('open', () => {
            if (res.writableEnded || res.destroyed) {
                stream.destroy();
                return;
            }
            res.setHeader('Content-Type', mimeType);
            res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${encodeURIComponent(safeFile)}"`);
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            stream.pipe(res);
        });
    } catch (err) {
        res.status(500).json({ error: { code: 'ATTACHMENT_ERROR', message: err.message } });
    }
});

app.post('/api/referrals', requireAuth, async (req, res) => {
    try {
        if (!req.body || typeof req.body !== 'object') {
            return res.status(400).json({ success: false, error: "요청 본문이 올바르지 않습니다." });
        }
        if (!req.body.name || !req.body.team) {
            return res.status(400).json({ success: false, error: "이름과 소속팀은 필수 입력 항목입니다." });
        }

        const idempotencyKey = req.headers['idempotency-key'];
        if (idempotencyKey) {
            const cached = idempotencyStore.get(idempotencyKey);
            if (cached) {
                if (cached.reqBodyHash === hashPayload(req.body)) {
                    console.log(`[API] Returning cached response for idempotency key: ${idempotencyKey}`);
                    return res.status(cached.statusCode).json(cached.response);
                } else {
                    return res.status(409).json({
                        success: false,
                        code: 'IDEMPOTENCY_KEY_REUSED',
                        error: "Idempotency key reused with different request payload"
                    });
                }
            }
        }

        const referrals = getData('Referrals', []);

        // Reject duplicate client-provided referralId (Point D)
        if (req.body.referralId) {
            const duplicateReferralId = referrals.find(r => r && r.referralId === req.body.referralId);
            if (duplicateReferralId) {
                return res.status(409).json({
                    success: false,
                    code: 'DUPLICATE_REFERRAL_ID',
                    error: '이미 존재하는 의뢰 ID(referralId)입니다.',
                    data: { referralId: duplicateReferralId.referralId, refNo: duplicateReferralId.refNo }
                });
            }
        }

        // Online Survey Link Validation & Guards
        let linkedSubmission = null;
        if (req.body.sourceSubmissionId || req.body.sourceSurveyId) {
            const subId = req.body.sourceSubmissionId;
            const srvId = req.body.sourceSurveyId;

            // 1. Idempotency: Duplicate referral check across all records
            const duplicateReferral = referrals.find(r =>
                r && ((subId && (r.sourceSubmissionId === subId || r.externalIdx === subId)) || (srvId && r.sourceSurveyId === srvId))
            );
            if (duplicateReferral) {
                return res.status(409).json({
                    success: false,
                    code: 'REFERRAL_ALREADY_EXISTS',
                    error: '이미 등록된 온라인 설문 의뢰 건입니다.',
                    data: duplicateReferral
                });
            }

            // 2. Authentication check
            if (!req.auth) {
                return res.status(401).json({
                    success: false,
                    code: 'UNAUTHENTICATED',
                    error: '온라인 설문 기반 의뢰 등록에는 로그인이 필요합니다.'
                });
            }

            if (req.auth.status !== 'active') {
                return res.status(403).json({
                    success: false,
                    code: 'ACCOUNT_INACTIVE',
                    error: '비활성화된 계정은 의뢰를 등록할 수 없습니다.'
                });
            }

            // 2b. Online Survey Permission check
            const userRole = (req.auth.role || req.auth.userRole || 'user').toLowerCase();
            const isAdmin = userRole === 'admin';
            if (!isAdmin && !hasOnlineSurveyAccess(req.auth)) {
                return res.status(403).json({
                    success: false,
                    code: 'FORBIDDEN',
                    error: '온라인 설문 접근 권한이 없습니다.'
                });
            }

            // 3. Survey Repository Existence Check
            linkedSubmission = surveyRepository.findSubmissionById(subId || srvId);
            if (!linkedSubmission) {
                return res.status(400).json({
                    success: false,
                    code: 'SURVEY_NOT_FOUND',
                    error: '유효하지 않은 설문 접수 ID입니다.'
                });
            }

            // 4. Duplicate referral on submission record
            if (linkedSubmission.referralId) {
                return res.status(409).json({
                    success: false,
                    code: 'REFERRAL_ALREADY_EXISTS',
                    error: '이미 의뢰대장이 생성된 설문입니다.'
                });
            }

            // 5. Assignment requirement
            if (!linkedSubmission.assignedUserId || linkedSubmission.assignmentStatus === 'unassigned') {
                return res.status(400).json({
                    success: false,
                    code: 'ASSIGNMENT_REQUIRED',
                    error: '담당자 배정 전에는 의뢰대장을 생성할 수 없습니다.'
                });
            }

            // 6. Assignee authorization: Admin or assigned staff only
            const currentUserId = String(req.auth.id || req.auth.userId || '');
            const isAssigned = String(linkedSubmission.assignedUserId) === currentUserId;

            if (!isAdmin && !isAssigned) {
                if (typeof surveyAuditLogger === 'function') {
                    surveyAuditLogger({
                        actorUserId: currentUserId || 'unknown',
                        targetUserId: linkedSubmission.submissionId,
                        internalSurveyId: linkedSubmission.internalSurveyId,
                        action: 'ONLINE_SURVEY_REFERRAL_CREATE_DENIED',
                        result: 'DENIED',
                        reasonCode: 'NOT_ASSIGNED_STAFF'
                    });
                }
                return res.status(403).json({
                    success: false,
                    code: 'FORBIDDEN',
                    error: '배정된 담당자만 해당 설문의 의뢰대장 등록을 진행할 수 있습니다.'
                });
            }
        }

        if (req.body.notes) {
            const vNotes = validateNotes(req.body.notes);
            if (!vNotes.valid) {
                return res.status(400).json({ success: false, code: 'INVALID_NOTES_LENGTH', error: vNotes.error });
            }
        }

        // BLOCKER-1 fix: the authoritative duplicate checks, refNo allocation (max + 1),
        // record construction and push all run inside the Referrals RMW critical section
        // against the live in-lock ledger state. No value computed before the mutex is
        // reused inside it. The checks above remain only as an early-exit fast path.
        let newReferral;
        try {
            newReferral = await mutateReferrals({
                opType: 'CREATE',
                actorUserId: req.auth?.id || req.auth?.userId || 'system'
            }, async (refs) => {
                // Authoritative duplicate referralId check (latest in-lock state)
                if (req.body.referralId) {
                    const dup = refs.find(r => r && r.referralId === req.body.referralId);
                    if (dup) {
                        const dupErr = new Error('이미 존재하는 의뢰 ID(referralId)입니다.');
                        dupErr.code = 'DUPLICATE_REFERRAL_ID';
                        dupErr.existingReferralId = dup.referralId;
                        dupErr.existingRefNo = dup.refNo;
                        throw dupErr;
                    }
                }

                // Authoritative duplicate check for survey-linked registrations
                if (req.body.sourceSubmissionId || req.body.sourceSurveyId) {
                    const subId = req.body.sourceSubmissionId;
                    const srvId = req.body.sourceSurveyId;
                    const dupSurvey = refs.find(r =>
                        r && ((subId && (r.sourceSubmissionId === subId || r.externalIdx === subId)) || (srvId && r.sourceSurveyId === srvId))
                    );
                    if (dupSurvey) {
                        const dupErr = new Error('이미 등록된 온라인 설문 의뢰 건입니다.');
                        dupErr.code = 'REFERRAL_ALREADY_EXISTS';
                        dupErr.existingRecord = dupSurvey;
                        throw dupErr;
                    }
                }

                if (req.body.sourceSaUid) {
                    const dupSa = refs.find(r => r && r.sourceSaUid === req.body.sourceSaUid);
                    if (dupSa) {
                        const dupErr = new Error(`이미 의뢰관리 대장으로 이전된 대상입니다. (sourceSaUid=${req.body.sourceSaUid})`);
                        dupErr.code = 'DUPLICATE_SA_TRANSFER';
                        dupErr.existingRecord = dupSa;
                        throw dupErr;
                    }
                }

                const teamCode = getTeamCodeForRefNo(req.body.team);
                const now = new Date();
                const yearYY = resolveReferralRefNoYearYY(req.body.requestDate, now);
                const prefix = `${teamCode}-${yearYY}-`;

                const trashedReferrals = (getData('Trash', []) || []).filter(t => t && t._trashSource === 'Referrals');
                const existingSeqs = [...refs, ...trashedReferrals]
                    .filter(r => r && r.refNo && String(r.refNo).startsWith(prefix))
                    .map(r => {
                        const parts = String(r.refNo).split('-');
                        return parts.length >= 3 ? parseInt(parts[2], 10) : NaN;
                    })
                    .filter(n => !isNaN(n));

                const maxSeq = existingSeqs.length > 0 ? Math.max(...existingSeqs) : 0;
                const assignedRefNo = `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;

                // Ensure immutable referralId
                const referralId = req.body.referralId || crypto.randomUUID();
                const clientId = req.body.clientId || `C${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
                const isoNow = now.toISOString();

                // Server-side forced attachment linking: Do not trust client attachments solely
                let referralAttachments = Array.isArray(req.body.attachments) ? [...req.body.attachments] : [];
                if (linkedSubmission && linkedSubmission.attachment) {
                    const surveyAtt = linkedSubmission.attachment;
                    const alreadyExists = referralAttachments.some(a =>
                        a && ((surveyAtt.id && a.id === surveyAtt.id) ||
                              (surveyAtt.url && a.url === surveyAtt.url) ||
                              (surveyAtt.fileHash && a.fileHash === surveyAtt.fileHash))
                    );
                    if (!alreadyExists) {
                        referralAttachments.push({
                            ...surveyAtt,
                            linkedReferralId: referralId,
                            linkedSurveyId: linkedSubmission.internalSurveyId || linkedSubmission.submissionId
                        });
                    }
                }

                const claimsOnlineSurvey = String(req.body.source || req.body.sourceType || '').toUpperCase() === 'ONLINE_SURVEY';
                const usersSnapshot = getData('Users', []);
                const resolvedByAssignee = resolveStaffIdForAssignee(req.body.assignee, usersSnapshot, req.body.team);
                const resolvedAssignedStaffId = req.body.assignedStaffId
                    ? String(req.body.assignedStaffId)
                    : (resolvedByAssignee || (linkedSubmission?.assignedUserId ? String(linkedSubmission.assignedUserId) : (req.body.assignedUserId || req.body.assigneeId || null)));
                const { _isSummary: _ignoredSummary, noteCount: _ignoredNoteCount, attachmentCount: _ignoredAttachmentCount, ...cleanCreateBody } = req.body;
                const created = {
                    ...cleanCreateBody,
                    source: claimsOnlineSurvey && !linkedSubmission ? undefined : req.body.source,
                    sourceType: claimsOnlineSurvey && !linkedSubmission ? undefined : req.body.sourceType,
                    lastModifiedBy: req.auth?.id || req.auth?.userId || null,
                    referralId,
                    refNo: assignedRefNo,
                    clientId,
                    version: 1,
                    registrationStatus: req.body.registrationStatus || (req.body.isUnregistered ? '미등록' : '확인중'),
                    createdAt: linkedSubmission ? isoNow : (req.body.createdAt || isoNow),
                    updatedAt: isoNow,
                    attachments: withoutStoredFileContent(referralAttachments),
                    assignedStaffId: resolvedAssignedStaffId,
                    linkedSurveyId: linkedSubmission ? (linkedSubmission.internalSurveyId || linkedSubmission.submissionId) : req.body.linkedSurveyId,
                    sourceSubmissionId: linkedSubmission ? linkedSubmission.submissionId : req.body.sourceSubmissionId
                };

                refs.push(created);
                return created;
            });
        } catch (err) {
            if (err && err.code === 'DUPLICATE_REFERRAL_ID') {
                return res.status(409).json({
                    success: false,
                    code: 'DUPLICATE_REFERRAL_ID',
                    error: '이미 존재하는 의뢰 ID(referralId)입니다.',
                    data: { referralId: err.existingReferralId, refNo: err.existingRefNo }
                });
            }
            if (err && err.code === 'REFERRAL_ALREADY_EXISTS') {
                return res.status(409).json({
                    success: false,
                    code: 'REFERRAL_ALREADY_EXISTS',
                    error: '이미 등록된 온라인 설문 의뢰 건입니다.',
                    data: err.existingRecord
                });
            }
            if (err && err.code === 'DUPLICATE_SA_TRANSFER') {
                return res.status(409).json({
                    success: false,
                    code: 'DUPLICATE_SA_TRANSFER',
                    error: err.message,
                    data: err.existingRecord
                });
            }
            throw err;
        }

        const referralId = newReferral.referralId;
        const assignedRefNo = newReferral.refNo;
        const isoNow = newReferral.updatedAt;

        const pendingMatchKeys = new Set(
            [req.body?.pendingReferralId, req.body?.externalIdx, req.body?.id]
                .filter(v => typeof v === 'string' && v.trim())
                .map(v => v.trim())
        );
        if (pendingMatchKeys.size > 0) {
            try {
                const matchedExternalIds = await mutatePendingReferrals({ getData, persistData }, (list) => {
                    let touched = false;
                    const scrapedCandidates = [];
                    const nextList = list.map(p => {
                        if (!p) return p;
                        const matches =
                            (p.id && pendingMatchKeys.has(String(p.id))) ||
                            (p.externalIdx && pendingMatchKeys.has(String(p.externalIdx)));
                        if (!matches) return p;
                        touched = true;
                        const copy = {
                            ...p,
                            status: 'completed',
                            registeredAt: isoNow,
                            registeredReferralId: referralId,
                            registeredRefNo: assignedRefNo,
                        };
                        delete copy.dismissedAt;
                        delete copy.dismissedBy;
                        if (copy.id && String(copy.id).startsWith('ext_')) scrapedCandidates.push(String(copy.id));
                        if (copy.externalIdx && String(copy.externalIdx).startsWith('ext_')) scrapedCandidates.push(String(copy.externalIdx));
                        return copy;
                    });
                    return { persist: touched, nextList, result: scrapedCandidates };
                });

                for (const key of pendingMatchKeys) {
                    if (key.startsWith('ext_')) matchedExternalIds.push(key);
                }
                if (matchedExternalIds.length > 0) {
                    const scrapedSet = new Set(getData('ScrapedExternalIds', []));
                    const beforeSize = scrapedSet.size;
                    matchedExternalIds.forEach(extKey => scrapedSet.add(extKey));
                    if (scrapedSet.size !== beforeSize) {
                        await persistData('ScrapedExternalIds', Array.from(scrapedSet));
                    }
                }
            } catch (pendingSyncErr) {
                console.error('Failed to mark pending referral completed on registration:', pendingSyncErr);
            }
        }

        // Update Survey Record Link & Emit Audit Event
        if (linkedSubmission) {
            try {
                const subId = req.body.sourceSubmissionId || req.body.sourceSurveyId;
                const subs = surveyRepository.getSurveySubmissions();
                const sIdx = subs.findIndex(s => s && (s.submissionId === subId || s.internalSurveyId === subId));
                if (sIdx !== -1) {
                    subs[sIdx].referralId = referralId;
                    subs[sIdx].refNo = assignedRefNo;
                    subs[sIdx].processingStatus = 'COMPLETED';
                    subs[sIdx].consultationStatus = '접수완료';
                    subs[sIdx].registeredAt = isoNow;
                    subs[sIdx].completedAt = isoNow;
                    subs[sIdx].registeredByUserId = req.auth?.id || req.auth?.userId || 'unknown';
                    await surveyRepository.saveSurveySubmissions(subs);
                }

                if (typeof surveyAuditLogger === 'function') {
                    if (linkedSubmission.attachment) {
                        surveyAuditLogger({
                            actorUserId: req.auth?.id || req.auth?.userId || 'unknown',
                            targetUserId: linkedSubmission.submissionId,
                            internalSurveyId: linkedSubmission.internalSurveyId,
                            referralId,
                            refNo: assignedRefNo,
                            attachmentId: linkedSubmission.attachment?.id || null,
                            action: 'REFERRAL_SURVEY_PDF_LINKED',
                            result: 'SUCCESS'
                        });
                    }
                    surveyAuditLogger({
                        actorUserId: req.auth?.id || req.auth?.userId || 'unknown',
                        targetUserId: linkedSubmission.submissionId,
                        internalSurveyId: linkedSubmission.internalSurveyId,
                        referralId,
                        refNo: assignedRefNo,
                        action: 'ONLINE_SURVEY_REFERRAL_CREATED',
                        result: 'SUCCESS'
                    });
                }
            } catch (syncErr) {
                console.error('Failed to synchronize survey submission link on referral creation:', syncErr);
            }
        }

        const responsePayload = { success: true, data: newReferral };
        if (idempotencyKey) {
            cleanIdempotencyStore();
            idempotencyStore.set(idempotencyKey, {
                statusCode: 201,
                reqBodyHash: hashPayload(req.body),
                response: responsePayload
            });
        }

        res.status(201).json(responsePayload);
    } catch (err) {
        console.error('❌ POST /api/referrals error:', err);
        res.status(500).json({ success: false, error: `저장 실패: ${err.message}` });
    }
});

const handleReferralUpdate = async (req, res) => {
    try {
        const idempotencyKey = req.headers['idempotency-key'];
        if (idempotencyKey) {
            const cached = idempotencyStore.get(idempotencyKey);
            if (cached) {
                if (cached.reqBodyHash === hashPayload(req.body)) {
                    console.log(`[API] Returning cached response for update idempotency key: ${idempotencyKey}`);
                    return res.status(cached.statusCode).json(cached.response);
                } else {
                    return res.status(409).json({
                        success: false,
                        code: 'IDEMPOTENCY_KEY_REUSED',
                        error: "Idempotency key reused with different request payload"
                    });
                }
            }
        }

        const referral = req.body;
        if (!referral || typeof referral !== 'object') {
            return res.status(400).json({ success: false, error: "요청 본문이 올바르지 않습니다." });
        }

        // B3: 성명 빈 문자열/공백 가드
        if (referral.name !== undefined && (typeof referral.name !== 'string' || !referral.name.trim())) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_NAME',
                error: "성명을 입력해야 합니다."
            });
        }

        const targetId = req.params.id || referral.referralId || referral.refNo || referral.clientId;
        if (!targetId) {
            return res.status(400).json({ success: false, error: "Missing identifier (referralId or refNo)" });
        }

        if (req.params.id && referral.referralId && req.params.id !== referral.referralId) {
            return res.status(400).json({
                success: false,
                code: 'REFERRAL_ID_CHANGE_NOT_ALLOWED',
                error: "URL의 식별자와 본문의 referralId가 일치하지 않습니다."
            });
        }

        const referrals = getData('Referrals', []);

        // F3 Identification: If referralId is present (body or param matching referralId), match ONLY by referralId.
        const isReferralIdTarget = referral.referralId || (req.params.id && referrals.some(r => r && r.referralId === req.params.id));
        let index = -1;

        if (isReferralIdTarget) {
            const targetRefId = req.params.id || referral.referralId;
            index = referrals.findIndex(r => r && r.referralId === targetRefId);
            if (index === -1) {
                return res.status(404).json({ success: false, error: "Referral not found by referralId" });
            }
        } else {
            // Fallback: refNo -> clientId
            const fallbackRefNo = referral.refNo || req.params.id;
            if (fallbackRefNo) {
                const matches = referrals
                    .map((r, i) => ({ r, i }))
                    .filter(item => item.r && item.r.refNo === fallbackRefNo);
                if (matches.length > 1) {
                    return res.status(409).json({
                        success: false,
                        code: 'AMBIGUOUS_RECORD',
                        error: `동일 의뢰번호(${fallbackRefNo})를 가진 레코드가 ${matches.length}건 존재합니다. referralId를 지정해야 합니다.`
                    });
                } else if (matches.length === 1) {
                    index = matches[0].i;
                }
            }

            if (index === -1) {
                const fallbackClientId = referral.clientId || req.params.id;
                if (fallbackClientId) {
                    const matches = referrals
                        .map((r, i) => ({ r, i }))
                        .filter(item => item.r && item.r.clientId === fallbackClientId);
                    if (matches.length > 1) {
                        return res.status(409).json({
                            success: false,
                            code: 'AMBIGUOUS_RECORD',
                            error: `동일 clientId(${fallbackClientId})를 가진 레코드가 ${matches.length}건 존재합니다. referralId를 지정해야 합니다.`
                        });
                    } else if (matches.length === 1) {
                        index = matches[0].i;
                    }
                }
            }

            if (index === -1) {
                return res.status(404).json({ success: false, error: "Referral not found" });
            }
        }

        const currentRecord = referrals[index];

        // F3 Immutability Guard: identifiers must not change (uniform explicit 400 contract)
        for (const { key, code } of IMMUTABLE_IDENTIFIERS) {
            if (Object.prototype.hasOwnProperty.call(referral, key) &&
                !isSameIdentifierValue(referral[key], currentRecord[key])) {
                return res.status(400).json({
                    success: false,
                    code,
                    error: `${key}는 변경할 수 없습니다.`
                });
            }
        }

        // F6: Notes length validation before save
        if (referral.notes) {
            const vNotes = validateNotes(referral.notes);
            if (!vNotes.valid) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_NOTES_LENGTH',
                    error: vNotes.error
                });
            }
        }

        if (referral.version !== undefined && currentRecord.version !== undefined) {
            const reqVer = Number(referral.version);
            const curVer = Number(currentRecord.version);
            if (reqVer !== curVer) {
                return res.status(409).json({
                    success: false,
                    code: 'VERSION_CONFLICT',
                    error: "다른 사용자에 의해 데이터가 변경되었습니다. 최신 정보를 불러온 후 다시 시도해주세요.",
                    currentVersion: currentRecord.version,
                    latestUpdatedAt: currentRecord.updatedAt
                });
            }
        }

        const nextVersion = (currentRecord.version || 1) + 1;

        const isSummaryPayload = referral._isSummary === true
            || (typeof referral.noteCount === 'number' && !Array.isArray(referral.notes))
            || (typeof referral.noteCount === 'number' && referral.noteCount > 0 && Array.isArray(referral.notes) && referral.notes.length === 0 && !referral.allowEmptyNotes);
        const summaryProtectedFields = new Set(['notes', 'latestNote', 'latestNoteDate', 'attachments', 'officialDoc']);

        const updatedReferral = { ...currentRecord };
        for (const [key, val] of Object.entries(referral)) {
            if (val === undefined) continue;
            if (!REFERRAL_ALLOWLIST.has(key)) continue;
            if (isSummaryPayload && summaryProtectedFields.has(key)) continue;
            updatedReferral[key] = val;
        }

        const preserveStoredAttachmentProps = (incomingAtt, existingAtt) => {
            if (!incomingAtt || typeof incomingAtt !== 'object' || !existingAtt || typeof existingAtt !== 'object') {
                return incomingAtt;
            }
            const mergedAtt = { ...incomingAtt };
            if (mergedAtt.url === undefined && existingAtt.url !== undefined) mergedAtt.url = existingAtt.url;
            if (mergedAtt.fileHash === undefined && existingAtt.fileHash !== undefined) mergedAtt.fileHash = existingAtt.fileHash;
            if (mergedAtt.notes === undefined && existingAtt.notes !== undefined) mergedAtt.notes = existingAtt.notes;
            if (mergedAtt.content === undefined && existingAtt.content !== undefined && !isStoredOnDisk(mergedAtt)) {
                mergedAtt.content = existingAtt.content;
            }
            return mergedAtt;
        };

        if (!isSummaryPayload && Array.isArray(updatedReferral.attachments) && Array.isArray(currentRecord.attachments)) {
            const existingById = new Map(
                currentRecord.attachments
                    .filter(a => a && typeof a === 'object' && a.id)
                    .map(a => [a.id, a])
            );
            updatedReferral.attachments = updatedReferral.attachments.map(att =>
                (att && att.id && existingById.has(att.id))
                    ? preserveStoredAttachmentProps(att, existingById.get(att.id))
                    : att
            );
        }

        if (
            !isSummaryPayload
            && updatedReferral.officialDoc
            && currentRecord.officialDoc
            && updatedReferral.officialDoc.id
            && updatedReferral.officialDoc.id === currentRecord.officialDoc.id
        ) {
            updatedReferral.officialDoc = preserveStoredAttachmentProps(updatedReferral.officialDoc, currentRecord.officialDoc);
        }

        const usersSnapshot = getData('Users', []);
        if (Object.prototype.hasOwnProperty.call(referral, 'assignee')) {
            const nextAssignee = typeof referral.assignee === 'string' ? referral.assignee.trim() : '';
            if (!nextAssignee) {
                if (!Object.prototype.hasOwnProperty.call(referral, 'assignedStaffId')) {
                    updatedReferral.assignedStaffId = null;
                }
            } else {
                const resolvedStaffId = resolveStaffIdForAssignee(nextAssignee, usersSnapshot, updatedReferral.team);
                if (resolvedStaffId) {
                    updatedReferral.assignedStaffId = resolvedStaffId;
                } else if (referral.assignedStaffId) {
                    updatedReferral.assignedStaffId = String(referral.assignedStaffId);
                } else if (currentRecord.assignee && currentRecord.assignee.trim() !== nextAssignee) {
                    updatedReferral.assignedStaffId = null;
                }
            }
        } else if (!updatedReferral.assignedStaffId && updatedReferral.assignee) {
            const backfilledStaffId = resolveStaffIdForAssignee(updatedReferral.assignee, usersSnapshot, updatedReferral.team);
            if (backfilledStaffId) {
                updatedReferral.assignedStaffId = backfilledStaffId;
            }
        }

        updatedReferral.referralId = currentRecord.referralId;
        updatedReferral.refNo = currentRecord.refNo;
        updatedReferral.clientId = currentRecord.clientId;
        updatedReferral.createdAt = currentRecord.createdAt;
        updatedReferral.sourceSubmissionId = currentRecord.sourceSubmissionId;
        updatedReferral.sourceSurveyId = currentRecord.sourceSurveyId;
        updatedReferral.externalIdx = currentRecord.externalIdx;
        updatedReferral.externalReferralId = currentRecord.externalReferralId;
        updatedReferral.version = nextVersion;
        updatedReferral.updatedAt = new Date().toISOString();
        updatedReferral.lastModifiedBy = req.auth?.id || req.auth?.userId || currentRecord.lastModifiedBy;
        updatedReferral.attachments = withoutStoredFileContent(updatedReferral.attachments);

        await mutateReferrals({
            opType: 'UPDATE',
            targetId: currentRecord.referralId,
            actorUserId: req.auth?.id || req.auth?.userId || 'system'
        }, async (refs) => {
            const idx = refs.findIndex(r => r && r.referralId === currentRecord.referralId);
            if (idx === -1 || refs[idx].version !== currentRecord.version) {
                const raceErr = new Error('다른 사용자에 의해 데이터가 변경되었습니다. 최신 정보를 불러온 후 다시 시도해주세요.');
                raceErr.code = 'VERSION_CONFLICT';
                throw raceErr;
            }
            refs[idx] = updatedReferral;
        });

        const responsePayload = { success: true, data: updatedReferral };
        if (idempotencyKey) {
            cleanIdempotencyStore();
            idempotencyStore.set(idempotencyKey, {
                statusCode: 200,
                reqBodyHash: hashPayload(req.body),
                response: responsePayload
            });
        }

        res.json(responsePayload);
    } catch (err) {
        console.error('❌ PUT /api/referrals error:', err);
        if (err.code === 'VERSION_CONFLICT') {
            return res.status(409).json({ success: false, code: 'VERSION_CONFLICT', error: err.message });
        }
        if (err.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION') {
            return res.status(500).json({ success: false, code: err.code, error: err.message });
        }
        res.status(500).json({ success: false, error: `수정 실패: ${err.message}` });
    }
};

app.put('/api/referrals', requireAuth, handleReferralUpdate);
app.put('/api/referrals/:id', requireAuth, handleReferralUpdate);

let trashQueue = Promise.resolve();

/**
 * Runs requests that move records into or out of the Trash one at a time, so a failed request rolling
 * the Trash back cannot erase an item another request added in the meantime.
 */
const trashLock = (req, res, next) => {
    const previous = trashQueue;
    let release;
    trashQueue = new Promise(resolve => { release = resolve; });
    previous.then(() => {
        res.once('finish', release);
        res.once('close', release);
        next();
    });
};

const handleReferralDelete = async (req, res) => {
    try {
        const targetId = req.params.id || req.params.refNo || req.body?.referralId || req.body?.refNo;
        if (!targetId) {
            return res.status(400).json({ success: false, error: "Missing referral identifier" });
        }

        const referrals = getData('Referrals', []);

        // F7 Strict Identification: exact referralId first
        let index = referrals.findIndex(r => r && r.referralId === targetId);

        // Fallback only if no referralId matches
        if (index === -1) {
            const matches = referrals
                .map((r, i) => ({ r, i }))
                .filter(item => item.r && (item.r.refNo === targetId || item.r.clientId === targetId));

            if (matches.length > 1) {
                return res.status(409).json({
                    success: false,
                    code: 'AMBIGUOUS_RECORD',
                    error: `동일 식별자에 해당하는 레코드가 ${matches.length}건 존재합니다. 고유한 referralId로 삭제를 요청하세요.`
                });
            } else if (matches.length === 1) {
                index = matches[0].i;
            }
        }

        if (index === -1) {
            return res.json({ success: true, alreadyDeleted: true });
        }

        const deletedItem = referrals[index];
        const actorUserId = req.auth?.id || req.auth?.userId || 'unknown';

        // F2 Two-phase atomicity:
        // Phase 1: Persist to Trash first
        const trash = getData('Trash', []);
        const trashSnapshot = JSON.parse(JSON.stringify(trash));
        const trashItem = { ...deletedItem, _trashSource: 'Referrals', deletedAt: new Date().toISOString() };
        trash.push(trashItem);

        try {
            await persistData('Trash', trash);
        } catch (trashErr) {
            restoreCacheInPlace(trash, trashSnapshot);
            console.error('❌ Failed to persist to Trash in DELETE /api/referrals:', trashErr);
            return res.status(500).json({ success: false, error: `휴지통 보관 실패: ${trashErr.message}` });
        }

        // Phase 2: Once Trash persist succeeds, remove from Referrals via mutateReferrals
        try {
            await mutateReferrals({
                opType: 'DELETE',
                expectedRemovalIds: [deletedItem.referralId],
                actorUserId
            }, async (refs) => {
                const idx = refs.findIndex(r => r && r.referralId === deletedItem.referralId);
                if (idx !== -1) {
                    refs.splice(idx, 1);
                }
            });
        } catch (refErr) {
            // Referrals persist failed: Rollback Trash (remove added item and re-persist), restore cache, 500
            restoreCacheInPlace(trash, trashSnapshot);
            try {
                await persistData('Trash', trash);
            } catch (trashRollbackErr) {
                console.error('CRITICAL: Trash rollback failed after Referrals persist failure:', trashRollbackErr);
            }
            console.error('❌ Failed to persist Referrals deletion:', refErr);
            if (refErr.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION') {
                return res.status(500).json({ success: false, code: refErr.code, error: refErr.message });
            }
            return res.status(500).json({ success: false, error: `대장 삭제 실패: ${refErr.message}` });
        }

        // Audit log (PII prohibited, stable referralId only)
        await referralAuditLogger({
            actorUserId,
            targetId: deletedItem.referralId,
            action: 'REFERRAL_DELETE',
            result: 'SUCCESS'
        });

        res.json({
            success: true,
            deletedRefNo: deletedItem.refNo,
            referralId: deletedItem.referralId
        });
    } catch (err) {
        console.error('❌ DELETE /api/referrals error:', err);
        res.status(500).json({ success: false, error: `삭제 실패: ${err.message}` });
    }
};

app.delete('/api/referrals/:refNo', requireAuth, requireAdmin, trashLock, handleReferralDelete);
app.delete('/api/referrals', requireAuth, requireAdmin, trashLock, handleReferralDelete);

const resolveActorUser = (req) => {
    const authId = String(req.auth?.id || req.auth?.userId || '').trim();
    const matched = authId ? getData('Users', []).find(u => u && u.id === authId) : null;
    return matched || req.auth || null;
};

const canAccessSuicideScope = (req) => {
    return canViewSuicideOverview(resolveActorUser(req), getOrgSettings().suicideAccessScope);
};

const isLegacyAssignedToSuicideRecord = (record, actor) => {
    if (!record || !actor) return false;
    const actorId = String(actor.id || actor.userId || '').trim();
    if (actorId && record.assignedStaffId && String(record.assignedStaffId).trim() === actorId) {
        return true;
    }
    const actorName = typeof actor.name === 'string' ? actor.name.trim() : '';
    const recordAssignee = typeof record.assignee === 'string' ? record.assignee.trim() : '';
    if (!actorName || !recordAssignee || actorName !== recordAssignee) {
        return false;
    }
    if (record.team && actor.team && String(record.team).trim() !== String(actor.team).trim()) {
        const resolvedId = resolveStaffIdForAssignee(recordAssignee, getData('Users', []), record.team);
        if (resolvedId && actorId && String(resolvedId) !== actorId) {
            return false;
        }
    }
    return true;
};

app.get('/api/suicideattempters', requireAuth, (req, res) => {
    if (!canAccessSuicideScope(req)) {
        return res.status(403).json({
            success: false,
            code: 'SUICIDE_ACCESS_DENIED',
            error: '자살시도자 대장에 접근할 권한이 없습니다.',
        });
    }
    const records = getData('SuicideAttempters', []);
    if (req.query.view === 'summary') {
        return res.json(records.map(r => summarizeSuicideAttempterRecord(maskSuicideRecordForActor(r, req))));
    }
    res.json(records.map(r => maskSuicideRecordForActor(r, req)));
});

app.get('/api/suicideattempters/my-open-work-queue', requireAuth, (req, res) => {
    const actor = resolveActorUser(req);
    if (!actor || actor.status === 'suspended' || actor.isSuspended === true || actor.isDeleted === true) {
        return res.status(403).json({ success: false, error: '비활성화된 계정입니다.' });
    }
    const items = getData('SuicideAttempters', [])
        .filter(sa => sa && sa.processingStatus === '처리중' && isLegacyAssignedToSuicideRecord(sa, actor))
        .map(rawSa => {
            const sa = maskSuicideRecordForActor(rawSa, req);
            return {
                uid: sa.uid,
                sn: sa.sn || '',
                name: sa.name || '',
                assignee: sa.assignee || '',
                team: sa.team || '',
                receiptDate: sa.receiptDate || '',
                processingStatus: sa.processingStatus,
                nextContactDate: sa.nextContactDate || '',
                notes: Array.isArray(sa.notes) ? sa.notes.map(n => ({ createdAt: n?.createdAt || '' })) : [],
                attachments: [],
            };
        });
    res.json(items);
});

app.get('/api/suicideattempters/:uid', requireAuth, (req, res) => {
    const { uid } = req.params;
    const records = getData('SuicideAttempters', []);
    const target = records.find(r => r && r.uid === uid);
    if (!canAccessSuicideScope(req)) {
        if (!target || !isLegacyAssignedToSuicideRecord(target, resolveActorUser(req))) {
            return res.status(403).json({
                success: false,
                code: 'SUICIDE_ACCESS_DENIED',
                error: '자살시도자 대장에 접근할 권한이 없습니다.',
            });
        }
    }
    if (!target) {
        return res.status(404).json({ success: false, error: 'Record not found' });
    }
    res.json(maskSuicideRecordForActor(target, req));
});

const isAllowedSuicideAssigneeInput = (assigneeValue, users, preservedAssignee = '') => {
    if (assigneeValue === undefined || assigneeValue === null) {
        return true;
    }
    if (typeof assigneeValue !== 'string') {
        return false;
    }
    const trimmed = assigneeValue.trim();
    if (!trimmed) {
        return true;
    }
    const preservedTrimmed = typeof preservedAssignee === 'string' ? preservedAssignee.trim() : '';
    if (preservedTrimmed && trimmed === preservedTrimmed) {
        return true;
    }
    return isEligibleSuicideAssigneeName(trimmed, users, getOrgSettings().suicideAccessScope);
};

app.post('/api/suicideattempters', requireAuth, suicideRegistrationLock, async (req, res) => {
    if (!canAccessSuicideScope(req)) {
        return res.status(403).json({
            success: false,
            code: 'SUICIDE_ACCESS_DENIED',
            error: '자살시도자 대장에 등록할 권한이 없습니다.',
        });
    }
    const { pendingReferralId, ...rawBody } = req.body || {};
    const sa = sanitizeSuicideAttempterFields(rawBody, { keepUid: true });
    if (
        Object.prototype.hasOwnProperty.call(sa, 'assignee') &&
        !isAllowedSuicideAssigneeInput(sa.assignee, getData('Users', []))
    ) {
        return res.status(400).json({
            success: false,
            code: 'INVALID_SUICIDE_ASSIGNEE',
            error: INVALID_SUICIDE_ASSIGNEE_MESSAGE,
        });
    }
    const matchedPendingKeys = new Set(
        [pendingReferralId, sa.sourcePendingId, sa.externalIdx]
            .filter(v => typeof v === 'string' && v.trim())
            .map(v => v.trim())
    );
    if (typeof pendingReferralId === 'string' && pendingReferralId.trim() && !sa.sourcePendingId) {
        sa.sourcePendingId = pendingReferralId.trim();
    }
    const existingRecords = getData('SuicideAttempters', []);
    if (matchedPendingKeys.size > 0) {
        const duplicateInLedger = existingRecords.some(r =>
            r && (
                (r.sourcePendingId && matchedPendingKeys.has(String(r.sourcePendingId).trim())) ||
                (r.externalIdx && matchedPendingKeys.has(String(r.externalIdx).trim()))
            )
        );
        if (duplicateInLedger) {
            return res.status(409).json({
                success: false,
                code: 'DUPLICATE_PENDING_REGISTRATION',
                error: '이미 자살시도자 대장에 등록된 메일입니다.',
            });
        }
        const pendingList = getData('PendingReferrals', []);
        const matchedPendingItems = pendingList.filter(p =>
            p && (
                (p.id && matchedPendingKeys.has(String(p.id))) ||
                (p.externalIdx && matchedPendingKeys.has(String(p.externalIdx)))
            )
        );
        const actorId = String(req.auth?.id || req.auth?.userId || '').trim();
        const isAdminActor = req.auth?.role === 'admin';
        for (const pendingItem of matchedPendingItems) {
            if (
                pendingItem.status === 'completed'
                || pendingItem.registeredSuicideUid
                || isSuicideCandidateAlreadyRegistered(existingRecords, pendingItem)
            ) {
                return res.status(409).json({
                    success: false,
                    code: 'DUPLICATE_PENDING_REGISTRATION',
                    error: '이미 자살시도자 대장에 등록된 메일입니다.',
                });
            }
            if (pendingItem.dismissedAt) {
                return res.status(409).json({
                    success: false,
                    code: 'PENDING_DISMISSED',
                    error: '제외된 메일은 먼저 복원한 뒤 등록해 주세요.',
                });
            }
            const claimerId = typeof pendingItem.assignedStaffId === 'string' ? pendingItem.assignedStaffId.trim() : '';
            if (claimerId && claimerId !== actorId && !isAdminActor) {
                const claimerName = pendingItem.assignedStaffName || '다른 직원';
                return res.status(409).json({
                    success: false,
                    code: 'CLAIMED_BY_OTHER',
                    error: `이미 ${claimerName}님이 접수한 메일입니다.`,
                });
            }
        }
    }
    const records = [...existingRecords];
    const trashed = getData('Trash', []).filter(t => t && t._trashSource === 'SuicideAttempters');
    const takenUids = new Set([...records, ...trashed].map(r => r && r.uid).filter(Boolean));
    if (!sa.uid || takenUids.has(sa.uid)) {
        const year =
            (/^(\d{4})-/.exec(String(sa.uid || '')) || [])[1] ||
            (/^(\d{4})/.exec(String(sa.receiptDate || '')) || [])[1] ||
            todayKst().slice(0, 4);
        const maxSeq = [...takenUids]
            .filter(uid => String(uid).startsWith(`${year}-`))
            .reduce((max, uid) => Math.max(max, parseInt(String(uid).split('-')[1], 10) || 0), 0);
        sa.uid = `${year}-${String(maxSeq + 1).padStart(3, '0')}`;
    }
    sa.version = 1;
    sa.updatedAt = new Date().toISOString();
    sa.lastModifiedBy = req.auth?.id || req.auth?.userId || null;
    const preparedSa = applyAutomaticSuicideClosedDate(null, sa, todayKst());
    records.push(preparedSa);
    await persistData('SuicideAttempters', records);
    if (matchedPendingKeys.size > 0) {
        await mutatePendingReferrals({ getData, persistData }, (list) => {
            let touched = false;
            const nextList = list.map(p => {
                if (!p) return p;
                const matches =
                    (p.id && matchedPendingKeys.has(String(p.id))) ||
                    (p.externalIdx && matchedPendingKeys.has(String(p.externalIdx)));
                if (!matches) return p;
                touched = true;
                const copy = {
                    ...p,
                    status: 'completed',
                    registeredAt: preparedSa.updatedAt,
                    registeredSuicideUid: preparedSa.uid,
                };
                delete copy.dismissedAt;
                delete copy.dismissedBy;
                return copy;
            });
            return { persist: touched, nextList, result: touched };
        });
    }
    res.json({ success: true, record: maskSuicideRecordForActor(preparedSa, req) });
});

app.use(
    '/api/suicide-share',
    createSuicideShareRouter({
        getData,
        persistData,
        getOrgSettings,
        requireAuth,
        requireAdmin,
        suicideRegistrationLock,
        activityLog,
    }),
);

const ispAchievementCache = new Map();
const analysisHttpResponseCache = new Map();

function clearIspAchievementCache() {
    console.log('[CACHE] Clearing ISP Achievement Cache');
    ispAchievementCache.clear();
    analysisHttpResponseCache.clear();
}


function parseCountValue(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (value === '-') return 0;
    const n = Number(String(value).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
}

const CATEGORY_LABEL_MAP = {
    individual: '개별상담',
    resource: '자원조정',
    '개별상담': '개별상담',
    '자원조정': '자원조정'
};

const COUNSELING_TYPE_LABEL_MAP = {
    inOffice: '내소',
    visit: '방문',
    phone: '전화',
    online: '온라인',
    내소: '내소',
    방문: '방문',
    전화: '전화',
    온라인: '온라인'
};

function normalizeKey(value) {
    return String(value ?? '').trim();
}

function getSessionCategory(session) {
    const raw = normalizeKey(
        session?.category ??
        session?.majorCategory ??
        session?.mainCategory ??
        session?.대분류 ??
        session?.구분
    );
    return CATEGORY_LABEL_MAP[raw] || raw;
}

function getSessionType(session) {
    const raw = normalizeKey(
        session?.type ??
        session?.subCategory ??
        session?.subType ??
        session?.소분류 ??
        session?.label
    );
    return COUNSELING_TYPE_LABEL_MAP[raw] || raw;
}

function normalizeText(value) {
    return String(value || '').trim().replace(/\s+/g, '').replace(/[()]/g, '');
}

function getMajorCategory(row) {
    return normalizeText(
        row?.majorCategory ??
        row?.mainCategory ??
        row?.category ??
        row?.group ??
        row?.대분류 ??
        row?.구분
    );
}

function getSubCategory(row) {
    return normalizeText(
        row?.subCategory ??
        row?.subType ??
        row?.type ??
        row?.label ??
        row?.name ??
        row?.소분류 ??
        row?.상세구분
    );
}

function getMonthlyValueFromRow(row, month) {
    const candidates = [
        row?.monthly?.[month],
        row?.monthly?.[month - 1],
        row?.months?.[month - 1],
        row?.monthlyData?.[month - 1],
        row?.[`month${month}`],
        row?.[`m${month}`],
        row?.[`${month}월`],
        row?.[String(month)]
    ];
    for (const value of candidates) {
        if (value !== undefined && value !== null && value !== '') return parseCountValue(value);
    }
    return 0;
}

function getAnalysisVersion(analysisData) {
    if (!analysisData) return 'empty';
    return analysisData.savedAt || `${analysisData.memberPerformance?.length || 0}-${analysisData.ispPlans?.length || 0}`;
}

function parseFlexibleUtcDay(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const m = text.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
    if (m) {
        const year = Number(m[1]);
        const month = Number(m[2]);
        const day = Number(m[3]);
        const utcMs = Date.UTC(year, month - 1, day);
        const check = new Date(utcMs);
        if (check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day) {
            return {
                ymd: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
                dayNumber: Math.trunc(utcMs / 86400000),
            };
        }
    }
    const kstYmd = toKstDateString(text);
    if (kstYmd) {
        const [y, mo, d] = kstYmd.split('-').map(Number);
        return { ymd: kstYmd, dayNumber: Math.trunc(Date.UTC(y, mo - 1, d) / 86400000) };
    }
    return null;
}

function evaluateIspAchievement(actualCount, targetCount, month, year) {
    const [kstYearStr, kstMonthStr] = todayKst().split('-');
    const currentYear = Number(kstYearStr);
    const currentMonth = Number(kstMonthStr);

    const isFuture = (year > currentYear) || (year === currentYear && month > currentMonth);
    const isCurrent = (year === currentYear && month === currentMonth);

    if (isFuture) {
        return { status: 'future', label: '평가전', isFuture: true, isCurrent: false };
    }

    if (isCurrent) {
        // 현재월: 목표 달성시 달성(진행중), 미달시 진행중
        return {
            status: actualCount >= targetCount && targetCount > 0 ? 'success' : 'inprogress',
            label: actualCount >= targetCount && targetCount > 0 ? '달성(진행중)' : '진행중',
            isFuture: false,
            isCurrent: true
        };
    }

    // 과거월
    if (targetCount === 0) {
        return { status: 'not_evaluated', label: '미평가', isFuture: false, isCurrent: false };
    }

    if (actualCount >= targetCount) {
        return { status: 'success', label: '달성', isFuture: false, isCurrent: false };
    } else {
        return { status: 'fail', label: '미달', isFuture: false, isCurrent: false };
    }
}

function isIndividualCounselingRow(row) {
    const category = getSessionCategory(row);
    const type = getSessionType(row);
    if (category.includes('ISP') || type.includes('ISP')) return false;
    if (category.includes('기록') || type.includes('기록')) return false;

    const isMajor = category === '개별상담';
    const isSub = ['내소', '방문', '전화', '온라인'].includes(type);
    return isMajor && isSub;
}

function isResourceCoordinationRow(row) {
    const category = getSessionCategory(row);
    if (category.includes('ISP')) return false;
    return category === '자원조정';
}

function calculateInterventionActualForMemberMonth(member, month) {
    // 1. Try detailedSessions (granular data)
    const sessions = member.detailedSessions || [];
    let count = 0;
    let foundInSessions = false;

    sessions.forEach(s => {
        if (Number(s.month) !== month) return;
        if (isIndividualCounselingRow(s) || isResourceCoordinationRow(s)) {
            count += (s.value !== undefined && s.value !== null && s.value !== '') ? parseCountValue(s.value) : 1;
            foundInSessions = true;
        }
    });

    if (foundInSessions) return count;

    // 2. Fallback to performanceRows (aggregated data) if sessions are empty
    const performanceRows = member.performanceRows || member.children || member.rows || member.details || [];
    let fallbackCount = 0;
    performanceRows.forEach(row => {
        if (isIndividualCounselingRow(row) || isResourceCoordinationRow(row)) {
            fallbackCount += getMonthlyValueFromRow(row, month);
        }
    });

    return fallbackCount;
}

const requireAnalysisEditor = requireRole(['admin', 'manager']);

const resolveAnalysisUserContext = (req) => {
    const users = getData('Users', []);
    const user = users.find(u => u && u.id === req.auth?.id) || req.auth || {};
    const role = normalizeUserRole(String(user.role || 'user').toLowerCase());
    const userTeam = user.team || '';
    const settings = getOrgSettings();
    const isUnrestricted = role === 'admin' || role === 'manager';
    const scopeKey = isUnrestricted ? 'all' : `team:${userTeam || 'none'}`;
    return { users, role, userTeam, settings, isUnrestricted, scopeKey };
};

const filterCaseAnalysisDataForReq = (data, req) => {
    if (!data) return data;
    const { users, role, userTeam, settings } = resolveAnalysisUserContext(req);
    return filterAnalysisForUser(data, { role, userTeam, users, settings });
};

// ISP ACHIEVEMENT YEARLY ANALYTICS
app.get('/api/analysis/isp-achievement-yearly', requireAuth, (req, res) => {
    const startTotal = performance.now();
    const { year, detailLevel = 'summary' } = req.query;

    if (!year) return res.status(400).json({ success: false, error: "Year is required (YYYY)" });

    const targetYear = parseInt(year);
    const analysisBlob = getData('GlobalCaseAnalysis', null);

    if (!analysisBlob || (!analysisBlob.memberPerformance && !analysisBlob.data)) {
        return res.json({ success: true, data: {} });
    }

    const rawAnalysisData = analysisBlob.memberPerformance ? analysisBlob : analysisBlob.data;
    const { scopeKey } = resolveAnalysisUserContext(req);
    const analysisData = filterCaseAnalysisDataForReq(rawAnalysisData, req);
    const version = getAnalysisVersion(rawAnalysisData);
    const cacheKey = `isp-yearly:${year}:${version}:${detailLevel}:${ISP_POLICY_VERSION}:${scopeKey}`;

    // --- CACHE HIT ---
    if (ispAchievementCache.has(cacheKey)) {
        const cached = ispAchievementCache.get(cacheKey);
        return res.json({
            ...cached,
            diagnostics: {
                ...cached.diagnostics,
                cache: { hit: true }
            }
        });
    }

    const { memberPerformance, ispPlans } = analysisData;
    const tPrepStart = performance.now();

    // 1. Pre-indexing
    const ispByRegNo = {};
    const ispByName = {};
    (ispPlans || []).forEach(plan => {
        const regKey = normalizeMemberRegistrationNo(plan.registrationNo);
        const nameKey = normalizePersonName(plan.memberName);
        if (regKey) {
            if (!ispByRegNo[regKey]) ispByRegNo[regKey] = [];
            ispByRegNo[regKey].push(plan);
        }
        if (nameKey) {
            if (!ispByName[nameKey]) ispByName[nameKey] = [];
            ispByName[nameKey].push(plan);
        }
    });

    const membersByName = {};
    const regNoCounts = {};

    memberPerformance.forEach(m => {
        const nameKey = normalizePersonName(m.memberName);
        if (nameKey) {
            if (!membersByName[nameKey]) membersByName[nameKey] = [];
            membersByName[nameKey].push(m);
        }

        const reg = normalizeMemberRegistrationNo(m.registrationNo);
        if (reg) {
            regNoCounts[reg] = (regNoCounts[reg] || 0) + 1;
        }
    });

    const duplicateRegistrationNoCounts = {};
    Object.entries(regNoCounts).forEach(([reg, count]) => {
        if (count > 1) duplicateRegistrationNoCounts[reg] = count;
    });

    const result = {};
    const membersList = [];

    memberPerformance.forEach((member, index) => {
        const evaluationKey = buildMemberEvaluationKey(member);
        const normRegNo = normalizeMemberRegistrationNo(member.registrationNo);
        const normMemberName = normalizePersonName(member.memberName);

        let matchedIspPlans = [];
        let matchStatus = 'NOT_MATCHED';
        let matchMethod = 'NONE';
        let matchReason = '';

        if (normRegNo && ispByRegNo[normRegNo] && duplicateRegistrationNoCounts[normRegNo]) {
            matchStatus = 'DUPLICATE_REG_BLOCKED';
            matchReason = 'DUPLICATE_REGISTRATION_NO';
        } else if (normRegNo && ispByRegNo[normRegNo]) {
            matchedIspPlans = ispByRegNo[normRegNo];
            matchStatus = 'MATCHED';
            matchMethod = 'NORMALIZED_MEMBER_REGISTRATION_NO';
            matchReason = 'MATCHED_BY_NORMALIZED_MEMBER_REGISTRATION_NO';
        } else if (normMemberName && ispByName[normMemberName]) {
            const sameNameRows = ispByName[normMemberName];
            const masterCount = (membersByName[normMemberName] || []).length;

            if (masterCount > 1) {
                matchStatus = 'AMBIGUOUS';
                matchReason = 'MULTIPLE_MASTER_MEMBERS_WITH_SAME_NAME';
            } else {
                matchedIspPlans = sameNameRows;
                matchStatus = 'MATCHED';
                matchMethod = 'EXACT_NAME_UNIQUE_HISTORY';
                matchReason = 'MATCHED_BY_EXACT_NAME_UNIQUE_HISTORY_FALLBACK';
            }
        }

        const monthlyItems = [];
        const effectiveSegments = [];

        if (matchStatus === 'MATCHED' && matchedIspPlans.length > 0) {
            const normalizedPlans = matchedIspPlans
                .map(p => ({ plan: p, parsed: parseFlexibleUtcDay(p?.establishedDate) }))
                .filter(entry => entry.parsed !== null)
                .sort((a, b) => a.parsed.dayNumber - b.parsed.dayNumber);
            const yearStartDay = Math.trunc(Date.UTC(targetYear, 0, 1) / 86400000);
            const yearEndDay = Math.trunc(Date.UTC(targetYear, 11, 31) / 86400000);
            const preYearPlans = normalizedPlans.filter(entry => entry.parsed.dayNumber < yearStartDay);
            if (preYearPlans.length > 0) {
                effectiveSegments.push({
                    startDate: `${targetYear}-01-01`,
                    startDay: yearStartDay,
                    plan: preYearPlans[preYearPlans.length - 1].plan,
                });
            }
            normalizedPlans
                .filter(entry => entry.parsed.dayNumber >= yearStartDay && entry.parsed.dayNumber <= yearEndDay)
                .forEach(entry => {
                    effectiveSegments.push({
                        startDate: entry.parsed.ymd,
                        startDay: entry.parsed.dayNumber,
                        plan: entry.plan,
                    });
                });
        }

        for (let m = 1; m <= 12; m++) {
            const monthStartDay = Math.trunc(Date.UTC(targetYear, m - 1, 1) / 86400000);
            const monthEndDay = Math.trunc(Date.UTC(targetYear, m, 0) / 86400000);

            const applicableSegments = effectiveSegments.filter((seg, idx) => {
                const nextSeg = effectiveSegments[idx + 1];
                const segEndDay = nextSeg ? nextSeg.startDay - 1 : Infinity;
                return seg.startDay <= monthEndDay && segEndDay >= monthStartDay;
            });

            let totalTarget = 0;
            let managementTypeSummary = "";
            const mergedSegmentsList = [];

            const mergeMap = new Map();
            applicableSegments.forEach(seg => {
                const idx = effectiveSegments.indexOf(seg);
                const nextSeg = effectiveSegments[idx + 1];
                const actualStartDay = Math.max(seg.startDay, monthStartDay);
                const actualEndDay = Math.min(nextSeg ? nextSeg.startDay - 1 : monthEndDay, monthEndDay);
                const overlapDays = actualEndDay - actualStartDay + 1;
                if (overlapDays > 0) {
                    const type = seg.plan.managementCategory || '유지관리';
                    if (!mergeMap.has(type)) mergeMap.set(type, { days: 0 });
                    const entry = mergeMap.get(type);
                    entry.days += overlapDays;
                }
            });

            mergeMap.forEach((data, type) => {
                const { days } = data;
                let segTarget = 0;
                const catShort = type.substring(0, 2);
                if (type.includes('고위험')) segTarget = Math.ceil(days / 7);
                else if (type.includes('중위험')) segTarget = Math.ceil(days / 15);
                else if (type.includes('저위험')) segTarget = days >= 1 ? 1 : 0;
                else if (type.includes('집중')) segTarget = Math.ceil(days / 7);
                // 일시관리(월 1회 이상 달성 기준)도 유지/단기와 동일하게 월 1회 목표로 인식
                else if (type.includes('유지') || type.includes('단기') || type.includes('일시')) segTarget = days >= 1 ? 1 : 0;

                totalTarget += segTarget;
                managementTypeSummary += (managementTypeSummary ? ' / ' : '') + `${catShort} ${Math.round(days)}일`;

                if (detailLevel !== 'summary') {
                    mergedSegmentsList.push({
                        managementType: type,
                        days: Math.round(days),
                        target: segTarget
                    });
                }
            });

            const actualCount = calculateInterventionActualForMemberMonth(member, m);
            const evaluation = evaluateIspAchievement(actualCount, totalTarget, m, targetYear);

            const monthItem = {
                month: m,
                managementTypeSummary: managementTypeSummary || "-",
                targetCount: totalTarget,
                actualCount: actualCount,
                evaluationLabel: evaluation.label,
                evaluationResult: evaluation.status.toUpperCase(),
                isFutureMonth: evaluation.isFuture,
                isCurrentMonth: evaluation.isCurrent
            };

            if (detailLevel === 'summary') {
                monthlyItems.push(monthItem);
            } else {
                // For detailed, we might want to calculate breakdown here
                const breakdown = { inOffice: 0, visit: 0, phone: 0, online: 0 };
                (member.detailedSessions || []).forEach(s => {
                    if (Number(s.month) === m && (isIndividualCounselingRow(s) || isResourceCoordinationRow(s))) {
                        const type = String(s.type || '').trim();
                        if (type === '내소' || type.includes('office')) breakdown.inOffice++;
                        else if (type === '방문' || type.includes('visit')) breakdown.visit++;
                        else if (type === '전화' || type.includes('phone')) breakdown.phone++;
                        else if (type === '온라인' || type.includes('online')) breakdown.online++;
                    }
                });

                monthlyItems.push({
                    ...monthItem,
                    actualCountBreakdown: breakdown,
                    mergedSegments: mergedSegmentsList
                });
            }
        }

        const memberResult = {
            memberEvaluationKey: evaluationKey,
            sourceIndex: index,
            memberName: member.memberName,
            registrationNo: member.registrationNo,
            normalizedMemberName: normMemberName,
            normalizedMemberRegistrationNo: normRegNo,
            ispMatched: matchStatus === 'MATCHED',
            ispMatchStatus: matchStatus,
            ispMatchMethod: matchMethod,
            ispMatchReason: matchReason,
            monthly: monthlyItems
        };

        result[evaluationKey] = memberResult;
        membersList.push(memberResult);
    });

    const tEnd = performance.now();
    const response = {
        success: true,
        year: targetYear,
        detailLevel,
        data: result,
        members: membersList,
        diagnostics: {
            computeMs: (tEnd - tPrepStart).toFixed(2),
            totalMs: (tEnd - startTotal).toFixed(2),
            policy: ISP_POLICY_VERSION,
            duplicateRegistrationNoCounts,
            cache: { hit: false }
        }
    };

    ispAchievementCache.set(cacheKey, response);
    res.json(response);
});

function normalizeProjectedStaffName(raw) {
    return String(raw ?? '').normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');
}

function maskProjectedMemberName(raw) {
    const chars = [...String(raw ?? '').trim()];
    return chars.length < 2 ? chars.join('') : [chars[0], '0', ...chars.slice(2)].join('');
}

function toProjectedDateKey(value) {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? '' : new Date(value.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    }
    const text = String(value ?? '').trim();
    const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
    const m = compact || text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

function toProjectedAge(raw) {
    if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.floor(n);
}

const PROJECTED_GENERIC_AGE_PROG_RE = /^(성인|일반정신|지역사회정신|정신건강증진|증진사업|노인|중독|알코올|우울)/;

function buildProjectedSessionHints(filtered) {
    const briefingMembers = Array.isArray(filtered.briefingMembers) ? filtered.briefingMembers : [];
    const registrations = Array.isArray(filtered.registrations) ? filtered.registrations : [];
    const roster = Array.isArray(filtered.caseMeeting?.roster) ? filtered.caseMeeting.roster : [];
    if (briefingMembers.length === 0) return new Map();

    const programByCounselorAndMasked = new Map();
    const uniqueProgramByMasked = new Map();
    const registerProgramHint = (rawName, rawAssignee, rawProgram) => {
        const prog = String(rawProgram ?? '').trim();
        const masked = maskProjectedMemberName(rawName ?? '');
        const normAssignee = normalizeProjectedStaffName(rawAssignee ?? '');
        if (!prog || !masked) return;
        if (normAssignee && !programByCounselorAndMasked.has(`${normAssignee}::${masked}`)) {
            programByCounselorAndMasked.set(`${normAssignee}::${masked}`, prog);
        }
        if (!uniqueProgramByMasked.has(masked)) {
            uniqueProgramByMasked.set(masked, prog);
        } else if (uniqueProgramByMasked.get(masked) !== prog) {
            uniqueProgramByMasked.set(masked, null);
        }
    };

    for (const reg of registrations) {
        if (reg) registerProgramHint(reg.name, reg.assignee, reg.program);
    }
    for (const member of roster) {
        if (member) registerProgramHint(member.name, member.assignee, member.program);
    }

    const hintsByKey = new Map();
    for (const member of briefingMembers) {
        if (!member) continue;
        const masked = maskProjectedMemberName(member.memberName ?? member.name ?? member.normalizedName ?? '');
        const normMain = normalizeProjectedStaffName(member.mainCounselor ?? '');
        const age = toProjectedAge(member.age);
        for (const s of Array.isArray(member.sessions) ? member.sessions : []) {
            if (!s || (s.category !== 'individual' && s.category !== 'resource')) continue;
            const normCounselor = normalizeProjectedStaffName(s.counselor || member.mainCounselor || '');
            const dateKey = toProjectedDateKey(s.date);
            if (!normCounselor || !dateKey) continue;
            const prog = (masked && programByCounselorAndMasked.get(`${normCounselor}::${masked}`))
                || (normMain && masked && programByCounselorAndMasked.get(`${normMain}::${masked}`))
                || (masked && uniqueProgramByMasked.get(masked))
                || '';
            if (!prog && age === null) continue;
            const key = `${normCounselor}|${dateKey}|${s.category}|${s.type}`;
            const queue = hintsByKey.get(key) || [];
            queue.push({
                ...(prog ? { program: prog } : {}),
                ...(age !== null ? { age } : {}),
            });
            hintsByKey.set(key, queue);
        }
    }
    return hintsByKey;
}

function projectCaseMeetingAnalysis(filtered) {
    if (!filtered || typeof filtered !== 'object') return null;
    const caseMeeting = filtered.caseMeeting || null;
    const sessionHints = buildProjectedSessionHints(filtered);
    return {
        registrations: Array.isArray(filtered.registrations) ? filtered.registrations : [],
        caseMeeting,
        counselorPerformance: Array.isArray(filtered.counselorPerformance)
            ? filtered.counselorPerformance.map(c => {
                const normCounselor = normalizeProjectedStaffName(c?.counselorName || '');
                return {
                    counselorName: c?.counselorName || '',
                    department: c?.department || '',
                    allSessions: Array.isArray(c?.allSessions)
                        ? c.allSessions
                            .filter(s => s && s.category !== 'general')
                            .map(s => {
                                let hint = null;
                                if (sessionHints.size > 0) {
                                    const key = `${normCounselor}|${toProjectedDateKey(s.date)}|${s.category || 'individual'}|${s.type}`;
                                    const queue = sessionHints.get(key);
                                    if (queue && queue.length > 0) hint = queue.shift();
                                }
                                const directProg = String(s.program ?? '').trim();
                                const hintProg = String(hint?.program ?? '').trim();
                                const resolvedProg = (!directProg || PROJECTED_GENERIC_AGE_PROG_RE.test(directProg.replace(/\s+/g, '')))
                                    ? (hintProg || directProg)
                                    : directProg;
                                const resolvedAge = s.age !== undefined ? s.age : hint?.age;
                                return {
                                    date: s.date,
                                    type: s.type,
                                    ...(s.category ? { category: s.category } : {}),
                                    ...(resolvedProg ? { program: resolvedProg } : {}),
                                    ...(resolvedAge !== undefined ? { age: resolvedAge } : {}),
                                    ...(s.subTeam ? { subTeam: s.subTeam } : {}),
                                };
                            })
                        : [],
                };
            })
            : [],
    };
}

function buildAnalysisAuthSignature(req) {
    const { users, userTeam, settings, isUnrestricted, scopeKey } = resolveAnalysisUserContext(req);
    if (isUnrestricted) return 'all';
    const subSig = JSON.stringify({
        parent: settings?.subTeamParent || '',
        subTeams: settings?.subTeams || [],
        teams: settings?.teams || [],
        subTeamReports: settings?.subTeamReports || {},
        extra: settings?.caseAnalysisExtraStaff || [],
    });
    const teamStaffSig = users
        .filter(u => u && u.name && u.team)
        .map(u => `${u.id || ''}:${u.name}:${u.team}`)
        .join('|');
    return `${scopeKey}::${userTeam}::${subSig}::${teamStaffSig}`;
}

app.get('/api/analysis/current', requireAuth, (req, res) => {
    try {
        const rawData = getData('GlobalCaseAnalysis', null);
        if (!rawData) return res.json({ success: true, data: null });

        const requestedView = req.query.view === 'case-meeting' ? 'case-meeting' : 'full';
        const cacheKey = `${requestedView}::${buildAnalysisAuthSignature(req)}`;
        const cached = analysisHttpResponseCache.get(cacheKey);
        if (cached && cached.rawRef === rawData) {
            return res.type('application/json').send(cached.jsonString);
        }

        const filtered = filterCaseAnalysisDataForReq(rawData, req);
        const projected = requestedView === 'case-meeting'
            ? projectCaseMeetingAnalysis(filtered)
            : filtered;
        const jsonString = JSON.stringify({ success: true, data: projected });
        analysisHttpResponseCache.set(cacheKey, { rawRef: rawData, jsonString });
        res.type('application/json').send(jsonString);
    } catch (err) {
        console.error('❌ GET /api/analysis/current error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

const ANALYSIS_CHUNK_TTL_MS = 10 * 60 * 1000;
const ANALYSIS_MAX_CHUNKS = 2000;
const ANALYSIS_MAX_CHUNK_BYTES = 5 * 1024 * 1024;
const ANALYSIS_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const ANALYSIS_MAX_ACTIVE_UPLOADS = 8;
const analysisChunkUploads = new Map();

function pruneExpiredAnalysisChunkUploads(now = Date.now()) {
    for (const [key, session] of analysisChunkUploads.entries()) {
        if (!session || now - session.updatedAt > ANALYSIS_CHUNK_TTL_MS) {
            analysisChunkUploads.delete(key);
        }
    }
}

async function commitGlobalCaseAnalysis(incomingData) {
    if (!fileLocks['GlobalCaseAnalysis']) {
        fileLocks['GlobalCaseAnalysis'] = Promise.resolve();
    }
    const currentLock = fileLocks['GlobalCaseAnalysis'];
    const writeOp = async () => {
        const existing = getData('GlobalCaseAnalysis', null);
        const validation = validateIncomingCaseAnalysis(incomingData, existing);
        if (!validation.ok) {
            const err = new Error(validation.message);
            err.status = 400;
            err.code = validation.code;
            throw err;
        }

        const merged = mergeAnalysisComments(existing, incomingData);
        try {
            await createBackup('GlobalCaseAnalysis');
        } catch (backupErr) {
            console.error(`Pre-save backup failed for GlobalCaseAnalysis: ${backupErr}`);
        }

        const filePath = path.join(DATA_DIR, 'GlobalCaseAnalysis.json');
        const dataToSave = JSON.stringify(merged);
        const expectedBytes = Buffer.byteLength(dataToSave, 'utf8');
        let lastErr = null;

        for (let i = 0; i < 3; i++) {
            const tempPath = `${filePath}.tmp.${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            try {
                const fh = await fs.promises.open(tempPath, 'w');
                try {
                    await fh.writeFile(dataToSave, 'utf8');
                    await fh.sync();
                } finally {
                    await fh.close();
                }
                const stat = await fs.promises.stat(tempPath);
                if (!stat || stat.size !== expectedBytes || stat.size <= 2) {
                    throw new Error('Incomplete GlobalCaseAnalysis write detected');
                }
                await fs.promises.rename(tempPath, filePath);
                const generation = (writeGenerations['GlobalCaseAnalysis'] || 0) + 1;
                writeGenerations['GlobalCaseAnalysis'] = generation;
                const committedCopy = JSON.parse(dataToSave);
                committedSnapshots['GlobalCaseAnalysis'] = committedCopy;
                memoryCache['GlobalCaseAnalysis'] = structuredClone(committedCopy);
                clearIspAchievementCache();
                return;
            } catch (e) {
                lastErr = e;
                console.error(`Attempt ${i + 1} failed saving GlobalCaseAnalysis:`, e.message);
                if (fs.existsSync(tempPath)) {
                    try { await fs.promises.unlink(tempPath); } catch {}
                }
                if (i < 2) {
                    await new Promise(r => setTimeout(r, Math.pow(2, i) * 100));
                }
            }
        }

        throw lastErr || new Error('Failed to persist GlobalCaseAnalysis after 3 attempts');
    };

    const nextLock = currentLock.then(writeOp, writeOp);
    fileLocks['GlobalCaseAnalysis'] = nextLock.catch(() => {});
    return nextLock;
}

app.post('/api/analysis/current', requireAuth, requireAnalysisEditor, async (req, res) => {
    try {
        pruneExpiredAnalysisChunkUploads();
        const chunkUpload = req.body && typeof req.body === 'object' ? req.body.chunkUpload : undefined;

        if (chunkUpload !== undefined) {
            if (!chunkUpload || typeof chunkUpload !== 'object' || Array.isArray(chunkUpload)) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_CHUNK_UPLOAD',
                    error: '청크 업로드 요청 형식이 올바르지 않습니다.',
                });
            }

            const uploadId = typeof chunkUpload.uploadId === 'string' ? chunkUpload.uploadId.trim() : '';
            if (!uploadId || uploadId.length > 128) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_UPLOAD_ID',
                    error: '유효한 업로드 식별자(uploadId)가 필요합니다.',
                });
            }

            const actorKey = String(req.auth?.id || req.auth?.username || 'unknown');
            if (chunkUpload.abort === true) {
                const targetSession = analysisChunkUploads.get(uploadId);
                if (targetSession && targetSession.actorKey === actorKey) {
                    analysisChunkUploads.delete(uploadId);
                }
                return res.json({ success: true, aborted: true });
            }

            const totalChunks = Number(chunkUpload.totalChunks);
            const chunkIndex = Number(chunkUpload.chunkIndex);
            const chunkText = chunkUpload.chunk;

            if (
                !Number.isInteger(totalChunks) ||
                totalChunks < 1 ||
                totalChunks > ANALYSIS_MAX_CHUNKS ||
                !Number.isInteger(chunkIndex) ||
                chunkIndex < 0 ||
                chunkIndex >= totalChunks ||
                typeof chunkText !== 'string' ||
                chunkText.length === 0
            ) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_CHUNK_METADATA',
                    error: '업로드 조각 번호 또는 내용이 올바르지 않습니다.',
                });
            }

            const chunkBytes = Buffer.byteLength(chunkText, 'utf8');
            if (chunkBytes > ANALYSIS_MAX_CHUNK_BYTES) {
                return res.status(413).json({
                    success: false,
                    code: 'PAYLOAD_TOO_LARGE',
                    error: '개별 업로드 조각 크기가 허용 한도를 초과했습니다.',
                });
            }

            let session = analysisChunkUploads.get(uploadId);
            if (session) {
                if (session.actorKey !== actorKey) {
                    return res.status(403).json({
                        success: false,
                        code: 'FORBIDDEN',
                        error: '다른 사용자의 업로드 세션에 접근할 수 없습니다.',
                    });
                }
                if (session.totalChunks !== totalChunks) {
                    analysisChunkUploads.delete(uploadId);
                    return res.status(400).json({
                        success: false,
                        code: 'CHUNK_TOTAL_MISMATCH',
                        error: '업로드 조각 총개수가 일치하지 않아 업로드를 중단했습니다.',
                    });
                }
            } else {
                if (analysisChunkUploads.size >= ANALYSIS_MAX_ACTIVE_UPLOADS) {
                    let oldestKey = null;
                    let oldestTs = Infinity;
                    for (const [k, s] of analysisChunkUploads.entries()) {
                        if (s.updatedAt < oldestTs) {
                            oldestTs = s.updatedAt;
                            oldestKey = k;
                        }
                    }
                    if (oldestKey !== null) {
                        analysisChunkUploads.delete(oldestKey);
                    }
                }
                session = {
                    actorKey,
                    totalChunks,
                    chunks: new Array(totalChunks),
                    receivedCount: 0,
                    totalBytes: 0,
                    updatedAt: Date.now(),
                };
                analysisChunkUploads.set(uploadId, session);
            }

            const prevChunk = session.chunks[chunkIndex];
            const prevBytes = typeof prevChunk === 'string' ? Buffer.byteLength(prevChunk, 'utf8') : 0;
            const nextTotalBytes = session.totalBytes - prevBytes + chunkBytes;
            if (nextTotalBytes > ANALYSIS_MAX_TOTAL_BYTES) {
                analysisChunkUploads.delete(uploadId);
                return res.status(413).json({
                    success: false,
                    code: 'PAYLOAD_TOO_LARGE',
                    error: '업로드 데이터가 허용 크기를 초과했습니다.',
                });
            }

            if (prevChunk === undefined) {
                session.receivedCount += 1;
            }
            session.chunks[chunkIndex] = chunkText;
            session.totalBytes = nextTotalBytes;
            session.updatedAt = Date.now();

            if (chunkIndex < totalChunks - 1) {
                return res.json({
                    success: true,
                    partial: true,
                    chunkIndex,
                    receivedChunks: session.receivedCount,
                    totalChunks,
                });
            }

            const hasMissingChunk =
                session.receivedCount !== totalChunks ||
                session.chunks.some(part => typeof part !== 'string' || part.length === 0);
            if (hasMissingChunk) {
                analysisChunkUploads.delete(uploadId);
                return res.status(400).json({
                    success: false,
                    code: 'INCOMPLETE_ANALYSIS_UPLOAD',
                    error: '일부 업로드 조각이 누락되어 기존 분석 결과를 유지했습니다.',
                });
            }

            const assembledJson = session.chunks.join('');
            analysisChunkUploads.delete(uploadId);

            let parsedData;
            try {
                parsedData = JSON.parse(assembledJson);
            } catch {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_ANALYSIS_JSON',
                    error: '업로드된 분석 데이터 JSON이 손상되어 기존 분석 결과를 유지했습니다.',
                });
            }

            await commitGlobalCaseAnalysis(parsedData);
            return res.json({ success: true });
        }

        await commitGlobalCaseAnalysis(req.body?.data);
        return res.json({ success: true });
    } catch (err) {
        if (err && err.status === 400) {
            return res.status(400).json({
                success: false,
                code: err.code || 'INVALID_ANALYSIS_PAYLOAD',
                error: err.message,
            });
        }
        console.error('❌ POST /api/analysis/current error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// BRIEFING SUPERVISION COMMENTS API (설계서 §3.3, §4.5)
app.post('/api/analysis/briefing-comments', requireAuth, async (req, res) => {
    try {
        const { memberKey, text } = req.body;
        if (!memberKey || !text || !String(text).trim()) {
            return res.status(400).json({ success: false, error: '내용이 없습니다.' });
        }

        let data = getData('GlobalCaseAnalysis', null);
        if (!data) data = {};
        if (!data.briefingComments) data.briefingComments = {};
        if (!Array.isArray(data.briefingComments[memberKey])) {
            data.briefingComments[memberKey] = [];
        }

        const authorId = String(req.auth?.id || '').trim();
        const author = req.auth?.name || req.auth?.username || '상담사';
        const comment = {
            id: `c_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            text: String(text).trim(),
            author,
            authorId,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        data.briefingComments[memberKey].push(comment);
        await persistData('GlobalCaseAnalysis', data);
        analysisHttpResponseCache.clear();
        res.json({ success: true, comment, comments: data.briefingComments[memberKey] });
    } catch (err) {
        console.error('❌ POST /api/analysis/briefing-comments error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/analysis/briefing-comments', requireAuth, async (req, res) => {
    try {
        const { memberKey, commentId, text } = req.body;
        if (!memberKey || !commentId || !text || !String(text).trim()) {
            return res.status(400).json({ success: false, error: '필수 항목이 누락되었습니다.' });
        }

        let data = getData('GlobalCaseAnalysis', null);
        if (!data || !data.briefingComments || !Array.isArray(data.briefingComments[memberKey])) {
            return res.status(404).json({ success: false, error: '코멘트를 찾을 수 없습니다.' });
        }

        const comment = data.briefingComments[memberKey].find(c => c.id === commentId);
        if (!comment) {
            return res.status(404).json({ success: false, error: '코멘트를 찾을 수 없습니다.' });
        }

        const currentUserId = String(req.auth?.id || '').trim();
        const isAdmin = req.auth?.role === 'admin';
        const isOwner = Boolean(currentUserId && comment.authorId && String(comment.authorId).trim() === currentUserId);
        if (!isAdmin && !isOwner) {
            return res.status(403).json({ success: false, error: '본인이 작성한 코멘트만 수정할 수 있습니다.' });
        }

        comment.text = String(text).trim();
        comment.updatedAt = new Date().toISOString();

        await persistData('GlobalCaseAnalysis', data);
        analysisHttpResponseCache.clear();
        res.json({ success: true, comment, comments: data.briefingComments[memberKey] });
    } catch (err) {
        console.error('❌ PUT /api/analysis/briefing-comments error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/analysis/briefing-comments', requireAuth, async (req, res) => {
    try {
        const { memberKey, commentId } = req.body;
        if (!memberKey || !commentId) {
            return res.status(400).json({ success: false, error: '필수 항목이 누락되었습니다.' });
        }

        let data = getData('GlobalCaseAnalysis', null);
        if (!data || !data.briefingComments || !Array.isArray(data.briefingComments[memberKey])) {
            return res.status(404).json({ success: false, error: '코멘트를 찾을 수 없습니다.' });
        }

        const comment = data.briefingComments[memberKey].find(c => c.id === commentId);
        if (!comment) {
            return res.status(404).json({ success: false, error: '코멘트를 찾을 수 없습니다.' });
        }

        const currentUserId = String(req.auth?.id || '').trim();
        const isAdmin = req.auth?.role === 'admin';
        const isOwner = Boolean(currentUserId && comment.authorId && String(comment.authorId).trim() === currentUserId);
        if (!isAdmin && !isOwner) {
            return res.status(403).json({ success: false, error: '본인이 작성한 코멘트만 삭제할 수 있습니다.' });
        }

        data.briefingComments[memberKey] = data.briefingComments[memberKey].filter(c => c.id !== commentId);
        await persistData('GlobalCaseAnalysis', data);
        analysisHttpResponseCache.clear();
        res.json({ success: true, comments: data.briefingComments[memberKey] });
    } catch (err) {
        console.error('❌ DELETE /api/analysis/briefing-comments error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

const toDateKey = (value) => {
    const m = String(value ?? '').trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
};

/**
 * A website referral counts as already handled when a ledger record was created from it, or when the
 * same person (name plus phone or birth date) already has a ledger record with the same referral date.
 * The same person referred again on a different date is a re-referral and must stay visible.
 */
const isWebsiteReferralRegistered = (referrals, pending, pendingDate) => {
    const pendingIds = [pending.externalIdx, pending.id].filter(Boolean).map(String);
    const pendingName = String(pending.name || '').trim();
    const pendingPhone = String(pending.phone || '').replace(/[^0-9]/g, '');
    const dateKey = toDateKey(pendingDate);
    return referrals.some(r => {
        if (!r) return false;
        if (r.externalIdx && pendingIds.includes(String(r.externalIdx))) return true;
        if (!pendingName || String(r.name || '').trim() !== pendingName) return false;
        const rPhone = String(r.phone || '').replace(/[^0-9]/g, '');
        const samePerson = (rPhone && pendingPhone && rPhone === pendingPhone)
            || (r.birthDate && pending.birthDate && String(r.birthDate).trim() === String(pending.birthDate).trim());
        return Boolean(samePerson && dateKey && toDateKey(r.requestDate) === dateKey);
    });
};

const isPendingAlreadyRegistered = (referrals, pending) => {
    if (!pending) return false;
    if (pending.registeredAt || pending.registeredReferralId || pending.status === 'completed') return true;
    return isWebsiteReferralRegistered(
        referrals,
        pending,
        pending.externalReceivedAt || pending.registrationDate || pending.createdAt || pending.requestDate,
    );
};

const isSuicideCandidateAlreadyRegistered = (suicideAttempters, pending) => {
    if (!pending) return false;
    if (
        pending.registeredAt ||
        pending.registeredSuicideUid ||
        pending.registeredReferralId ||
        pending.status === 'completed'
    ) {
        return true;
    }
    const pendingIds = [pending.id, pending.externalIdx].filter(Boolean).map(String);
    if (pendingIds.length === 0) return false;
    return suicideAttempters.some(r => r && (
        (r.sourcePendingId && pendingIds.includes(String(r.sourcePendingId))) ||
        (r.pendingReferralId && pendingIds.includes(String(r.pendingReferralId))) ||
        (r.externalIdx && pendingIds.includes(String(r.externalIdx)))
    ));
};

app.get('/api/pending-referrals/suicide-candidates', requireAuth, (req, res) => {
    if (!canAccessSuicideScope(req)) {
        return res.status(403).json({
            success: false,
            code: 'SUICIDE_ACCESS_DENIED',
            error: '자살시도자 메일 검토함에 접근할 권한이 없습니다.',
        });
    }
    const suicideAttempters = getData('SuicideAttempters', []);
    const candidates = getData('PendingReferrals', []).filter(p =>
        p &&
        isSuicideMailCandidateItem(p) &&
        !p.dismissedAt &&
        !isSpamReferralProbe(p) &&
        !isSuicideCandidateAlreadyRegistered(suicideAttempters, p)
    );
    res.json(candidates);
});

app.get('/api/pending-referrals', requireAuth, (req, res) => {
    const referrals = getData('Referrals', []);
    let allPending = getData('PendingReferrals', []);

    allPending = allPending.filter(p => p && !p.dismissedAt && !isSpamReferralProbe(p));

    const beforeCount = allPending.length;
    allPending = allPending.filter(p => {
        if (!isWebsiteReferralItem(p)) return true;
        return !isPendingAlreadyRegistered(referrals, p);
    });

    if (allPending.length !== beforeCount) {
        console.log(`[pending-referrals] 등록된 것으로 보이는 대기 항목 ${beforeCount - allPending.length}건을 응답에서 제외 (원본 보존)`);
    }

    const websiteList = allPending.filter(p => isWebsiteReferralItem(p));
    res.json(websiteList);
});

// 스크레이퍼 상태 진단 API
app.get('/api/pending-referrals/status', requireAuth, (req, res) => {
    const list = getData('PendingReferrals', []);
    const filePath = path.join(DATA_DIR, 'PendingReferrals.json');
    const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
    const latest = list.reduce((a, b) =>
        (a.createdAt || '') > (b.createdAt || '') ? a : b, {});
    const ageMs = stat ? Date.now() - new Date(stat.mtime).getTime() : Infinity;
    const ageDays = ageMs / 86400000;
    const scraperLagging = ageDays > 1;
    if (scraperLagging) {
        console.warn(`⚠️ [SCRAPER] PendingReferrals.json이 ${ageDays.toFixed(1)}일째 미갱신.`);
    }
    res.json({
        total: list.length,
        pending: list.filter(r => r.status === 'pending').length,
        lastFileModified: stat ? stat.mtime : null,
        latestCreatedAt: latest.createdAt || null,
        ageHours: Math.round(ageMs / 3600000),
        scraperLagging
    });
});

app.post('/api/pending-referrals', requireAuth, async (req, res) => {
    const item = req.body;
    if (!item || typeof item !== 'object' || Array.isArray(item) || !String(item.name || '').trim()) {
        return res.status(400).json({ success: false, error: '이름이 있는 의뢰 한 건(객체)이 필요합니다.' });
    }
    await mutatePendingReferrals({ getData, persistData }, (list) => [...list, item]);
    res.json({ success: true });
});

// [P0] POST /_diag 제거됨 — 무인증 디스크 쓰기 디버그 잔재 (REMOVE)

app.get('/api/health/storage', requireAdmin, (req, res) => {
    try {
        const files = ['Referrals', 'BudgetPlans', 'BudgetTransactions', 'SuicideAttempters', 'Users', 'Trash'];
        const stats = files.map(filename => {
            const filePath = path.join(DATA_DIR, `${filename}.json`);
            let fileInfo = { filename, exists: false, size: 0, lastModified: null, recordCount: 0 };

            if (fs.existsSync(filePath)) {
                const stat = fs.statSync(filePath);
                fileInfo.exists = true;
                fileInfo.size = stat.size;
                fileInfo.lastModified = stat.mtime;

                // Get record count from memory cache if available, else 0
                const data = memoryCache[filename];
                if (Array.isArray(data)) {
                    fileInfo.recordCount = data.length;
                } else if (data && typeof data === 'object') {
                    fileInfo.recordCount = Object.keys(data).length;
                }
            }
            return fileInfo;
        });

        res.json({
            success: true,
            dataDir: DATA_DIR,
            attachmentsDir: ATTACHMENTS_DIR,
            // 실제 백업 기준 경로(createBackup이 path.join(DATA_DIR, 'backups', 날짜)에 저장). 프론트는 이 값을 그대로 표시만 한다.
            backupDir: path.join(DATA_DIR, 'backups'),
            backups: {
                targetsConfigured: getBackupTargetsFromEnv().length > 0
            },
            stats
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.post('/api/users/import', requireAdmin, async (req, res) => {
    try {
        const parsedData = req.body;
        if (!Array.isArray(parsedData)) {
            return res.status(400).json({ success: false, error: "Invalid data format. Expected an array of users." });
        }

        const users = getData('Users', []);
        let updatedCount = 0;
        let createdCount = 0;

        const usersToRevoke = new Set();
        parsedData.forEach((newUser) => {
            if (!newUser.id) return;
            let role = newUser.role;
            if (role && !ALLOWED_USER_ROLES.includes(role)) return;
            const normalizedRole = role ? normalizeUserRole(role) : undefined;
            const index = users.findIndex(u => u.id === newUser.id);
            if (index !== -1) {
                const prev = users[index];
                const nextRecord = withHashedPassword({
                    ...prev,
                    ...newUser,
                    role: normalizeUserRole(normalizedRole ?? prev.role),
                });
                users[index] = nextRecord;
                updatedCount++;
                if (
                    normalizeUserRole(prev.role) !== nextRecord.role ||
                    (prev.status || 'active') !== (nextRecord.status || 'active') ||
                    prev.password !== nextRecord.password
                ) {
                    usersToRevoke.add(prev.id);
                }
            } else {
                users.push(withHashedPassword({
                    ...newUser,
                    createdDate: newUser.createdDate || todayKst(),
                    status: newUser.status || 'active',
                    role: normalizeUserRole(normalizedRole),
                    team: newUser.team || '증진팀'
                }));
                createdCount++;
            }
        });

        await persistData('Users', users);
        for (const uid of usersToRevoke) {
            await sessionRepository.revokeSessionsByUserId(uid);
        }
        console.log(`📥 [Import] Users imported: ${createdCount} created, ${updatedCount} updated.`);
        res.json({
            success: true,
            message: `엑셀 데이터 가져오기 완료: 신규 ${createdCount}명 추가, 기존 ${updatedCount}명 업데이트되었습니다.`
        });
    } catch (e) {
        console.error('❌ User import error:', e);
        res.status(500).json({ success: false, error: e.toString() });
    }
});

// [P0-D5] body.adminId를 신뢰하지 않음. requireAdmin이 세션의 req.auth만 검증한다.
// FE가 adminId를 계속 보내도 무시된다 (회귀 없음).
app.post('/api/users/reset-password', requireAdmin, async (req, res) => {
    const { targetId, newPassword } = req.body || {};
    const resetPwCheck = validatePasswordPolicy(newPassword);
    if (!resetPwCheck.valid) {
        return res.status(400).json({ success: false, error: resetPwCheck.message, reasons: resetPwCheck.reasons });
    }
    const users = getData('Users', []);

    const userIndex = users.findIndex(u => u.id === targetId);
    if (userIndex === -1) {
        return res.status(404).json({ success: false, error: "Target user not found" });
    }

    users[userIndex].password = hashPassword(newPassword);
    await persistData('Users', users);
    await sessionRepository.revokeSessionsByUserId(targetId);
    res.json({ success: true, message: "Password reset successful" });
});

app.post('/api/users/change-password', requireAuth, async (req, res) => {
    const { userId, oldPassword, newPassword } = req.body || {};
    const changePwCheck = validatePasswordPolicy(newPassword);
    if (!changePwCheck.valid) {
        return res.status(400).json({ success: false, error: changePwCheck.message, reasons: changePwCheck.reasons });
    }

    const requester = req.auth || {};
    const isSelf = String(userId) === String(requester.id);
    const isAdmin = requester.role === 'admin';
    if (!isSelf && !isAdmin) {
        return res.status(403).json({ success: false, error: "본인 또는 관리자만 비밀번호를 변경할 수 있습니다." });
    }

    // Force reload data to ensure freshness
    const users = getData('Users', []);
    const userIndex = users.findIndex(u => u.id === userId);

    if (userIndex === -1) {
        return res.status(404).json({ success: false, error: "User not found" });
    }

    const currentUser = users[userIndex];

    if (!verifyPassword(currentUser.password, oldPassword)) {
        return res.status(400).json({ success: false, error: "Current password does not match" });
    }

    users[userIndex].password = hashPassword(newPassword);
    const saveSuccess = await persistData('Users', users);

    if (saveSuccess) {
        await sessionRepository.revokeSessionsByUserId(userId);
        res.json({ success: true, message: "Password changed successful" });
    } else {
        res.status(500).json({ success: false, error: "Failed to save new password to database" });
    }
});

app.post('/api/referrals/bulk-delete', requireAuth, requireAdmin, trashLock, async (req, res) => {
    try {
        const userRole = (req.auth?.role || req.auth?.userRole || 'user').toLowerCase();
        if (userRole !== 'admin') {
            return res.status(403).json({
                success: false,
                code: 'FORBIDDEN',
                error: "관리자만 일괄 삭제를 수행할 수 있습니다."
            });
        }

        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.json({ success: true, message: "No IDs provided", deletedCount: 0 });
        }

        const referrals = getData('Referrals', []);

        // F4 Match priority: referralId first, then refNo, then clientId
        const itemsToDelete = referrals.filter(r =>
            r && (ids.includes(r.referralId) || ids.includes(r.refNo) || ids.includes(r.clientId))
        );

        if (itemsToDelete.length === 0) {
            return res.json({ success: true, deletedCount: 0, movedToTrash: true });
        }

        const expectedRemovalIds = itemsToDelete.map(r => r.referralId);
        const actorUserId = req.auth?.id || req.auth?.userId || 'unknown';

        // Phase 1: Add to Trash and persist Trash first
        const trash = getData('Trash', []);
        const trashSnapshot = JSON.parse(JSON.stringify(trash));
        const nowIso = new Date().toISOString();

        itemsToDelete.forEach(item => {
            trash.push({
                ...item,
                _trashSource: 'Referrals',
                deletedAt: nowIso
            });
        });

        try {
            await persistData('Trash', trash);
        } catch (trashErr) {
            restoreCacheInPlace(trash, trashSnapshot);
            console.error('❌ Failed to persist to Trash in bulk-delete:', trashErr);
            return res.status(500).json({ success: false, error: `휴지통 보관 실패: ${trashErr.message}` });
        }

        // Phase 2: Remove from Referrals via mutateReferrals
        try {
            await mutateReferrals({
                opType: 'BULK_DELETE',
                expectedRemovalIds,
                actorUserId
            }, async (refs) => {
                const removalSet = new Set(expectedRemovalIds);
                const filtered = refs.filter(r => !r || !removalSet.has(r.referralId));
                restoreCacheInPlace(refs, filtered);
            });
        } catch (refErr) {
            // Rollback Trash if Referrals persist fails
            restoreCacheInPlace(trash, trashSnapshot);
            try {
                await persistData('Trash', trash);
            } catch (trashRollbackErr) {
                console.error('CRITICAL: Trash rollback failed in bulk-delete:', trashRollbackErr);
            }
            console.error('❌ Failed to persist Referrals in bulk-delete:', refErr);
            if (refErr.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION') {
                return res.status(500).json({ success: false, code: refErr.code, error: refErr.message });
            }
            return res.status(500).json({ success: false, error: `일괄 삭제 실패: ${refErr.message}` });
        }

        // F4 Audit log (PII prohibited, count only)
        await referralAuditLogger({
            actorUserId,
            targetId: `count:${itemsToDelete.length}`,
            action: 'REFERRAL_BULK_DELETE',
            result: 'SUCCESS'
        });

        res.json({
            success: true,
            deletedCount: itemsToDelete.length,
            movedToTrash: true
        });
    } catch (err) {
        console.error('❌ bulk-delete error:', err);
        res.status(500).json({ success: false, error: `일괄 삭제 실패: ${err.message}` });
    }
});

const applySuicideAttempterMutation = async (req, res, next, targetUid, changes) => {
    try {
        return await runWithSuicideLock(async () => {
            if (!targetUid || !changes || typeof changes !== 'object' || Array.isArray(changes)) {
                if (!canAccessSuicideScope(req)) {
                    return res.status(403).json({
                        success: false,
                        code: 'SUICIDE_ACCESS_DENIED',
                        error: '자살시도자 대장을 수정할 권한이 없습니다.',
                    });
                }
                return res.status(400).json({ success: false, error: "uid가 있는 자살시도자 기록이 필요합니다." });
            }
            const records = [...getData('SuicideAttempters', [])];
            const index = records.findIndex(r => r && r.uid === targetUid);
            const current = index !== -1 ? migrateLegacySuicidePicFields(records[index]) : null;
            if (!canAccessSuicideScope(req)) {
                if (!current || !isLegacyAssignedToSuicideRecord(current, resolveActorUser(req))) {
                    return res.status(403).json({
                        success: false,
                        code: 'SUICIDE_ACCESS_DENIED',
                        error: '자살시도자 대장을 수정할 권한이 없습니다.',
                    });
                }
            }
            if (
                Object.prototype.hasOwnProperty.call(changes, 'assignee') &&
                !isAllowedSuicideAssigneeInput(changes.assignee, getData('Users', []), current?.assignee)
            ) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_SUICIDE_ASSIGNEE',
                    error: INVALID_SUICIDE_ASSIGNEE_MESSAGE,
                });
            }
            if (index === -1) {
                return res.status(404).json({ success: false, error: "Record not found" });
            }
            const isAdminActor = req.auth?.role === 'admin';
            if (
                Object.prototype.hasOwnProperty.call(changes, 'processingStatus') &&
                !canReverseDestroyedSuicideStatus(current, changes.processingStatus, { isAdmin: isAdminActor })
            ) {
                return res.status(403).json({
                    success: false,
                    code: 'DESTROYED_STATUS_REVERSAL_FORBIDDEN',
                    error: '개인정보파기 상태 해제는 관리자만 수행할 수 있습니다.',
                });
            }
            const anonymizeDestroyed = normalizeAnonymizeDestroyedSuicide(getOrgSettings()?.anonymizeDestroyedSuicide);
            if (
                !isAdminActor &&
                shouldMaskDestroyedSuicideRecord(current, anonymizeDestroyed) &&
                Object.keys(changes).some((k) => DESTROYED_PII_FIELDS.has(k) && changes[k] !== undefined)
            ) {
                return res.status(403).json({
                    success: false,
                    code: 'DESTROYED_PII_UPDATE_FORBIDDEN',
                    error: '개인정보파기 처리된 기록의 개인정보 항목은 수정할 수 없습니다.',
                });
            }
            const rawExpectedVersion = changes.version ?? req.headers['x-expected-version'];
            if (
                rawExpectedVersion === undefined ||
                rawExpectedVersion === null ||
                String(rawExpectedVersion).trim() === ''
            ) {
                return res.status(400).json({
                    success: false,
                    code: 'VERSION_REQUIRED',
                    error: '동시 수정 충돌 방지를 위해 version 정보가 필요합니다.',
                });
            }
            const parsedExpectedVersion = Number(rawExpectedVersion);
            if (!Number.isInteger(parsedExpectedVersion) || parsedExpectedVersion < 1) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_VERSION',
                    error: '유효하지 않은 version 값입니다.',
                });
            }
            const currentVersion = Number(current.version) || 1;
            if (parsedExpectedVersion !== currentVersion) {
                return res.status(409).json({
                    success: false,
                    code: 'VERSION_CONFLICT',
                    error: '다른 직원이 먼저 자살시도자 기록을 수정했습니다. 최신 정보를 확인한 뒤 다시 시도해 주세요.',
                    currentVersion,
                    latestRecord: maskSuicideRecordForActor(current, req),
                });
            }
            const nextVersion = currentVersion + 1;
            const allowedChanges = sanitizeSuicideAttempterFields(changes, { keepTransientSummaryKeys: true });
            const mergedFields = mergePreservingSummaryProtectedFields(current, allowedChanges, { stripLatestNoteFields: true });
            const preservedMhisStatus = {
                ...(current.mhisTransferStatus !== undefined
                    ? { mhisTransferStatus: current.mhisTransferStatus }
                    : {}),
                ...(current.mhisLastFailureReason !== undefined
                    ? { mhisLastFailureReason: current.mhisLastFailureReason }
                    : {}),
                ...(current.mhisDedupeHash !== undefined
                    ? { mhisDedupeHash: current.mhisDedupeHash }
                    : {}),
                ...(current.mhisActiveQueueId !== undefined
                    ? { mhisActiveQueueId: current.mhisActiveQueueId }
                    : {}),
            };
            delete mergedFields.mhisTransferStatus;
            delete mergedFields.mhisLastFailureReason;
            delete mergedFields.mhisDedupeHash;
            delete mergedFields.mhisActiveQueueId;
            const updated = applyAutomaticSuicideClosedDate(
                current,
                {
                    ...mergedFields,
                    ...preservedMhisStatus,
                    uid: current.uid,
                    version: nextVersion,
                    updatedAt: new Date().toISOString(),
                    lastModifiedBy: req.auth?.id || req.auth?.userId || current.lastModifiedBy || null,
                },
                todayKst(),
            );
            records[index] = updated;
            await persistData('SuicideAttempters', records);
            return res.json({ success: true, record: maskSuicideRecordForActor(updated, req) });
        });
    } catch (err) {
        return next(err);
    }
};

app.put('/api/suicideattempters', requireAuth, suicideRegistrationLock, (req, res, next) => {
    const updatedSA = req.body;
    return applySuicideAttempterMutation(req, res, next, updatedSA?.uid, updatedSA);
});

app.patch('/api/suicideattempters/:uid', requireAuth, suicideRegistrationLock, (req, res, next) => {
    return applySuicideAttempterMutation(req, res, next, req.params.uid, req.body || {});
});

app.delete('/api/suicideattempters/:uid', requireAdmin, trashLock, async (req, res) => {
    try {
        return await runWithSuicideLock(async () => {
            const { uid } = req.params;
            console.log(`[DELETE] Request for SuicideAttempter: ${uid}`);

            const liveRecords = getData('SuicideAttempters', []);
            const index = liveRecords.findIndex(r => r && r.uid === uid);
            if (index === -1) {
                console.warn(`[DELETE] Item already missing or deleted: ${uid}. Returning success.`);
                return res.json({ success: true, message: "Item already deleted" });
            }

            const deletedItem = liveRecords[index];
            const trash = getData('Trash', []);
            const trashSnapshot = JSON.parse(JSON.stringify(trash));
            trash.push({
                ...deletedItem,
                _trashSource: 'SuicideAttempters',
                deletedAt: new Date().toISOString(),
            });
            try {
                await persistData('Trash', trash);
            } catch (trashErr) {
                restoreCacheInPlace(trash, trashSnapshot);
                return res.status(500).json({ success: false, error: `휴지통 보관 실패: ${trashErr.message}` });
            }

            const nextRecords = liveRecords.filter((_, idx) => idx !== index);
            try {
                await persistData('SuicideAttempters', nextRecords);
            } catch (saErr) {
                restoreCacheInPlace(trash, trashSnapshot);
                await persistData('Trash', trash).catch(() => {});
                return res.status(500).json({ success: false, error: `대장 삭제 실패: ${saErr.message}` });
            }

            console.log(`[DELETE] Successfully removed: ${uid}`);
            return res.json({ success: true, movedToTrash: true });
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: `삭제 실패: ${err.message}` });
    }
});

app.post('/api/suicideattempters/bulk-delete', requireAdmin, trashLock, async (req, res) => {
    try {
        return await runWithSuicideLock(async () => {
            const { uids } = req.body || {};
            console.log(`[BULK-DELETE] Request for UIDs: ${JSON.stringify(uids)}`);

            if (!Array.isArray(uids) || uids.length === 0) {
                return res.json({ success: true, message: "No UIDs provided", deletedCount: 0 });
            }

            const uidSet = new Set(uids);
            const liveRecords = getData('SuicideAttempters', []);
            const itemsToDelete = liveRecords.filter(r => r && uidSet.has(r.uid));

            if (itemsToDelete.length === 0) {
                console.warn(`[BULK-DELETE] None of the requested items found. Returning success.`);
                return res.json({
                    success: true,
                    deletedCount: 0,
                    movedToTrash: true,
                });
            }

            const trash = getData('Trash', []);
            const trashSnapshot = JSON.parse(JSON.stringify(trash));
            const deletedAt = new Date().toISOString();
            itemsToDelete.forEach(item => {
                trash.push({
                    ...item,
                    _trashSource: 'SuicideAttempters',
                    deletedAt,
                });
            });

            try {
                await persistData('Trash', trash);
            } catch (trashErr) {
                restoreCacheInPlace(trash, trashSnapshot);
                return res.status(500).json({ success: false, error: `휴지통 보관 실패: ${trashErr.message}` });
            }

            const nextRecords = liveRecords.filter(r => !r || !uidSet.has(r.uid));
            try {
                await persistData('SuicideAttempters', nextRecords);
            } catch (saErr) {
                restoreCacheInPlace(trash, trashSnapshot);
                await persistData('Trash', trash).catch(() => {});
                return res.status(500).json({ success: false, error: `일괄 삭제 실패: ${saErr.message}` });
            }

            console.log(`[BULK-DELETE] Removed ${itemsToDelete.length} items.`);
            return res.json({
                success: true,
                deletedCount: itemsToDelete.length,
                movedToTrash: true,
            });
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: `일괄 삭제 실패: ${err.message}` });
    }
});

app.get('/api/unregistered', requireAuth, (req, res) => {
    const candidates = getData('UnregisteredCandidates', []);
    if (req.query.view === 'summary') {
        return res.json(candidates.map(summarizeReferralRecord));
    }
    res.json(candidates);
});

app.post('/api/unregistered', requireAuth, async (req, res) => {
    const candidate = req.body;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || (!candidate.clientId && !candidate.refNo)) {
        return res.status(400).json({ success: false, error: "Invalid candidate data" });
    }
    const candidates = [...getData('UnregisteredCandidates', [])];

    const exists = candidate.clientId
        ? candidates.some(c => c && c.clientId === candidate.clientId)
        : candidates.some(c => c && candidate.refNo && c.refNo === candidate.refNo);
    let created = null;
    if (!exists) {
        created = {
            ...candidate,
            version: 1,
            updatedAt: new Date().toISOString(),
        };
        candidates.push(created);
        const saved = await persistData('UnregisteredCandidates', candidates);
        if (!saved) {
            return res.status(500).json({ success: false, error: "Database write failed" });
        }
    }
    res.json({ success: true, message: "Unregistered candidate processed successfully", data: created, record: created });
});

const applyUnregisteredMutation = async (req, res, next, targetKey, changes) => {
    try {
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
            return res.status(400).json({ success: false, error: "Invalid candidate data" });
        }
        const candidates = [...getData('UnregisteredCandidates', [])];
        const index = targetKey
            ? candidates.findIndex(c => c && (c.clientId === targetKey || c.refNo === targetKey || c.referralId === targetKey))
            : (changes.clientId
                ? candidates.findIndex(c => c && c.clientId === changes.clientId)
                : candidates.findIndex(c => c && changes.refNo && c.refNo === changes.refNo));
        if (index === -1) {
            return res.status(404).json({ success: false, error: "Candidate not found" });
        }
        const current = candidates[index];
        const expectedVersion = changes.version ?? req.headers['x-expected-version'];
        if (expectedVersion !== undefined && current.version !== undefined && Number(expectedVersion) !== Number(current.version)) {
            return res.status(409).json({
                success: false,
                code: 'VERSION_CONFLICT',
                error: '다른 직원이 먼저 미등록 모니터링 정보를 수정했습니다. 최신 내용을 확인해 주세요.',
                currentVersion: current.version,
            });
        }
        const mergedFields = mergePreservingSummaryProtectedFields(current, changes);
        const updated = {
            ...mergedFields,
            version: (Number(current.version) || 1) + 1,
            updatedAt: new Date().toISOString(),
        };
        candidates[index] = updated;
        await persistData('UnregisteredCandidates', candidates);
        return res.json({ success: true, data: updated, record: updated });
    } catch (err) {
        return next(err);
    }
};

app.put('/api/unregistered', requireAuth, (req, res, next) => {
    return applyUnregisteredMutation(req, res, next, null, req.body);
});

app.patch('/api/unregistered/:id', requireAuth, (req, res, next) => {
    return applyUnregisteredMutation(req, res, next, req.params.id, req.body || {});
});

app.delete('/api/unregistered/:id', requireAuth, async (req, res) => {
    const { id } = req.params;
    let candidates = getData('UnregisteredCandidates', []);
    candidates = candidates.filter(c => c.refNo !== id && c.clientId !== id);
    await persistData('UnregisteredCandidates', candidates);
    res.json({ success: true });
});

app.get('/api/trash', requireAuth, requireAdmin, (req, res) => {
    res.json(getData('Trash', []));
});

app.post('/api/trash/restore', requireAuth, requireAdmin, trashLock, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) {
            return res.status(400).json({ success: false, error: "Missing id" });
        }
        let trash = getData('Trash', []);
        const item = trash.find(t => t && (t.referralId === id || t.refNo === id || t.clientId === id || t.uid === id));
        if (!item) {
            return res.status(404).json({ success: false, error: "Item not found in trash" });
        }

        const collection = item._trashSource || 'Referrals';
        const actorUserId = req.auth?.id || req.auth?.userId || 'unknown';

        if (collection === 'Referrals') {
            const restoredItem = { ...item };
            delete restoredItem._trashSource;
            delete restoredItem.deletedAt;

            // Phase 1: Restore to Referrals first via mutateReferrals
            try {
                await mutateReferrals({
                    opType: 'RESTORE',
                    expectedAdditionIds: [restoredItem.referralId],
                    actorUserId
                }, async (refs) => {
                    refs.push(restoredItem);
                });
            } catch (refErr) {
                console.error('❌ Failed to persist Referrals during restore:', refErr);
                if (refErr.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION') {
                    return res.status(500).json({ success: false, code: refErr.code, error: refErr.message });
                }
                return res.status(500).json({ success: false, error: `의뢰대장 복원 실패: ${refErr.message}` });
            }

            // Phase 2: Once Referrals succeed, remove from Trash
            const trashSnapshot = JSON.parse(JSON.stringify(trash));
            const trashIndex = trash.indexOf(item);
            if (trashIndex !== -1) {
                trash.splice(trashIndex, 1);
            }

            try {
                await persistData('Trash', trash);
            } catch (trashErr) {
                // If Trash persist fails: Rollback Referrals addition
                restoreCacheInPlace(trash, trashSnapshot);
                try {
                    await mutateReferrals({
                        opType: 'DELETE',
                        expectedRemovalIds: [restoredItem.referralId],
                        actorUserId: 'system'
                    }, async (refs) => {
                        const idx = refs.findIndex(r => r && r.referralId === restoredItem.referralId);
                        if (idx !== -1) refs.splice(idx, 1);
                    });
                } catch (rollbackErr) {
                    console.error('CRITICAL: Failed to rollback Referrals after Trash persist failure in restore:', rollbackErr);
                }
                console.error('❌ Failed to persist Trash during restore:', trashErr);
                return res.status(500).json({ success: false, error: `휴지통 정리 실패: ${trashErr.message}` });
            }

            // Audit log (PII prohibited)
            await referralAuditLogger({
                actorUserId,
                targetId: restoredItem.referralId,
                action: 'REFERRAL_RESTORE',
                result: 'SUCCESS'
            });

            return res.json({ success: true, restored: restoredItem });
        } else {
            const runCollectionRestore = async () => {
                const liveData = getData(collection, []);
                const nextData = [...liveData];
                const trashSnapshot = JSON.parse(JSON.stringify(trash));

                const restoredItem = { ...item };
                delete restoredItem._trashSource;
                delete restoredItem.deletedAt;
                nextData.push(restoredItem);

                try {
                    await persistData(collection, nextData);
                } catch (dataErr) {
                    return res.status(500).json({ success: false, error: dataErr.message });
                }

                const trashIndex = trash.indexOf(item);
                if (trashIndex !== -1) trash.splice(trashIndex, 1);

                try {
                    await persistData('Trash', trash);
                } catch (trashErr) {
                    restoreCacheInPlace(trash, trashSnapshot);
                    await persistData(collection, liveData).catch(() => {});
                    return res.status(500).json({ success: false, error: trashErr.message });
                }

                return res.json({ success: true, restored: restoredItem });
            };

            if (collection === 'SuicideAttempters') {
                return await runWithSuicideLock(runCollectionRestore);
            }
            return await runCollectionRestore();
        }
    } catch (err) {
        console.error('❌ /api/trash/restore error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/trash/:id', requireAuth, requireAdmin, trashLock, async (req, res) => {
    try {
        const { id } = req.params;
        let trash = getData('Trash', []);
        trash = trash.filter(t => t.referralId !== id && t.refNo !== id && t.clientId !== id && t.uid !== id);
        await persistData('Trash', trash);
        res.json({ success: true });
    } catch (err) {
        console.error('❌ DELETE /api/trash/:id error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

const getStoreVersionMap = () => {
    const raw = getData('StoreVersions', {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
};

const getStoreVersion = (storeKey) => Number(getStoreVersionMap()[storeKey]) || 1;

const checkBulkStoreVersion = (req, res, storeKey) => {
    const expectedRaw = req.headers['x-expected-version'] ?? req.query?.expectedVersion;
    if (expectedRaw === undefined || expectedRaw === null || expectedRaw === '') return false;
    const currentVersion = getStoreVersion(storeKey);
    if (Number(expectedRaw) !== currentVersion) {
        res.status(409).json({
            success: false,
            code: 'VERSION_CONFLICT',
            error: '다른 직원이 먼저 데이터를 수정했습니다. 새로고침 후 다시 저장해 주세요.',
            currentVersion,
        });
        return true;
    }
    return false;
};

const bumpStoreVersion = async (storeKey) => {
    const versions = { ...getStoreVersionMap() };
    const nextVersion = (Number(versions[storeKey]) || 1) + 1;
    versions[storeKey] = nextVersion;
    await persistData('StoreVersions', versions);
    return nextVersion;
};

const requirePcAssetsEditor = requireRole(['admin', 'manager']);

app.get('/api/pcassets', requireAuth, (req, res) => {
    res.setHeader('X-Resource-Version', String(getStoreVersion('PC_Assets')));
    res.json(getData('PC_Assets', []));
});

const rejectUnexpectedShape = (res, body, expected) => {
    const isArray = Array.isArray(body);
    const isPlainObject = body !== null && typeof body === 'object' && !isArray;
    const ok = expected === 'array' ? isArray : isPlainObject;
    if (!ok) {
        res.status(400).json({ success: false, error: `저장 형식이 올바르지 않습니다 (${expected === 'array' ? '목록' : '객체'} 필요).` });
        return true;
    }
    return false;
};

app.post('/api/pcassets', requireAuth, requirePcAssetsEditor, async (req, res, next) => {
    try {
        const assets = req.body;
        if (rejectUnexpectedShape(res, assets, 'array')) return;
        const existing = getData('PC_Assets', []);
        if (existing.length > 0 && assets.length === 0 && req.query.allowEmpty !== 'true') {
            return res.status(400).json({
                success: false,
                code: 'EMPTY_ASSETS_REJECTED',
                error: '기존 PC 자산 목록이 있을 때 빈 배열로 덮어쓸 수 없습니다.',
            });
        }
        if (checkBulkStoreVersion(req, res, 'PC_Assets')) return;
        await persistData('PC_Assets', assets);
        const version = await bumpStoreVersion('PC_Assets');
        res.json({ success: true, version });
    } catch (err) {
        next(err);
    }
});

app.patch('/api/pcassets/:id', requireAuth, requirePcAssetsEditor, async (req, res, next) => {
    try {
        const changes = req.body;
        if (rejectUnexpectedShape(res, changes, 'object')) return;
        const assets = [...getData('PC_Assets', [])];
        const index = assets.findIndex(a => a && String(a.id) === String(req.params.id));
        if (index === -1) return res.status(404).json({ success: false, error: 'PC 자산을 찾을 수 없습니다.' });
        const current = assets[index];
        const expectedVersion = changes.version ?? req.headers['x-expected-version'];
        if (expectedVersion !== undefined && current.version !== undefined && Number(expectedVersion) !== Number(current.version)) {
            return res.status(409).json({
                success: false,
                code: 'VERSION_CONFLICT',
                error: '다른 직원이 먼저 해당 PC 자산을 수정했습니다.',
                currentVersion: current.version,
            });
        }
        const updated = {
            ...current,
            ...changes,
            id: current.id,
            version: (Number(current.version) || 1) + 1,
            updatedAt: new Date().toISOString(),
        };
        assets[index] = updated;
        await persistData('PC_Assets', assets);
        const storeVersion = await bumpStoreVersion('PC_Assets');
        res.json({ success: true, data: updated, storeVersion });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/pcassets/:id', requireAuth, requirePcAssetsEditor, async (req, res, next) => {
    try {
        const assets = getData('PC_Assets', []);
        if (!assets.some(a => a && String(a.id) === String(req.params.id))) {
            return res.status(404).json({ success: false, error: 'PC 자산을 찾을 수 없습니다.' });
        }
        const nextAssets = assets.filter(a => !a || String(a.id) !== String(req.params.id));
        await persistData('PC_Assets', nextAssets);
        const storeVersion = await bumpStoreVersion('PC_Assets');
        res.json({ success: true, storeVersion });
    } catch (err) {
        next(err);
    }
});

app.get('/api/budget/plans', requireAuth, (req, res) => {
    res.setHeader('X-Resource-Version', String(getStoreVersion('BudgetPlans')));
    res.json(getData('BudgetPlans', {}));
});

const BUDGET_EDIT_DENIED = '예산 금액·항목·품의 업로드는 예산 담당자(관리자·매니저·예산 담당)만 수정할 수 있습니다. 수기 내역은 누구나 입력할 수 있습니다.';

const BUDGET_MANUAL_ONLY = '수기 내역 외의 예산 내용이 바뀐 상태로 저장하려고 해서 저장하지 않았습니다. 다른 사람이 예산을 수정했을 수 있으니 화면을 새로고침한 뒤 다시 입력해 주세요. (예산 금액·항목은 예산 담당자만 수정할 수 있습니다)';

const canEditBudget = (auth) => {
    if (!auth) return false;
    if (auth.role === 'admin' || auth.role === 'manager') return true;
    const user = getData('Users', []).find(u => u && u.id === auth.id);
    return Boolean(user?.budgetEditor);
};

const requireBudgetEditor = (req, res, next) => (canEditBudget(req.auth)
    ? next()
    : res.status(403).json({ success: false, error: BUDGET_EDIT_DENIED }));

const withoutManualEntries = ({ manualEntries, year, version, updatedAt, ...rest }) => rest;
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const onlyManualPlanChanges = (current, incoming) =>
    Object.keys(current).every(key => key in incoming)
    && Object.keys(incoming).every(key => current[key]
        ? sameJson(withoutManualEntries(current[key]), withoutManualEntries(incoming[key]))
        : Array.isArray(incoming[key]?.manualEntries) && incoming[key].manualEntries.length > 0);

const isManualTransaction = (t) => t && t.type === '수기입력';
const nonManualTransactions = (list) => list.filter(t => !isManualTransaction(t)).map(t => JSON.stringify(t)).sort();

app.post('/api/budget/plans', requireAuth, async (req, res, next) => {
    try {
        if (rejectUnexpectedShape(res, req.body, 'object')) return;
        const current = getData('BudgetPlans', {});
        if (!canEditBudget(req.auth) && !onlyManualPlanChanges(current, req.body)) {
            return res.status(403).json({ success: false, error: BUDGET_MANUAL_ONLY });
        }
        if (checkBulkStoreVersion(req, res, 'BudgetPlans')) return;
        await persistData('BudgetPlans', req.body);
        const version = await bumpStoreVersion('BudgetPlans');
        res.json({ success: true, version });
    } catch (err) {
        next(err);
    }
});

app.patch('/api/budget/plans/:key', requireAuth, async (req, res, next) => {
    try {
        const planKey = req.params.key;
        const body = req.body;
        if (!planKey || rejectUnexpectedShape(res, body, 'object')) return;
        const currentMap = { ...getData('BudgetPlans', {}) };
        const existing = currentMap[planKey];
        const incomingPlan = body.plan && typeof body.plan === 'object' && !Array.isArray(body.plan) ? body.plan : body;
        const expectedVersion = body.expectedVersion ?? incomingPlan.version ?? req.headers['x-expected-version'];

        if (expectedVersion !== undefined && existing?.version !== undefined && Number(expectedVersion) !== Number(existing.version)) {
            return res.status(409).json({
                success: false,
                code: 'VERSION_CONFLICT',
                error: '다른 직원이 먼저 같은 예산 과목을 수정했습니다. 최신 내용을 불러온 뒤 다시 저장해 주세요.',
                currentVersion: existing.version,
                currentPlan: existing,
            });
        }

        if (!canEditBudget(req.auth)) {
            const canCreateManualOnly = !existing && Array.isArray(incomingPlan.manualEntries) && incomingPlan.manualEntries.length > 0 && !(Number(incomingPlan.budgetAmount) > 0);
            const canUpdateManualOnly = Boolean(existing && sameJson(withoutManualEntries(existing), withoutManualEntries({ ...existing, ...incomingPlan })));
            if (!canCreateManualOnly && !canUpdateManualOnly) {
                return res.status(403).json({ success: false, error: BUDGET_MANUAL_ONLY });
            }
        }

        const updatedPlan = {
            ...(existing || {}),
            ...incomingPlan,
            version: (Number(existing?.version) || 0) + 1,
            updatedAt: new Date().toISOString(),
        };
        currentMap[planKey] = updatedPlan;
        await persistData('BudgetPlans', currentMap);
        const storeVersion = await bumpStoreVersion('BudgetPlans');
        res.json({ success: true, key: planKey, plan: updatedPlan, storeVersion });
    } catch (err) {
        next(err);
    }
});

const isValidBudgetTransactionYear = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return false;
    if (typeof value === 'string' && value.trim() === '') return false;
    const year = Number(value);
    return Number.isInteger(year) && year >= 1900 && year <= 2100;
};

const resolveServerTransactionYear = (transaction, fallbackYear) => {
    if (!transaction || typeof transaction !== 'object') return fallbackYear;
    if (isValidBudgetTransactionYear(transaction.year)) return Number(transaction.year);
    const dateStr = typeof transaction.date === 'string' ? transaction.date.trim() : '';
    const parsedYear = Number(dateStr.slice(0, 4));
    return isValidBudgetTransactionYear(parsedYear) ? parsedYear : fallbackYear;
};

const resolveServerTransactionDocType = (transaction, fallbackDocType = 'proposal') => {
    if (transaction?.sourceDocType === 'proposal' || transaction?.sourceDocType === 'resolution') {
        return transaction.sourceDocType;
    }
    return fallbackDocType === 'resolution' ? 'resolution' : 'proposal';
};

let budgetTransactionsViewCache = {
    rawRef: null,
    storeVersion: -1,
    currentYear: -1,
    years: [],
    countsByYear: {},
    byYear: new Map(),
    byDocKey: new Map(),
    byYearAndDocKey: new Map(),
};

const getBudgetTransactionsIndex = () => {
    const allTransactions = getData('BudgetTransactions', []);
    const storeVersion = getStoreVersion('BudgetTransactions');
    const currentYear = new Date().getFullYear();

    if (
        budgetTransactionsViewCache.rawRef === allTransactions &&
        budgetTransactionsViewCache.storeVersion === storeVersion &&
        budgetTransactionsViewCache.currentYear === currentYear
    ) {
        return { allTransactions, index: budgetTransactionsViewCache };
    }

    const countsByYear = {};
    const byYear = new Map();
    const byDocKey = new Map([
        ['proposal|proposal', []],
        ['proposal|resolution', []],
        ['resolution|proposal', []],
        ['resolution|resolution', []],
    ]);
    const byYearAndDocKey = new Map();

    for (const item of allTransactions) {
        if (!item || typeof item !== 'object') continue;
        const y = resolveServerTransactionYear(item, currentYear);
        countsByYear[y] = (countsByYear[y] || 0) + 1;

        let yearBucket = byYear.get(y);
        if (!yearBucket) {
            yearBucket = [];
            byYear.set(y, yearBucket);
        }
        yearBucket.push(item);

        if (item.type !== '수기입력') {
            for (const fb of ['proposal', 'resolution']) {
                const resolvedDoc = resolveServerTransactionDocType(item, fb);
                const docKey = `${resolvedDoc}|${fb}`;
                byDocKey.get(docKey).push(item);

                const yearDocKey = `${y}|${docKey}`;
                let ydBucket = byYearAndDocKey.get(yearDocKey);
                if (!ydBucket) {
                    ydBucket = [];
                    byYearAndDocKey.set(yearDocKey, ydBucket);
                }
                ydBucket.push(item);
            }
        }
    }

    const years = Object.keys(countsByYear).map(Number).sort((a, b) => b - a);
    budgetTransactionsViewCache = {
        rawRef: allTransactions,
        storeVersion,
        currentYear,
        years,
        countsByYear,
        byYear,
        byDocKey,
        byYearAndDocKey,
    };
    return { allTransactions, index: budgetTransactionsViewCache };
};

app.get('/api/budget/transactions', requireAuth, (req, res) => {
    res.setHeader('X-Resource-Version', String(getStoreVersion('BudgetTransactions')));
    const { allTransactions, index } = getBudgetTransactionsIndex();

    const rawDocType = req.query.docType;
    const hasDocType = rawDocType !== undefined && rawDocType !== '';
    if (hasDocType && rawDocType !== 'proposal' && rawDocType !== 'resolution') {
        return res.status(400).json({ success: false, error: '문서 유형 형식이 올바르지 않습니다.' });
    }

    const configuredFallback = getData('Settings', null)?.budgetDocType === 'resolution' ? 'resolution' : 'proposal';
    const fallbackDocType = req.query.fallbackDocType === 'resolution'
        ? 'resolution'
        : req.query.fallbackDocType === 'proposal'
            ? 'proposal'
            : configuredFallback;

    if (req.query.year === undefined || req.query.year === '') {
        if (!hasDocType) {
            return res.json(allTransactions);
        }
        return res.json(index.byDocKey.get(`${rawDocType}|${fallbackDocType}`) || []);
    }
    if (!isValidBudgetTransactionYear(req.query.year)) {
        return res.status(400).json({ success: false, error: '연도 형식이 올바르지 않습니다.' });
    }
    const targetYear = Number(req.query.year);
    if (!hasDocType) {
        return res.json(index.byYear.get(targetYear) || []);
    }
    return res.json(index.byYearAndDocKey.get(`${targetYear}|${rawDocType}|${fallbackDocType}`) || []);
});

app.get('/api/budget/transactions/years', requireAuth, (req, res) => {
    const { index } = getBudgetTransactionsIndex();
    res.json({ years: index.years, countsByYear: index.countsByYear });
});

app.post('/api/budget/transactions', requireAuth, async (req, res, next) => {
    try {
        if (rejectUnexpectedShape(res, req.body, 'array')) return;
        if (!canEditBudget(req.auth) && !sameJson(nonManualTransactions(getData('BudgetTransactions', [])), nonManualTransactions(req.body))) {
            return res.status(403).json({ success: false, error: BUDGET_MANUAL_ONLY });
        }
        if (checkBulkStoreVersion(req, res, 'BudgetTransactions')) return;
        await persistData('BudgetTransactions', req.body);
        const version = await bumpStoreVersion('BudgetTransactions');
        res.json({ success: true, version });
    } catch (err) {
        next(err);
    }
});

app.post('/api/budget/transactions/item', requireAuth, async (req, res, next) => {
    try {
        const item = req.body;
        if (rejectUnexpectedShape(res, item, 'object') || !item.id) {
            if (!res.headersSent) res.status(400).json({ success: false, error: 'id가 있는 거래 내역 객체가 필요합니다.' });
            return;
        }
        if (!canEditBudget(req.auth) && !isManualTransaction(item)) {
            return res.status(403).json({ success: false, error: BUDGET_EDIT_DENIED });
        }
        const list = [...getData('BudgetTransactions', [])];
        if (list.some(t => t && String(t.id) === String(item.id))) {
            return res.status(409).json({ success: false, code: 'DUPLICATE_ID', error: '이미 존재하는 거래 ID입니다.' });
        }
        const created = { ...item, version: 1, updatedAt: new Date().toISOString() };
        list.push(created);
        await persistData('BudgetTransactions', list);
        const storeVersion = await bumpStoreVersion('BudgetTransactions');
        res.status(201).json({ success: true, data: created, storeVersion });
    } catch (err) {
        next(err);
    }
});

app.patch('/api/budget/transactions/:id', requireAuth, async (req, res, next) => {
    try {
        const changes = req.body;
        if (rejectUnexpectedShape(res, changes, 'object')) return;
        const list = [...getData('BudgetTransactions', [])];
        const index = list.findIndex(t => t && String(t.id) === String(req.params.id));
        if (index === -1) return res.status(404).json({ success: false, error: '거래 내역을 찾을 수 없습니다.' });
        const current = list[index];
        if (!canEditBudget(req.auth) && (!isManualTransaction(current) || (changes.type !== undefined && !isManualTransaction(changes)))) {
            return res.status(403).json({ success: false, error: BUDGET_EDIT_DENIED });
        }
        const expectedVersion = changes.version ?? req.headers['x-expected-version'];
        if (expectedVersion !== undefined && current.version !== undefined && Number(expectedVersion) !== Number(current.version)) {
            return res.status(409).json({
                success: false,
                code: 'VERSION_CONFLICT',
                error: '다른 직원이 먼저 해당 거래 내역을 수정했습니다.',
                currentVersion: current.version,
            });
        }
        const updated = {
            ...current,
            ...changes,
            id: current.id,
            version: (Number(current.version) || 1) + 1,
            updatedAt: new Date().toISOString(),
        };
        list[index] = updated;
        await persistData('BudgetTransactions', list);
        const storeVersion = await bumpStoreVersion('BudgetTransactions');
        res.json({ success: true, data: updated, storeVersion });
    } catch (err) {
        next(err);
    }
});

app.delete('/api/budget/transactions/:id', requireAuth, async (req, res, next) => {
    try {
        const list = getData('BudgetTransactions', []);
        const target = list.find(t => t && String(t.id) === String(req.params.id));
        if (!target) return res.status(404).json({ success: false, error: '거래 내역을 찾을 수 없습니다.' });
        if (!canEditBudget(req.auth) && !isManualTransaction(target)) {
            return res.status(403).json({ success: false, error: BUDGET_EDIT_DENIED });
        }
        await persistData('BudgetTransactions', list.filter(t => !t || String(t.id) !== String(req.params.id)));
        const storeVersion = await bumpStoreVersion('BudgetTransactions');
        res.json({ success: true, storeVersion });
    } catch (err) {
        next(err);
    }
});

const FORBIDDEN_MAPPING_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeServerMappingTargetMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = Object.create(null);
    let count = 0;
    for (const [rawKey, val] of Object.entries(raw)) {
        if (count >= 5000) break;
        const key = String(rawKey || '').trim();
        if (!key || key.length > 300 || FORBIDDEN_MAPPING_KEYS.has(key)) continue;
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const department = typeof val.department === 'string' ? val.department.trim() : '';
        const budgetItem = typeof val.budgetItem === 'string' ? val.budgetItem.trim() : '';
        if (!department || !budgetItem || department.length > 200 || budgetItem.length > 200) continue;
        const sourceLabel = typeof val.sourceLabel === 'string' ? val.sourceLabel.trim().slice(0, 200) : '';
        out[key] = sourceLabel ? { department, budgetItem, sourceLabel } : { department, budgetItem };
        count += 1;
    }
    return { ...out };
}

function sanitizeServerBudgetItemMappings(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { groupRules: {}, rowOverrides: {} };
    }
    return {
        groupRules: sanitizeServerMappingTargetMap(raw.groupRules),
        rowOverrides: sanitizeServerMappingTargetMap(raw.rowOverrides),
    };
}

app.get('/api/budget/item-mappings', requireAuth, (req, res) => {
    res.setHeader('X-Resource-Version', String(getStoreVersion('BudgetItemMappings')));
    res.json(sanitizeServerBudgetItemMappings(getData('BudgetItemMappings', { groupRules: {}, rowOverrides: {} })));
});

app.put('/api/budget/item-mappings', requireAuth, requireBudgetEditor, async (req, res, next) => {
    try {
        if (rejectUnexpectedShape(res, req.body, 'object')) return;
        const { groupRules, rowOverrides } = req.body;
        if (groupRules !== undefined && (!groupRules || typeof groupRules !== 'object' || Array.isArray(groupRules))) {
            return res.status(400).json({ success: false, error: 'groupRules 형식이 올바르지 않습니다.' });
        }
        if (rowOverrides !== undefined && (!rowOverrides || typeof rowOverrides !== 'object' || Array.isArray(rowOverrides))) {
            return res.status(400).json({ success: false, error: 'rowOverrides 형식이 올바르지 않습니다.' });
        }
        if (checkBulkStoreVersion(req, res, 'BudgetItemMappings')) return;
        const sanitized = sanitizeServerBudgetItemMappings(req.body);
        await persistData('BudgetItemMappings', sanitized);
        const version = await bumpStoreVersion('BudgetItemMappings');
        res.json({ success: true, mappings: sanitized, version });
    } catch (err) {
        next(err);
    }
});

app.get('/api/budget/metadata', requireAuth, (req, res) => {
    res.setHeader('X-Resource-Version', String(getStoreVersion('BudgetMetadata')));
    res.json(getData('BudgetMetadata', {}));
});

app.post('/api/budget/metadata', requireAuth, requireBudgetEditor, async (req, res, next) => {
    try {
        if (rejectUnexpectedShape(res, req.body, 'object')) return;
        if (checkBulkStoreVersion(req, res, 'BudgetMetadata')) return;
        await persistData('BudgetMetadata', req.body);
        const version = await bumpStoreVersion('BudgetMetadata');
        res.json({ success: true, version });
    } catch (err) {
        next(err);
    }
});

const LEGACY_BUDGET_HIERARCHY_YEAR = 2026;
const budgetHierarchyFile = (year) => year === LEGACY_BUDGET_HIERARCHY_YEAR ? 'BudgetHierarchy' : `BudgetHierarchy_${year}`;
const parseBudgetYearQuery = (value) => {
    if (value === undefined) return null;
    const year = Number(value);
    return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : NaN;
};
const budgetHierarchyFileExists = (year) => fs.existsSync(path.join(DATA_DIR, `${budgetHierarchyFile(year)}.json`));

app.get('/api/budget/hierarchy', requireAuth, (req, res) => {
    const year = parseBudgetYearQuery(req.query.year);
    if (year === null) return res.json(getData('BudgetHierarchy', []));
    if (Number.isNaN(year)) return res.status(400).json({ success: false, error: '연도 형식이 올바르지 않습니다.' });
    const zeroAmounts = (nodes) => nodes.map(node => ({
        ...node,
        amount: 0,
        ...(Array.isArray(node.children) ? { children: zeroAmounts(node.children) } : {}),
    }));
    const borrowed = (sourceYear, tree) => res.json({ year, tree: sourceYear === year ? tree : zeroAmounts(tree), sourceYear });
    if (year !== LEGACY_BUDGET_HIERARCHY_YEAR && budgetHierarchyFileExists(year)) {
        return borrowed(year, getData(budgetHierarchyFile(year), []));
    }
    for (let y = year - 1; y > LEGACY_BUDGET_HIERARCHY_YEAR; y--) {
        if (budgetHierarchyFileExists(y)) return borrowed(y, getData(budgetHierarchyFile(y), []));
    }
    borrowed(LEGACY_BUDGET_HIERARCHY_YEAR, getData('BudgetHierarchy', []));
});

app.post('/api/budget/hierarchy', requireAuth, requireBudgetEditor, async (req, res) => {
    try {
        console.log('📥 [POST] /api/budget/hierarchy - Request body type:', typeof req.body);
        if (!req.body) {
            console.error('❌ [POST] /api/budget/hierarchy - Request body is empty!');
            return res.status(400).json({ success: false, error: "Request body is empty" });
        }

        if (rejectUnexpectedShape(res, req.body, 'array')) return;
        const year = parseBudgetYearQuery(req.query.year);
        if (Number.isNaN(year)) return res.status(400).json({ success: false, error: '연도 형식이 올바르지 않습니다.' });
        const success = await persistData(year === null ? 'BudgetHierarchy' : budgetHierarchyFile(year), req.body);
        // [NAS FIX] Don't return 400 even if success is false, as saveData is now always returning true or handled
        res.json({ success: true });
    } catch (error) {
        console.error('🔥 [POST] /api/budget/hierarchy - CRASH:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.delete('/api/pending-referrals/:id', requireAuth, async (req, res) => {
    const { id } = req.params;
    const referrals = getData('Referrals', []);
    const suicideAttempters = getData('SuicideAttempters', []);
    const actorId = String(req.auth?.id || req.auth?.userId || '').trim();
    const isAdminActor = req.auth?.role === 'admin';
    const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
        const idx = list.findIndex(p => p && p.id === id);
        if (idx === -1) return { persist: false, nextList: list, result: { ok: true } };
        const current = list[idx];
        const isSuicide = isSuicideMailCandidateItem(current);
        if (isSuicide && !canAccessSuicideScope(req)) {
            return { persist: false, nextList: list, result: { forbidden: true } };
        }
        const alreadyRegistered = current.status === 'completed'
            || Boolean(current.registeredSuicideUid)
            || (isSuicide
                ? isSuicideCandidateAlreadyRegistered(suicideAttempters, current)
                : isPendingAlreadyRegistered(referrals, current));
        if (alreadyRegistered) {
            return {
                persist: false,
                nextList: list,
                result: { conflict: true, code: 'ALREADY_REGISTERED', error: '이미 대장에 등록된 건은 제외할 수 없습니다.' },
            };
        }
        if (isSuicide) {
            const claimerId = typeof current.assignedStaffId === 'string' ? current.assignedStaffId.trim() : '';
            if (claimerId && claimerId !== actorId && !isAdminActor) {
                const claimerName = current.assignedStaffName || '다른 직원';
                return {
                    persist: false,
                    nextList: list,
                    result: { conflict: true, code: 'CLAIMED_BY_OTHER', error: `이미 ${claimerName}님이 접수한 메일은 제외할 수 없습니다.` },
                };
            }
        }
        const updated = {
            ...current,
            dismissedAt: new Date().toISOString(),
            dismissedBy: req.auth?.id || null,
        };
        const nextList = list.map((entry, i) => (i === idx ? updated : entry));
        return { persist: true, nextList, result: { ok: true } };
    });
    if (outcome?.forbidden) {
        return res.status(403).json({
            success: false,
            code: 'SUICIDE_ACCESS_DENIED',
            error: '자살시도자 메일 검토함에 접근할 권한이 없습니다.',
        });
    }
    if (outcome?.conflict) {
        return res.status(409).json({
            success: false,
            code: outcome.code,
            error: outcome.error,
        });
    }

    const scrapedIdsArray = getData('ScrapedExternalIds', []);
    const scrapedIds = new Set(scrapedIdsArray);
    scrapedIds.add(id);
    await persistData('ScrapedExternalIds', Array.from(scrapedIds));

    res.json({ success: true });
});

app.get('/api/pending-referrals/dismissed', requireAuth, (req, res) => {
    const referrals = getData('Referrals', []);
    const suicideAttempters = getData('SuicideAttempters', []);
    const allowSuicide = canAccessSuicideScope(req);
    const list = getData('PendingReferrals', [])
        .filter(p => {
            if (!p || !p.dismissedAt || p.status === 'completed' || p.registeredSuicideUid) return false;
            if (isSuicideMailCandidateItem(p)) {
                return allowSuicide && !isSuicideCandidateAlreadyRegistered(suicideAttempters, p);
            }
            return (isWebsiteReferralItem(p) || p.source === 'mail') && !isPendingAlreadyRegistered(referrals, p);
        })
        .sort((a, b) => String(b.dismissedAt).localeCompare(String(a.dismissedAt)));
    res.json(list);
});

app.post('/api/pending-referrals/:id/restore', requireAuth, async (req, res) => {
    const referrals = getData('Referrals', []);
    const suicideAttempters = getData('SuicideAttempters', []);
    const outcome = await mutatePendingReferrals({ getData, persistData }, (list) => {
        const idx = list.findIndex(p => p && p.id === req.params.id);
        if (idx === -1) return { persist: false, nextList: list, result: null };
        const current = list[idx];
        const isSuicide = isSuicideMailCandidateItem(current);
        if (isSuicide && !canAccessSuicideScope(req)) {
            return { persist: false, nextList: list, result: { forbidden: true } };
        }
        const alreadyRegistered = current.status === 'completed'
            || Boolean(current.registeredSuicideUid)
            || (isSuicide
                ? isSuicideCandidateAlreadyRegistered(suicideAttempters, current)
                : isPendingAlreadyRegistered(referrals, current));
        if (alreadyRegistered) {
            return {
                persist: false,
                nextList: list,
                result: { conflict: true, error: '이미 대장에 등록 완료된 건입니다.' },
            };
        }
        const restored = {
            ...current,
            restoredAt: new Date().toISOString(),
            restoredBy: req.auth?.id || null,
        };
        delete restored.dismissedAt;
        delete restored.dismissedBy;
        delete restored.dismissReason;
        const nextList = list.map((entry, i) => (i === idx ? restored : entry));
        return { persist: true, nextList, result: { item: restored } };
    });
    if (!outcome) return res.status(404).json({ success: false, error: '제외 목록에서 찾을 수 없습니다.' });
    if (outcome.forbidden) {
        return res.status(403).json({
            success: false,
            code: 'SUICIDE_ACCESS_DENIED',
            error: '자살시도자 메일 검토함에 접근할 권한이 없습니다.',
        });
    }
    if (outcome.conflict) {
        return res.status(409).json({
            success: false,
            code: 'ALREADY_REGISTERED',
            error: outcome.error,
        });
    }
    res.json({ success: true, item: outcome.item });
});

app.get('/api/logs', requireAdmin, (req, res) => {
    res.json(getData('Logs', []));
});

app.get('/api/analysis-results', requireAuth, (req, res) => {
    const list = normalizeSavedAnalysisList(getData(CASE_ANALYSIS_FILE, []))
        .map(item => ({
            ...item,
            data: filterCaseAnalysisDataForReq(item.data, req),
        }));
    res.json(list);
});

app.post('/api/analysis-results', requireAuth, requireAnalysisEditor, async (req, res) => {
    const { name, data } = req.body || {};
    if (!name || !data) {
        return res.status(400).json({ success: false, error: 'name and data are required' });
    }

    // [CRITICAL BUG FIX] Do NOT normalize during load, it destroys detailed data of existing items
    const rawList = getData(CASE_ANALYSIS_FILE, []);
    const list = Array.isArray(rawList) ? rawList : [];

    const item = {
        id: `analysis_${Date.now()}`,
        name: String(name),
        createdAt: new Date().toISOString(),
        data
    };

    const next = [item, ...list];

    // Normalize only for the final output ensuring structure, but keeping our new item intact
    const normalizedNext = normalizeSavedAnalysisList(next);

    const startTime = Date.now();
    const saved = await persistData(CASE_ANALYSIS_FILE, normalizedNext);
    const duration = Date.now() - startTime;

    if (!saved) {
        console.error(`[API] Failed to save analysis result: ${name}`);
        return res.status(500).json({ success: false, error: 'Failed to save analysis result' });
    }

    console.log(`[API] Successfully saved analysis result: ${name} (${JSON.stringify(data).length} bytes, ${duration}ms)`);
    res.json({ success: true, item });
});

app.get('/api/analysis-results/:id', requireAuth, (req, res) => {
    const { id } = req.params;
    const list = normalizeSavedAnalysisList(getData(CASE_ANALYSIS_FILE, []));
    const found = list.find(item => item?.id === id);
    if (!found) {
        return res.status(404).json({ success: false, error: 'Saved analysis not found' });
    }
    res.json({ success: true, name: found.name, data: filterCaseAnalysisDataForReq(found.data, req) });
});

app.delete('/api/analysis-results/:id', requireAuth, requireAnalysisEditor, async (req, res) => {
    const { id } = req.params;
    const source = normalizeSavedAnalysisList(getData(CASE_ANALYSIS_FILE, []));
    const next = source.filter(item => item?.id !== id);

    if (next.length === source.length) {
        return res.status(404).json({ success: false, error: 'Saved analysis not found' });
    }

    try {
        await createBackup(CASE_ANALYSIS_FILE, { force: true });
    } catch (e) {
        console.error(`Pre-delete backup failed for ${CASE_ANALYSIS_FILE}:`, e);
    }

    const saved = await persistData(CASE_ANALYSIS_FILE, next);
    if (!saved) {
        return res.status(500).json({ success: false, error: 'Failed to delete saved analysis' });
    }

    res.json({ success: true });
});

app.get('/api/activity', requireAdmin, (req, res) => {
    const { user, kind, q, from, to, limit } = req.query;
    res.json(activityLog.list({ user, kind, q, from, to, limit }));
});

app.post('/api/activity', requireAuth, async (req, res) => {
    const { menu, action, details } = req.body || {};
    if (!action) return res.status(400).json({ success: false, error: 'action이 필요합니다.' });
    await activityLog.record(req.auth.id, [{ menu, action: String(action), details: details ? String(details) : '' }]);
    res.json({ success: true });
});

// ─── 📎 FILE UPLOAD ────────────────────────────────────────────────────────
// POST /api/upload
// Body: { base64: string, filename: string, mimeType: string,
//         referralId?: string, referralName?: string, folderType?: string }
// ───────────────────────────────────────────────────────────────────────────
app.post('/api/upload', requireAuth, async (req, res) => {
    const { base64, filename, mimeType, referralId, referralName, folderType } = req.body || {};
    const requestId = `UPLOAD_${Date.now()}`;

    if (!base64 || !filename || typeof base64 !== 'string' || typeof filename !== 'string') {
        console.warn(`⚠️ [${requestId}] ATTACH_400: base64 또는 filename 누락`);
        return res.status(400).json({
            success: false, status: 'error',
            code: 'ATTACH_400', message: 'base64와 filename은 필수입니다.'
        });
    }

    const ridForAuth = referralId ? String(referralId) : '';
    const matchedSaForUpload = ridForAuth
        ? getData('SuicideAttempters', []).find(a => a && (String(a.uid) === ridForAuth || String(a.id) === ridForAuth))
        : null;
    const existsInNonSaLedgers = Boolean(ridForAuth) && (
        getData('Referrals', []).some(r => r && (String(r.referralId) === ridForAuth || String(r.refNo) === ridForAuth || String(r.clientId) === ridForAuth)) ||
        getData('UnregisteredCandidates', []).some(u => u && (String(u.referralId) === ridForAuth || String(u.refNo) === ridForAuth || String(u.clientId) === ridForAuth))
    );
    if ((folderType === 'suicideAttempter' || (matchedSaForUpload && !existsInNonSaLedgers)) && !canAccessSuicideScope(req)) {
        if (!matchedSaForUpload || !isLegacyAssignedToSuicideRecord(matchedSaForUpload, resolveActorUser(req))) {
            return res.status(403).json({
                success: false,
                status: 'error',
                code: 'SUICIDE_ACCESS_DENIED',
                message: '자살시도자 첨부파일을 업로드할 권한이 없습니다.'
            });
        }
    }

    if (referralId) {
        const rid = String(referralId);
        const referrals = getData('Referrals', []);
        const attempters = getData('SuicideAttempters', []);
        const unreg = getData('UnregisteredCandidates', []);
        const existsInReferrals = referrals.some(r => r && (String(r.referralId) === rid || String(r.refNo) === rid || String(r.clientId) === rid));
        const existsInAttempters = attempters.some(a => a && (String(a.uid) === rid || String(a.id) === rid));
        const existsInUnreg = unreg.some(u => u && (String(u.referralId) === rid || String(u.refNo) === rid || String(u.clientId) === rid));
        const isTempKey = isUnlinkedDraftFolderName(rid) || folderType === 'suicideAttempter';
        if (!existsInReferrals && !existsInAttempters && !existsInUnreg && !isTempKey) {
            console.warn(`⚠️ [${requestId}] ATTACH_400: 존재하지 않는 referralId ${rid}`);
            return res.status(400).json({
                success: false, status: 'error',
                code: 'ATTACH_400', message: '유효하지 않은 의뢰/대상자 ID입니다.'
            });
        }
    }

    // 2. 파일 크기 검증 (50MB)
    const estimatedBytes = Math.ceil(base64.length * 0.75);
    if (estimatedBytes > 50 * 1024 * 1024) {
        console.warn(`⚠️ [${requestId}] ATTACH_413: ${(estimatedBytes / 1024 / 1024).toFixed(1)}MB 초과`);
        return res.status(413).json({
            success: false, status: 'error',
            code: 'ATTACH_413',
            message: `파일 크기가 50MB를 초과합니다. (${(estimatedBytes / 1024 / 1024).toFixed(1)}MB)`
        });
    }

    // 3. 확장자 검증
    const allowedExt = ['.pdf', '.jpg', '.jpeg', '.png', '.hwp', '.hwpx', '.docx', '.xlsx'];
    const ext = path.extname(filename).toLowerCase();
    if (!allowedExt.includes(ext)) {
        console.warn(`⚠️ [${requestId}] ATTACH_415: 허용되지 않은 확장자 ${ext}`);
        return res.status(415).json({
            success: false, status: 'error',
            code: 'ATTACH_415',
            message: `허용되지 않은 파일 형식입니다. (${ext}) 허용: ${allowedExt.join(', ')}`
        });
    }

    // 4. 폴더 결정 (Path Traversal 방지)
    const rawFolder = String(referralId || folderType || 'unsorted');
    const safeFolder = rawFolder.replace(/[^a-z0-9가-힣_\-]/gi, '_').substring(0, 100);
    const folderPath = path.join(ATTACHMENTS_DIR, safeFolder);
    if (!fs.existsSync(folderPath)) {
        fs.mkdirSync(folderPath, { recursive: true });
    }

    // 5. 타임스탬프 prefix로 중복 충돌 방지
    const safeFilename = filename.replace(/[^a-z0-9가-힣._\-]/gi, '_');
    const fileId = `${Date.now()}_${safeFilename}`;
    const filePath = path.join(folderPath, fileId);
    const fileUrl = `/attachments/${safeFolder}/${encodeURIComponent(fileId)}`;

    try {
        const buffer = Buffer.from(base64, 'base64');
        await fs.promises.writeFile(filePath, buffer);
        recordRecentAttachmentUpload(safeFolder, fileId, req.auth?.id || req.auth?.userId || 'unknown');
        console.log(`✅ [${requestId}] ATTACH_200: folder=${safeFolder} file=${fileId} size=${(buffer.length / 1024).toFixed(1)}KB`);

        // GAS 호환(status:'success') + REST 호환(success:true) 모두 충족
        return res.json({
            success: true,
            status: 'success',
            code: 'ATTACH_200',
            fileId: fileId,
            filename: filename,
            fileUrl: fileUrl,
            size: buffer.length,
            folder: safeFolder,
            requestId: requestId
        });
    } catch (e) {
        console.error(`❌ [${requestId}] ATTACH_500: 파일 저장 실패 path=${filePath}`, e.message);
        return res.status(500).json({
            success: false, status: 'error',
            code: 'ATTACH_500',
            message: '서버 파일 저장에 실패했습니다.',
            requestId: requestId
        });
    }
});
// ───────────────────────────────────────────────────────────────────────────

// [P0-B2/D6] OBJECT_SCOPED: requireAuth + 공유 경로 검증 + GET /attachments와 동일한 객체 소유권
app.delete('/api/deleteFile/:folder/:fileId', requireAuth, async (req, res) => {
    try {
        if (!req.auth || req.auth.status !== 'active') {
            return res.status(403).json({ error: { code: 'ACCOUNT_INACTIVE', message: '비활성화된 계정은 첨부파일을 삭제할 수 없습니다.' } });
        }

        const { folder, fileId } = req.params;
        const pathCheck = validateAttachmentPath(folder, fileId);
        if (!pathCheck.ok) {
            if (typeof surveyAuditLogger === 'function') {
                surveyAuditLogger({
                    actorUserId: req.auth?.id || 'unknown',
                    action: 'ATTACHMENT_DELETE_DENIED',
                    result: 'DENIED',
                    reasonCode: pathCheck.reason
                });
            }
            return res.status(403).json({ error: { code: 'FORBIDDEN', message: '잘못된 경로입니다.' } });
        }
        const { safeFolder, safeFile, resolvedPath } = pathCheck;

        const currentUserId = String(req.auth?.id || req.auth?.userId || '');
        const userRole = (req.auth?.role || req.auth?.userRole || 'user').toLowerCase();
        const isAdmin = userRole === 'admin';

        const {
            connectedReferral,
            connectedPendingReferral,
            connectedUnregistered,
            connectedSuicideAttempter,
            connectedSurvey,
        } = findConnectedAttachmentOwners(safeFolder, safeFile);
        const hasDestroyedOwner =
            isDestroyedCaseRecord(connectedSuicideAttempter)
            || isDestroyedCaseRecord(connectedReferral)
            || isDestroyedCaseRecord(connectedUnregistered);

        let isAuthorized = false;
        let deleteDenialReason = 'OBJECT_AUTHORIZATION_FAILED';
        if (hasDestroyedOwner) {
            deleteDenialReason = 'RECORD_PERSONAL_INFO_DESTROYED';
        } else if (isAdmin) {
            isAuthorized = true;
        } else {
            const recentUpload = getRecentAttachmentUpload(safeFolder, safeFile);

            if (connectedSurvey || isUnregisteredSurveyDraft(connectedReferral)) {
                const hasSurveyPerm = hasOnlineSurveyAccess(req.auth);
                const surveyAssigneeId = connectedSurvey?.assignedUserId || connectedReferral?.assignedStaffId || connectedReferral?.assignedUserId || '';
                const isSurveyAssigned = Boolean(currentUserId && surveyAssigneeId && String(surveyAssigneeId) === currentUserId);
                const isRegisteredReferralAssignee = Boolean(
                    connectedReferral &&
                    !isUnregisteredSurveyDraft(connectedReferral) &&
                    canAccessReferralAttachment({ authUser: req.auth, referral: withResolvedReferralAssignee(connectedReferral) }).allowed
                );
                isAuthorized = Boolean(hasSurveyPerm && (isSurveyAssigned || isRegisteredReferralAssignee));
            } else if (connectedSuicideAttempter) {
                if (!canAccessSuicideScope(req)) {
                    if (isLegacyAssignedToSuicideRecord(connectedSuicideAttempter, resolveActorUser(req))) {
                        isAuthorized = true;
                    }
                } else {
                    const usersSnapshot = getData('Users', []);
                    const saAssigneeId = connectedSuicideAttempter.assignedStaffId ||
                        resolveStaffIdForAssignee(connectedSuicideAttempter.assignee, usersSnapshot, connectedSuicideAttempter.team);
                    const isSameAssigneeName = Boolean(
                        connectedSuicideAttempter.assignee &&
                        req.auth?.name &&
                        String(connectedSuicideAttempter.assignee).trim() === String(req.auth.name).trim()
                    );
                    const isManagerInTeam = Boolean(
                        userRole === 'manager' &&
                        req.auth?.team &&
                        (!connectedSuicideAttempter.team || connectedSuicideAttempter.team === req.auth.team)
                    );
                    const isUnassignedSa = !connectedSuicideAttempter.assignee && !connectedSuicideAttempter.assignedStaffId;
                    if (
                        (saAssigneeId && String(saAssigneeId) === currentUserId) ||
                        isSameAssigneeName ||
                        isManagerInTeam ||
                        isUnassignedSa ||
                        (recentUpload && recentUpload.uploaderId === currentUserId)
                    ) {
                        isAuthorized = true;
                    }
                }
            } else if (connectedPendingReferral && isSuicideMailCandidateItem(connectedPendingReferral)) {
                if (canAccessSuicideScope(req)) {
                    const resolvedOwnerId = connectedPendingReferral.claimedBy ||
                        connectedPendingReferral.assignedStaffId ||
                        resolveStaffIdForAssignee(
                            connectedPendingReferral.assignee || connectedPendingReferral.assignedStaffName || connectedPendingReferral.claimedByName,
                            getData('Users', []),
                            connectedPendingReferral.team || connectedPendingReferral.assignedTeam,
                        );
                    if (
                        (resolvedOwnerId && String(resolvedOwnerId) === currentUserId) ||
                        (!connectedPendingReferral.claimedBy && !connectedPendingReferral.assignee && !connectedPendingReferral.assignedStaffId && !connectedPendingReferral.assignedStaffName) ||
                        (recentUpload && recentUpload.uploaderId === currentUserId)
                    ) {
                        isAuthorized = true;
                    }
                }
            } else if (connectedReferral) {
                const refCheck = canAccessReferralAttachment({
                    authUser: req.auth,
                    referral: withResolvedReferralAssignee(connectedReferral),
                });
                const teamCheck = authorizeLedgerAttachmentRead(req, connectedReferral);
                if (refCheck.allowed || (teamCheck.allowed && recentUpload && recentUpload.uploaderId === currentUserId)) {
                    isAuthorized = true;
                }
            } else if (connectedUnregistered || connectedPendingReferral) {
                const ownerRecord = connectedUnregistered || connectedPendingReferral;
                const teamCheck = authorizeLedgerAttachmentRead(req, ownerRecord);
                if (teamCheck.allowed) {
                    const resolvedOwnerId = ownerRecord.claimedBy ||
                        ownerRecord.assignedStaffId ||
                        resolveStaffIdForAssignee(ownerRecord.assignee || ownerRecord.assignedStaffName, getData('Users', []), ownerRecord.team || ownerRecord.assignedTeam);
                    if (
                        (resolvedOwnerId && String(resolvedOwnerId) === currentUserId) ||
                        (!ownerRecord.claimedBy && !ownerRecord.assignee && !ownerRecord.assignedStaffId && !ownerRecord.assignedStaffName) ||
                        (recentUpload && recentUpload.uploaderId === currentUserId)
                    ) {
                        isAuthorized = true;
                    }
                }
            } else if (recentUpload) {
                isAuthorized = recentUpload.uploaderId === currentUserId;
            }
        }

        if (!isAuthorized) {
            if (typeof surveyAuditLogger === 'function') {
                surveyAuditLogger({
                    actorUserId: currentUserId || 'unknown',
                    action: 'ATTACHMENT_DELETE_DENIED',
                    attachmentId: safeFile,
                    folder: safeFolder,
                    result: 'DENIED',
                    reasonCode: deleteDenialReason
                });
            }
            return res.status(403).json({ error: { code: 'FORBIDDEN', message: '해당 첨부파일을 삭제할 권한이 없습니다.' } });
        }

        if (fs.existsSync(resolvedPath)) {
            await fs.promises.unlink(resolvedPath);
            console.log(`🗑️ File deleted from NAS: ${resolvedPath}`);
            res.json({ success: true });
        } else {
            console.warn(`⚠️ File not found for deletion: ${resolvedPath}`);
            res.json({ success: true }); // Still return success to stay in sync
        }
    } catch (e) {
        console.error("❌ NAS Delete Error:", e);
        res.status(500).json({ success: false, error: e.toString() });
    }
});

// 과잉 개입 판정 여유분: 월 실제 횟수가 목표 + OVER_THRESHOLD를 초과하면 '과잉 개입(ISP 점검 요망)'
const OVER_THRESHOLD = 2;

app.get('/api/analysis/isp-achievement', requireAuth, (req, res) => {
    const { month } = req.query; // YYYY-MM
    if (!month) return res.status(400).json({ success: false, error: "Month is required (YYYY-MM)" });

    const { isUnrestricted, userTeam, settings } = resolveAnalysisUserContext(req);
    const rawClients = getData('clients', []);
    const clients = isUnrestricted
        ? rawClients
        : rawClients.filter(c => c && userTeam && inTeam(c.team || c.department, userTeam, settings));
    const counselingRecords = getData('counseling_records', []);

    // Get year and month info for duration calculation
    const [year, mm] = month.split('-').map(Number);
    const daysInMonth = new Date(year, mm, 0).getDate();

    const result = clients.map(client => {
        const segments = [
            {
                category: client.managementCategory,
                duration: daysInMonth
            }
        ];

        let totalTarget = 0;
        let actualFaceToFace = 0;

        segments.forEach(seg => {
            let divisor = 30.0;
            const cat = seg.category || '';
            // 자살 사례 위험도 (MHIS): 고위험=주 1회(7일), 중위험=격주(15일), 저위험=월 1회(30일)
            if (cat === '집중관리' || cat.includes('고위험')) divisor = 7.0;
            else if (cat.includes('중위험')) divisor = 15.0;
            else if (cat === '일시관리') divisor = 90.0;
            else if (cat === '유지관리' || cat.includes('저위험')) divisor = 30.0;

            const segmentTarget = Math.ceil(seg.duration / divisor);
            totalTarget += segmentTarget;
        });

        const sessions = counselingRecords.filter(r =>
            r.clientId === client.id &&
            r.date.startsWith(month) &&
            (r.type === 'visit' || r.type === 'inOffice')
        );
        actualFaceToFace = sessions.length;

        const achievementRate = totalTarget > 0 ? Math.min(100, Math.round((actualFaceToFace / totalTarget) * 100)) : 100;

        // Multi-tier Evaluation Logic
        let status = 'fail';
        let statusText = '개입 부족 (미달)';

        if (actualFaceToFace >= totalTarget) {
            if (actualFaceToFace > (totalTarget + OVER_THRESHOLD)) {
                status = 'warning';
                statusText = '과잉 개입 (ISP 점검 요망)';
            } else {
                status = 'success';
                statusText = '적정 개입 (달성)';
            }
        }

        return {
            memberId: client.id,
            memberName: client.name,
            registrationNo: client.registrationNo || '',
            managementCategory: client.managementCategory,
            targetSessions: totalTarget,
            actualSessions: actualFaceToFace,
            achievementRate: achievementRate,
            status: status,
            statusText: statusText
        };
    });

    res.json({ success: true, data: result });
});

app.post('/api/saveNotes', requireAuth, async (req, res) => {
    try {
        const idempotencyKey = req.headers['idempotency-key'];
        if (idempotencyKey) {
            const cached = idempotencyStore.get(idempotencyKey);
            if (cached) {
                if (cached.reqBodyHash === hashPayload(req.body)) {
                    console.log(`[API] Returning cached response for saveNotes idempotency key: ${idempotencyKey}`);
                    return res.status(cached.statusCode).json(cached.response);
                } else {
                    return res.status(409).json({
                        success: false,
                        code: 'IDEMPOTENCY_KEY_REUSED',
                        error: "Idempotency key reused with different request payload"
                    });
                }
            }
        }

        const { refNo, notes, referralId, version } = req.body;

        // F6: Validate notes length and count BEFORE mutation
        const vNotes = validateNotes(notes);
        if (!vNotes.valid) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_NOTES_LENGTH',
                error: vNotes.error
            });
        }

        const referrals = getData('Referrals', []);

        let index = -1;
        if (referralId) {
            index = referrals.findIndex(r => r && r.referralId === referralId);
        }
        if (index === -1 && refNo) {
            index = referrals.findIndex(r => r && (r.refNo === refNo || r.clientId === refNo));
        }

        if (index === -1) {
            return res.status(404).json({ success: false, error: "Referral not found" });
        }

        const target = referrals[index];

        if (version !== undefined && target.version !== undefined) {
            const reqVer = Number(version);
            const curVer = Number(target.version);
            if (reqVer !== curVer) {
                return res.status(409).json({
                    success: false,
                    code: 'VERSION_CONFLICT',
                    error: "다른 사용자에 의해 데이터가 변경되었습니다. 최신 정보를 불러온 후 다시 시도해주세요.",
                    currentVersion: target.version,
                    latestUpdatedAt: target.updatedAt
                });
            }
        }

        const newNotes = Array.isArray(notes) ? notes : [];
        const currentNotes = Array.isArray(target.notes) ? target.notes : [];

        // Safety check: prevent accidental truncation if current has notes but new is empty without explicit clear flag
        if (currentNotes.length > 0 && newNotes.length === 0 && !req.body.allowEmptyNotes) {
            return res.status(400).json({
                success: false,
                code: 'EMPTY_NOTES_REJECTED',
                error: "기존 상담메모가 존재하는데 빈 목록이 전송되었습니다. 삭제 시 명시적 플래그가 필요합니다."
            });
        }

        // Assign note ID if missing
        newNotes.forEach((n, idx) => {
            if (!n.id) n.id = `note_${Date.now()}_${idx}`;
        });

        // Prepare updated target
        const updatedTarget = {
            ...target,
            notes: newNotes,
            latestNote: newNotes.length > 0 ? (newNotes[0].content || '') : '',
            latestNoteDate: newNotes.length > 0 ? (newNotes[0].createdAt || newNotes[0].date || new Date().toLocaleString('ko-KR')) : '',
            version: (target.version || 1) + 1,
            updatedAt: new Date().toISOString(),
            lastModifiedBy: req.auth?.id || req.auth?.userId || target.lastModifiedBy
        };

        await mutateReferrals({
            opType: 'NOTES',
            targetId: target.referralId,
            actorUserId: req.auth?.id || req.auth?.userId || 'system'
        }, async (refs) => {
            const idx = refs.findIndex(r => r && r.referralId === target.referralId);
            if (idx === -1 || refs[idx].version !== target.version) {
                const raceErr = new Error('다른 사용자에 의해 데이터가 변경되었습니다. 최신 정보를 불러온 후 다시 시도해주세요.');
                raceErr.code = 'VERSION_CONFLICT';
                throw raceErr;
            }
            refs[idx] = updatedTarget;
        });

        const responsePayload = { success: true, data: updatedTarget };
        if (idempotencyKey) {
            cleanIdempotencyStore();
            idempotencyStore.set(idempotencyKey, {
                statusCode: 200,
                reqBodyHash: hashPayload(req.body),
                response: responsePayload
            });
        }

        res.json(responsePayload);
    } catch (err) {
        console.error('❌ POST /api/saveNotes error:', err);
        if (err.code === 'VERSION_CONFLICT') {
            return res.status(409).json({ success: false, code: 'VERSION_CONFLICT', error: err.message });
        }
        if (err.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION') {
            return res.status(500).json({ success: false, code: err.code, error: err.message });
        }
        res.status(500).json({ success: false, error: `저장 실패: ${err.message}` });
    }
});



// ==========================================
// 🚀 EXTERNAL REFERRAL SCRAPER (imhc.co.kr)
// ==========================================

// [P0-D3] 외부 로그인 자격증명은 환경변수에서만 읽는다.
// 코드·기본값·로그에 평문 자격증명을 남기지 않는다.
function getExternalCredentials() {
    const login_id = process.env.EXTERNAL_LOGIN_ID;
    const login_pw = process.env.EXTERNAL_LOGIN_PW;
    if (!login_id || !login_pw) return null;
    return { login_id, login_pw };
}

const EXTERNAL_CONFIG = {
    loginUrl: 'https://www.imhc.co.kr/sa/login/login_pro.php',
    listUrl: 'https://www.imhc.co.kr/sa/community/reqask_list.php',
    viewUrl: 'https://www.imhc.co.kr/sa/community/reqask_view.php',
    pollInterval: 30 * 60 * 1000 // 30 mins
};

// [2026-10-21 jun 지시] 홈페이지 의뢰 스크레이핑 비활성화.
// 홈페이지 봇 차단으로 수집이 불가하고, 타 센터 배포 시 타 기관 의뢰가 섞일 위험이 있어
// 기본값 OFF로 잠근다. 향후 홈페이지 API 구축 후 기관 설정 기준으로 센터별 동기화하는
// 방식으로 교체 예정. 그 전까지는 EXTERNAL_SCRAPER_ENABLED=true 인 환경에서만 동작.
const EXTERNAL_SCRAPER_ENABLED = process.env.EXTERNAL_SCRAPER_ENABLED === 'true';

const DEFAULT_SYNC_METADATA = {
    lastSuccessfulSyncAt: null,
    lastAttemptedSyncAt: null,
    lastSyncStatus: 'idle',
    lastSyncError: null,
    failedDetailCount: 0,
    seenExternalIds: {}
};

function getWebsiteSyncMetadata() {
    const data = getData('WebsiteSyncMetadata', { ...DEFAULT_SYNC_METADATA });
    if (!data.seenExternalIds) data.seenExternalIds = {};
    return data;
}

async function saveWebsiteSyncMetadata(meta) {
    await persistData('WebsiteSyncMetadata', meta);
}

// Website referral collection period: 2026-09-01 00:00:00 KST and later (no end date).
// [Track B hotfix] 기존 isSeptember2026InSeoul()은 2026-10-01 00:00 KST부터 신규 홈페이지
// 의뢰를 cleanup에서 자동 삭제하는 시한폭탄이었음. 2026-09 이전(6/7/8월 테스트 데이터)은 계속 제외.
function isAllowedWebsiteReferralPeriod(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return false;
    const trimmed = dateStr.trim();
    // Fast path: exactly YYYY-MM or YYYY-MM-DD (no time part) -> lexicographic compare.
    // Anything with a time component falls through to the timezone-aware Date path below,
    // so KST date boundaries (e.g. 2026-08-31T15:00:00Z == 2026-09-01 00:00 KST) stay correct.
    const m = /^(\d{4})-(\d{2})(-\d{2})?$/.exec(trimmed);
    if (m) {
        const ym = m[1] + '-' + m[2];
        return ym >= '2026-09';
    }
    try {
        const d = new Date(trimmed);
        if (isNaN(d.getTime())) return false;
        const seoulFormatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Seoul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });
        const parts = seoulFormatter.format(d); // YYYY-MM-DD
        return parts >= '2026-09-01';
    } catch {
        return false;
    }
}

let isWebsiteSyncing = false;

// [Headless 2026-10-14] 타임아웃 시 강제 종료용 transport 참조
let activeScraperTransport = null;

// [Headless scraper 2026-10-14] 홈페이지 보안 강화로 fetch 기반 전송 계층이
// 세션 검증을 통과하지 못함. 전송 계층을 추상화하여 헤드리스 브라우저로 교체.
// 파싱 로직(정규식)은 그대로 유지. SCRAPER_TRANSPORT=fetch 로 즉시 롤백 가능.
const SCRAPER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// 연속 빈 결과 카운터: 3회 연속 시 차단 징후 WARN (데이터는 절대 삭제하지 않음)
let consecutiveEmptyScraperRuns = 0;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// --- FetchTransport: 기존 fetch 로직 (비상 폴백용) ---
class FetchTransport {
    constructor() {
        this.name = 'fetch';
        this.sessionCookie = '';
    }

    async init(credentials) {
        const loginFormData = new URLSearchParams();
        Object.entries(credentials).forEach(([k, v]) => loginFormData.append(k, v));

        const loginRes = await fetch(EXTERNAL_CONFIG.loginUrl, {
            method: 'POST',
            body: loginFormData,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': SCRAPER_USER_AGENT
            },
            redirect: 'manual'
        });

        const cookieHeader = loginRes.headers.get('set-cookie');
        if (!cookieHeader) {
            throw new Error('No session cookie received from login');
        }

        // [Hotfix 2026-10-14] 다중 쿠키 전송 (단일 쿠키 환경에서는 기존과 동일)
        const setCookies = loginRes.headers.getSetCookie?.()
            ?? [loginRes.headers.get('set-cookie')].filter(Boolean);
        this.sessionCookie = setCookies.map(c => c.split(';')[0]).join('; ');
    }

    async getListHtml(pageNum) {
        const pageUrl = pageNum === 1
            ? EXTERNAL_CONFIG.listUrl
            : `${EXTERNAL_CONFIG.listUrl}?page=${pageNum}`;
        try {
            const listRes = await fetch(pageUrl, {
                headers: {
                    'Cookie': this.sessionCookie,
                    'User-Agent': SCRAPER_USER_AGENT
                }
            });
            if (!listRes.ok) return null;
            return await listRes.text();
        } catch (e) {
            console.warn(`⚠️ [FetchTransport] List page ${pageNum} failed:`, e.message);
            return null;
        }
    }

    async getViewHtml(idx) {
        try {
            const viewRes = await fetch(`${EXTERNAL_CONFIG.viewUrl}?idx=${idx}`, {
                headers: {
                    'Cookie': this.sessionCookie,
                    'User-Agent': SCRAPER_USER_AGENT
                }
            });
            if (!viewRes.ok) return null;
            return await viewRes.text();
        } catch (e) {
            console.warn(`⚠️ [FetchTransport] View page idx=${idx} failed:`, e.message);
            return null;
        }
    }

    async close() {
        // fetch는 정리할 리소스 없음
    }
}

// --- BrowserTransport: Puppeteer 헤드리스 브라우저 (기본값) ---
class BrowserTransport {
    constructor() {
        this.name = 'browser';
        this.browser = null;
        this.page = null;
    }

    async init(credentials) {
        // [Stealth 2026-10-15] 홈페이지 봇 차단 우회: puppeteer-extra + stealth 플러그인.
        // 스텔스 로드 실패 시 puppeteer-core로 자동 폴백 (기존 동작 유지, 크래시 없음).
        let puppeteer;
        let browserLib = 'puppeteer-core';
        try {
            const puppeteerExtra = (await import('puppeteer-extra')).default;
            const StealthPlugin = (await import('puppeteer-extra-plugin-stealth')).default;
            puppeteerExtra.use(StealthPlugin());
            puppeteer = puppeteerExtra;
            browserLib = 'puppeteer-extra+stealth';
        } catch (e) {
            console.warn('⚠️ [BrowserTransport] stealth unavailable, falling back to puppeteer-core:', e.message);
            try {
                puppeteer = (await import('puppeteer-core')).default;
            } catch (e2) {
                throw new Error('no browser automation lib available: ' + e2.message);
            }
        }
        console.log(`ℹ️ [BrowserTransport] Using ${browserLib}`);

        const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';
        try {
            this.browser = await puppeteer.launch({
                executablePath,
                headless: 'new',
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-gpu',
                ],
                timeout: 30000,
            });
        } catch (e) {
            throw new Error('Chromium launch failed (' + executablePath + '): ' + e.message);
        }

        this.page = await this.browser.newPage();
        await this.page.setUserAgent(SCRAPER_USER_AGENT);
        await this.page.setViewport({ width: 1366, height: 768 });

        // 로그인: 기존 POST 엔드포인트를 브라우저 컨텍스트에서 실행.
        // 브라우저의 쿠키 저장소·TLS 지문을 그대로 활용하므로 별도 폼 파싱 불필요.
        // [P0-D3] 자격증명은 page.evaluate 인자로만 전달, 로그에 절대 출력하지 않음.
        const loginOk = await this.page.evaluate(async (loginUrl, creds) => {
            try {
                const fd = new URLSearchParams();
                for (const [k, v] of Object.entries(creds)) fd.append(k, v);
                await fetch(loginUrl, {
                    method: 'POST',
                    body: fd,
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    credentials: 'include',
                });
                return true;
            } catch (e) {
                return false;
            }
        }, EXTERNAL_CONFIG.loginUrl, credentials);

        if (!loginOk) {
            throw new Error('Browser login POST failed');
        }

        // 세션 검증: 목록 페이지 로드 후 로그인 폼(password input)이 남아있는지 확인
        await this.page.goto(EXTERNAL_CONFIG.listUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await sleep(1500);
        const html = await this.page.content();
        if (/<input[^>]*type=["']password["']/i.test(html)) {
            throw new Error('Login verification failed: password field still present on list page');
        }
        console.log('✅ [BrowserTransport] Login verified, session active');
    }

    async getListHtml(pageNum) {
        const pageUrl = pageNum === 1
            ? EXTERNAL_CONFIG.listUrl
            : `${EXTERNAL_CONFIG.listUrl}?page=${pageNum}`;
        try {
            await this.page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await sleep(1000); // PHP 렌더링 완료 여유
            const html = await this.page.content();
            if (process.env.SCRAPER_DEBUG === 'true') {
                console.log(`🔍 [BrowserTransport] List page ${pageNum} HTML head:`, html.substring(0, 500));
            }
            return html;
        } catch (e) {
            console.warn(`⚠️ [BrowserTransport] List page ${pageNum} failed:`, e.message);
            return null;
        }
    }

    async getViewHtml(idx) {
        try {
            await this.page.goto(`${EXTERNAL_CONFIG.viewUrl}?idx=${idx}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await sleep(1000 + Math.random() * 1000); // 1~2초 간격 (예의 + 레이트리밋 회피)
            return await this.page.content();
        } catch (e) {
            console.warn(`⚠️ [BrowserTransport] View page idx=${idx} failed:`, e.message);
            return null;
        }
    }

    async close() {
        if (this.browser) {
            try {
                await this.browser.close();
            } catch (e) {
                console.warn('⚠️ [BrowserTransport] browser.close() failed:', e.message);
            }
            this.browser = null;
            this.page = null;
        }
    }
}

// 전송 계층 선택: SCRAPER_TRANSPORT=browser(기본) | fetch(비상 폴백)
function createScraperTransport() {
    const name = (process.env.SCRAPER_TRANSPORT || 'browser').toLowerCase();
    if (name === 'fetch') {
        console.log('ℹ️ [Scraper] Using FetchTransport (SCRAPER_TRANSPORT=fetch)');
        return new FetchTransport();
    }
    return new BrowserTransport();
}

async function fetchExternalReferralsInner(options = {}) {
    if (isWebsiteSyncing) {
        console.log('⏳ [Scraper] Sync already in progress, skipping duplicate invocation.');
        return { success: false, inProgress: true };
    }
    isWebsiteSyncing = true;
    console.log('🔄 [Scraper] Starting external referral check (HTTPS)...');
    const meta = getWebsiteSyncMetadata();
    meta.lastAttemptedSyncAt = new Date().toISOString();

    // [P0-D3] 외부 자격증명 미설정 시 fail-closed — 스크레이퍼만 중단, 서버 기동은 유지.
    // 비밀 기본값을 사용하지 않으며, 값을 로그·오류 메시지에 포함하지 않는다.
    const credentials = getExternalCredentials();
    if (!credentials) {
        console.error('❌ [Scraper] 외부 자격증명 미설정 (EXTERNAL_LOGIN_ID / EXTERNAL_LOGIN_PW) — sync 건너뜀');
        meta.lastSyncStatus = 'config_error';
        meta.lastSyncError = '외부 자격증명이 설정되지 않았습니다 (EXTERNAL_LOGIN_ID / EXTERNAL_LOGIN_PW)';
        saveWebsiteSyncMetadata(meta);
        isWebsiteSyncing = false;
        return { success: false, error: meta.lastSyncError };
    }

    // [Headless 2026-10-14] 전송 계층 초기화 (로그인). 브라우저 기본, 실패 시 fetch 폴백.
    // NOTE: transport.close()는 아래 finally에서 보장됨.
    let transport = createScraperTransport();
    try {
        await transport.init(credentials);
    } catch (initErr) {
        console.error(`❌ [Scraper] ${transport.name} transport init failed:`, initErr.message);
        try { await transport.close(); } catch {}
        const fallbackEnabled = (process.env.SCRAPER_FALLBACK_FETCH ?? 'true').toLowerCase() !== 'false';
        if (transport.name !== 'fetch' && fallbackEnabled) {
            console.warn('⚠️ [Scraper] Falling back to FetchTransport');
            transport = new FetchTransport();
            try {
                await transport.init(credentials);
            } catch (fallbackErr) {
                console.error('❌ [Scraper] Fallback login also failed:', fallbackErr.message);
                meta.lastSyncStatus = 'failed';
                meta.lastSyncError = 'Login failed: ' + fallbackErr.message;
                saveWebsiteSyncMetadata(meta);
                isWebsiteSyncing = false;
                return { success: false, error: meta.lastSyncError };
            }
        } else {
            meta.lastSyncStatus = 'failed';
            meta.lastSyncError = 'Login failed: ' + initErr.message;
            saveWebsiteSyncMetadata(meta);
            isWebsiteSyncing = false;
            return { success: false, error: meta.lastSyncError };
        }
    }
    activeScraperTransport = transport;

    try {
        const referrals = getData('Referrals', []);
        const scrapedIdsArray = getData('ScrapedExternalIds', []);
        const scrapedIds = new Set(scrapedIdsArray);

        const cleanupOutcome = await mutatePendingReferrals({ getData, persistData }, (currentPending) => {
            const cleaned = currentPending.filter(p => {
                if (isSuicideMailCandidateItem(p)) return true;
                const extId = p.externalIdx || (p.id && String(p.id).startsWith('ext_') ? p.id : null);
                const isWeb = !!extId || !!p.isWebsiteReferral;
                const receivedAt = p.externalReceivedAt || p.registrationDate || p.createdAt || '';

                if (isWeb && !isAllowedWebsiteReferralPeriod(receivedAt)) {
                    console.log(`🧹 [Scraper Cleanup] Purging pre-September-2026 website referral: ${p.name} (${receivedAt})`);
                    return false;
                }

                if (isWebsiteReferralRegistered(referrals, p, receivedAt)) {
                    console.log(`🧹 [Scraper Cleanup] Removing pending referral for already-registered person: ${p.name}`);
                    if (p.externalIdx) scrapedIds.add(p.externalIdx);
                    if (p.id) scrapedIds.add(p.id);
                    return false;
                }
                return true;
            });
            const changed = cleaned.length !== currentPending.length;
            return { persist: changed, nextList: cleaned, result: { cleaned, changed } };
        });

        if (cleanupOutcome.changed) {
            await persistData('ScrapedExternalIds', Array.from(scrapedIds));
        }

        cleanupOutcome.cleaned.forEach(p => {
            if (p.externalIdx) scrapedIds.add(p.externalIdx);
            if (p.id) scrapedIds.add(p.id);
        });

        // 2. Multi-page traversal (up to 5 pages) to recover accumulated referrals
        const discoveredIndices = [];
        const maxPages = 5;
        for (let page = 1; page <= maxPages; page++) {
            const listHtml = await transport.getListHtml(page);
            if (!listHtml) break;

            const idxMatches = [...listHtml.matchAll(/reqask_view\.php\?idx=([0-9]+)/g)];
            const pageIndices = [...new Set(idxMatches.map(m => m[1]))];
            if (pageIndices.length === 0) break;

            for (const idx of pageIndices) {
                if (!discoveredIndices.includes(idx)) {
                    discoveredIndices.push(idx);
                }
            }

            // If any item on this page is already known/scraped, stop crawling older pages
            const hasKnown = pageIndices.some(idx => scrapedIds.has(`ext_${idx}`));
            if (hasKnown && !options.forceAllPages) {
                break;
            }
        }

        if (discoveredIndices.length === 0) {
            console.log('ℹ️ [Scraper] No referrals found on list pages');
            consecutiveEmptyScraperRuns += 1;
            if (consecutiveEmptyScraperRuns >= 3) {
                console.warn(`⚠️ [Scraper] ${consecutiveEmptyScraperRuns} consecutive empty runs — possible blocking. Data untouched.`);
            }
            meta.lastSuccessfulSyncAt = new Date().toISOString();
            meta.lastSyncStatus = 'success';
            meta.lastSyncError = null;
            saveWebsiteSyncMetadata(meta);
            return { success: true, added: 0 };
        }
        // 목록에서 항목을 찾으면 연속 빈 결과 카운터 리셋
        consecutiveEmptyScraperRuns = 0;

        // 3. Fetch details for each unscraped index
        const newItems = [];
        let failedCount = 0;

        for (const idx of discoveredIndices) {
            const currentExtId = `ext_${idx}`;
            if (scrapedIds.has(currentExtId)) continue;

            try {
                console.log(`📥 [Scraper] Fetching details for idx: ${idx}`);
                const viewHtml = await transport.getViewHtml(idx);
                if (!viewHtml) {
                    failedCount++;
                    continue;
                }

                const extractField = (label) => {
                    const regex = new RegExp(`<label>${label}<\\/label>\\s*<div><strong>(.*?)<\\/strong><\\/div>`, 's');
                    const match = viewHtml.match(regex);
                    return match ? match[1].replace(/<br\s*\/?>/gi, '\n').trim() : '';
                };

                let regDate = extractField('등록일시');
                if (!regDate) {
                    const m = viewHtml.match(/<div><strong>(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})<\/strong><\/div>/);
                    regDate = m ? m[1] : '';
                }

                if (!regDate) {
                    console.warn(`⚠️ [Scraper] Missing registration date for idx ${idx}, counting as failed detail fetch.`);
                    failedCount++;
                    continue;
                }

                const birthDate = extractField('생년월일');
                const genderRaw = extractField('성별');
                const gender = genderRaw.includes('남') ? '남성' : (genderRaw.includes('여') ? '여성' : '기타');

                let age = null;
                if (birthDate && birthDate.match(/^\d{4}/)) {
                    const birthYear = parseInt(birthDate.substring(0, 4), 10);
                    const currentYear = Number(todayKst().slice(0, 4));
                    age = currentYear - birthYear;
                }

                const agency = extractField('의뢰인기관명');
                const referralPath = classifyReferralPath(agency) || '기타';

                const nowIso = new Date().toISOString();
                const item = {
                    id: currentExtId,
                    externalIdx: currentExtId,
                    externalReferralId: String(idx),
                    name: extractField('이름'),
                    phone: extractField('연락처'),
                    gender: gender,
                    age: age,
                    birthDate: birthDate,
                    address: extractField('주소'),
                    medicalInsurance: extractField('의료보장'),
                    disabilityStatus: extractField('장애등록여부'),
                    problem: extractField('주문제'),
                    guardianPresence: extractField('보호자유무'),
                    guardianName: extractField('보호자성명'),
                    guardianRelation: extractField('보호자관계'),
                    guardianPhone: extractField('보호자연락처'),
                    guardianNotes: extractField('보호자기타내용'),
                    consentToReferral: extractField('센터의뢰동의여부'),
                    consentNotes: extractField('센터의뢰동의여부기타내용'),
                    reason: extractField('의뢰이유'),
                    agency: agency,
                    agencyPhone: extractField('의뢰인연락처'),
                    requesterName: extractField('의뢰인이름'),
                    requesterFax: extractField('의뢰인팩스'),
                    requesterEmail: extractField('의뢰인이메일'),
                    registrationDate: regDate.split(' ')[0],
                    externalReceivedAt: regDate,
                    createdAt: regDate,
                    firstScrapedAt: nowIso,
                    lastSyncedAt: nowIso,
                    referralPath: referralPath,
                    isWebsiteReferral: true,
                    websiteReferralSeenAt: null,
                    status: 'pending'
                };

                const isSpamProbe = isSpamReferralProbe(item);
                if (isSpamProbe) {
                    console.warn(`🛡️ [SCRAPER QUARANTINE] Quarantined security probe/spam: ${item.name} (${currentExtId})`);
                    const quarantined = getData('QuarantinedReferrals', []);
                    quarantined.push({ ...item, quarantinedAt: nowIso, reason: 'Automated scanner probe detected' });
                    saveData('QuarantinedReferrals', quarantined);
                    scrapedIds.add(currentExtId);
                    continue;
                }

                // [Constraint] Only collect referrals from 2026-09-01 KST onward
                if (!isAllowedWebsiteReferralPeriod(regDate)) {
                    console.log(`⏩ [Scraper] Skipping ${item.name} (${currentExtId}) - registration date prior to September 2026 (${regDate})`);
                    // [Track B hotfix] 최종관리자 확정 기준: 날짜 조건 skip 시 scrapedIds에 추가하지
                    // 않는다 (재수집 영구 차단 방지). 스팸 격리·등록済み·중복 방지의 scrapedIds.add는 유지.
                    continue;
                }

                if (item.name) {
                    const isAlreadyRegistered = isWebsiteReferralRegistered(referrals, { ...item, externalIdx: currentExtId }, regDate);

                    if (isAlreadyRegistered) {
                        console.log(`ℹ️ [Scraper] Skipping ${item.name} because they are already registered in the system.`);
                        scrapedIds.add(currentExtId);
                        continue;
                    }

                    newItems.push(item);
                    scrapedIds.add(currentExtId);
                    console.log(`✅ [Scraper] Successfully scraped: ${item.name} (${currentExtId})`);
                }
            } catch (detailErr) {
                console.warn(`❌ [Scraper] Error fetching detail for idx ${idx}:`, detailErr.message);
                failedCount++;
            }
        }

        if (newItems.length > 0) {
            await mutatePendingReferrals({ getData, persistData }, (latestPending) => {
                const existingKeys = new Set(
                    latestPending.flatMap(p => [p?.id, p?.externalIdx].filter(Boolean).map(String)),
                );
                const freshAdditions = newItems.filter(
                    item => !existingKeys.has(String(item.id)) && !existingKeys.has(String(item.externalIdx)),
                );
                if (freshAdditions.length === 0) {
                    return { persist: false, nextList: latestPending, result: 0 };
                }
                return { persist: true, nextList: [...freshAdditions, ...latestPending], result: freshAdditions.length };
            });
            console.log(`🚀 [Scraper] Added ${newItems.length} new external referrals`);
        } else {
            console.log('😴 [Scraper] No new referrals to add');
        }

        meta.lastSuccessfulSyncAt = new Date().toISOString();
        meta.lastSyncStatus = 'success';
        meta.lastSyncError = null;
        meta.failedDetailCount = failedCount;
        await saveWebsiteSyncMetadata(meta);
        await persistData('ScrapedExternalIds', Array.from(scrapedIds));

        return { success: true, added: newItems.length };
    } catch (err) {
        console.error('❌ [Scraper] Error during external fetch:', err);
        meta.lastSyncStatus = 'failed';
        meta.lastSyncError = err.message;
        await saveWebsiteSyncMetadata(meta);
        return { success: false, error: err.message };
    } finally {
        if (transport) {
            try { await transport.close(); } catch (closeErr) {
                console.warn('⚠️ [Scraper] transport.close() failed:', closeErr.message);
            }
        }
        activeScraperTransport = null;
        isWebsiteSyncing = false;
    }
}

// [Headless 2026-10-14] 타임아웃 래퍼: 브라우저 hang 방지 (기본 8분).
// 내부 함수의 finally가 transport 정리·플래그 해제를 보장하므로,
// 타임아웃 시에는 여기서 강제 종료 + 메타데이터 기록만 수행.
async function fetchExternalReferrals(options = {}) {
    if (!EXTERNAL_SCRAPER_ENABLED) {
        return { success: false, disabled: true, error: '홈페이지 의뢰 수집이 비활성화되어 있습니다.' };
    }
    const timeoutMs = parseInt(process.env.SCRAPER_TIMEOUT_MS || '480000', 10);
    try {
        return await Promise.race([
            fetchExternalReferralsInner(options),
            new Promise((_, reject) => setTimeout(async () => {
                if (activeScraperTransport) {
                    try { await activeScraperTransport.close(); } catch {}
                    activeScraperTransport = null;
                }
                reject(new Error(`Scraper timed out after ${timeoutMs}ms`));
            }, timeoutMs)),
        ]);
    } catch (err) {
        if (err.message && err.message.includes('timed out')) {
            console.error('❌ [Scraper]', err.message);
            const meta = getWebsiteSyncMetadata();
            meta.lastAttemptedSyncAt = new Date().toISOString();
            meta.lastSyncStatus = 'failed';
            meta.lastSyncError = err.message;
            await saveWebsiteSyncMetadata(meta);
            return { success: false, error: err.message };
        }
        throw err;
    }
}

function getWebsiteReferralsSummary() {
    const meta = getWebsiteSyncMetadata();
    const referrals = getData('Referrals', []);
    const pendingReferrals = getData('PendingReferrals', []);

    const periodStart = '2026-09-01T00:00:00+09:00';
    const septMap = new Map();

    // 1. Pending referrals
    pendingReferrals.forEach(p => {
        if (!isWebsiteReferralItem(p) || p.dismissedAt || p.registeredAt || p.registeredReferralId || p.status === 'completed' || p.source === 'mail') return;
        const extId = p.externalIdx || (p.id && String(p.id).startsWith('ext_') ? p.id : null);
        if (!extId && !p.isWebsiteReferral) return;

        const key = extId || p.id;
        const receivedAt = p.externalReceivedAt || p.registrationDate || p.createdAt || '';
        if (!isAllowedWebsiteReferralPeriod(receivedAt)) return;

        const isSeen = !!(meta.seenExternalIds && meta.seenExternalIds[key]) || !!p.websiteReferralSeenAt;

        septMap.set(key, {
            id: p.id || key,
            externalIdx: extId || key,
            externalReferralId: p.externalReferralId || (extId ? extId.replace(/^ext_/, '') : undefined),
            name: p.name,
            phone: p.phone,
            gender: p.gender,
            age: p.age,
            birthDate: p.birthDate,
            address: p.address,
            agency: p.agency,
            agencyPhone: p.agencyPhone,
            requesterName: p.requesterName,
            requesterPhone: p.requesterPhone || p.agencyPhone,
            problem: p.problem,
            reason: p.reason,
            externalReceivedAt: p.externalReceivedAt || receivedAt,
            firstScrapedAt: p.firstScrapedAt || p.createdAt,
            lastSyncedAt: p.lastSyncedAt || meta.lastSuccessfulSyncAt,
            referralPath: p.referralPath || '홈페이지',
            isWebsiteReferral: true,
            status: p.status === 'completed' ? 'completed' : (p.status === 'processing' ? 'processing' : 'pending'),
            isSeen: isSeen,
            websiteReferralSeenAt: p.websiteReferralSeenAt || (meta.seenExternalIds ? meta.seenExternalIds[key] : null),
            source: 'pending'
        });
    });

    // 2. Registered referrals (registered items override pending if matching)
    referrals.forEach(r => {
        if (!isWebsiteReferralItem(r)) return;
        const extId = r.externalIdx || (r.id && String(r.id).startsWith('ext_') ? r.id : null);
        if (!extId && !r.isWebsiteReferral) return;

        const key = extId || r.refNo || r.referralId;
        const receivedAt = r.externalReceivedAt || r.registrationDate || r.requestDate || r.createdAt || '';
        if (!isAllowedWebsiteReferralPeriod(receivedAt)) return;

        const status = r.closureStatus === '종결' ? 'completed' : 'processing';
        const isSeen = true; // Registered items have been reviewed

        septMap.set(key, {
            id: r.referralId || r.id || key,
            externalIdx: extId || key,
            externalReferralId: extId ? extId.replace(/^ext_/, '') : undefined,
            name: r.name,
            phone: r.phone,
            gender: r.gender,
            age: r.age,
            birthDate: r.birthDate,
            address: r.address,
            agency: r.requestAgency || r.agency,
            agencyPhone: r.requesterPhone || r.agencyPhone,
            requesterName: r.requesterName || r.requestorName,
            requesterPhone: r.requesterPhone,
            problem: r.problem,
            reason: r.reason,
            externalReceivedAt: r.externalReceivedAt || receivedAt,
            firstScrapedAt: r.firstScrapedAt || r.createdAt,
            lastSyncedAt: r.lastSyncedAt || meta.lastSuccessfulSyncAt,
            referralPath: r.referralPath || '홈페이지',
            isWebsiteReferral: true,
            status: status,
            isSeen: isSeen,
            websiteReferralSeenAt: r.websiteReferralSeenAt || meta.lastSuccessfulSyncAt,
            refNo: r.refNo,
            source: 'registered'
        });
    });

    const items = Array.from(septMap.values());
    items.sort((a, b) => (b.externalReceivedAt || '').localeCompare(a.externalReceivedAt || ''));

    const total = items.length;
    const unseen = items.filter(i => !i.isSeen).length;
    const pending = items.filter(i => i.status === 'pending').length;
    const processing = items.filter(i => i.status === 'processing').length;
    const completed = items.filter(i => i.status === 'completed').length;

    return {
        success: true,
        periodStart,
        total,
        unseen,
        pending,
        processing,
        completed,
        failedDetailCount: meta.failedDetailCount || 0,
        lastSuccessfulSyncAt: meta.lastSuccessfulSyncAt,
        lastSyncStatus: meta.lastSyncStatus || 'idle',
        lastSyncError: meta.lastSyncError || null,
        syncInProgress: isWebsiteSyncing,
        items
    };
}

// ----------------------------------------------------
// 🌐 Website Referral Summary & Sync Endpoints
// ----------------------------------------------------
app.get('/api/website-referrals/summary', requireAuth, (req, res) => {
    res.json(getWebsiteReferralsSummary());
});

app.post('/api/website-referrals/sync', requireAuth, async (req, res) => {
    try {
        const result = await fetchExternalReferrals({ force: true });
        if (result && result.success === false && !result.disabled) {
            return res.status(502).json({
                success: false,
                error: result.inProgress ? '다른 동기화가 진행 중입니다. 잠시 후 다시 시도해 주세요.' : '홈페이지에서 의뢰를 가져오지 못했습니다.',
                summary: getWebsiteReferralsSummary()
            });
        }
        res.json({ ...getWebsiteReferralsSummary(), scraperDisabled: Boolean(result && result.disabled) });
    } catch (err) {
        console.error('Error during website-referrals/sync:', err);
        res.status(500).json({
            success: false,
            error: err.message,
            summary: getWebsiteReferralsSummary()
        });
    }
});

// Backwards-compatible alias for pending-referrals/sync
app.post('/api/pending-referrals/sync', requireAuth, async (req, res) => {
    try {
        await fetchExternalReferrals({ force: true });
        res.json(getWebsiteReferralsSummary());
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/website-referrals/mark-seen', requireAuth, async (req, res) => {
    try {
        const { ids } = req.body || {};
        const meta = getWebsiteSyncMetadata();
        const now = new Date().toISOString();

        if (Array.isArray(ids) && ids.length > 0) {
            ids.forEach(id => {
                meta.seenExternalIds[id] = now;
            });
            await mutatePendingReferrals({ getData, persistData }, (pendingReferrals) =>
                pendingReferrals.map(p => (
                    isWebsiteReferralItem(p) && (ids.includes(p.id) || ids.includes(p.externalIdx))
                        ? { ...p, websiteReferralSeenAt: now }
                        : p
                )),
            );
        } else {
            const summary = getWebsiteReferralsSummary();
            summary.items.forEach(item => {
                if (item.externalIdx) meta.seenExternalIds[item.externalIdx] = now;
                if (item.id) meta.seenExternalIds[item.id] = now;
            });
            await mutatePendingReferrals({ getData, persistData }, (pendingReferrals) =>
                pendingReferrals.map(p => (
                    isWebsiteReferralItem(p) && isAllowedWebsiteReferralPeriod(p.externalReceivedAt || p.registrationDate || p.createdAt || '')
                        ? { ...p, websiteReferralSeenAt: now }
                        : p
                )),
            );
        }

        await saveWebsiteSyncMetadata(meta);

        res.json(getWebsiteReferralsSummary());
    } catch (err) {
        console.error('Error in mark-seen:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// [Auto-Migration] Ensure NAS Referrals.json has required stable identifiers on startup
// F3: Never silently renumber duplicate refNos. Instead, log console warning and audit log (count only).
const sanitizeReferralsOnStartup = async () => {
    try {
        const referrals = getData('Referrals', []);
        if (!Array.isArray(referrals) || referrals.length === 0) return;

        const seenRefNos = new Set();
        let fixCount = 0;
        let dupRefCount = 0;
        let missingRefCount = 0;

        referrals.forEach(r => {
            if (!r) return;
            if (!r.referralId) {
                r.referralId = crypto.randomUUID();
                fixCount++;
            }
            if (!r.clientId) {
                r.clientId = `C${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
                fixCount++;
            }
            if (!r.version) {
                r.version = 1;
                fixCount++;
            }

            const currentRefNo = r.refNo;
            if (!currentRefNo) {
                missingRefCount++;
                console.warn(`⚠️ [STARTUP] Record ${r.referralId} has missing refNo. Retaining record without silent renumber.`);
            } else if (seenRefNos.has(currentRefNo)) {
                dupRefCount++;
                console.warn(`⚠️ [STARTUP] Duplicate refNo detected: ${currentRefNo}. Retaining record without silent renumber.`);
            } else {
                seenRefNos.add(currentRefNo);
            }
        });

        if (dupRefCount > 0 || missingRefCount > 0) {
            console.warn(`⚠️ [STARTUP] Found ${dupRefCount} duplicate refNos and ${missingRefCount} missing refNos. Retained without silent mutation.`);
            referralAuditLogger({
                actorUserId: 'system',
                targetId: `count:${dupRefCount + missingRefCount}`,
                action: 'STARTUP_REFNO_ANOMALY_DETECTED',
                result: 'WARNING',
                reasonCode: 'DUPLICATE_OR_MISSING_REFNO'
            });
        }

        if (fixCount > 0) {
            console.log(`🧹 [STARTUP] Auto-generated ${fixCount} missing identifiers (referralId/clientId/version). Persisting...`);
            await persistData('Referrals', referrals);
            console.log(`✅ [STARTUP] Identifier migration complete.`);
        }
    } catch (e) {
        console.warn('⚠️ [STARTUP] Notice in sanitizeReferralsOnStartup:', e.message);
    }
};

// Initial check and set interval (스크레이퍼 활성화 시에만)
if (EXTERNAL_SCRAPER_ENABLED) {
    setTimeout(fetchExternalReferrals, 5000); // 5초 후 최초 1회 실행
    setInterval(fetchExternalReferrals, EXTERNAL_CONFIG.pollInterval); // 30분 주기
    console.log('🌐 [Scraper] 홈페이지 의뢰 수집 활성화 (EXTERNAL_SCRAPER_ENABLED=true)');
} else {
    console.log('⏸️ [Scraper] 홈페이지 의뢰 수집 비활성화 (기본값 OFF — API 방식 전환 예정)');
}

let isShuttingDown = false;
const shutdownGracefully = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`🛑 [SHUTDOWN] ${signal} 수신 — 진행 중인 저장을 기다린 뒤 종료합니다.`);
    const timeout = new Promise(resolve => setTimeout(resolve, 8000));
    const pendingWrites = Promise.allSettled(Object.values(fileLocks));
    await Promise.race([pendingWrites, timeout]);
    process.exit(0);
};
process.on('SIGTERM', () => { shutdownGracefully('SIGTERM'); });
process.on('SIGINT', () => { shutdownGracefully('SIGINT'); });

const sanitizeSuicideAttemptersOnStartup = async () => {
    try {
        const records = getData('SuicideAttempters', []);
        if (!Array.isArray(records) || records.length === 0) return;
        let migratedCount = 0;
        const nextRecords = records.map((r) => {
            if (!r || typeof r !== 'object' || !isLegacyPicNameRecord(r.pic)) {
                return r;
            }
            migratedCount += 1;
            return migrateLegacySuicidePicFields(r);
        });
        if (migratedCount > 0) {
            await persistData('SuicideAttempters', nextRecords);
        }
    } catch (e) {
        console.warn('⚠️ [STARTUP] Notice in sanitizeSuicideAttemptersOnStartup:', e.message);
    }
};

const httpServer = app.listen(PORT, async () => {
    console.log(`🚀 의뢰관리시스템 v${SERVER_VERSION} 서버 실행 중 (포트: ${PORT})`);
    await sanitizeReferralsOnStartup();
    await sanitizeSuicideAttemptersOnStartup();
});
httpServer.requestTimeout = 300_000;
httpServer.headersTimeout = 120_000;
httpServer.keepAliveTimeout = 65_000;

// API & OCRO Catch-all 404 handlers (prevents SPA text/html fallback from ever intercepting /api/* or /ocro/*)
app.all('/api/*', (req, res) => {
    res.status(404).json({
        error: {
            code: 'NOT_FOUND',
            message: '요청한 API 엔드포인트를 찾을 수 없습니다.'
        }
    });
});

app.all('/ocro/*', (req, res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(404).type('text/plain; charset=utf-8').send('요청한 OCRO 경로를 찾을 수 없습니다.');
});

// Catch-all for Frontend
app.get('*', (req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
});

app.use((err, req, res, next) => {
    if (err && (err.status === 413 || err.type === 'entity.too.large')) {
        if (res.headersSent) return next(err);
        return res.status(413).json({
            success: false,
            code: 'PAYLOAD_TOO_LARGE',
            error: '업로드 데이터가 허용 크기를 초과했습니다.'
        });
    }
    console.error('❌ [ROUTE ERROR]:', req.method, req.originalUrl, err && err.stack ? err.stack : err);
    if (res.headersSent) return next(err);
    res.status(500).json({ success: false, error: '서버 내부 오류가 발생했습니다.' });
});
