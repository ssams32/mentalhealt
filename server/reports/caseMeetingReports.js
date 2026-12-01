import express from 'express';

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

/**
 * Hand-entered parts of the monthly case-meeting report (overview, case-management numbers, which
 * records count as emergency interventions and their wording), stored per month (YYYY-MM).
 * GET /:month → { report, carryOver } where carryOver is the overview of the latest earlier month.
 * PUT /:month saves a normalized copy of the body.
 */
export function createCaseMeetingReports({ getData, persistData, requireAuth }) {
    const all = () => getData(STORE, {}) || {};
    const router = express.Router();
    router.use(requireAuth);
    router.param('month', (req, res, next, month) => (MONTH.test(month) ? next() : res.status(400).json({ error: '월은 YYYY-MM 형식이어야 합니다.' })));

    router.get('/:month', (req, res) => {
        const reports = all();
        const earlier = Object.keys(reports).filter(month => month < req.params.month).sort().pop();
        res.json({ report: reports[req.params.month] ?? null, carryOver: earlier ? reports[earlier].overview : null });
    });

    router.put('/:month', async (req, res) => {
        const report = { ...normalize(req.body), updatedAt: new Date().toISOString(), updatedBy: req.auth.id };
        await persistData(STORE, { ...all(), [req.params.month]: report });
        res.json({ report });
    });

    return { router };
}
