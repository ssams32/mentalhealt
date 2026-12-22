import { createAsyncRouter } from '../http/asyncRouter.js';
import crypto from 'crypto';
import { mhisHelperBatch } from './mhisHelperFile.js';
import { resolveVerifiedServerOrigin } from '../config/helperOrigin.js';
import { authorizeReferralRead } from '../referrals/referralAccess.js';

const TEMPLATES_FILE = 'Mhis_Templates';
const STARTING_TEMPLATES = [{ id: 'intake', name: '접수상담' }, { id: 'session', name: '개별상담' }];

export const MHIS_FIELDS = [
    { key: 'name', label: '성명' },
    { key: 'birthDate', label: '생년월일' },
    { key: 'age', label: '나이' },
    { key: 'gender', label: '성별' },
    { key: 'phone', label: '연락처' },
    { key: 'address', label: '주소' },
    { key: 'region', label: '지역' },
    { key: 'requestDate', label: '의뢰일' },
    { key: 'referralPath', label: '의뢰 경로' },
    { key: 'requestAgency', label: '의뢰 기관' },
    { key: 'requestorName', label: '의뢰자 성명' },
    { key: 'requesterPhone', label: '의뢰자 연락처' },
    { key: 'diagnosisName', label: '진단명' },
    { key: 'problem', label: '주호소·의뢰 사유' },
    { key: 'interventionContent', label: '개입 내용' },
    { key: 'assignee', label: '담당자' },
    { key: 'guardianName', label: '보호자 성명' },
    { key: 'guardianRelation', label: '보호자 관계' },
    { key: 'guardianPhone', label: '보호자 연락처' },
    { key: 'medicalInsurance', label: '의료보장' },
    { key: 'disabilityStatus', label: '장애 여부' },
];

const ACTIONS = ['fill', 'skip', 'manual'];
const FORMATS = ['as-is', 'digits'];
const FIXED = 'fixed';
const MAX_STEPS = 200;
const MAX_TEXT = 200;
const CODE_MINUTES = 30;
const JOB_MINUTES = 30;
const SESSION_HOURS = 12;

const text = (value) => (value === null || value === undefined ? '' : String(value).trim());
const valueOf = (referral, key) => text(key === 'requestorName' ? referral.requestorName || referral.requesterName : referral[key]);
const b64 = (value) => Buffer.from(value, 'utf8').toString('base64');

function stepsFrom(raw) {
    if (!Array.isArray(raw) || raw.length > MAX_STEPS) return null;
    const steps = raw.map((step) => {
        const label = text(step && step.label);
        const action = text(step && step.action);
        const format = text(step && step.format) || 'as-is';
        const source = action === 'fill' ? text(step.source) : null;
        const fixedValue = source === FIXED ? text(step.fixedValue) : null;
        const valid = label && label.length <= MAX_TEXT && ACTIONS.includes(action) && FORMATS.includes(format)
            && (action !== 'fill' || source === FIXED || MHIS_FIELDS.some((field) => field.key === source))
            && (source !== FIXED || (fixedValue && fixedValue.length <= MAX_TEXT));
        return valid ? { label, action, source, format, fixedValue } : null;
    });
    return steps.every(Boolean) ? steps : null;
}

/**
 * MHIS fill orders and the jobs that carry one referral's values to the helper on a staff member's computer.
 * Prepared values live in memory only and reach only the helper that its owner downloaded; nothing is saved in MHIS.
 */
export function createMhisRouter({
    requireAuth,
    requireAdmin,
    getData,
    persistData,
    getBranchTeam,
    getSurveySubmissions,
    auditLogger,
    now = Date.now,
}) {
    const router = createAsyncRouter();
    const codes = new Map();
    const sessions = new Map();
    const jobs = new Map();

    const recordAudit = async (entry) => {
        if (typeof auditLogger !== 'function') return;
        try {
            await auditLogger(entry);
        } catch {}
    };

    const resolveActor = (req) => {
        const authId = text(req.auth?.id || req.auth?.userId);
        const users = getData('Users', []);
        const matched = authId && Array.isArray(users) ? users.find((u) => u && text(u.id) === authId) : null;
        return { actor: matched || req.auth || null, users: Array.isArray(users) ? users : [] };
    };

    const templates = () => {
        const saved = getData(TEMPLATES_FILE, []);
        return saved.length ? saved.map((t) => ({ ...t })) : STARTING_TEMPLATES.map((t) => ({ ...t, steps: [], updatedAt: null }));
    };
    const sameName = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
    const failed = (res, tag, err) => {
        console.error(`[${tag}]:`, err.message);
        return res.status(500).json({ success: false, error: '처리하는 중 오류가 발생했습니다.' });
    };
    const forgetExpired = () => {
        const at = now();
        for (const store of [codes, sessions, jobs]) for (const [key, item] of store) if (item.expiresAt < at) store.delete(key);
    };

    router.post('/helper/session', (req, res) => {
        forgetExpired();
        const code = text(req.get('X-Helper-Code'));
        const grant = codes.get(code);
        if (!grant) return res.status(401).type('text/plain').send('도우미 파일의 사용 시간이 지났거나 이미 쓴 파일입니다. 다시 내려받아 주세요.');
        codes.delete(code);
        const token = crypto.randomBytes(32).toString('base64url');
        sessions.set(token, { userId: grant.userId, expiresAt: now() + SESSION_HOURS * 60 * 60 * 1000 });
        return res.type('text/plain').send(token);
    });

    router.get('/helper/job', async (req, res) => {
        forgetExpired();
        const session = sessions.get(text(req.get('X-Helper-Session')));
        if (!session) return res.status(401).type('text/plain').send('도우미 사용 시간이 끝났습니다. 다시 내려받아 주세요.');
        const job = jobs.get(session.userId);
        if (!job) return res.type('text/plain').send('NONE');
        jobs.delete(session.userId);
        await recordAudit({
            actorUserId: session.userId,
            targetId: job.targetId || '-',
            action: 'MHIS_HELPER_JOB_DELIVERED',
            result: 'SUCCESS',
            reasonCode: job.templateId || null,
        });
        const lines = ['JOB', b64(job.title), ...job.steps.map((step) => [step.action, b64(step.label), b64(step.value)].join('\t'))];
        return res.type('text/plain').send(lines.join('\n'));
    });

    router.use(requireAuth);

    router.get('/fields', (req, res) => res.json({ success: true, data: MHIS_FIELDS }));

    router.get('/templates', (req, res) => res.json({ success: true, data: templates() }));

    router.post('/templates', requireAdmin, async (req, res) => {
        try {
            const name = text((req.body || {}).name);
            if (!name || name.length > MAX_TEXT) return res.status(400).json({ success: false, error: '화면 이름을 적어 주세요.' });
            const all = templates();
            if (all.some((t) => sameName(t.name, name))) return res.status(409).json({ success: false, error: '같은 이름의 화면이 이미 있습니다.' });
            const created = { id: crypto.randomUUID(), name, steps: [], updatedAt: new Date(now()).toISOString() };
            await persistData(TEMPLATES_FILE, [...all, created]);
            return res.status(201).json({ success: true, data: created });
        } catch (err) {
            return failed(res, 'MHIS_TEMPLATE_CREATE_ERROR', err);
        }
    });

    router.put('/templates/:id', requireAdmin, async (req, res) => {
        try {
            const all = templates();
            const template = all.find((t) => t.id === req.params.id);
            if (!template) return res.status(404).json({ success: false, error: '화면을 찾을 수 없습니다.' });
            const name = text((req.body || {}).name);
            const steps = stepsFrom((req.body || {}).steps);
            if (!name || name.length > MAX_TEXT || all.some((t) => t.id !== template.id && sameName(t.name, name))) {
                return res.status(400).json({ success: false, error: '화면 이름이 비었거나 다른 화면과 같습니다.' });
            }
            if (!steps) return res.status(400).json({ success: false, error: '칸 순서에 빠지거나 맞지 않는 내용이 있습니다. 칸 이름, 하는 일, 넣을 값을 확인해 주세요.' });
            Object.assign(template, { name, steps, updatedAt: new Date(now()).toISOString() });
            await persistData(TEMPLATES_FILE, all);
            return res.json({ success: true, data: template });
        } catch (err) {
            return failed(res, 'MHIS_TEMPLATE_SAVE_ERROR', err);
        }
    });

    router.delete('/templates/:id', requireAdmin, async (req, res) => {
        try {
            const all = templates();
            if (!all.some((t) => t.id === req.params.id)) return res.status(404).json({ success: false, error: '화면을 찾을 수 없습니다.' });
            await persistData(TEMPLATES_FILE, all.filter((t) => t.id !== req.params.id));
            return res.json({ success: true });
        } catch (err) {
            return failed(res, 'MHIS_TEMPLATE_DELETE_ERROR', err);
        }
    });

    router.post('/jobs', async (req, res) => {
        forgetExpired();
        const body = req.body || {};
        const template = templates().find((t) => t.id === text(body.templateId));
        if (!template) return res.status(404).json({ success: false, error: '화면을 찾을 수 없습니다.' });
        if (!template.steps.length) return res.status(400).json({ success: false, error: `"${template.name}"의 칸 순서가 아직 없습니다. 관리자에게 순서를 넣어 달라고 해 주세요.` });
        const id = text(body.referralId);
        const referral = getData('Referrals', []).find((r) => r && id && (r.referralId === id || r.refNo === id));
        if (!referral) return res.status(404).json({ success: false, error: '의뢰를 찾을 수 없습니다.' });

        const { actor, users } = resolveActor(req);
        const actorUserId = text(actor?.id || actor?.userId || req.auth?.id) || 'unknown';
        const targetId = text(referral.referralId || referral.refNo || id) || '-';
        const submissions = typeof getSurveySubmissions === 'function' ? getSurveySubmissions() : getData('SurveySubmissions', []);
        const branchTeam = typeof getBranchTeam === 'function' ? getBranchTeam() : text(getData('Settings', {})?.subTeamParent);
        const access = authorizeReferralRead({
            actor,
            referral,
            users,
            submissions,
            branchTeam,
            enforceTeamScope: true,
        });
        if (!access.allowed) {
            await recordAudit({
                actorUserId,
                targetId,
                action: 'MHIS_JOB_CREATE_DENIED',
                result: 'DENIED',
                reasonCode: access.reasonCode,
            });
            return res.status(access.status || 403).json({
                success: false,
                code: 'FORBIDDEN',
                error: access.message,
            });
        }

        const steps = template.steps.map((step) => {
            const raw = step.action !== 'fill' ? '' : step.source === FIXED ? step.fixedValue : valueOf(referral, step.source);
            return { label: step.label, action: step.action, value: step.format === 'digits' ? raw.replace(/\D/g, '') : raw };
        });
        const job = {
            title: `${template.name} · ${text(referral.name)}`,
            steps,
            targetId,
            templateId: template.id,
            expiresAt: now() + JOB_MINUTES * 60 * 1000,
        };
        jobs.set(actorUserId, job);
        await recordAudit({
            actorUserId,
            targetId,
            action: 'MHIS_JOB_CREATED',
            result: 'SUCCESS',
            reasonCode: template.id,
        });
        const missing = steps.filter((step) => step.action === 'fill' && !step.value).map((step) => step.label);
        return res.json({ success: true, data: { title: job.title, steps, missing } });
    });

    router.delete('/jobs/mine', (req, res) => {
        jobs.delete(req.auth.id);
        return res.json({ success: true });
    });

    router.get('/helper', (req, res) => {
        forgetExpired();
        const base = resolveVerifiedServerOrigin(req);
        if (!base) return res.status(400).json({ success: false, error: '접속 주소를 알 수 없어 도우미 파일을 만들지 못했습니다.' });
        const code = crypto.randomBytes(24).toString('base64url');
        codes.set(code, { userId: req.auth.id, expiresAt: now() + CODE_MINUTES * 60 * 1000 });
        return res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="mhis-fill-helper.bat"', 'Cache-Control': 'no-store' })
            .send(Buffer.from(mhisHelperBatch({ base, code }), 'utf8'));
    });

    return router;
}
