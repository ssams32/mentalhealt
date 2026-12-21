import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createCaseMeetingReports } from '../server/reports/caseMeetingReports.js';

async function serve({ authorized = true } = {}) {
    const tables = {};
    const requireAuth = (req, res, next) => {
        if (!authorized) return res.status(401).json({ error: 'unauthenticated' });
        req.auth = { id: 'staff-a' };
        next();
    };
    const { router } = createCaseMeetingReports({
        getData: (name, fallback) => tables[name] ?? fallback,
        persistData: async (name, value) => { tables[name] = value; },
        requireAuth,
    });
    const app = express();
    app.use(express.json());
    app.use('/api/case-meeting-reports', router);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/case-meeting-reports`;
    const call = async (method, route, body) => {
        const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, json: await res.json() };
    };
    return { call, tables, close: () => server.close() };
}

const numbers = { ages: [0, 62, 65, 67, 128, 62], registered: 89, discharged: 61, male: 174, female: 210, phone: 2794, online: 56, visit: 1662, walkIn: 791, treatmentSupport: 193 };
const overview = { regularMeetings: '회복 매주 월요일 09:30 - 10:30', advisoryMeetings: '9월 8일 15:00~17:00 회복지원팀', place: '센터 프로그램실', attendees: '센터장 외 29명', method: '부서별 난이사례 논의' };

describe('case meeting report store', () => {
    it('returns nothing for a month that was never saved', async () => {
        const api = await serve();
        try {
            assert.deepEqual((await api.call('GET', '/2026-09')).json, { report: null, carryOver: null });
        } finally { api.close(); }
    });

    it('saves and returns the hand-entered parts of a month', async () => {
        const api = await serve();
        try {
            const body = { overview, caseManagement: { adult: numbers }, emergencyRefNos: ['JJ-26-001', 'JJ-26-007'], emergencyExcluded: ['xl:접수상담:2026-09-11:김0시:박담당:1'], emergencyNotes: { 'JJ-26-001': { intervention: '응급출동', action: '가족상담 연계', remark: '-', police: true } } };
            const saved = await api.call('PUT', '/2026-09', body);
            assert.equal(saved.status, 200);
            const { report } = (await api.call('GET', '/2026-09')).json;
            assert.deepEqual(report.overview, overview);
            assert.deepEqual(report.caseManagement.adult, numbers);
            assert.deepEqual(report.caseManagement.youth.ages, [null, null, null, null, null, null]);
            assert.deepEqual(report.emergencyNotes, body.emergencyNotes);
            assert.deepEqual(report.emergencyRefNos, ['JJ-26-001', 'JJ-26-007']);
            assert.deepEqual(report.emergencyExcluded, ['xl:접수상담:2026-09-11:김0시:박담당:1']);
            assert.equal(report.updatedBy, 'staff-a');
            assert.ok(report.updatedAt);
        } finally { api.close(); }
    });

    it('keeps only known fields and whole, non-negative numbers', async () => {
        const api = await serve();
        try {
            await api.call('PUT', '/2026-09', {
                overview: { place: '  프로그램실  ', hacked: 'x' },
                caseManagement: { adult: { ages: [1.9, -3, 'abc', '7', null], phone: '12', extra: 5 }, other: {} },
                emergencyNotes: { 'R-1': { intervention: 5, evil: 'x' }, 'R-2': { police: 'yes' }, 'R-3': { police: false } },
                emergencyRefNos: ['R-1', 'R-1', 7, '', null, { a: 1 }],
                junk: true,
            });
            const { report } = (await api.call('GET', '/2026-09')).json;
            assert.deepEqual(Object.keys(report).sort(), ['caseManagement', 'emergencyExcluded', 'emergencyNotes', 'emergencyRefNos', 'overview', 'treatmentSupport', 'updatedAt', 'updatedBy', 'version']);
            assert.deepEqual(report.overview, { regularMeetings: '', advisoryMeetings: '', place: '프로그램실', attendees: '', method: '' });
            assert.deepEqual(report.caseManagement.adult.ages, [1, null, null, 7, null, null]);
            assert.equal(report.caseManagement.adult.phone, 12);
            assert.equal('extra' in report.caseManagement.adult, false);
            assert.deepEqual(Object.keys(report.caseManagement).sort(), ['adult', 'suicide', 'youth']);
            assert.deepEqual(report.emergencyNotes, { 'R-1': { intervention: '', action: '', remark: '' }, 'R-2': { intervention: '', action: '', remark: '' }, 'R-3': { intervention: '', action: '', remark: '', police: false } });
            assert.deepEqual(report.emergencyExcluded, []);
            assert.deepEqual(report.emergencyRefNos, ['R-1', '7']);
        } finally { api.close(); }
    });

    it('offers the overview of the latest earlier report for a new month', async () => {
        const api = await serve();
        try {
            await api.call('PUT', '/2026-07', { overview: { ...overview, place: '7월 장소' } });
            await api.call('PUT', '/2026-08', { overview: { ...overview, place: '8월 장소' } });
            await api.call('PUT', '/2026-11', { overview: { ...overview, place: '11월 장소' } });
            const res = (await api.call('GET', '/2026-09')).json;
            assert.equal(res.report, null);
            assert.equal(res.carryOver.place, '8월 장소');
        } finally { api.close(); }
    });

    it('rejects a malformed month and unauthenticated callers', async () => {
        const api = await serve();
        try {
            assert.equal((await api.call('GET', '/2026-13')).status, 400);
            assert.equal((await api.call('PUT', '/sept', { overview })).status, 400);
        } finally { api.close(); }
        const closed = await serve({ authorized: false });
        try {
            assert.equal((await closed.call('GET', '/2026-09')).status, 401);
            assert.equal((await closed.call('PUT', '/2026-09', { overview })).status, 401);
        } finally { closed.close(); }
    });

    it('enforces version conflict check on PUT and supports partial PATCH', async () => {
        const api = await serve();
        try {
            const first = await api.call('PUT', '/2026-09', { overview: { ...overview, place: '1차 장소' } });
            assert.equal(first.status, 200);
            assert.equal(first.json.report.version, 1);

            const patched = await api.call('PATCH', '/2026-09', {
                version: 1,
                emergencyNotes: { 'R-100': { intervention: '전화개입', action: '안정화', remark: '', police: true } },
            });
            assert.equal(patched.status, 200);
            assert.equal(patched.json.report.version, 2);
            assert.equal(patched.json.report.overview.place, '1차 장소');
            assert.equal(patched.json.report.emergencyNotes['R-100'].intervention, '전화개입');

            const stalePut = await api.call('PUT', '/2026-09', {
                version: 1,
                overview: { ...overview, place: '구버전 덮어쓰기' },
            });
            assert.equal(stalePut.status, 409);
            assert.equal(stalePut.json.code, 'VERSION_CONFLICT');
        } finally { api.close(); }
    });

    it('inherits legacy caseManagement treatmentSupport values and persists the four standalone treatmentSupport fields without losing legacy data', async () => {
        const api = await serve();
        try {
            api.tables.CaseMeetingReports = {
                '2026-09': {
                    overview,
                    caseManagement: {
                        adult: { ...numbers, treatmentSupport: 193 },
                        youth: { ...numbers, treatmentSupport: 24 },
                        suicide: { ...numbers, treatmentSupport: 11 },
                    },
                    emergencyRefNos: ['JJ-26-001'],
                    emergencyExcluded: [],
                    emergencyNotes: {},
                    version: 1,
                    updatedAt: '2026-10-01T00:00:00.000Z',
                    updatedBy: 'staff-a',
                },
            };

            const loaded = await api.call('GET', '/2026-09');
            assert.equal(loaded.status, 200);
            assert.deepEqual(loaded.json.report.treatmentSupport, {
                national: 193,
                child: 24,
                youngAdult: null,
                suicideAttempter: 11,
            });
            assert.equal(loaded.json.report.caseManagement.adult.registered, 89);

            const patched = await api.call('PATCH', '/2026-09', {
                version: 1,
                treatmentSupport: { youngAdult: '17.8', child: 30 },
            });
            assert.equal(patched.status, 200);
            assert.deepEqual(patched.json.report.treatmentSupport, {
                national: 193,
                child: 30,
                youngAdult: 17,
                suicideAttempter: 11,
            });
            assert.equal(patched.json.report.caseManagement.adult.registered, 89);

            const clearedNational = await api.call('PUT', '/2026-09', {
                version: 2,
                overview,
                caseManagement: patched.json.report.caseManagement,
                treatmentSupport: {
                    national: null,
                    child: 30,
                    youngAdult: 17,
                    suicideAttempter: 15,
                    extraField: 999,
                },
                emergencyRefNos: ['JJ-26-001'],
                emergencyExcluded: [],
                emergencyNotes: {},
            });
            assert.equal(clearedNational.status, 200);
            assert.deepEqual(clearedNational.json.report.treatmentSupport, {
                national: null,
                child: 30,
                youngAdult: 17,
                suicideAttempter: 15,
            });
            assert.equal('extraField' in clearedNational.json.report.treatmentSupport, false);
            assert.equal(clearedNational.json.report.caseManagement.adult.treatmentSupport, 193);

            const reloaded = await api.call('GET', '/2026-09');
            assert.deepEqual(reloaded.json.report.treatmentSupport, {
                national: null,
                child: 30,
                youngAdult: 17,
                suicideAttempter: 15,
            });
        } finally { api.close(); }
    });
});
