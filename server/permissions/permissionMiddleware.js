import { hasVoiceCapability, getEffectiveVoiceCapabilities, hasVoiceAiAccess, hasOnlineSurveyAccess } from './voiceCapabilities.js';

/**
 * server/permissions/permissionMiddleware.js
 * Authorization guard middlewares for Voice Call endpoints and capabilities.
 */

/**
 * Enforce foundational access for Online Survey.
 * Allows: isAdministrator === true OR (authenticatedUser.status === 'active' AND permissions includes ONLINE_SURVEY_ACCESS)
 * Rejects: unauthenticated (401), inactive account (403), lacking permission (403).
 */
export function requireOnlineSurveyAccess(options = {}) {
    const auditLogger = options.auditLogger || null;

    return (req, res, next) => {
        if (!req.auth) {
            return res.status(401).json({
                error: {
                    code: 'UNAUTHENTICATED',
                    message: '로그인이 필요합니다.'
                }
            });
        }

        if (req.auth.status !== 'active') {
            if (typeof auditLogger === 'function') {
                auditLogger({
                    actorUserId: req.auth.id || req.auth.userId || 'unknown',
                    action: 'ONLINE_SURVEY_ACCESS_DENIED',
                    result: 'DENIED',
                    reasonCode: 'ACCOUNT_INACTIVE'
                });
            }
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '비활성화된 계정은 접근할 수 없습니다.'
                }
            });
        }

        if (!hasOnlineSurveyAccess(req.auth)) {
            if (typeof auditLogger === 'function') {
                auditLogger({
                    actorUserId: req.auth.id || req.auth.userId || 'unknown',
                    action: 'ONLINE_SURVEY_ACCESS_DENIED',
                    result: 'DENIED',
                    reasonCode: 'NO_ONLINE_SURVEY_PERMISSION'
                });
            }
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '온라인 설문 기능에 접근할 권한이 없습니다.'
                }
            });
        }

        next();
    };
}

/**
 * Enforce foundational access for Voice Recording AI.
 * Allows: isAdministrator === true OR user.permissions includes VOICE_RECORDING_AI_ACCESS
 * Rejects: unauthenticated (401), inactive account (403), lacking permission (403).
 */
export function requireVoiceAiAccess(options = {}) {
    const auditLogger = options.auditLogger || null;

    return (req, res, next) => {
        if (!req.auth) {
            return res.status(401).json({
                error: {
                    code: 'UNAUTHENTICATED',
                    message: '로그인이 필요합니다.'
                }
            });
        }

        if (req.auth.status !== 'active') {
            if (typeof auditLogger === 'function') {
                auditLogger({
                    actorUserId: req.auth.id || 'unknown',
                    action: 'VOICE_AI_ACCESS_DENIED',
                    result: 'DENIED',
                    reasonCode: 'ACCOUNT_INACTIVE'
                });
            }
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '비활성화된 계정은 접근할 수 없습니다.'
                }
            });
        }

        if (!hasVoiceAiAccess(req.auth)) {
            if (typeof auditLogger === 'function') {
                auditLogger({
                    actorUserId: req.auth.id || 'unknown',
                    action: 'VOICE_AI_ACCESS_DENIED',
                    result: 'DENIED',
                    reasonCode: 'NO_VOICE_AI_PERMISSION'
                });
            }
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '음성 녹음 분석(AI) 기능에 접근할 권한이 없습니다.'
                }
            });
        }

        next();
    };
}

/**
 * Enforce a specific Voice Call capability.
 * Returns 403 FORBIDDEN if user lacks capability.
 */
export function requireVoiceCapability(requiredCapability) {
    return (req, res, next) => {
        if (!req.auth) {
            return res.status(401).json({
                error: {
                    code: 'UNAUTHENTICATED',
                    message: '로그인이 필요합니다.'
                }
            });
        }

        if (!hasVoiceCapability(req.auth, requiredCapability)) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '이 작업을 수행할 권한이 없습니다.'
                }
            });
        }

        next();
    };
}

/**
 * Enforce minimum role access (e.g. ['admin'], ['admin', 'manager'])
 */
export function requireRole(allowedRoles = []) {
    const normalized = allowedRoles.map(r => String(r).toLowerCase());

    return (req, res, next) => {
        if (!req.auth) {
            return res.status(401).json({
                error: {
                    code: 'UNAUTHENTICATED',
                    message: '로그인이 필요합니다.'
                }
            });
        }

        const userRole = String(req.auth.role || 'user').toLowerCase();
        if (!normalized.includes(userRole)) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '이 작업을 수행할 권한이 없습니다.'
                }
            });
        }

        next();
    };
}

/**
 * Enforce resource-level department isolation.
 * Admin can access all. Manager can only access their own team's resource.
 * User can only access assigned resource.
 */
export function requireDepartmentScope(getResourceTeamFn, getResourceAssigneeFn) {
    return (req, res, next) => {
        if (!req.auth) {
            return res.status(401).json({
                error: {
                    code: 'UNAUTHENTICATED',
                    message: '로그인이 필요합니다.'
                }
            });
        }

        const role = String(req.auth.role || 'user').toLowerCase();
        if (role === 'admin') {
            return next();
        }

        const rawResourceTeam = typeof getResourceTeamFn === 'function' ? getResourceTeamFn(req) : null;
        const resourceTeam = typeof rawResourceTeam === 'string' ? rawResourceTeam.trim() : '';
        const rawResourceAssignee = typeof getResourceAssigneeFn === 'function' ? getResourceAssigneeFn(req) : null;
        const resourceAssignee = rawResourceAssignee !== null && rawResourceAssignee !== undefined
            ? String(rawResourceAssignee).trim()
            : '';

        if (role === 'manager') {
            const managerTeam = typeof req.auth.team === 'string' ? req.auth.team.trim() : '';
            if (!resourceTeam || !managerTeam || resourceTeam !== managerTeam) {
                return res.status(403).json({
                    error: {
                        code: 'FORBIDDEN',
                        message: '타 부서의 리소스에 접근할 권한이 없습니다.'
                    }
                });
            }
            return next();
        }

        if (!resourceTeam) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '소속 부서가 지정되지 않은 리소스에는 접근할 수 없습니다.'
                }
            });
        }

        const actorId = req.auth.id !== undefined && req.auth.id !== null ? String(req.auth.id).trim() : '';
        const actorName = typeof req.auth.name === 'string' ? req.auth.name.trim() : '';
        const isAssigned = Boolean(
            resourceAssignee && (
                (actorId && resourceAssignee === actorId) ||
                (actorName && resourceAssignee === actorName)
            )
        );

        if (!isAssigned) {
            return res.status(403).json({
                error: {
                    code: 'FORBIDDEN',
                    message: '본인에게 배정되지 않은 리소스입니다.'
                }
            });
        }

        next();
    };
}
