import { createAsyncRouter } from '../http/asyncRouter.js';
import { toKstDateOnly } from '../survey/kstUtils.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
    CALL_CATEGORY,
    ASSIGNMENT_STATUS,
    REVIEW_STATUS,
    INTAKE_VALIDATION_STATUS,
    AUDIO_INTAKE_SOURCE,
    SUBJECT_TYPE
} from './voiceCallConstants.js';
import {
    JOYCALL_CANONICAL_RECORD_TYPES,
    JOYCALL_CANONICAL_CLASSIFICATION_METHODS,
    JOYCALL_CLASSIFICATION_STATUS
} from '../joycall-intake/joyCallIntakeConstants.js';
import { requireVoiceAiAccess } from '../permissions/permissionMiddleware.js';
import { VOICE_CAPABILITIES, hasVoiceCapability } from '../permissions/voiceCapabilities.js';
import { authorizeResourceAccess } from '../permissions/resourceScope.js';
import { resolveCanonicalDepartmentId } from '../permissions/canonicalDepartment.js';
import { ACCESS_SCOPE_TYPE, VOICE_ACCESS_CAPABILITIES } from '../voice-access/voiceAccessConstants.js';
import { isValidId, projectVoiceCallForClient } from './voiceCallValidator.js';
import { generatePermanentStorageKey, resolveAndValidatePath } from '../audio-storage/privateAudioStorageKey.js';

export function createVoiceCallRouter(deps = {}) {
    const {
        requireAuth,
        voiceCallRepository,
        privateAudioDir,
        joyCallIncomingDir,
        getData,
        auditLogger,
        voiceAccessAuthorizer = null,
        voiceSystemEnabled
    } = deps;

    if (!voiceCallRepository) {
        throw new Error('createVoiceCallRouter requires voiceCallRepository dependency');
    }

    const router = createAsyncRouter();

    const recordAudit = (entry) => {
        if (typeof auditLogger === 'function') {
            auditLogger(entry);
        }
    };

    const isVoiceEnabled = () => {
        if (voiceSystemEnabled !== undefined) {
            return Boolean(voiceSystemEnabled);
        }
        return String(process.env.VOICE_SYSTEM_ENABLED || '').toLowerCase() === 'true';
    };

    const normalizeCallForScope = (call) => ({
        ...call,
        assignedDepartment: call.assignedDepartmentId || call.owningDepartmentId || call.assignedDepartment
    });

    const isCallWithinEffectiveScope = (user, call, action, effectiveScope) => {
        const scopeAuth = authorizeResourceAccess(user, normalizeCallForScope(call), action);
        if (!scopeAuth.allowed) return false;
        if (!effectiveScope || !effectiveScope.allowed) return false;

        if (effectiveScope.type === ACCESS_SCOPE_TYPE.ALL) {
            return true;
        }
        if (effectiveScope.type === ACCESS_SCOPE_TYPE.DEPARTMENT) {
            const rawDept = call.assignedDepartmentId || call.owningDepartmentId || call.assignedDepartment;
            const callDept = resolveCanonicalDepartmentId(rawDept);
            const grantDept = resolveCanonicalDepartmentId(effectiveScope.departmentId);
            return Boolean(callDept && grantDept && callDept === grantDept);
        }
        if (effectiveScope.type === ACCESS_SCOPE_TYPE.ASSIGNED_ONLY) {
            return Boolean(call.assignedUserId && String(call.assignedUserId) === String(user.id));
        }
        return false;
    };

    router.use(requireAuth);

    router.use(async (req, res, next) => {
        const actorUserId = req.auth?.id || 'unknown';
        if (!isVoiceEnabled() || !voiceAccessAuthorizer) {
            recordAudit({
                actorUserId,
                action: 'VOICE_ACCESS_DENIED',
                result: 'ERROR',
                reasonCode: 'VOICE_SYSTEM_UNAVAILABLE'
            });
            return res.status(503).json({
                error: {
                    code: 'VOICE_SYSTEM_UNAVAILABLE',
                    message: '음성 통화 기능이 비활성화되어 있습니다.'
                }
            });
        }

        const gate = await voiceAccessAuthorizer.canAccessVoiceSystem(req.auth);
        if (!gate.allowed) {
            recordAudit({
                actorUserId,
                action: 'VOICE_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: gate.reason || 'VOICE_ACCESS_FORBIDDEN'
            });
            return res.status(403).json({
                error: {
                    code: 'VOICE_ACCESS_FORBIDDEN',
                    message: '음성 시스템 접근 권한이 없습니다.'
                }
            });
        }

        const effectiveScope = voiceAccessAuthorizer.resolveEffectiveScope(req.auth, gate.grant);
        if (!effectiveScope.allowed) {
            recordAudit({
                actorUserId,
                action: 'VOICE_ACCESS_DENIED',
                result: 'DENIED',
                reasonCode: effectiveScope.reason || 'SCOPE_DENIED'
            });
            return res.status(403).json({
                error: {
                    code: 'VOICE_ACCESS_FORBIDDEN',
                    message: '음성 시스템 범위 권한이 없습니다.'
                }
            });
        }

        req.voiceGrant = gate.grant;
        req.voiceEffectiveScope = effectiveScope;
        req.voiceEffectiveCapabilities = voiceAccessAuthorizer.getEffectiveCapabilities(req.auth, gate.grant);
        return next();
    });

    const requireRouteCapabilities = ({ roleCaps = [], grantCaps = [] }) => (req, res, next) => {
        const hasRoleCap = roleCaps.length === 0 || roleCaps.some(c => hasVoiceCapability(req.auth, c));
        const effectiveCaps = Array.isArray(req.voiceEffectiveCapabilities) ? req.voiceEffectiveCapabilities : [];
        const hasGrantCap = grantCaps.length === 0 || grantCaps.some(c => effectiveCaps.includes(c));

        if (!hasRoleCap || !hasGrantCap) {
            recordAudit({
                actorUserId: req.auth?.id || 'unknown',
                targetId: req.params?.id || '-',
                action: 'VOICE_CAPABILITY_DENIED',
                result: 'DENIED',
                reasonCode: !hasRoleCap ? 'ROLE_CAPABILITY_DENIED' : 'GRANT_CAPABILITY_DENIED'
            });
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '이 작업을 수행할 음성 통화 권한이 없습니다.'
                }
            });
        }
        return next();
    };

    const readGuard = requireRouteCapabilities({
        roleCaps: [VOICE_CAPABILITIES.READ_DEPARTMENT, VOICE_CAPABILITIES.READ_ASSIGNED],
        grantCaps: [VOICE_ACCESS_CAPABILITIES.VIEW, VOICE_CAPABILITIES.READ_DEPARTMENT, VOICE_CAPABILITIES.READ_ASSIGNED]
    });

    const reviewGuard = requireRouteCapabilities({
        roleCaps: [VOICE_CAPABILITIES.REVIEW_SUMMARY, VOICE_CAPABILITIES.CONVERT_ADMINISTRATIVE],
        grantCaps: [VOICE_ACCESS_CAPABILITIES.REVIEW, VOICE_CAPABILITIES.REVIEW_SUMMARY, VOICE_CAPABILITIES.CONVERT_ADMINISTRATIVE]
    });

    const linkGuard = requireRouteCapabilities({
        roleCaps: [VOICE_CAPABILITIES.LINK_SUBJECT],
        grantCaps: [VOICE_ACCESS_CAPABILITIES.REVIEW, VOICE_CAPABILITIES.LINK_SUBJECT, VOICE_ACCESS_CAPABILITIES.VIEW]
    });

    const manageGuard = requireRouteCapabilities({
        roleCaps: [VOICE_CAPABILITIES.MANAGE_SETTINGS],
        grantCaps: [VOICE_ACCESS_CAPABILITIES.MANAGE_ACCESS, VOICE_ACCESS_CAPABILITIES.UPLOAD, VOICE_CAPABILITIES.MANAGE_SETTINGS]
    });

    const voiceAiGuard = requireVoiceAiAccess({ auditLogger });

    router.get('/stats', readGuard, (req, res) => {
        try {
            const records = voiceCallRepository
                .list({ includeDeleted: false })
                .filter(r => isCallWithinEffectiveScope(req.auth, r, 'read', req.voiceEffectiveScope));

            const stats = {
                total: records.length,
                pendingClassification: 0,
                administrative: 0,
                individualCounseling: 0,
                intakeCounseling: 0,
                totalCounseling: 0,
                unassigned: 0,
                assigned: 0,
                linkedToReferral: 0
            };

            for (const r of records) {
                const recType = r.callRecordType || r.callCategory;
                const isPending = !r.callRecordType || r.classificationStatus === 'pending' || recType === 'unknown';

                if (isPending) {
                    stats.pendingClassification++;
                } else if (recType === 'administrative_call' || recType === 'administrative') {
                    stats.administrative++;
                } else if (recType === 'individual_counseling') {
                    stats.individualCounseling++;
                    stats.totalCounseling++;
                } else if (recType === 'intake_counseling') {
                    stats.intakeCounseling++;
                    stats.totalCounseling++;
                } else if (recType === 'clinical') {
                    stats.individualCounseling++;
                    stats.totalCounseling++;
                }

                if (r.assignmentStatus === ASSIGNMENT_STATUS.ASSIGNED || r.assignmentStatus === ASSIGNMENT_STATUS.REASSIGNED || r.assignedUserId) {
                    stats.assigned++;
                } else {
                    stats.unassigned++;
                }

                if (r.referralId) {
                    stats.linkedToReferral++;
                }
            }

            res.json(stats);
        } catch (err) {
            console.error('Error fetching voice call stats:', err);
            res.status(500).json({ error: '통화 통계 조회 중 오류가 발생했습니다.' });
        }
    });

    router.get('/', readGuard, (req, res) => {
        try {
            const {
                tab,
                category,
                assignment,
                search,
                startDate,
                endDate,
                department
            } = req.query;

            let records = voiceCallRepository
                .list({ includeDeleted: false })
                .filter(r => isCallWithinEffectiveScope(req.auth, r, 'read', req.voiceEffectiveScope));

            if (tab && tab !== 'all') {
                if (tab === 'pending') {
                    records = records.filter(r => !r.callRecordType || r.classificationStatus === 'pending' || r.callCategory === 'unknown');
                } else if (tab === 'administrative') {
                    records = records.filter(r => r.callRecordType === 'administrative_call' || r.callCategory === 'administrative');
                } else if (tab === 'individual') {
                    records = records.filter(r => r.callRecordType === 'individual_counseling');
                } else if (tab === 'intake') {
                    records = records.filter(r => r.callRecordType === 'intake_counseling');
                } else if (tab === 'counseling') {
                    records = records.filter(r => r.callRecordType === 'individual_counseling' || r.callRecordType === 'intake_counseling' || r.callCategory === 'clinical');
                } else if (tab === 'completed') {
                    records = records.filter(r => r.classificationStatus === 'classified' && (r.assignmentStatus === ASSIGNMENT_STATUS.ASSIGNED || r.assignmentStatus === ASSIGNMENT_STATUS.REASSIGNED));
                }
            }

            if (category && category !== 'all') {
                records = records.filter(r => r.callRecordType === category || r.callCategory === category);
            }

            if (assignment === 'assigned') {
                records = records.filter(r => r.assignmentStatus === ASSIGNMENT_STATUS.ASSIGNED || r.assignmentStatus === ASSIGNMENT_STATUS.REASSIGNED || r.assignedUserId);
            } else if (assignment === 'unassigned') {
                records = records.filter(r => r.assignmentStatus !== ASSIGNMENT_STATUS.ASSIGNED && r.assignmentStatus !== ASSIGNMENT_STATUS.REASSIGNED && !r.assignedUserId);
            }

            if (department && department !== 'all') {
                const targetDept = resolveCanonicalDepartmentId(String(department));
                records = records.filter(r => {
                    const callDept = resolveCanonicalDepartmentId(r.assignedDepartmentId || r.owningDepartmentId);
                    return callDept === targetDept || r.assignedDepartmentId === department || r.owningDepartmentId === department;
                });
            }

            if (startDate) {
                records = records.filter(r => (r.receivedAt || r.createdAt) >= startDate);
            }
            if (endDate) {
                const parsedEnd = new Date(endDate);
                const nextDay = Number.isNaN(parsedEnd.getTime())
                    ? String(endDate)
                    : toKstDateOnly(new Date(parsedEnd.getTime() + 86400000));
                records = records.filter(r => (r.receivedAt || r.createdAt) < nextDay);
            }

            if (search && String(search).trim()) {
                const q = String(search).trim().toLowerCase();
                records = records.filter(r =>
                    (r.originalFileName && r.originalFileName.toLowerCase().includes(q)) ||
                    (r.callerPhoneNumber && r.callerPhoneNumber.includes(q)) ||
                    (r.clientName && r.clientName.toLowerCase().includes(q)) ||
                    (r.notes && r.notes.toLowerCase().includes(q)) ||
                    (r.classifiedByUserName && r.classifiedByUserName.toLowerCase().includes(q)) ||
                    (r.id && r.id.toLowerCase().includes(q))
                );
            }

            records.sort((a, b) => new Date(b.receivedAt || b.createdAt).getTime() - new Date(a.receivedAt || a.createdAt).getTime());

            const projectedCalls = records.map(r => projectVoiceCallForClient(r, req.auth));

            res.json({
                total: projectedCalls.length,
                calls: projectedCalls
            });
        } catch (err) {
            console.error('Error listing voice calls:', err);
            res.status(500).json({ error: '통화 목록 조회 중 오류가 발생했습니다.' });
        }
    });

    router.get('/:id', readGuard, (req, res) => {
        try {
            if (!isValidId(req.params.id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }
            const call = voiceCallRepository.findById(req.params.id);
            if (!call || !isCallWithinEffectiveScope(req.auth, call, 'read', req.voiceEffectiveScope)) {
                recordAudit({
                    actorUserId: req.auth?.id || 'unknown',
                    targetId: req.params.id,
                    action: 'VOICE_RECORDING_VIEW_DENIED',
                    result: 'DENIED',
                    reasonCode: !call ? 'NOT_FOUND' : 'SCOPE_DENIED'
                });
                return res.status(404).json({ error: '통화 녹음 정보를 찾을 수 없습니다.' });
            }
            recordAudit({
                actorUserId: req.auth?.id || 'unknown',
                targetId: req.params.id,
                action: 'VOICE_RECORDING_VIEWED',
                result: 'SUCCESS'
            });
            res.json(projectVoiceCallForClient(call, req.auth));
        } catch (err) {
            res.status(500).json({ error: '통화 정보 조회 실패' });
        }
    });

    router.post('/:id/classify', reviewGuard, async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidId(id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }

            const {
                callRecordType,
                notes,
                callerPhoneNumber,
                clientName
            } = req.body || {};

            const validTypes = [
                JOYCALL_CANONICAL_RECORD_TYPES.ADMINISTRATIVE_CALL,
                JOYCALL_CANONICAL_RECORD_TYPES.INDIVIDUAL_COUNSELING,
                JOYCALL_CANONICAL_RECORD_TYPES.INTAKE_COUNSELING
            ];

            if (!validTypes.includes(callRecordType)) {
                return res.status(400).json({
                    error: `유효하지 않은 통화 분류입니다. 다음 중 하나여야 합니다: ${validTypes.join(', ')}`
                });
            }

            if (
                callRecordType === JOYCALL_CANONICAL_RECORD_TYPES.ADMINISTRATIVE_CALL &&
                !hasVoiceCapability(req.auth, VOICE_CAPABILITIES.CONVERT_ADMINISTRATIVE)
            ) {
                recordAudit({
                    actorUserId: req.auth?.id || 'unknown',
                    targetId: id,
                    action: 'VOICE_CLASSIFY_DENIED',
                    result: 'DENIED',
                    reasonCode: 'CONVERT_ADMINISTRATIVE_DENIED'
                });
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '행정전화 전환 권한이 없습니다.'
                    }
                });
            }

            const current = voiceCallRepository.findById(id);
            if (!current || !isCallWithinEffectiveScope(req.auth, current, 'review', req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '해당 통화 기록을 찾을 수 없습니다.' });
            }

            const staffUserId = req.auth?.id || req.auth?.username || 'staff';
            const staffUserName = req.auth?.name || req.auth?.username || '담당자';
            const nowIso = new Date().toISOString();

            let callCategory = CALL_CATEGORY.ADMINISTRATIVE;
            if (
                callRecordType === JOYCALL_CANONICAL_RECORD_TYPES.INDIVIDUAL_COUNSELING ||
                callRecordType === JOYCALL_CANONICAL_RECORD_TYPES.INTAKE_COUNSELING
            ) {
                callCategory = CALL_CATEGORY.CLINICAL;
            }

            const metadataUpdates = {
                callRecordType,
                callCategory,
                classificationStatus: JOYCALL_CLASSIFICATION_STATUS.CLASSIFIED,
                classificationMethod: JOYCALL_CANONICAL_CLASSIFICATION_METHODS.STAFF_SELECTED,
                classifiedByUserId: staffUserId,
                classifiedByUserName: staffUserName,
                classifiedAt: nowIso,
            };
            if (notes !== undefined) metadataUpdates.notes = String(notes).trim();
            if (callerPhoneNumber) metadataUpdates.callerPhoneNumber = String(callerPhoneNumber).trim();
            if (clientName) metadataUpdates.clientName = String(clientName).trim();

            const updated = await voiceCallRepository.updateMetadata(id, current.version, metadataUpdates);

            res.json({
                success: true,
                message: '통화 분류가 성공적으로 완료되었습니다.',
                call: projectVoiceCallForClient(updated, req.auth)
            });
        } catch (err) {
            console.error('Error classifying voice call:', err);
            res.status(err.status || 500).json({ error: '통화 분류 처리 중 오류가 발생했습니다.' });
        }
    });

    router.post('/:id/assign', async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidId(id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }

            const {
                assignedDepartmentId,
                assignedUserId,
                assignedUserName
            } = req.body || {};

            if (!assignedDepartmentId && !assignedUserId) {
                return res.status(400).json({ error: '배정할 부서 또는 담당자 정보가 필요합니다.' });
            }

            const current = voiceCallRepository.findById(id);
            if (!current) {
                return res.status(404).json({ error: '해당 통화 기록을 찾을 수 없습니다.' });
            }

            const isReassign = Boolean(
                current.assignedUserId ||
                current.assignmentStatus === ASSIGNMENT_STATUS.ASSIGNED ||
                current.assignmentStatus === ASSIGNMENT_STATUS.REASSIGNED
            );
            const requiredCap = isReassign ? VOICE_CAPABILITIES.REASSIGN : VOICE_CAPABILITIES.ASSIGN;
            const actionName = isReassign ? 'reassign' : 'assign';

            const effectiveCaps = Array.isArray(req.voiceEffectiveCapabilities) ? req.voiceEffectiveCapabilities : [];
            if (!hasVoiceCapability(req.auth, requiredCap) || !effectiveCaps.includes(requiredCap)) {
                recordAudit({
                    actorUserId: req.auth?.id || 'unknown',
                    targetId: id,
                    action: 'VOICE_ASSIGN_DENIED',
                    result: 'DENIED',
                    reasonCode: 'CAPABILITY_DENIED'
                });
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '담당자 배정 권한이 없습니다.'
                    }
                });
            }

            if (!isCallWithinEffectiveScope(req.auth, current, actionName, req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '해당 통화 기록을 찾을 수 없습니다.' });
            }

            if (req.voiceEffectiveScope.type === ACCESS_SCOPE_TYPE.DEPARTMENT && assignedDepartmentId) {
                const targetDept = resolveCanonicalDepartmentId(assignedDepartmentId);
                const ownDept = resolveCanonicalDepartmentId(req.voiceEffectiveScope.departmentId);
                if (!targetDept || targetDept !== ownDept) {
                    return res.status(403).json({
                        error: {
                            code: 'FORBIDDEN',
                            message: '타 부서로 통화를 배정할 수 없습니다.'
                        }
                    });
                }
            }

            const operatorId = req.auth?.id || req.auth?.username || 'operator';
            let updated = await voiceCallRepository.applyAssignmentChange({
                callId: id,
                operationId: crypto.randomUUID(),
                expectedVersion: current.version,
                nextDepartmentId: assignedDepartmentId !== undefined ? assignedDepartmentId : current.assignedDepartmentId,
                nextUserId: assignedUserId !== undefined ? assignedUserId : current.assignedUserId,
                assignmentStatus: isReassign ? ASSIGNMENT_STATUS.REASSIGNED : ASSIGNMENT_STATUS.ASSIGNED,
                actorUserId: operatorId
            });

            if (assignedUserName !== undefined) {
                updated = await voiceCallRepository.updateMetadata(id, updated.version, {
                    assignedUserName: String(assignedUserName).trim()
                });
            }

            res.json({
                success: true,
                message: '담당자가 성공적으로 배정되었습니다.',
                call: projectVoiceCallForClient(updated, req.auth)
            });
        } catch (err) {
            console.error('Error assigning voice call:', err);
            res.status(err.status || 500).json({ error: '담당자 배정 실패' });
        }
    });

    router.post('/:id/link', linkGuard, async (req, res) => {
        try {
            const { id } = req.params;
            if (!isValidId(id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }

            const {
                referralId,
                refNo,
                clientId,
                clientName
            } = req.body || {};

            const current = voiceCallRepository.findById(id);
            if (!current || !isCallWithinEffectiveScope(req.auth, current, 'link', req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '해당 통화 기록을 찾을 수 없습니다.' });
            }

            const updates = {
                subjectLinkStatus: 'linked'
            };
            if (referralId) updates.referralId = String(referralId);
            if (refNo) updates.refNo = String(refNo);
            if (clientId) updates.clientId = String(clientId);
            if (clientName) updates.clientName = String(clientName);
            const resolvedSubjectId = referralId || refNo || clientId || current.subjectId;
            if (resolvedSubjectId) {
                updates.subjectType = SUBJECT_TYPE.REFERRAL;
                updates.subjectId = String(resolvedSubjectId);
            }

            const updated = await voiceCallRepository.updateMetadata(id, current.version, updates);

            res.json({
                success: true,
                message: '의뢰대장 내담자와 성공적으로 연결되었습니다.',
                call: projectVoiceCallForClient(updated, req.auth)
            });
        } catch (err) {
            console.error('Error linking voice call to referral:', err);
            res.status(err.status || 500).json({ error: '의뢰 연동 실패' });
        }
    });

    router.post('/sync', manageGuard, async (req, res) => {
        try {
            if (req.auth?.role !== 'admin') {
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '관리자만 동기화를 실행할 수 있습니다.'
                    }
                });
            }

            const incomingDir = joyCallIncomingDir || (privateAudioDir ? path.resolve(privateAudioDir, '..', 'incoming-voice') : null);

            if (!incomingDir || !fs.existsSync(incomingDir)) {
                if (incomingDir) await fs.promises.mkdir(incomingDir, { recursive: true });
                return res.json({
                    success: true,
                    message: '수신 디렉터리가 초기화되었습니다. 현재 대기 중인 새 파일이 없습니다.',
                    scanned: 0,
                    imported: 0
                });
            }

            const entries = await fs.promises.readdir(incomingDir);
            const files = entries
                .filter(f => !f.startsWith('.') && !f.endsWith('.uploading') && !f.endsWith('.tmp'))
                .filter(f => ['.wav', '.mp3', '.m4a'].includes(path.extname(f).toLowerCase()));

            let importedCount = 0;
            let skippedCount = 0;

            const hashFileStream = (filePath) => new Promise((resolve, reject) => {
                const h = crypto.createHash('sha256');
                const stream = fs.createReadStream(filePath);
                stream.on('data', (chunk) => h.update(chunk));
                stream.on('error', reject);
                stream.on('end', () => resolve(h.digest('hex')));
            });

            for (const file of files) {
                const fullPath = path.join(incomingDir, file);
                const stats = await fs.promises.stat(fullPath);
                if (!stats.isFile() || stats.size === 0) continue;

                const sha256 = await hashFileStream(fullPath);

                const existing = voiceCallRepository.findByContentHash(sha256);
                if (existing) {
                    skippedCount++;
                    continue;
                }

                const ext = path.extname(file).replace(/^\./, '').toLowerCase();
                const mimeType = ext === 'mp3' ? 'audio/mpeg' : (ext === 'm4a' ? 'audio/mp4' : 'audio/wav');

                const created = await voiceCallRepository.create({
                    intakeSource: AUDIO_INTAKE_SOURCE.NAS_INGEST,
                    originalFileName: file,
                    contentHash: sha256,
                    fileSize: stats.size,
                    mimeType,
                    validationStatus: INTAKE_VALIDATION_STATUS.VALID,
                    receivedAt: stats.mtime.toISOString(),
                    callCategory: CALL_CATEGORY.UNKNOWN,
                    reviewStatus: REVIEW_STATUS.NOT_STARTED,
                    assignmentStatus: ASSIGNMENT_STATUS.UNASSIGNED
                });

                if (privateAudioDir) {
                    const permanentKey = generatePermanentStorageKey(created.id, ext, stats.mtime);
                    const { resolvedPath } = resolveAndValidatePath(privateAudioDir, permanentKey);
                    const pendingRecord = await voiceCallRepository.setPendingStoragePromotion(created.id, created.version, permanentKey);
                    await fs.promises.mkdir(path.dirname(resolvedPath), { recursive: true });
                    await fs.promises.cp(fullPath, resolvedPath, { force: true });
                    const storageObjectId = path.basename(permanentKey, path.extname(permanentKey));
                    await voiceCallRepository.completeStoragePromotion(created.id, pendingRecord.version, {
                        storageKey: permanentKey,
                        storageObjectId
                    });
                }

                importedCount++;
            }

            res.json({
                success: true,
                message: `동기화 완료: ${importedCount}건 신규 수집, ${skippedCount}건 기존 중복 건너뜀.`,
                scanned: files.length,
                imported: importedCount,
                skipped: skippedCount
            });
        } catch (err) {
            console.error('Error during JoyCall sync:', err);
            res.status(err.status || 500).json({ error: '조이콜 동기화 중 오류 발생' });
        }
    });

    router.post('/seed-samples', manageGuard, async (req, res) => {
        try {
            const currentEnv = process.env.NODE_ENV || 'production';
            if (currentEnv === 'production') {
                recordAudit({
                    actorUserId: req.auth?.id || 'unknown',
                    action: 'VOICE_SEED_SAMPLES_BLOCKED',
                    result: 'DENIED',
                    reasonCode: 'PRODUCTION_ENVIRONMENT'
                });
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '운영 환경에서는 샘플 데이터를 생성할 수 없습니다.'
                    }
                });
            }

            if (!req.auth || req.auth.role !== 'admin') {
                recordAudit({
                    actorUserId: req.auth?.id || 'unknown',
                    action: 'VOICE_SEED_SAMPLES_BLOCKED',
                    result: 'DENIED',
                    reasonCode: 'ADMIN_REQUIRED'
                });
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '관리자만 샘플 데이터를 생성할 수 있습니다.'
                    }
                });
            }

            const records = voiceCallRepository.list({ includeDeleted: false });
            if (records.length >= 3) {
                return res.json({
                    success: true,
                    message: `이미 ${records.length}건의 통화 녹음 데이터가 존재합니다.`,
                    count: records.length
                });
            }

            const now = Date.now();
            const samples = [
                {
                    originalFileName: '20260916_101230_01000000001.mp3',
                    callerPhoneNumber: '010-0000-0001',
                    clientName: '홍길동',
                    fileSize: 2451200,
                    durationSeconds: 142,
                    receivedAt: new Date(now - 1000 * 60 * 35).toISOString(),
                    notes: '샘플 상담 전화 문의 1',
                    callRecordType: null,
                    callCategory: CALL_CATEGORY.UNKNOWN,
                    assignedDepartmentId: '증진팀'
                },
                {
                    originalFileName: '20260916_105012_0310000002.mp3',
                    callerPhoneNumber: '031-000-0002',
                    clientName: 'OO시청 복지과',
                    fileSize: 1124500,
                    durationSeconds: 65,
                    receivedAt: new Date(now - 1000 * 60 * 20).toISOString(),
                    notes: '샘플 연계 사업 공문 수신 확인',
                    callRecordType: 'administrative_call',
                    callCategory: CALL_CATEGORY.ADMINISTRATIVE,
                    classificationStatus: 'classified',
                    classifiedByUserName: '시스템관리자',
                    assignedDepartmentId: '회복팀'
                },
                {
                    originalFileName: '20260916_113000_01000000003.mp3',
                    callerPhoneNumber: '010-0000-0003',
                    clientName: '김테스트',
                    fileSize: 3584100,
                    durationSeconds: 210,
                    receivedAt: new Date(now - 1000 * 60 * 5).toISOString(),
                    notes: '샘플 외래 연계 상담',
                    callRecordType: 'individual_counseling',
                    callCategory: CALL_CATEGORY.CLINICAL,
                    classificationStatus: 'classified',
                    classifiedByUserName: '김상담사',
                    assignedDepartmentId: '증진팀',
                    assignedUserId: 'user_sample',
                    assignedUserName: '김상담사-증진팀',
                    assignmentStatus: ASSIGNMENT_STATUS.ASSIGNED
                }
            ];

            let createdCount = 0;
            for (const s of samples) {
                const fakeHash = crypto.createHash('sha256').update(s.originalFileName + now).digest('hex');
                await voiceCallRepository.create({
                    intakeSource: AUDIO_INTAKE_SOURCE.BROWSER_UPLOAD,
                    originalFileName: s.originalFileName,
                    callerPhoneNumber: s.callerPhoneNumber,
                    clientName: s.clientName,
                    notes: s.notes,
                    contentHash: fakeHash,
                    fileSize: s.fileSize,
                    durationSeconds: s.durationSeconds,
                    mimeType: 'audio/mpeg',
                    storageKey: s.originalFileName,
                    validationStatus: INTAKE_VALIDATION_STATUS.VALID,
                    receivedAt: s.receivedAt,
                    callCategory: s.callCategory,
                    callRecordType: s.callRecordType,
                    classificationStatus: s.classificationStatus || 'pending',
                    classifiedByUserName: s.classifiedByUserName,
                    assignedDepartmentId: s.assignedDepartmentId,
                    assignedUserId: s.assignedUserId,
                    assignedUserName: s.assignedUserName,
                    assignmentStatus: s.assignmentStatus || ASSIGNMENT_STATUS.UNASSIGNED,
                    reviewStatus: REVIEW_STATUS.NOT_STARTED
                });
                createdCount++;
            }

            res.json({
                success: true,
                message: `파일럿 테스트용 샘플 통화 데이터 ${createdCount}건이 성공적으로 생성되었습니다.`,
                count: createdCount
            });
        } catch (err) {
            console.error('Error seeding sample calls:', err);
            res.status(err.status || 500).json({ error: '샘플 통화 생성 실패' });
        }
    });

    router.post('/:id/analyze', voiceAiGuard, reviewGuard, (req, res) => {
        try {
            if (!isValidId(req.params.id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }
            const call = voiceCallRepository.findById(req.params.id);
            if (!call || !isCallWithinEffectiveScope(req.auth, call, 'review', req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '통화 녹음 정보를 찾을 수 없습니다.' });
            }
            recordAudit({
                actorUserId: req.auth?.id || 'unknown',
                targetId: req.params.id,
                action: 'VOICE_AI_ANALYSIS_STARTED',
                result: 'SUCCESS'
            });
            res.json({
                success: true,
                message: 'AI 분석 요청이 성공적으로 접수되었습니다.',
                callId: req.params.id,
                status: 'queued'
            });
        } catch (err) {
            res.status(500).json({ error: 'AI 분석 실행 실패' });
        }
    });

    router.get('/:id/analysis', voiceAiGuard, readGuard, (req, res) => {
        try {
            if (!isValidId(req.params.id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }
            const call = voiceCallRepository.findById(req.params.id);
            if (!call || !isCallWithinEffectiveScope(req.auth, call, 'read', req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '통화 녹음 정보를 찾을 수 없습니다.' });
            }
            recordAudit({
                actorUserId: req.auth?.id || 'unknown',
                targetId: req.params.id,
                action: 'VOICE_AI_RESULT_VIEWED',
                result: 'SUCCESS'
            });
            res.json({
                success: true,
                callId: req.params.id,
                classification: call.callRecordType || call.callCategory || 'unknown',
                summary: call.notes || null,
                analyzedAt: call.updatedAt || call.receivedAt
            });
        } catch (err) {
            res.status(500).json({ error: 'AI 분석 결과 조회 실패' });
        }
    });

    router.get('/:id/analysis/download', voiceAiGuard, readGuard, (req, res) => {
        try {
            if (!isValidId(req.params.id)) {
                return res.status(400).json({ error: { code: 'INVALID_ID_FORMAT', message: '잘못된 식별자 형식입니다.' } });
            }
            const call = voiceCallRepository.findById(req.params.id);
            if (!call || !isCallWithinEffectiveScope(req.auth, call, 'read', req.voiceEffectiveScope)) {
                return res.status(404).json({ error: '통화 녹음 정보를 찾을 수 없습니다.' });
            }
            recordAudit({
                actorUserId: req.auth?.id || 'unknown',
                targetId: req.params.id,
                action: 'VOICE_AI_RESULT_DOWNLOADED',
                result: 'SUCCESS'
            });
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Content-Disposition', `attachment; filename="analysis_${req.params.id}.json"`);
            res.json({
                callId: req.params.id,
                classification: call.callRecordType || call.callCategory || 'unknown',
                summary: call.notes || null,
                analyzedAt: call.updatedAt || call.receivedAt
            });
        } catch (err) {
            res.status(500).json({ error: 'AI 분석 결과 다운로드 실패' });
        }
    });

    return router;
}
