import { createAsyncRouter } from '../http/asyncRouter.js';

const STORE = 'CaseMeetingReports';
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const OVERVIEW_FIELDS = ['regularMeetings', 'advisoryMeetings', 'place', 'attendees', 'method'];
const CASE_GROUPS = ['adult', 'youth', 'suicide'];
const NUMBER_FIELDS = ['registered', 'discharged', 'male', 'female', 'phone', 'online', 'visit', 'walkIn', 'treatmentSupport'];
const NOTE_FIELDS = ['intervention', 'action', 'remark'];
const AGE_BAND_COUNT = 6;
const MAX_TEXT = 2000;
const MAX_NOTES = 200;
const MAX_KEY = 200;

const text = (value) => (typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '');

function count(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function keyList(value) {
    const keys = (Array.isArray(value) ? value : [])
        .filter(item => typeof item === 'string' || typeof item === 'number')
        .map(item => String(item).trim().slice(0, MAX_KEY))
        .filter(Boolean);
    return [...new Set(keys)].slice(0, MAX_NOTES);
}

function normalize(body) {
    const overview = Object.fromEntries(OVERVIEW_FIELDS.map(field => [field, text(body?.overview?.[field])]));
    const caseManagement = Object.fromEntries(CASE_GROUPS.map(group => {
        const raw = body?.caseManagement?.[group] || {};
        const ages = Array.from({ length: AGE_BAND_COUNT }, (_, i) => count(Array.isArray(raw.ages) ? raw.ages[i] : null));
        return [group, { ages, ...Object.fromEntries(NUMBER_FIELDS.map(field => [field, count(raw[field])])) }];
    }));
    const emergencyNotes = Object.fromEntries(Object.entries(body?.emergencyNotes || {}).slice(0, MAX_NOTES).map(([key, note]) => [
        String(key).slice(0, MAX_KEY),
        {
            ...Object.fromEntries(NOTE_FIELDS.map(field => [field, text(note?.[field])])),
            ...(typeof note?.police === 'boolean' ? { police: note.police } : {}),
        },
    ]));
    return { overview, caseManagement, emergencyRefNos: keyList(body?.emergencyRefNos), emergencyExcluded: keyList(body?.emergencyExcluded), emergencyNotes };
}

function mergePatchBase(existing, patch) {
    const base = existing || normalize({});
    return {
        overview: patch?.overview ? { ...(base.overview || {}), ...patch.overview } : base.overview,
        caseManagement: patch?.caseManagement
            ? Object.fromEntries(CASE_GROUPS.map(group => [
                group,
                patch.caseManagement[group]
                    ? { ...(base.caseManagement?.[group] || {}), ...patch.caseManagement[group] }
                    : base.caseManagement?.[group],
            ]))
            : base.caseManagement,
        emergencyRefNos: patch?.emergencyRefNos !== undefined ? patch.emergencyRefNos : base.emergencyRefNos,
        emergencyExcluded: patch?.emergencyExcluded !== undefined ? patch.emergencyExcluded : base.emergencyExcluded,
        emergencyNotes: patch?.emergencyNotes
            ? { ...(base.emergencyNotes || {}), ...patch.emergencyNotes }
            : base.emergencyNotes,
    };
}

export function createCaseMeetingReports({ getData, persistData, requireAuth }) {
    const all = () => getData(STORE, {}) || {};
    const router = createAsyncRouter();
    router.use(requireAuth);
    router.param('month', (req, res, next, month) => (MONTH.test(month) ? next() : res.status(400).json({ error: '월은 YYYY-MM 형식이어야 합니다.' })));

    router.get('/:month', (req, res) => {
        const reports = all();
        const earlier = Object.keys(reports).filter(month => month < req.params.month).sort().pop();
        res.json({ report: reports[req.params.month] ?? null, carryOver: earlier ? reports[earlier].overview : null });
    });

    const checkVersionConflict = (req, res, existing) => {
        const expectedRaw = req.body?.version ?? req.headers['x-expected-version'];
        if (expectedRaw !== undefined && existing?.version !== undefined && Number(expectedRaw) !== Number(existing.version)) {
            res.status(409).json({
                error: '다른 직원이 먼저 보고서를 수정했습니다. 최신 내용을 다시 불러온 뒤 저장해 주세요.',
                code: 'VERSION_CONFLICT',
                currentVersion: existing.version,
            });
            return true;
        }
        return false;
    };

    router.put('/:month', async (req, res, next) => {
        try {
            const reports = all();
            const existing = reports[req.params.month];
            if (checkVersionConflict(req, res, existing)) return;
            const nextVersion = (Number(existing?.version) || 0) + 1;
            const report = {
                ...normalize(req.body),
                version: nextVersion,
                updatedAt: new Date().toISOString(),
                updatedBy: req.auth.id,
            };
            await persistData(STORE, { ...reports, [req.params.month]: report });
            res.json({ report });
        } catch (err) {
            next(err);
        }
    });

    router.patch('/:month', async (req, res, next) => {
        try {
            const reports = all();
            const existing = reports[req.params.month];
            if (checkVersionConflict(req, res, existing)) return;
            const nextVersion = (Number(existing?.version) || 0) + 1;
            const mergedInput = mergePatchBase(existing, req.body);
            const report = {
                ...normalize(mergedInput),
                version: nextVersion,
                updatedAt: new Date().toISOString(),
                updatedBy: req.auth.id,
            };
            await persistData(STORE, { ...reports, [req.params.month]: report });
            res.json({ report });
        } catch (err) {
            next(err);
        }
    });

    return { router };
}
