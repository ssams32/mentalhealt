import { createAsyncRouter } from '../http/asyncRouter.js';
import crypto from 'crypto';
import { helperBatch } from './helperFile.js';
import { matchedLicenseIds } from './programMatch.js';
import { resolveVerifiedServerOrigin } from '../config/helperOrigin.js';

const LICENSES_FILE = 'Software_Licenses';
const PCS_FILE = 'Software_Pcs';
const INSTALLS_FILE = 'Software_Installs';
const PROGRAMS_FILE = 'Software_PcPrograms';

export const SOFTWARE_KINDS = ['OS', 'ANTIVIRUS', 'HWP', 'OFFICE', 'OTHER'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LICENSE_TEXT_FIELDS = ['version', 'vendor', 'notes'];
const PC_TEXT_FIELDS = ['userName', 'place', 'model', 'os', 'cpu', 'memory', 'storage', 'graphics', 'notes'];
const SELF_REPORTED = ['os', 'cpu', 'graphics', 'memory'];
const MAX_SEEN_LENGTH = 120;
const blankPc = () => ({ purchasedOn: null, computerName: null, detectedAt: null, detectedBy: null, ...Object.fromEntries(PC_TEXT_FIELDS.map((field) => [field, null])) });
const HELPER_TOKEN_MINUTES = 30;
const MAX_HELPER_TEXT = 200;
const MAX_HELPER_PROGRAMS = 3000;
const MAX_HELPER_PARTS = 16;
const MAX_MEMORY_GB = 4096;
const PLACEHOLDER_MAKER = /^(system manufacturer|system product name|to be filled by o\.e\.m\.|default string)$/i;

const shortText = (value) => typeof value === 'string' && value.length <= MAX_HELPER_TEXT;
const shortTexts = (value) => Array.isArray(value) && value.length <= MAX_HELPER_PARTS && value.every(shortText);

/** What the helper file sent, checked and put in the ledger's own words; null when it is not a helper report. */
function helperReading(body) {
    if (!body || typeof body !== 'object' || !shortText(body.computerName) || !text(body.computerName)) return null;
    const programs = body.programs;
    if (!Array.isArray(programs) || programs.length > MAX_HELPER_PROGRAMS || !programs.every((p) => p && shortText(p.name) && shortText(p.version ?? ''))) return null;
    if (![body.cpu, body.graphics, body.antivirus].every(shortTexts)) return null;
    const disks = body.disks;
    if (!Array.isArray(disks) || disks.length > MAX_HELPER_PARTS || !disks.every((d) => d && shortText(d.model) && Number.isFinite(d.sizeGb))) return null;
    if (![body.manufacturer, body.model, body.os].every(shortText)) return null;
    const memoryGb = Number(body.memoryGb);
    const named = new Map(programs.filter((p) => text(p.name)).map((p) => [`${text(p.name)}\n${text(p.version)}`, { name: text(p.name), version: text(p.version) }]));
    return {
        computerName: text(body.computerName),
        os: text(body.os),
        antivirus: body.antivirus.map(text).filter(Boolean),
        programs: [...named.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko')),
        fields: {
            model: [body.manufacturer, body.model].map(text).filter((part) => part && !PLACEHOLDER_MAKER.test(part)).join(' ') || null,
            os: text(body.os).replace(/^Microsoft\s+/, '') || null,
            cpu: [...new Set(body.cpu.map(text).filter(Boolean))].join(', ') || null,
            memory: memoryGb >= 1 && memoryGb <= MAX_MEMORY_GB ? `${Math.round(memoryGb)}GB` : null,
            storage: disks.map((d) => `${text(d.model)} ${Math.round(d.sizeGb)}GB`.trim()).join(', ') || null,
            graphics: body.graphics.map(text).filter(Boolean).join(', ') || null,
        },
    };
}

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
 * Everyone signed in may read, may report what their own browser sees of their computer and may
 * fetch the helper file, whose one-time code lets that file post one full reading without a session;
 * admins and team leads may change the ledgers; product keys are for admins only.
 */
export function createSoftwareRouter({ requireAuth, getData, persistData, now = Date.now }) {
    const router = createAsyncRouter();
    const helperTokens = new Map();

    const load = (file) => getData(file, []).map((row) => ({ ...row }));
    const programLists = () => ({ ...getData(PROGRAMS_FILE, {}) });
    const isAdmin = (req) => req.auth.role === 'admin';
    const canWrite = (req) => isAdmin(req) || req.auth.role === 'manager';
    const ownsPc = (req, pc) => Boolean(
        pc && (
            (req.auth?.id && pc.createdBy && String(pc.createdBy) === String(req.auth.id)) ||
            (req.auth?.name && pc.userName && sameName(pc.userName, req.auth.name))
        )
    );
    const requireWrite = (req, res, next) => (canWrite(req)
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

    router.post('/pcs/helper-report', async (req, res) => {
        try {
            const code = text(req.get('X-Helper-Token'));
            const grant = helperTokens.get(code);
            if (!grant || grant.expiresAt < now()) {
                helperTokens.delete(code);
                return res.status(401).json({ success: false, error: '도우미 파일의 사용 시간이 지났거나 이미 쓴 파일입니다. 다시 내려받아 주세요.' });
            }
            const reading = helperReading(req.body);
            if (!reading) return res.status(400).json({ success: false, error: '도우미 파일이 보낸 내용을 읽지 못했습니다.' });
            helperTokens.delete(code);

            const pcs = load(PCS_FILE);
            let pc = pcs.find((p) => p.id === grant.pcId) || pcs.find((p) => sameName(p.computerName, reading.computerName));
            if (!pc) {
                const name = [grant.name, reading.computerName, `${reading.computerName}-${crypto.randomBytes(2).toString('hex')}`].find((candidate) => candidate && !pcs.some((p) => sameName(p.name, candidate)));
                pc = { id: crypto.randomUUID(), ...blankPc(), name, userName: grant.userName, createdBy: grant.userId, createdAt: nowIso() };
                pcs.push(pc);
            }
            const read = Object.fromEntries(Object.entries(reading.fields).filter(([, value]) => value));
            Object.assign(pc, read, { computerName: reading.computerName, detectedAt: nowIso(), detectedBy: `${grant.userName} (도우미 파일)`, updatedAt: nowIso() });
            await persistData(PCS_FILE, pcs);
            await persistData(PROGRAMS_FILE, { ...programLists(), [pc.id]: { at: nowIso(), antivirus: reading.antivirus, programs: reading.programs } });

            const installs = load(INSTALLS_FILE);
            const added = matchedLicenseIds(load(LICENSES_FILE), reading)
                .filter((licenseId) => !installs.some((i) => i.licenseId === licenseId && i.pcId === pc.id))
                .map((licenseId) => ({ id: crypto.randomUUID(), licenseId, pcId: pc.id, installedOn: null, notes: '도우미 파일이 찾아서 연결', createdBy: grant.userId, createdAt: nowIso() }));
            if (added.length) await persistData(INSTALLS_FILE, [...installs, ...added]);
            const linked = added.length ? ` 소프트웨어 대장과 맞는 소프트웨어 ${added.length}개를 연결했습니다.` : '';
            return res.json({ success: true, message: `"${pc.name}"에 사양과 프로그램 ${reading.programs.length}개를 넣었습니다.${linked}`, pcId: pc.id });
        } catch (err) {
            return failed(res, 'SOFTWARE_HELPER_REPORT_ERROR', err);
        }
    });

    router.use(requireAuth);

    router.get('/helper', (req, res) => {
        const base = resolveVerifiedServerOrigin(req);
        if (!base) return res.status(400).json({ success: false, error: '접속 주소를 알 수 없어 도우미 파일을 만들지 못했습니다.' });
        const pcId = text(req.query.pcId) || null;
        if (pcId) {
            const targetPc = load(PCS_FILE).find((p) => p.id === pcId);
            if (!targetPc) return res.status(404).json({ success: false, error: 'PC를 찾을 수 없습니다.' });
            if (!canWrite(req) && !ownsPc(req, targetPc)) {
                return res.status(403).json({ success: false, error: '본인 PC 또는 관리자·팀장만 수정할 수 있습니다.' });
            }
        }
        for (const [code, grant] of helperTokens) if (grant.expiresAt < now()) helperTokens.delete(code);
        const token = crypto.randomBytes(24).toString('base64url');
        helperTokens.set(token, { userId: req.auth.id, userName: req.auth.name, pcId, name: text(req.query.name).slice(0, 60) || null, expiresAt: now() + HELPER_TOKEN_MINUTES * 60 * 1000 });
        return res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="pc-spec-helper.bat"', 'Cache-Control': 'no-store' })
            .send(Buffer.from(helperBatch({ base, token }), 'utf8'));
    });

    router.get('/pcs/:id/programs', (req, res) => res.json({ success: true, data: programLists()[req.params.id] || null }));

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
            const allLicenses = [...load(LICENSES_FILE), license];
            await persistData(LICENSES_FILE, allLicenses);
            const savedPrograms = programLists();
            const installs = load(INSTALLS_FILE);
            const added = [];
            for (const pc of load(PCS_FILE)) {
                const report = savedPrograms[pc.id];
                if (!report || !Array.isArray(report.programs)) continue;
                const reading = { os: text(pc.os), antivirus: Array.isArray(report.antivirus) ? report.antivirus : [], programs: report.programs };
                if (matchedLicenseIds(allLicenses, reading).includes(license.id) && !installs.some((i) => i.licenseId === license.id && i.pcId === pc.id)) {
                    added.push({ id: crypto.randomUUID(), licenseId: license.id, pcId: pc.id, installedOn: null, notes: '도우미 파일이 찾아서 연결', createdBy: req.auth.id, createdAt: nowIso() });
                }
            }
            if (added.length) await persistData(INSTALLS_FILE, [...installs, ...added]);
            return res.status(201).json({ success: true, data: shownLicense(license, req), linkedPcCount: added.length });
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

    const removeWithInstalls = (file, ownerKey, missing, tag, afterRemoval = async () => {}) => async (req, res) => {
        try {
            const rows = load(file);
            if (!rows.some((row) => row.id === req.params.id)) return res.status(404).json({ success: false, error: missing });
            const installs = load(INSTALLS_FILE);
            const kept = installs.filter((install) => install[ownerKey] !== req.params.id);
            await persistData(INSTALLS_FILE, kept);
            await persistData(file, rows.filter((row) => row.id !== req.params.id));
            await afterRemoval(req.params.id);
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
            const pc = { id: crypto.randomUUID(), ...blankPc(), ...changes, createdBy: req.auth.id, createdAt: nowIso(), updatedAt: nowIso() };
            await persistData(PCS_FILE, [...pcs, pc]);
            return res.status(201).json({ success: true, data: pc });
        } catch (err) {
            return failed(res, 'SOFTWARE_PC_CREATE_ERROR', err);
        }
    });

    router.post('/pcs/self-report', async (req, res) => {
        try {
            const body = req.body || {};
            const seen = Object.fromEntries(SELF_REPORTED.map((field) => [field, text(body[field])]));
            if (Object.values(seen).some((value) => value.length > MAX_SEEN_LENGTH)) return res.status(400).json({ success: false, error: '읽어 온 사양이 올바르지 않습니다.' });
            const software = body.software === undefined ? {} : body.software;
            const checked = software && typeof software === 'object' && !Array.isArray(software) ? Object.entries(software) : null;
            const licenseIds = new Set(load(LICENSES_FILE).map((l) => l.id));
            if (!checked || !checked.every(([licenseId, installed]) => licenseIds.has(licenseId) && typeof installed === 'boolean')) {
                return res.status(400).json({ success: false, error: '소프트웨어 체크 내용이 올바르지 않습니다.' });
            }
            const pcs = load(PCS_FILE);
            let pc = body.pcId ? pcs.find((p) => p.id === body.pcId) : null;
            if (body.pcId && !pc) return res.status(404).json({ success: false, error: 'PC를 찾을 수 없습니다.' });
            const isNew = !pc;
            if (!isNew && !canWrite(req) && !ownsPc(req, pc)) {
                return res.status(403).json({ success: false, error: '본인 PC 또는 관리자·팀장만 고칠 수 있습니다.' });
            }
            if (isNew) {
                const { changes, status, error } = pcChanges({ name: body.name ?? '' }, pcs, null);
                if (error) return res.status(status).json({ success: false, error });
                pc = { id: crypto.randomUUID(), ...blankPc(), ...changes, userName: req.auth.name, createdBy: req.auth.id, createdAt: nowIso() };
                pcs.push(pc);
            }
            const keepSpecificWindowsOs = seen.os === 'Windows 10 또는 11' && pc.os && pc.os !== 'Windows 10 또는 11' && /^(windows|윈도[우즈]*)\s*1[01]\b/i.test(pc.os);
            Object.assign(pc, {
                os: keepSpecificWindowsOs ? pc.os : (seen.os || pc.os), graphics: seen.graphics || pc.graphics, memory: seen.memory || pc.memory, cpu: pc.cpu || seen.cpu || null,
                detectedAt: nowIso(), detectedBy: req.auth.name, updatedAt: nowIso(),
            });
            await persistData(PCS_FILE, pcs);

            const installs = load(INSTALLS_FILE);
            const here = (licenseId) => installs.find((i) => i.licenseId === licenseId && i.pcId === pc.id);
            const added = checked.filter(([licenseId, installed]) => installed && !here(licenseId)).map(([licenseId]) => ({
                id: crypto.randomUUID(), licenseId, pcId: pc.id, installedOn: null, notes: '사양 자동 입력 때 체크', createdBy: req.auth.id, createdAt: nowIso(),
            }));
            const removedIds = new Set(checked.filter(([licenseId, installed]) => !installed && here(licenseId)).map(([licenseId]) => here(licenseId).id));
            if (added.length || removedIds.size) await persistData(INSTALLS_FILE, [...installs.filter((i) => !removedIds.has(i.id)), ...added]);
            return res.status(isNew ? 201 : 200).json({ success: true, data: pc, addedCount: added.length, removedCount: removedIds.size });
        } catch (err) {
            return failed(res, 'SOFTWARE_PC_SELF_REPORT_ERROR', err);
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

    router.delete('/pcs/:id', requireWrite, removeWithInstalls(PCS_FILE, 'pcId', 'PC를 찾을 수 없습니다.', 'SOFTWARE_PC_DELETE_ERROR', async (pcId) => {
        const { [pcId]: removed, ...kept } = programLists();
        if (removed) await persistData(PROGRAMS_FILE, kept);
    }));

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
