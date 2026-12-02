import express from 'express';
import crypto from 'crypto';

const LICENSES_FILE = 'Software_Licenses';
const PCS_FILE = 'Software_Pcs';
const INSTALLS_FILE = 'Software_Installs';

export const SOFTWARE_KINDS = ['OS', 'ANTIVIRUS', 'HWP', 'OFFICE', 'OTHER'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LICENSE_TEXT_FIELDS = ['version', 'vendor', 'notes'];
const PC_TEXT_FIELDS = ['userName', 'place', 'model', 'cpu', 'memory', 'storage', 'notes'];

const text = (value) => (value === null || value === undefined ? '' : String(value).trim());
const sameName = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
const nowIso = () => new Date().toISOString();
const refused = (status, error) => ({ status, error });

function dateOf(value, label) {
    const day = text(value);
    if (!day) return { value: null };
    return DATE.test(day) && !Number.isNaN(Date.parse(day)) ? { value: day } : { problem: `${label}은 2026-03-02처럼 적어 주세요.` };
}

function licenseChanges(body, isAdmin) {
    const changes = {};
    if (body.kind !== undefined) {
        if (!SOFTWARE_KINDS.includes(body.kind)) return refused(400, '소프트웨어 종류를 골라 주세요.');
        changes.kind = body.kind;
    }
    if (body.name !== undefined) {
        if (!text(body.name)) return refused(400, '소프트웨어 이름을 적어 주세요.');
        changes.name = text(body.name);
    }
    if (body.seats !== undefined) {
        const seats = body.seats === null || body.seats === '' ? null : Number(body.seats);
        if (seats !== null && (!Number.isInteger(seats) || seats < 1)) return refused(400, '보유 수량은 1 이상의 숫자로 적거나 비워 두세요.');
        changes.seats = seats;
    }
    for (const [field, label] of [['purchasedOn', '구입일'], ['expiresOn', '만료일']]) {
        if (body[field] === undefined) continue;
        const day = dateOf(body[field], label);
        if (day.problem) return refused(400, day.problem);
        changes[field] = day.value;
    }
    for (const field of LICENSE_TEXT_FIELDS) {
        if (body[field] !== undefined) changes[field] = text(body[field]) || null;
    }
    if (isAdmin && body.productKey !== undefined) changes.productKey = text(body.productKey) || null;
    return { changes };
}

function pcChanges(body, pcs, ownId) {
    const changes = {};
    if (body.name !== undefined) {
        if (!text(body.name)) return refused(400, 'PC 이름을 적어 주세요.');
        if (pcs.some((pc) => pc.id !== ownId && sameName(pc.name, body.name))) return refused(409, '같은 이름의 PC가 이미 있습니다.');
        changes.name = text(body.name);
    }
    if (body.purchasedOn !== undefined) {
        const day = dateOf(body.purchasedOn, '구입일');
        if (day.problem) return refused(400, day.problem);
        changes.purchasedOn = day.value;
    }
    for (const field of PC_TEXT_FIELDS) {
        if (body[field] !== undefined) changes[field] = text(body[field]) || null;
    }
    return { changes };
}

/**
 * Software and computer ledger: licences the centre owns, its computers with their
 * specifications, and which licence is installed on which computer.
 * Everyone signed in may read; admins and team leads may change; product keys are for admins only.
 */
export function createSoftwareRouter({ requireAuth, getData, persistData }) {
    const router = express.Router();
    router.use(requireAuth);

    const load = (file) => getData(file, []).map((row) => ({ ...row }));
    const isAdmin = (req) => req.auth.role === 'admin';
    const requireWrite = (req, res, next) => (isAdmin(req) || req.auth.role === 'manager'
        ? next()
        : res.status(403).json({ success: false, error: '관리자와 팀장만 고칠 수 있습니다.' }));
    const shownLicense = (license, req) => {
        const { productKey, ...open } = license;
        return { ...open, hasProductKey: Boolean(productKey), ...(isAdmin(req) ? { productKey: productKey || null } : {}) };
    };
    const failed = (res, tag, err) => {
        console.error(`[${tag}]:`, err.message);
        return res.status(500).json({ success: false, error: '저장하는 중 오류가 발생했습니다.' });
    };

    router.get('/licenses', (req, res) => {
        const data = load(LICENSES_FILE).map((license) => shownLicense(license, req));
        return res.json({ success: true, data, total: data.length });
    });

    router.post('/licenses', requireWrite, async (req, res) => {
        try {
            const body = req.body || {};
            const { changes, status, error } = licenseChanges({ ...body, kind: body.kind ?? '', name: body.name ?? '' }, isAdmin(req));
            if (error) return res.status(status).json({ success: false, error });
            const license = {
                id: crypto.randomUUID(), seats: null, purchasedOn: null, expiresOn: null, version: null, vendor: null, notes: null, productKey: null,
                ...changes, createdBy: req.auth.id, createdAt: nowIso(), updatedAt: nowIso(),
            };
            await persistData(LICENSES_FILE, [...load(LICENSES_FILE), license]);
            return res.status(201).json({ success: true, data: shownLicense(license, req) });
        } catch (err) {
            return failed(res, 'SOFTWARE_LICENSE_CREATE_ERROR', err);
        }
    });

    router.patch('/licenses/:id', requireWrite, async (req, res) => {
        try {
            const licenses = load(LICENSES_FILE);
            const license = licenses.find((l) => l.id === req.params.id);
            if (!license) return res.status(404).json({ success: false, error: '소프트웨어를 찾을 수 없습니다.' });
            const { changes, status, error } = licenseChanges(req.body || {}, isAdmin(req));
            if (error) return res.status(status).json({ success: false, error });
            Object.assign(license, changes, { updatedAt: nowIso() });
            await persistData(LICENSES_FILE, licenses);
            return res.json({ success: true, data: shownLicense(license, req) });
        } catch (err) {
            return failed(res, 'SOFTWARE_LICENSE_UPDATE_ERROR', err);
        }
    });

    const removeWithInstalls = (file, ownerKey, missing, tag) => async (req, res) => {
        try {
            const rows = load(file);
            if (!rows.some((row) => row.id === req.params.id)) return res.status(404).json({ success: false, error: missing });
            const installs = load(INSTALLS_FILE);
            const kept = installs.filter((install) => install[ownerKey] !== req.params.id);
            await persistData(INSTALLS_FILE, kept);
            await persistData(file, rows.filter((row) => row.id !== req.params.id));
            return res.json({ success: true, removedInstallCount: installs.length - kept.length });
        } catch (err) {
            return failed(res, tag, err);
        }
    };

    router.delete('/licenses/:id', requireWrite, removeWithInstalls(LICENSES_FILE, 'licenseId', '소프트웨어를 찾을 수 없습니다.', 'SOFTWARE_LICENSE_DELETE_ERROR'));

    router.get('/pcs', (req, res) => {
        const data = load(PCS_FILE);
        return res.json({ success: true, data, total: data.length });
    });

    router.post('/pcs', requireWrite, async (req, res) => {
        try {
            const pcs = load(PCS_FILE);
            const body = req.body || {};
            const { changes, status, error } = pcChanges({ ...body, name: body.name ?? '' }, pcs, null);
            if (error) return res.status(status).json({ success: false, error });
            const pc = {
                id: crypto.randomUUID(), purchasedOn: null, ...Object.fromEntries(PC_TEXT_FIELDS.map((field) => [field, null])),
                ...changes, createdBy: req.auth.id, createdAt: nowIso(), updatedAt: nowIso(),
            };
            await persistData(PCS_FILE, [...pcs, pc]);
            return res.status(201).json({ success: true, data: pc });
        } catch (err) {
            return failed(res, 'SOFTWARE_PC_CREATE_ERROR', err);
        }
    });

    router.patch('/pcs/:id', requireWrite, async (req, res) => {
        try {
            const pcs = load(PCS_FILE);
            const pc = pcs.find((p) => p.id === req.params.id);
            if (!pc) return res.status(404).json({ success: false, error: 'PC를 찾을 수 없습니다.' });
            const { changes, status, error } = pcChanges(req.body || {}, pcs, pc.id);
            if (error) return res.status(status).json({ success: false, error });
            Object.assign(pc, changes, { updatedAt: nowIso() });
            await persistData(PCS_FILE, pcs);
            return res.json({ success: true, data: pc });
        } catch (err) {
            return failed(res, 'SOFTWARE_PC_UPDATE_ERROR', err);
        }
    });

    router.delete('/pcs/:id', requireWrite, removeWithInstalls(PCS_FILE, 'pcId', 'PC를 찾을 수 없습니다.', 'SOFTWARE_PC_DELETE_ERROR'));

    router.get('/installs', (req, res) => {
        const data = load(INSTALLS_FILE);
        return res.json({ success: true, data, total: data.length });
    });

    router.post('/installs', requireWrite, async (req, res) => {
        try {
            const body = req.body || {};
            if (!load(LICENSES_FILE).some((l) => l.id === body.licenseId)) return res.status(404).json({ success: false, error: '소프트웨어를 찾을 수 없습니다.' });
            if (!load(PCS_FILE).some((p) => p.id === body.pcId)) return res.status(404).json({ success: false, error: 'PC를 찾을 수 없습니다.' });
            const installs = load(INSTALLS_FILE);
            if (installs.some((i) => i.licenseId === body.licenseId && i.pcId === body.pcId)) {
                return res.status(409).json({ success: false, error: '이 PC에는 이미 설치된 것으로 적혀 있습니다.' });
            }
            const installedOn = dateOf(body.installedOn, '설치일');
            if (installedOn.problem) return res.status(400).json({ success: false, error: installedOn.problem });
            const install = {
                id: crypto.randomUUID(), licenseId: body.licenseId, pcId: body.pcId, installedOn: installedOn.value,
                notes: text(body.notes) || null, createdBy: req.auth.id, createdAt: nowIso(),
            };
            await persistData(INSTALLS_FILE, [...installs, install]);
            return res.status(201).json({ success: true, data: install });
        } catch (err) {
            return failed(res, 'SOFTWARE_INSTALL_CREATE_ERROR', err);
        }
    });

    router.delete('/installs/:id', requireWrite, async (req, res) => {
        try {
            const installs = load(INSTALLS_FILE);
            if (!installs.some((i) => i.id === req.params.id)) return res.status(404).json({ success: false, error: '설치 기록을 찾을 수 없습니다.' });
            await persistData(INSTALLS_FILE, installs.filter((i) => i.id !== req.params.id));
            return res.json({ success: true });
        } catch (err) {
            return failed(res, 'SOFTWARE_INSTALL_DELETE_ERROR', err);
        }
    });

    return router;
}
