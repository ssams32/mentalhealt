/**
 * server/assets/assetRouter.js — Stage 1 + Stage 2 (JSON 저장 자산관리)
 * Express 라우터 팩토리. survey/voice-calls 패턴을 따른다:
 *   createAssetRouter({ requireAuth, requireAdmin, getData, persistData, photoStore })
 * 필수 deps 누락 시 생성 시점에 throw한다.
 * 저장소는 주입받은 getData/persistData만 쓰며, DATA_DIR 아래 Asset_* 파일에 저장한다.
 * 기존 PC_Assets 파일·/api/pcassets 엔드포인트는 읽지도 쓰지도 않는다.
 *
 * Stage 2 파일 집합 (신규):
 *   Asset_FloorPlans, Asset_FloorPlanVersions, Asset_FloorPlanObjects,
 *   Asset_QrCodes, Asset_InventoryPlans, Asset_InventoryTargets, Asset_InventoryChecks
 * Stage 2에서 만들지 않는 파일: Asset_Assignments(이연 — 보고서 참조),
 *   Asset_Approvals(불필요 — 조사 승인은 InventoryChecks 상태 전이로 처리, M-9 확정).
 *
 * 권한 (Stage 2 확정, STAGE2_CHECK.md 참조):
 *   - 공개 QR 조회(GET /public/qr/:token)만 무인증. 그 외 모든 라우트 requireAuth (비로그인 401).
 *   - 배치도 생성·초안 수정·게시·복원, QR 발급·재발급, 조사 계획·검토·승인: admin 전용 (비관리자 403).
 *   - 조사 제출: 전용 가드 requireInventorySubmit — admin·manager 또는
 *     ASSET_AUDIT_ACCESS 플래그 보유 user만 통과. 플래그 보유자는 조사 제출 외의
 *     모든 쓰기(자산·배치도·QR·승인)에서 403이다 (M-4 확정).
 *   - 공개 QR 속도 제한: 인메모리 IP당 분당 30건. 다중 인스턴스에서 공유되지 않는다 (M-10).
 *   - 공식 위치 불변: 조사 제출은 Asset_Locations를 절대 바꾸지 않는다.
 *     관리자 승인 + followUpAction=UPDATE_OFFICIAL_LOCATION일 때만
 *     Asset_Locations 갱신 + Asset_LocationHistory + Asset_AuditLogs를 기록한다.
 *
    // Stage 3 파일: Asset_Imports (작업 헤더), Asset_ImportRows (행별 검증·처리 결과·롤백 스냅샷).
    // 감사로그(Asset_AuditLogs)는 append-only를 유지하며, Stage 3에서도 쓰기·수정·삭제 API를 두지 않는다.
 */

import { createAsyncRouter } from '../http/asyncRouter.js';
import { todayKst } from '../../shared/referralDomain.js';
import crypto from 'crypto';
import XLSX from 'xlsx';
import {
    sanitizeExcelCell,
    sanitizeWorksheetStrings,
    containsFormulaInjectionRisk,
    formatExportCell,
    csvEscape,
} from './assetExcelSanitizer.js';
import { isPermissionFlagGranted } from '../permissions/voiceCapabilities.js';
import {
    OPERATIONAL_STATUSES,
    canTransitionOperationalStatus,
    SPACE_PARENT_KIND,
    SPACE_KINDS,
    validateFloorPlanLayout,
    findDuplicateFurnitureIds,
    FLOOR_PLAN_OBJECT_TYPES,
    FLOOR_PLAN_ROTATIONS,
    INVENTORY_RESULT_STATUSES,
    FOLLOW_UP_ACTIONS,
    validateInventorySubmissionRules,
    normalizeReviewDecision,
    canApplyOfficialLocationUpdate,
    computeInventoryProgress,
    nextAssetNumbers,
} from './assetStateMachine.js';

const ASSETS_FILE = 'Asset_Assets';
const CATEGORIES_FILE = 'Asset_Categories';
const LOCATIONS_FILE = 'Asset_Locations';
const LOCATION_HISTORY_FILE = 'Asset_LocationHistory';
const SPACES_FILE = 'Asset_Spaces';
const AUDIT_FILE = 'Asset_AuditLogs';
const FLOOR_PLANS_FILE = 'Asset_FloorPlans';
const FLOOR_PLAN_VERSIONS_FILE = 'Asset_FloorPlanVersions';
const FLOOR_PLAN_OBJECTS_FILE = 'Asset_FloorPlanObjects';
const QR_CODES_FILE = 'Asset_QrCodes';
const INVENTORY_PLANS_FILE = 'Asset_InventoryPlans';
const INVENTORY_TARGETS_FILE = 'Asset_InventoryTargets';
const INVENTORY_CHECKS_FILE = 'Asset_InventoryChecks';
const IMPORTS_FILE = 'Asset_Imports';
const IMPORT_ROWS_FILE = 'Asset_ImportRows';
const AVATARS_FILE = 'Asset_Avatars';
const SETTINGS_FILE = 'Asset_Settings';

const MAX_REGISTER_QUANTITY = 50;
const UNCATEGORIZED_NUMBER_PREFIX = '비품';
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DEFAULT_ROOM_GRID = { width: 12, depth: 10 };
const ROOM_GRID_LIMIT = { min: 4, max: 30 };
const MAX_LAYOUT_OBJECTS = 200;
const UNKNOWN_FURNITURE_KIND = 'box';
const LAYOUT_LEVELS = ['floor', 'top', 'under'];
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;
const JPEG_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const MAX_AVATAR_PARTS = 30;
const AVATAR_PART_NAME = /^[A-Za-z]{1,20}$/;
const AVATAR_CHOICE = /^[a-z0-9-]{1,24}$/;

/** 검색 정규화: NFKC + 소문자 + 공백·하이픈·언더스코어 제거 (부분일치용). */
export function normalizeSearchText(value) {
    if (value === null || value === undefined) return '';
    return String(value).normalize('NFKC').toLowerCase().replace(/[\s\-_]/g, '');
}

function asString(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function nowIso() {
    return new Date().toISOString();
}

function copyRows(rows) {
    return Array.isArray(rows) ? rows.map((r) => ({ ...r })) : [];
}

export function createAssetRouter(deps = {}) {
    const { requireAuth, requireAdmin, getData, persistData, photoStore } = deps;

    if (!requireAuth) throw new Error('createAssetRouter requires requireAuth dependency');
    if (!requireAdmin) throw new Error('createAssetRouter requires requireAdmin dependency');
    if (!getData) throw new Error('createAssetRouter requires getData dependency');
    if (!persistData) throw new Error('createAssetRouter requires persistData dependency');
    if (!photoStore) throw new Error('createAssetRouter requires photoStore dependency');

    const router = createAsyncRouter();

    // ============ 공개 QR 조회 (무인증 — 이 라우트만 requireAuth보다 먼저 등록) ============
    // 반환은 자산번호·품명·등록 사무실명만으로 제한한다.
    // 시리얼·취득가·담당자 개인정보·내부 ID·QR 내부 ID·토큰 버전은 절대 노출하지 않는다.
    // 속도 제한: 인메모리 IP당 분당 30건 (Stage 0 실측값). 프로세스 메모리기 때문에
    // 다중 인스턴스에서는 공유되지 않고, 재기동 시 초기화된다 (M-10 한계).
    const publicQrRate = new Map(); // ip -> [epoch ms, ...]
    router.get('/public/qr/:token', (req, res) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const nowMs = Date.now();
        const windowMs = 60 * 1000;
        const hits = (publicQrRate.get(ip) || []).filter((t) => nowMs - t < windowMs);
        if (hits.length >= 30) {
            return res.status(429).json({ success: false, error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.', code: 'RATE_LIMITED' });
        }
        hits.push(nowMs);
        publicQrRate.set(ip, hits);
        const token = String(req.params.token || '');
        if (!/^[A-Za-z0-9_-]{16,32}$/.test(token)) {
            return res.status(404).json({ success: false, error: 'QR을 찾을 수 없습니다.' });
        }
        const qr = getData(QR_CODES_FILE, []).find((q) => q.publicToken === token) || null;
        if (!qr) return res.status(404).json({ success: false, error: 'QR을 찾을 수 없습니다.' });
        if (qr.status === 'REVOKED') {
            return res.status(410).json({ success: false, error: '폐기된 QR입니다.', code: 'QR_REVOKED' });
        }
        if (qr.status !== 'ACTIVE' && qr.status !== 'DAMAGED_REPORTED') {
            return res.status(404).json({ success: false, error: 'QR을 찾을 수 없습니다.' });
        }
        const asset = getData(ASSETS_FILE, []).find((a) => a.id === qr.assetId && a.isActive) || null;
        if (!asset) return res.status(404).json({ success: false, error: 'QR을 찾을 수 없습니다.' });
        const locations = getData(LOCATIONS_FILE, []);
        const location = locations.find((l) => l.assetId === asset.id) || null;
        const spaces = getData(SPACES_FILE, []);
        const room = location && location.roomId
            ? spaces.find((s) => s.id === location.roomId && s.kind === 'room') || null
            : null;
        // 최소 정보만 반환한다 (내부 ID·시리얼·취득가·담당자 없음).
        return res.json({
            success: true,
            data: { assetNumber: asset.assetNumber, name: asset.name, roomName: room ? room.name : null },
        });
    });

    router.use(requireAuth);

    const isAdmin = (req) => req.auth && req.auth.role === 'admin';
    const isManager = (req) => req.auth && req.auth.role === 'manager';

    /** admin 또는 manager만 통과 (그 외 403). requireAuth는 이미 통과한 상태다. */
    const requireAssetWrite = (req, res, next) => {
        if (isAdmin(req) || isManager(req)) return next();
        return res.status(403).json({ success: false, error: '자산 생성·수정 권한이 없습니다.' });
    };

    /** 팀 스코프: admin은 전체, 그 외는 team이 비어 있거나 본인 팀인 자산만. */
    const inTeamScope = (req, asset) => {
        if (isAdmin(req)) return true;
        if (!asset.team) return true;
        return asset.team === req.auth.team;
    };

    const load = (file) => copyRows(getData(file, []));

    async function appendAudit({ action, entityType, entityId, req, detail }) {
        try {
            const logs = load(AUDIT_FILE);
            logs.push({
                id: crypto.randomUUID(),
                action,
                entityType,
                entityId: entityId || null,
                actorId: req.auth ? req.auth.id : null,
                actorName: req.auth ? req.auth.name : null,
                actorRole: req.auth ? req.auth.role : null,
                detail: detail || null,
                createdAt: nowIso(),
            });
            await persistData(AUDIT_FILE, logs);
        } catch (err) {
            // 감사로그 기록 실패가 본 동작을 되돌리지는 않는다 (기존 AuditEntries와 동일한 취지).
            // 단, 실패를 숨기지 않고 서버 로그에 남긴다.
            console.error('[ASSET_AUDIT_ERROR]:', err.message);
        }
    }

    function findActiveAsset(assetNumber, excludeId) {
        const needle = asString(assetNumber).toLowerCase();
        if (!needle) return null;
        return load(ASSETS_FILE).find(
            (a) => a.isActive && asString(a.assetNumber).toLowerCase() === needle && a.id !== excludeId
        ) || null;
    }

    function serializeAsset(asset, req) {
        const locations = load(LOCATIONS_FILE);
        const location = locations.find((l) => l.assetId === asset.id) || null;
        const categories = load(CATEGORIES_FILE);
        const category = asset.categoryId
            ? categories.find((c) => c.id === asset.categoryId) || null
            : null;
        const spaces = load(SPACES_FILE);
        const room = location && location.roomId
            ? spaces.find((s) => s.id === location.roomId && s.kind === 'room') || null
            : null;
        return {
            ...asset,
            photoUpdatedAt: asset.photoUpdatedAt || null,
            categoryName: category ? category.name : null,
            location,
            roomName: room ? room.name : null,
            // 취득가는 민감 필드이므로 admin·manager에게만 노출하고 일반 조회에서는 제외한다.
            acquisitionCost: (isAdmin(req) || isManager(req)) ? asset.acquisitionCost ?? null : null,
        };
    }

    function validateLocationInput(location, spaces) {
        if (location === undefined || location === null) return { ok: true, value: null };
        if (typeof location !== 'object' || Array.isArray(location)) {
            return { ok: false, error: 'location은 객체여야 합니다.' };
        }
        const roomId = asString(location.roomId);
        if (roomId) {
            const room = spaces.find((s) => s.id === roomId && s.kind === 'room' && s.isActive);
            if (!room) return { ok: false, error: '존재하지 않는 사무실(roomId)입니다.' };
        }
        const zoneId = asString(location.zoneId);
        if (zoneId) {
            const zone = spaces.find((s) => s.id === zoneId && s.kind === 'zone' && s.isActive);
            if (!zone) return { ok: false, error: '존재하지 않는 구역(zoneId)입니다.' };
            if (roomId && zone.parentId !== roomId) {
                return { ok: false, error: '구역이 해당 사무실에 속하지 않습니다.' };
            }
        }
        const furnitureId = asString(location.furnitureId);
        if (furnitureId) {
            const furniture = spaces.find((s) => s.id === furnitureId && s.kind === 'furniture' && s.isActive);
            if (!furniture) return { ok: false, error: '존재하지 않는 가구(furnitureId)입니다.' };
            if (roomId && furniture.parentId !== roomId) {
                return { ok: false, error: '가구가 해당 사무실에 속하지 않습니다.' };
            }
        }
        return {
            ok: true,
            value: {
                roomId: roomId || null,
                zoneId: zoneId || null,
                furnitureId: furnitureId || null,
                shelfSlot: asString(location.shelfSlot) || null,
                note: asString(location.note) || null,
            },
        };
    }

    async function applyLocation(assetId, locationValue, req, reason) {
        // 자산당 현재 위치 1건(Asset_Locations) + 변경 이력 append(Asset_LocationHistory).
        // persist 전에 모든 검증을 마친 뒤에만 호출한다.
        const locations = load(LOCATIONS_FILE);
        const existing = locations.find((l) => l.assetId === assetId);
        const next = {
            id: existing ? existing.id : crypto.randomUUID(),
            assetId,
            roomId: locationValue.roomId,
            zoneId: locationValue.zoneId,
            furnitureId: locationValue.furnitureId,
            shelfSlot: locationValue.shelfSlot,
            note: locationValue.note,
            // Stage 3: 확인 시각은 조사 승인 시에만 갱신한다. 위치 이동만으로는 바뀌지 않는다.
            // 신규 위치 행은 null로 시작해 원본 규칙대로 "미확인"으로 센다.
            lastVerifiedAt: existing ? (existing.lastVerifiedAt || null) : null,
            updatedAt: nowIso(),
            updatedBy: req.auth ? req.auth.id : null,
        };
        const nextLocations = existing
            ? locations.map((l) => (l.assetId === assetId ? next : l))
            : [...locations, next];
        await persistData(LOCATIONS_FILE, nextLocations);
        const history = load(LOCATION_HISTORY_FILE);
        history.push({
            id: crypto.randomUUID(),
            assetId,
            roomId: next.roomId,
            zoneId: next.zoneId,
            furnitureId: next.furnitureId,
            reason: reason || 'LOCATION_SET',
            changedBy: req.auth ? req.auth.id : null,
            createdAt: nowIso(),
        });
        await persistData(LOCATION_HISTORY_FILE, history);
        return next;
    }

    // ================= 자산 목록·검색 =================

    router.get('/assets', (req, res) => {
        const assets = load(ASSETS_FILE).filter((a) => a.isActive);
        const scoped = assets.filter((a) => inTeamScope(req, a));
        const status = asString(req.query.status);
        const team = asString(req.query.team);
        const filtered = scoped.filter((a) => {
            if (status && a.operationalStatus !== status) return false;
            if (team && a.team !== team) return false;
            return true;
        });
        return res.json({ success: true, data: filtered.map((a) => serializeAsset(a, req)), total: filtered.length });
    });

    // 주의: /assets/search는 /assets/:id보다 먼저 등록해야 한다.
    router.get('/assets/search', (req, res) => {
        const q = asString(req.query.q);
        if (!q) return res.json({ success: true, data: [], total: 0, query: q });
        const needle = normalizeSearchText(q);
        const assets = load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a));
        const spaces = load(SPACES_FILE);
        const locations = load(LOCATIONS_FILE);
        const matched = assets.filter((a) => {
            const place = placeOf(locations.find((l) => l.assetId === a.id), spaces);
            const haystacks = [
                a.assetNumber, a.name, a.manufacturer, a.modelName, a.serialNumber, a.team,
                a.custodianName, a.deputyCustodianName, place.roomName, place.furnitureName,
            ].map(normalizeSearchText);
            return haystacks.some((h) => h && h.includes(needle));
        });
        return res.json({ success: true, data: matched.map((a) => serializeAsset(a, req)), total: matched.length, query: q });
    });

    router.get('/assets/:id', (req, res) => {
        const asset = load(ASSETS_FILE).find((a) => a.id === req.params.id && a.isActive);
        if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
        if (!inTeamScope(req, asset)) return res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' });
        return res.json({ success: true, data: serializeAsset(asset, req) });
    });

    router.post('/assets', requireAssetWrite, async (req, res) => {
        try {
            const body = req.body || {};
            const typedNumber = asString(body.assetNumber);
            const name = asString(body.name);
            if (!name) return res.status(400).json({ success: false, error: '품명(name)은 필수입니다.' });
            const quantity = body.quantity === undefined ? 1 : Number(body.quantity);
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_REGISTER_QUANTITY) {
                return res.status(400).json({ success: false, error: `수량은 1~${MAX_REGISTER_QUANTITY} 사이의 정수여야 합니다.` });
            }
            if (typedNumber && quantity > 1) {
                return res.status(400).json({ success: false, error: '여러 개를 한 번에 등록할 때는 자산번호를 비워 두세요. 번호가 자동으로 붙습니다.' });
            }
            const operationalStatus = asString(body.operationalStatus) || 'IN_USE';
            if (!OPERATIONAL_STATUSES.includes(operationalStatus)) {
                return res.status(400).json({ success: false, error: '유효하지 않은 운영 상태입니다.' });
            }
            // 저장 전 코드 검사: 활성 자산번호 중복 (부분 고유 인덱스 대체).
            if (typedNumber && findActiveAsset(typedNumber, null)) {
                return res.status(409).json({ success: false, error: '이미 등록된 자산번호입니다.', code: 'ASSET_NUMBER_DUPLICATE' });
            }
            const spaces = load(SPACES_FILE);
            const locationCheck = validateLocationInput(body.location, spaces);
            if (!locationCheck.ok) return res.status(400).json({ success: false, error: locationCheck.error });
            const categoryId = asString(body.categoryId) || null;
            const category = categoryId ? load(CATEGORIES_FILE).find((c) => c.id === categoryId && c.isActive) : null;
            if (categoryId && !category) return res.status(400).json({ success: false, error: '존재하지 않는 분류(categoryId)입니다.' });
            const acquisitionDate = asString(body.acquisitionDate) || null;
            const assets = load(ASSETS_FILE);
            const assetNumbers = typedNumber ? [typedNumber] : nextAssetNumbers({
                existingNumbers: assets.map((a) => a.assetNumber),
                prefix: category ? category.code : UNCATEGORIZED_NUMBER_PREFIX,
                year: /^\d{4}/.test(acquisitionDate || '') ? Number(acquisitionDate.slice(0, 4)) : new Date(Date.now() + KST_OFFSET_MS).getUTCFullYear(),
                count: quantity,
            });
            // manager는 본인 팀으로 강제, admin은 body.team 허용.
            const team = isAdmin(req) ? (asString(body.team) || null) : (req.auth.team || null);
            const acquisitionCost = body.acquisitionCost === undefined || body.acquisitionCost === null || body.acquisitionCost === ''
                ? null : Number(body.acquisitionCost);
            if (acquisitionCost !== null && Number.isNaN(acquisitionCost)) {
                return res.status(400).json({ success: false, error: '취득가(acquisitionCost)는 숫자여야 합니다.' });
            }
            const created = assetNumbers.map((assetNumber) => ({
                id: crypto.randomUUID(),
                assetNumber,
                name,
                categoryId,
                manufacturer: asString(body.manufacturer) || null,
                modelName: asString(body.modelName) || null,
                serialNumber: asString(body.serialNumber) || null,
                acquisitionDate,
                acquisitionCost,
                acquisitionMethod: asString(body.acquisitionMethod) || null,
                usefulLifeYears: body.usefulLifeYears === undefined || body.usefulLifeYears === null || body.usefulLifeYears === ''
                    ? null : Number(body.usefulLifeYears),
                team,
                custodianUserId: asString(body.custodianUserId) || null,
                photoUpdatedAt: null,
                custodianName: asString(body.custodianName) || null,
                deputyCustodianName: asString(body.deputyCustodianName) || null,
                operationalStatus,
                usageType: asString(body.usageType) || 'DEDICATED',
                notes: asString(body.notes) || null,
                isActive: true,
                deactivatedAt: null,
                deactivationReason: null,
                createdBy: req.auth ? req.auth.id : null,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            }));
            await persistData(ASSETS_FILE, [...assets, ...created]);
            for (const asset of created) {
                if (locationCheck.value) await applyLocation(asset.id, locationCheck.value, req, 'ASSET_CREATED');
                await appendAudit({ action: 'ASSET_CREATED', entityType: 'Asset', entityId: asset.id, req, detail: { assetNumber: asset.assetNumber } });
            }
            const serialized = created.map((asset) => serializeAsset(asset, req));
            return res.status(201).json({ success: true, data: serialized[0], created: serialized });
        } catch (err) {
            console.error('[ASSET_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '자산 생성 중 오류가 발생했습니다.' });
        }
    });

    router.get('/assets/:id/history', (req, res) => {
        const asset = load(ASSETS_FILE).find((a) => a.id === req.params.id && a.isActive);
        if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
        if (!inTeamScope(req, asset)) return res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' });
        const spaces = load(SPACES_FILE);
        const users = getData('Users', []);
        const nameOf = (userId) => {
            const user = users.find((u) => u && String(u.id) === String(userId));
            return user ? user.name : null;
        };
        const plans = load(INVENTORY_PLANS_FILE);
        const moves = load(LOCATION_HISTORY_FILE).filter((h) => h.assetId === asset.id).map((h) => {
            const place = placeOf(h, spaces);
            return { kind: 'location', at: h.createdAt, by: nameOf(h.changedBy), reason: h.reason, roomName: place.roomName, furnitureName: place.furnitureName };
        });
        const surveys = load(INVENTORY_CHECKS_FILE).filter((c) => c.assetId === asset.id).map((c) => ({
            kind: 'survey', at: c.submittedAt, by: nameOf(c.submittedBy), resultStatus: c.resultStatus, approvalStatus: c.approvalStatus,
            planName: (plans.find((p) => p.id === c.planId) || {}).name || null,
        }));
        const data = [...moves, ...surveys].sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return res.json({ success: true, data, total: data.length });
    });

    const photoAssetOf = (req, res) => {
        const assets = load(ASSETS_FILE);
        const asset = assets.find((a) => a.id === req.params.id && a.isActive);
        if (!asset) { res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' }); return null; }
        if (!inTeamScope(req, asset)) { res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' }); return null; }
        return { assets, asset };
    };

    router.get('/assets/:id/photo', async (req, res) => {
        try {
            const found = photoAssetOf(req, res);
            if (!found) return undefined;
            const image = found.asset.photoUpdatedAt ? await photoStore.read(found.asset.id) : null;
            if (!image) return res.status(404).json({ success: false, error: '사진이 없습니다.' });
            return res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(image);
        } catch (err) {
            console.error('[ASSET_PHOTO_READ_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '사진을 불러오는 중 오류가 발생했습니다.' });
        }
    });

    router.put('/assets/:id/photo', requireAssetWrite, async (req, res) => {
        try {
            const found = photoAssetOf(req, res);
            if (!found) return undefined;
            const encoded = JPEG_DATA_URL.exec(asString((req.body || {}).image));
            const image = encoded ? Buffer.from(encoded[1], 'base64') : null;
            if (!image || image.length > MAX_PHOTO_BYTES || !image.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) {
                return res.status(400).json({ success: false, error: '사진 파일을 읽지 못했습니다. 다른 사진으로 다시 해 주세요.' });
            }
            await photoStore.save(found.asset.id, image);
            Object.assign(found.asset, { photoUpdatedAt: nowIso(), updatedAt: nowIso() });
            await persistData(ASSETS_FILE, found.assets);
            await appendAudit({ action: 'ASSET_PHOTO_SAVED', entityType: 'Asset', entityId: found.asset.id, req, detail: { assetNumber: found.asset.assetNumber } });
            return res.json({ success: true, data: serializeAsset(found.asset, req) });
        } catch (err) {
            console.error('[ASSET_PHOTO_SAVE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '사진을 저장하는 중 오류가 발생했습니다.' });
        }
    });

    router.delete('/assets/:id/photo', requireAssetWrite, async (req, res) => {
        try {
            const found = photoAssetOf(req, res);
            if (!found) return undefined;
            await photoStore.remove(found.asset.id);
            Object.assign(found.asset, { photoUpdatedAt: null, updatedAt: nowIso() });
            await persistData(ASSETS_FILE, found.assets);
            await appendAudit({ action: 'ASSET_PHOTO_REMOVED', entityType: 'Asset', entityId: found.asset.id, req, detail: { assetNumber: found.asset.assetNumber } });
            return res.json({ success: true, data: serializeAsset(found.asset, req) });
        } catch (err) {
            console.error('[ASSET_PHOTO_REMOVE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '사진을 빼는 중 오류가 발생했습니다.' });
        }
    });

    router.post('/assets/custodians', requireAssetWrite, async (req, res) => {
        try {
            const body = req.body || {};
            const assetIds = Array.isArray(body.assetIds) ? body.assetIds.map(asString).filter(Boolean) : [];
            const names = Object.fromEntries([['custodianName', asString(body.custodianName)], ['deputyCustodianName', asString(body.deputyCustodianName)]].filter(([, name]) => name));
            if (!assetIds.length) return res.status(400).json({ success: false, error: '관리책임자를 넣을 비품을 골라 주세요.' });
            if (!Object.keys(names).length) return res.status(400).json({ success: false, error: '관리책임자 정·부 중 한 사람 이상의 이름을 적어 주세요.' });
            const assets = load(ASSETS_FILE);
            const chosen = assetIds.map((id) => assets.find((a) => a.id === id && a.isActive));
            if (chosen.some((asset) => !asset)) return res.status(404).json({ success: false, error: '목록에 없는 비품이 섞여 있습니다. 화면을 새로 고친 뒤 다시 해 주세요.' });
            if (!isAdmin(req) && chosen.some((asset) => asset.team && asset.team !== req.auth.team)) {
                return res.status(403).json({ success: false, error: '다른 팀 비품이 섞여 있습니다.' });
            }
            for (const asset of chosen) Object.assign(asset, names, { updatedAt: nowIso() });
            await persistData(ASSETS_FILE, assets);
            await appendAudit({ action: 'ASSET_CUSTODIANS_SET', entityType: 'Asset', entityId: null, req, detail: { assetCount: chosen.length, fields: Object.keys(names) } });
            return res.json({ success: true, updatedCount: chosen.length });
        } catch (err) {
            console.error('[ASSET_CUSTODIANS_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '관리책임자를 저장하는 중 오류가 발생했습니다.' });
        }
    });

    router.patch('/assets/:id', requireAssetWrite, async (req, res) => {
        try {
            const assets = load(ASSETS_FILE);
            const asset = assets.find((a) => a.id === req.params.id && a.isActive);
            if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
            // manager 범위: 본인 팀 자산(또는 팀 미지정 자산)만 수정, team 변경 불가.
            if (!isAdmin(req) && asset.team && asset.team !== req.auth.team) {
                return res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' });
            }
            const body = req.body || {};
            if (body.assetNumber !== undefined) {
                const nextNumber = asString(body.assetNumber);
                if (!nextNumber) return res.status(400).json({ success: false, error: '자산번호는 비울 수 없습니다.' });
                if (findActiveAsset(nextNumber, asset.id)) {
                    return res.status(409).json({ success: false, error: '이미 등록된 자산번호입니다.', code: 'ASSET_NUMBER_DUPLICATE' });
                }
                asset.assetNumber = nextNumber;
            }
            if (body.operationalStatus !== undefined) {
                const nextStatus = asString(body.operationalStatus);
                if (!OPERATIONAL_STATUSES.includes(nextStatus)) {
                    return res.status(400).json({ success: false, error: '유효하지 않은 운영 상태입니다.' });
                }
                if (!canTransitionOperationalStatus(asset.operationalStatus, nextStatus)) {
                    return res.status(400).json({ success: false, error: `운영 상태 전이가 허용되지 않습니다: ${asset.operationalStatus} -> ${nextStatus}` });
                }
                asset.operationalStatus = nextStatus;
            }
            const spaces = load(SPACES_FILE);
            let nextLocation = null;
            if (body.location !== undefined) {
                const locationCheck = validateLocationInput(body.location, spaces);
                if (!locationCheck.ok) return res.status(400).json({ success: false, error: locationCheck.error });
                nextLocation = locationCheck.value;
            }
            for (const field of ['name', 'manufacturer', 'modelName', 'serialNumber', 'acquisitionMethod', 'usageType', 'notes', 'custodianName', 'deputyCustodianName']) {
                if (body[field] !== undefined) asset[field] = asString(body[field]) || null;
            }
            if (body.categoryId !== undefined) {
                const categoryId = asString(body.categoryId) || null;
                if (categoryId) {
                    const category = load(CATEGORIES_FILE).find((c) => c.id === categoryId && c.isActive);
                    if (!category) return res.status(400).json({ success: false, error: '존재하지 않는 분류(categoryId)입니다.' });
                }
                asset.categoryId = categoryId;
            }
            if (body.team !== undefined && isAdmin(req)) asset.team = asString(body.team) || null;
            if (body.custodianUserId !== undefined) asset.custodianUserId = asString(body.custodianUserId) || null;
            if (body.acquisitionDate !== undefined) asset.acquisitionDate = asString(body.acquisitionDate) || null;
            if (body.acquisitionCost !== undefined) {
                asset.acquisitionCost = (body.acquisitionCost === null || body.acquisitionCost === '')
                    ? null : Number(body.acquisitionCost);
                if (asset.acquisitionCost !== null && Number.isNaN(asset.acquisitionCost)) {
                    return res.status(400).json({ success: false, error: '취득가(acquisitionCost)는 숫자여야 합니다.' });
                }
            }
            asset.updatedAt = nowIso();
            await persistData(ASSETS_FILE, assets);
            if (nextLocation) {
                await applyLocation(asset.id, nextLocation, req, 'ASSET_UPDATED');
            }
            await appendAudit({ action: 'ASSET_UPDATED', entityType: 'Asset', entityId: asset.id, req, detail: { assetNumber: asset.assetNumber } });
            return res.json({ success: true, data: serializeAsset(asset, req) });
        } catch (err) {
            console.error('[ASSET_UPDATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '자산 수정 중 오류가 발생했습니다.' });
        }
    });

    // 소프트 삭제만 한다 (물리 삭제 없음). admin 전용.
    router.delete('/assets/:id', requireAdmin, async (req, res) => {
        try {
            const assets = load(ASSETS_FILE);
            const asset = assets.find((a) => a.id === req.params.id && a.isActive);
            if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
            asset.isActive = false;
            asset.deactivatedAt = nowIso();
            asset.deactivationReason = asString((req.body || {}).reason) || '관리자 삭제';
            asset.updatedAt = nowIso();
            await persistData(ASSETS_FILE, assets);
            await appendAudit({ action: 'ASSET_DELETED', entityType: 'Asset', entityId: asset.id, req, detail: { assetNumber: asset.assetNumber, reason: asset.deactivationReason } });
            return res.json({ success: true, data: { id: asset.id, isActive: false } });
        } catch (err) {
            console.error('[ASSET_DELETE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '자산 삭제 중 오류가 발생했습니다.' });
        }
    });

    // ================= 분류 =================

    router.get('/categories', (req, res) => {
        const categories = load(CATEGORIES_FILE).filter((c) => c.isActive);
        return res.json({ success: true, data: categories, total: categories.length });
    });

    router.post('/categories', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const code = asString(body.code);
            const name = asString(body.name);
            if (!code) return res.status(400).json({ success: false, error: '분류 코드(code)는 필수입니다.' });
            if (!name) return res.status(400).json({ success: false, error: '분류명(name)은 필수입니다.' });
            const categories = load(CATEGORIES_FILE);
            if (categories.some((c) => c.isActive && asString(c.code).toLowerCase() === code.toLowerCase())) {
                return res.status(409).json({ success: false, error: '이미 등록된 분류 코드입니다.', code: 'CATEGORY_CODE_DUPLICATE' });
            }
            const category = {
                id: crypto.randomUUID(),
                parentId: asString(body.parentId) || null,
                code,
                name,
                managementType: asString(body.managementType) || 'CAPITAL_ASSET',
                defaultUsefulLifeYears: body.defaultUsefulLifeYears === undefined || body.defaultUsefulLifeYears === null || body.defaultUsefulLifeYears === ''
                    ? null : Number(body.defaultUsefulLifeYears),
                isActive: true,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            };
            categories.push(category);
            await persistData(CATEGORIES_FILE, categories);
            await appendAudit({ action: 'ASSET_CATEGORY_CREATED', entityType: 'AssetCategory', entityId: category.id, req, detail: { code } });
            return res.status(201).json({ success: true, data: category });
        } catch (err) {
            console.error('[ASSET_CATEGORY_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '분류 생성 중 오류가 발생했습니다.' });
        }
    });

    // ================= 공간 (계층 통합 파일) =================

    router.patch('/categories/:id', requireAdmin, async (req, res) => {
        try {
            const categories = load(CATEGORIES_FILE);
            const category = categories.find((c) => c.id === req.params.id && c.isActive);
            if (!category) return res.status(404).json({ success: false, error: '분류를 찾을 수 없습니다.' });
            const body = req.body || {};
            const name = body.name === undefined ? category.name : asString(body.name);
            const code = body.code === undefined ? category.code : asString(body.code);
            if (!name) return res.status(400).json({ success: false, error: '분류 이름을 입력해 주세요.' });
            if (!code) return res.status(400).json({ success: false, error: '분류 기호를 입력해 주세요.' });
            if (categories.some((c) => c.isActive && c.id !== category.id && asString(c.code).toLowerCase() === code.toLowerCase())) {
                return res.status(409).json({ success: false, error: '다른 분류가 쓰고 있는 기호입니다.', code: 'CATEGORY_CODE_DUPLICATE' });
            }
            Object.assign(category, { name, code, updatedAt: nowIso() });
            await persistData(CATEGORIES_FILE, categories);
            await appendAudit({ action: 'ASSET_CATEGORY_UPDATED', entityType: 'AssetCategory', entityId: category.id, req, detail: { code } });
            return res.json({ success: true, data: category });
        } catch (err) {
            console.error('[ASSET_CATEGORY_UPDATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '분류를 고치는 중 오류가 발생했습니다.' });
        }
    });

    router.delete('/categories/:id', requireAdmin, async (req, res) => {
        try {
            const categories = load(CATEGORIES_FILE);
            const category = categories.find((c) => c.id === req.params.id && c.isActive);
            if (!category) return res.status(404).json({ success: false, error: '분류를 찾을 수 없습니다.' });
            Object.assign(category, { isActive: false, updatedAt: nowIso() });
            await persistData(CATEGORIES_FILE, categories);
            const assets = load(ASSETS_FILE);
            const using = assets.filter((a) => a.isActive && a.categoryId === category.id);
            for (const asset of using) Object.assign(asset, { categoryId: null, updatedAt: nowIso() });
            if (using.length) await persistData(ASSETS_FILE, assets);
            await appendAudit({ action: 'ASSET_CATEGORY_DELETED', entityType: 'AssetCategory', entityId: category.id, req, detail: { code: category.code, clearedCount: using.length } });
            return res.json({ success: true, clearedCount: using.length });
        } catch (err) {
            console.error('[ASSET_CATEGORY_DELETE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '분류를 빼는 중 오류가 발생했습니다.' });
        }
    });

    router.get('/spaces', (req, res) => {
        const kind = asString(req.query.kind);
        const parentId = asString(req.query.parentId);
        const includeInactive = req.query.includeInactive === 'true';
        let spaces = load(SPACES_FILE);
        if (!includeInactive) spaces = spaces.filter((s) => s.isActive);
        if (kind) {
            if (!SPACE_KINDS.includes(kind)) return res.status(400).json({ success: false, error: '유효하지 않은 공간 종류(kind)입니다.' });
            spaces = spaces.filter((s) => s.kind === kind);
        }
        if (parentId) spaces = spaces.filter((s) => s.parentId === parentId);
        spaces.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name)));
        return res.json({ success: true, data: spaces, total: spaces.length });
    });

    router.get('/spaces/:id', (req, res) => {
        const space = load(SPACES_FILE).find((s) => s.id === req.params.id && s.isActive);
        if (!space) return res.status(404).json({ success: false, error: '공간을 찾을 수 없습니다.' });
        return res.json({ success: true, data: space });
    });

    router.post('/spaces', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const kind = asString(body.kind);
            const name = asString(body.name);
            const code = asString(body.code);
            if (!SPACE_KINDS.includes(kind)) return res.status(400).json({ success: false, error: '유효하지 않은 공간 종류(kind)입니다.' });
            if (!name) return res.status(400).json({ success: false, error: '공간명(name)은 필수입니다.' });
            if (!code) return res.status(400).json({ success: false, error: '공간 코드(code)는 필수입니다.' });
            const parentId = asString(body.parentId) || null;
            const spaces = load(SPACES_FILE);
            const expectedParentKind = SPACE_PARENT_KIND[kind];
            if (expectedParentKind === null) {
                if (parentId) return res.status(400).json({ success: false, error: '사업장(site)은 상위 공간을 가질 수 없습니다.' });
            } else {
                const parent = spaces.find((s) => s.id === parentId && s.kind === expectedParentKind && s.isActive);
                if (!parent) return res.status(400).json({ success: false, error: `상위 공간(${expectedParentKind})이 존재하지 않습니다.` });
            }
            if (spaces.some((s) => s.isActive && s.kind === kind && (s.parentId || null) === parentId && asString(s.code).toLowerCase() === code.toLowerCase())) {
                return res.status(409).json({ success: false, error: '동일 상위 공간에 이미 등록된 코드입니다.', code: 'SPACE_CODE_DUPLICATE' });
            }
            if (kind === 'floor') {
                const floorNumber = Number(body.floorNumber);
                if (!Number.isInteger(floorNumber)) return res.status(400).json({ success: false, error: '층(floorNumber)은 정수여야 합니다.' });
                if (spaces.some((s) => s.isActive && s.kind === 'floor' && s.parentId === parentId && s.floorNumber === floorNumber)) {
                    return res.status(409).json({ success: false, error: '동일 건물에 이미 등록된 층 번호입니다.', code: 'SPACE_FLOOR_DUPLICATE' });
                }
            }
            const space = {
                id: crypto.randomUUID(),
                kind,
                parentId,
                code,
                name,
                address: kind === 'site' ? (asString(body.address) || null) : null,
                floorNumber: kind === 'floor' ? Number(body.floorNumber) : null,
                roomNumber: kind === 'room' ? (asString(body.roomNumber) || code) : null,
                gridWidth: kind === 'room' ? (Number(body.gridWidth) || 60) : null,
                gridDepth: kind === 'room' ? (Number(body.gridDepth) || 40) : null,
                colorHex: kind === 'zone' ? (asString(body.colorHex) || '#3B82F6') : null,
                furnitureType: kind === 'furniture' ? (asString(body.furnitureType) || null) : null,
                zoneId: kind === 'furniture' ? (asString(body.zoneId) || null) : null,
                sortOrder: Number(body.sortOrder) || 0,
                isActive: true,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            };
            if (space.zoneId) {
                const zone = spaces.find((s) => s.id === space.zoneId && s.kind === 'zone' && s.isActive);
                if (!zone || zone.parentId !== parentId) {
                    return res.status(400).json({ success: false, error: '가구의 구역(zoneId)이 해당 사무실에 속하지 않습니다.' });
                }
            }
            spaces.push(space);
            await persistData(SPACES_FILE, spaces);
            await appendAudit({ action: 'ASSET_SPACE_CREATED', entityType: 'AssetSpace', entityId: space.id, req, detail: { kind, code } });
            return res.status(201).json({ success: true, data: space });
        } catch (err) {
            console.error('[ASSET_SPACE_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '공간 생성 중 오류가 발생했습니다.' });
        }
    });

    const newSpace = (kind, parentId, code, name, extra = {}) => ({
        id: crypto.randomUUID(), kind, parentId, code, name,
        address: null, floorNumber: null, roomNumber: null, gridWidth: null, gridDepth: null,
        colorHex: null, furnitureType: null, zoneId: null, sortOrder: 0, isActive: true,
        createdAt: nowIso(), updatedAt: nowIso(), ...extra,
    });

    function appendRoom(spaces, name, grid = DEFAULT_ROOM_GRID) {
        let floor = spaces.find((s) => s.isActive && s.kind === 'floor');
        if (!floor) {
            const site = newSpace('site', null, 'SITE-1', '기관');
            const building = newSpace('building', site.id, 'BLDG-1', '본관');
            floor = newSpace('floor', building.id, 'F1', '1층', { floorNumber: 1 });
            spaces.push(site, building, floor);
        }
        const codes = new Set(spaces.filter((s) => s.kind === 'room').map((s) => asString(s.code).toLowerCase()));
        let sequence = codes.size + 1;
        while (codes.has(`r${sequence}`)) sequence++;
        const code = `R${sequence}`;
        const room = newSpace('room', floor.id, code, name, { roomNumber: code, gridWidth: grid.width, gridDepth: grid.depth });
        spaces.push(room);
        return room;
    }

    router.post('/rooms', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const name = asString(body.name);
            if (!name) return res.status(400).json({ success: false, error: '사무실 이름을 입력해 주세요.' });
            const hasValue = (v) => v !== undefined && v !== null && v !== '';
            const gridWidth = hasValue(body.gridWidth) ? Number(body.gridWidth) : DEFAULT_ROOM_GRID.width;
            const gridDepth = hasValue(body.gridDepth) ? Number(body.gridDepth) : DEFAULT_ROOM_GRID.depth;
            const inLimit = (n) => Number.isInteger(n) && n >= ROOM_GRID_LIMIT.min && n <= ROOM_GRID_LIMIT.max;
            if (!inLimit(gridWidth) || !inLimit(gridDepth)) {
                return res.status(400).json({ success: false, error: `방 크기는 가로·세로 ${ROOM_GRID_LIMIT.min}~${ROOM_GRID_LIMIT.max}칸이어야 합니다.` });
            }
            const spaces = load(SPACES_FILE);
            if (spaces.some((s) => s.isActive && s.kind === 'room' && asString(s.name).toLowerCase() === name.toLowerCase())) {
                return res.status(409).json({ success: false, error: '같은 이름의 사무실이 이미 있습니다.', code: 'ROOM_NAME_DUPLICATE' });
            }
            const room = appendRoom(spaces, name, { width: gridWidth, depth: gridDepth });
            await persistData(SPACES_FILE, spaces);
            await appendAudit({ action: 'ASSET_SPACE_CREATED', entityType: 'AssetSpace', entityId: room.id, req, detail: { kind: 'room', code: room.code } });
            return res.status(201).json({ success: true, data: room });
        } catch (err) {
            console.error('[ASSET_ROOM_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '사무실 추가 중 오류가 발생했습니다.' });
        }
    });

    router.patch('/spaces/:id', requireAdmin, async (req, res) => {
        try {
            const spaces = load(SPACES_FILE);
            const space = spaces.find((s) => s.id === req.params.id && s.isActive);
            if (!space) return res.status(404).json({ success: false, error: '공간을 찾을 수 없습니다.' });
            const body = req.body || {};
            if (body.name !== undefined) space.name = asString(body.name) || space.name;
            if (body.sortOrder !== undefined) space.sortOrder = Number(body.sortOrder) || 0;
            if (body.address !== undefined && space.kind === 'site') space.address = asString(body.address) || null;
            if (body.colorHex !== undefined && space.kind === 'zone') space.colorHex = asString(body.colorHex) || space.colorHex;
            space.updatedAt = nowIso();
            await persistData(SPACES_FILE, spaces);
            await appendAudit({ action: 'ASSET_SPACE_UPDATED', entityType: 'AssetSpace', entityId: space.id, req, detail: { kind: space.kind, code: space.code } });
            return res.json({ success: true, data: space });
        } catch (err) {
            console.error('[ASSET_SPACE_UPDATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '공간 수정 중 오류가 발생했습니다.' });
        }
    });

    // 공간 소프트 삭제: 활성 하위 공간이 있으면 차단한다.
    router.delete('/spaces/:id', requireAdmin, async (req, res) => {
        try {
            const spaces = load(SPACES_FILE);
            const space = spaces.find((s) => s.id === req.params.id && s.isActive);
            if (!space) return res.status(404).json({ success: false, error: '공간을 찾을 수 없습니다.' });
            const hasActiveChild = spaces.some((s) => s.isActive && s.parentId === space.id);
            if (hasActiveChild) return res.status(409).json({ success: false, error: '활성 하위 공간이 있어 삭제할 수 없습니다.', code: 'SPACE_HAS_ACTIVE_CHILD' });
            space.isActive = false;
            space.updatedAt = nowIso();
            await persistData(SPACES_FILE, spaces);
            await appendAudit({ action: 'ASSET_SPACE_DELETED', entityType: 'AssetSpace', entityId: space.id, req, detail: { kind: space.kind, code: space.code } });
            return res.json({ success: true, data: { id: space.id, isActive: false } });
        } catch (err) {
            console.error('[ASSET_SPACE_DELETE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '공간 삭제 중 오류가 발생했습니다.' });
        }
    });

    // ================= 감사로그 (읽기 전용 — 쓰기 라우트 없음) =================

    router.get('/audit-logs', requireAdmin, (req, res) => {
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const entityId = asString(req.query.entityId);
        // Stage 3 필터: category는 JSON 이식의 감사 행에 별도 카테고리 컬럼이 없어
        // entityType과 동일 값으로 매핑한다 (예: Asset / InventoryCheck / DataImport).
        const action = asString(req.query.action);
        const entityType = asString(req.query.entityType) || asString(req.query.category);
        const actorId = asString(req.query.actorId);
        let logs = load(AUDIT_FILE);
        if (entityId) logs = logs.filter((l) => l.entityId === entityId);
        if (action) logs = logs.filter((l) => l.action === action);
        if (entityType) logs = logs.filter((l) => l.entityType === entityType);
        if (actorId) logs = logs.filter((l) => l.actorId === actorId);
        logs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        const sliced = logs.slice(0, limit);
        // 감사로그에는 개인정보 성격의 값이 없으나, 응답은 관리자 전용으로 제한한다.
        return res.json({ success: true, data: sliced, total: logs.length });
    });

    // ================= Stage 2: 배치도 (FloorPlans / Versions / Objects — 분리 확정, M-8) =================
    // 분리 근거: 게시본 1개·아카이브·복원(복사본 초안 생성)을 버전 단위로 추적해야 하고,
    // 객체는 버전별로 고정되어야 복원 시 과거 배치를 그대로 재현할 수 있다.
    // 겹침·이탈 검사는 utils/assetIsometric.ts의 AABB 로직을 서버 JS 미러로 수행한다.
    // 초안 저장 시에는 검사를 차단하지 않고, 게시 시에만 400으로 차단한다.

    function serializeFloorPlan(plan) {
        const versions = load(FLOOR_PLAN_VERSIONS_FILE).filter((v) => v.floorPlanId === plan.id)
            .sort((a, b) => a.versionNumber - b.versionNumber);
        const objects = load(FLOOR_PLAN_OBJECTS_FILE);
        const spaces = load(SPACES_FILE);
        const room = spaces.find((s) => s.id === plan.roomId) || null;
        return {
            ...plan,
            roomName: room ? room.name : null,
            versions: versions.map((v) => ({
                ...v,
                objects: objects.filter((o) => o.versionId === v.id),
            })),
        };
    }

    function getDraftVersion(plan) {
        return load(FLOOR_PLAN_VERSIONS_FILE)
            .filter((v) => v.floorPlanId === plan.id && v.status === 'DRAFT')
            .sort((a, b) => b.versionNumber - a.versionNumber)[0] || null;
    }

    function validateDraftObjects(rawObjects, roomId) {
        if (rawObjects === undefined || rawObjects === null) return { ok: true, value: null };
        if (!Array.isArray(rawObjects)) return { ok: false, error: 'objects는 배열이어야 합니다.' };
        const spaces = load(SPACES_FILE);
        const assets = load(ASSETS_FILE);
        const seenIds = new Set();
        const normalized = [];
        for (const raw of rawObjects) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return { ok: false, error: '배치 객체는 객체여야 합니다.' };
            }
            const objectType = asString(raw.objectType) || 'FURNITURE';
            if (!FLOOR_PLAN_OBJECT_TYPES.includes(objectType)) {
                return { ok: false, error: `유효하지 않은 배치 객체 종류(objectType)입니다: ${objectType}` };
            }
            const coordX = Number(raw.coordX);
            const coordY = Number(raw.coordY);
            const widthCells = Number(raw.widthCells);
            const depthCells = Number(raw.depthCells);
            const zLayer = raw.zLayer === undefined || raw.zLayer === null || raw.zLayer === '' ? 0 : Number(raw.zLayer);
            const rotationDeg = raw.rotationDeg === undefined || raw.rotationDeg === null || raw.rotationDeg === '' ? 0 : Number(raw.rotationDeg);
            if (!Number.isInteger(coordX) || coordX < 0 || !Number.isInteger(coordY) || coordY < 0) {
                return { ok: false, error: '배치 좌표(coordX·coordY)는 0 이상의 정수여야 합니다.' };
            }
            if (!Number.isInteger(widthCells) || widthCells < 1 || !Number.isInteger(depthCells) || depthCells < 1) {
                return { ok: false, error: '배치 크기(widthCells·depthCells)는 1 이상의 정수여야 합니다.' };
            }
            if (!Number.isInteger(zLayer) || zLayer < 0) {
                return { ok: false, error: '층(zLayer)은 0 이상의 정수여야 합니다.' };
            }
            if (!FLOOR_PLAN_ROTATIONS.includes(rotationDeg)) {
                return { ok: false, error: '회전(rotationDeg)은 0·90·180·270 중 하나여야 합니다.' };
            }
            const furnitureId = asString(raw.furnitureId) || null;
            if (furnitureId) {
                const furniture = spaces.find((s) => s.id === furnitureId && s.kind === 'furniture' && s.isActive);
                if (!furniture) return { ok: false, error: '존재하지 않는 가구(furnitureId)입니다.' };
                if (roomId && furniture.parentId !== roomId) {
                    return { ok: false, error: '가구가 해당 사무실에 속하지 않습니다.' };
                }
            }
            const assetId = asString(raw.assetId) || null;
            if (assetId) {
                const asset = assets.find((a) => a.id === assetId && a.isActive);
                if (!asset) return { ok: false, error: '존재하지 않는 자산(assetId)입니다.' };
            }
            const id = asString(raw.id) || crypto.randomUUID();
            if (seenIds.has(id)) return { ok: false, error: '배치 객체 ID가 중복되었습니다.' };
            seenIds.add(id);
            normalized.push({
                id,
                objectType,
                furnitureId,
                assetId,
                zoneId: asString(raw.zoneId) || null,
                label: asString(raw.label) || null,
                coordX, coordY, widthCells, depthCells, zLayer, rotationDeg,
                colorHex: asString(raw.colorHex) || null,
            });
        }
        return { ok: true, value: normalized };
    }

    async function replaceVersionObjects(versionId, normalizedObjects) {
        const all = load(FLOOR_PLAN_OBJECTS_FILE).filter((o) => o.versionId !== versionId);
        for (const o of normalizedObjects) all.push({ ...o, versionId, createdAt: nowIso() });
        await persistData(FLOOR_PLAN_OBJECTS_FILE, all);
    }

    async function publishVersion(plan, version, req) {
        // persist 전에 모든 검증을 마친다. 실패 시 어떤 파일도 바뀌지 않는다.
        if (version.status !== 'DRAFT') {
            return { error: { status: 409, body: { success: false, error: '초안(DRAFT) 상태인 버전만 게시할 수 있습니다.', code: 'VERSION_NOT_DRAFT' } } };
        }
        const objects = load(FLOOR_PLAN_OBJECTS_FILE).filter((o) => o.versionId === version.id);
        const boxes = objects.map((o) => ({
            id: o.id, coordX: o.coordX, coordY: o.coordY,
            widthCells: o.widthCells, depthCells: o.depthCells,
            zLayer: o.zLayer, rotationDeg: o.rotationDeg,
        }));
        const check = validateFloorPlanLayout(version.gridWidth, version.gridDepth, boxes);
        const duplicates = findDuplicateFurnitureIds(objects);
        const spaces = load(SPACES_FILE);
        const room = spaces.find((s) => s.id === plan.roomId && s.isActive) || null;
        const gridMismatch = room && room.gridWidth !== null && room.gridDepth !== null
            && (version.gridWidth > room.gridWidth || version.gridDepth > room.gridDepth);
        if (!check.valid || duplicates.length > 0 || gridMismatch) {
            return { error: { status: 400, body: {
                success: false, error: '배치도 검증에 실패해 게시할 수 없습니다.', code: 'LAYOUT_INVALID',
                detail: { outOfBoundsIds: check.outOfBoundsIds, collisionPairs: check.collisionPairs, duplicateFurnitureIds: duplicates, gridMismatch: Boolean(gridMismatch) },
            } } };
        }
        const versions = load(FLOOR_PLAN_VERSIONS_FILE);
        const previous = versions.find((v) => v.floorPlanId === plan.id && v.status === 'PUBLISHED' && v.id !== version.id) || null;
        const nextVersions = versions.map((v) => {
            if (previous && v.id === previous.id) return { ...v, status: 'ARCHIVED' };
            if (v.id === version.id) return { ...v, status: 'PUBLISHED', publishedBy: req.auth ? req.auth.id : null, publishedAt: nowIso() };
            return v;
        });
        await persistData(FLOOR_PLAN_VERSIONS_FILE, nextVersions);
        const plans = load(FLOOR_PLANS_FILE);
        const updatedPlan = plans.map((p) => (p.id === plan.id
            ? { ...p, publishedVersionId: version.id, latestDraftVersionId: null, updatedAt: nowIso() } : p));
        await persistData(FLOOR_PLANS_FILE, updatedPlan);
        await appendAudit({ action: 'FLOOR_PLAN_PUBLISHED', entityType: 'FloorPlan', entityId: plan.id, req, detail: { versionId: version.id, versionNumber: version.versionNumber, previousArchivedId: previous ? previous.id : null, objectCount: objects.length } });
        return { published: { ...version, status: 'PUBLISHED' }, previousArchivedId: previous ? previous.id : null };
    }

    // 사무실 배치(가구 놓기) — 화면에서는 "저장" 한 번이고, 내부에서는 새 배치도 버전을 만들어 바로 게시한다.
    // 가구마다 가구 공간(Asset_Spaces kind=furniture)을 하나씩 두어 비품의 위치(furnitureId)로 쓴다.
    function roomLayoutOf(room, req) {
        const plan = load(FLOOR_PLANS_FILE).find((p) => p.isActive && p.roomId === room.id) || null;
        const version = plan && plan.publishedVersionId
            ? load(FLOOR_PLAN_VERSIONS_FILE).find((v) => v.id === plan.publishedVersionId) || null
            : null;
        const furnitureById = new Map(load(SPACES_FILE).filter((s) => s.kind === 'furniture').map((s) => [s.id, s]));
        const objects = version
            ? load(FLOOR_PLAN_OBJECTS_FILE).filter((o) => o.versionId === version.id && o.objectType === 'FURNITURE')
            : [];
        const locations = load(LOCATIONS_FILE).filter((l) => l.roomId === room.id);
        const assetById = new Map(load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a)).map((a) => [a.id, a]));
        return {
            room: { id: room.id, name: room.name },
            gridWidth: version ? version.gridWidth : (room.gridWidth || DEFAULT_ROOM_GRID.width),
            gridDepth: version ? version.gridDepth : (room.gridDepth || DEFAULT_ROOM_GRID.depth),
            objects: objects.map((o) => ({
                id: o.id,
                furnitureId: o.furnitureId,
                kind: (furnitureById.get(o.furnitureId) || {}).furnitureType || UNKNOWN_FURNITURE_KIND,
                label: o.label || '',
                x: o.coordX, y: o.coordY, width: o.widthCells, depth: o.depthCells, rotation: o.rotationDeg,
                level: LAYOUT_LEVELS[o.zLayer] || LAYOUT_LEVELS[0],
                userId: (furnitureById.get(o.furnitureId) || {}).seatUserId || null,
            })),
            assets: locations.filter((l) => assetById.has(l.assetId)).map((l) => {
                const asset = assetById.get(l.assetId);
                return { id: asset.id, name: asset.name, assetNumber: asset.assetNumber, furnitureId: l.furnitureId || null, shelfSlot: l.shelfSlot || null };
            }),
            people: objects.map((o) => (furnitureById.get(o.furnitureId) || {}).seatUserId).filter(Boolean).flatMap((userId) => {
                const user = activeUsers().find((u) => String(u.id) === userId);
                return user ? [{ userId, name: user.name, avatar: avatars()[userId] || null }] : [];
            }),
        };
    }

    const activeUsers = () => getData('Users', []).filter((u) => u && (u.status || 'active') === 'active');
    const avatars = () => {
        const saved = getData(AVATARS_FILE, {});
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    };

    router.get('/avatars/me', (req, res) => res.json({ success: true, data: avatars()[String(req.auth.id)] || null }));

    router.put('/avatars/me', async (req, res) => {
        try {
            const avatar = (req.body || {}).avatar;
            const parts = avatar && typeof avatar === 'object' && !Array.isArray(avatar) ? Object.entries(avatar) : null;
            if (!parts || parts.length > MAX_AVATAR_PARTS || !parts.every(([part, choice]) => AVATAR_PART_NAME.test(part) && typeof choice === 'string' && AVATAR_CHOICE.test(choice))) {
                return res.status(400).json({ success: false, error: '캐릭터 정보가 올바르지 않습니다.' });
            }
            await persistData(AVATARS_FILE, { ...avatars(), [String(req.auth.id)]: Object.fromEntries(parts) });
            return res.json({ success: true, data: Object.fromEntries(parts) });
        } catch (err) {
            console.error('[AVATAR_SAVE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '캐릭터를 저장하는 중 오류가 발생했습니다.' });
        }
    });

    router.get('/rooms/:id/layout', (req, res) => {
        const room = load(SPACES_FILE).find((s) => s.id === req.params.id && s.kind === 'room' && s.isActive);
        if (!room) return res.status(404).json({ success: false, error: '사무실을 찾을 수 없습니다.' });
        return res.json({ success: true, data: roomLayoutOf(room, req) });
    });

    router.put('/rooms/:id/layout', requireAdmin, async (req, res) => {
        try {
            const spaces = load(SPACES_FILE);
            const room = spaces.find((s) => s.id === req.params.id && s.kind === 'room' && s.isActive);
            if (!room) return res.status(404).json({ success: false, error: '사무실을 찾을 수 없습니다.' });
            const body = req.body || {};
            const gridWidth = Number(body.gridWidth);
            const gridDepth = Number(body.gridDepth);
            const inLimit = (n) => Number.isInteger(n) && n >= ROOM_GRID_LIMIT.min && n <= ROOM_GRID_LIMIT.max;
            if (!inLimit(gridWidth) || !inLimit(gridDepth)) {
                return res.status(400).json({ success: false, error: `방 크기는 가로·세로 ${ROOM_GRID_LIMIT.min}~${ROOM_GRID_LIMIT.max}칸이어야 합니다.` });
            }
            if (!Array.isArray(body.objects) || body.objects.length > MAX_LAYOUT_OBJECTS) {
                return res.status(400).json({ success: false, error: `가구는 한 사무실에 ${MAX_LAYOUT_OBJECTS}개까지 놓을 수 있습니다.` });
            }
            const objects = [];
            for (const raw of body.objects) {
                const object = {
                    id: asString(raw && raw.id) || crypto.randomUUID(),
                    furnitureId: asString(raw && raw.furnitureId) || null,
                    kind: asString(raw && raw.kind) || UNKNOWN_FURNITURE_KIND,
                    label: asString(raw && raw.label),
                    x: Number(raw && raw.x), y: Number(raw && raw.y),
                    width: Number(raw && raw.width), depth: Number(raw && raw.depth),
                    rotation: Number(raw && raw.rotation) || 0,
                    zLayer: LAYOUT_LEVELS.indexOf(asString(raw && raw.level) || LAYOUT_LEVELS[0]),
                    userId: asString(raw && raw.userId) || null,
                };
                if (!object.label) return res.status(400).json({ success: false, error: '이름이 없는 가구가 있습니다. 가구 이름을 입력해 주세요.' });
                const wholeNumbers = [object.x, object.y, object.width, object.depth].every(Number.isInteger);
                if (!wholeNumbers || object.width < 1 || object.depth < 1 || object.zLayer < 0 || !FLOOR_PLAN_ROTATIONS.includes(object.rotation) || objects.some((o) => o.id === object.id)) {
                    return res.status(400).json({ success: false, error: '가구 위치 정보가 올바르지 않습니다.' });
                }
                objects.push(object);
            }
            const seatOwners = objects.map((o) => o.userId).filter(Boolean);
            if (new Set(seatOwners).size !== seatOwners.length) {
                return res.status(400).json({ success: false, error: '한 사람을 두 자리의 주인으로 지정할 수 없습니다.' });
            }
            if (!seatOwners.every((userId) => activeUsers().some((u) => String(u.id) === userId))) {
                return res.status(400).json({ success: false, error: '자리 주인은 재직 중인 직원만 지정할 수 있습니다.' });
            }
            const layoutCheck = validateFloorPlanLayout(gridWidth, gridDepth, objects.map((o) => ({
                id: o.id, coordX: o.x, coordY: o.y, widthCells: o.width, depthCells: o.depth, zLayer: o.zLayer, rotationDeg: o.rotation,
            })));
            if (!layoutCheck.valid) {
                return res.status(400).json({
                    success: false, error: '같은 높이에 놓인 가구가 서로 겹치거나 방 밖으로 나가 있어 저장하지 않았습니다.', code: 'LAYOUT_INVALID',
                    detail: { outOfBoundsIds: layoutCheck.outOfBoundsIds, collisionPairs: layoutCheck.collisionPairs },
                });
            }

            const roomFurniture = spaces.filter((s) => s.kind === 'furniture' && s.parentId === room.id);
            const activeFurniture = new Map(roomFurniture.filter((s) => s.isActive).map((s) => [s.id, s]));
            const usedCodes = new Set(roomFurniture.map((s) => asString(s.code).toLowerCase()));
            const keptIds = new Set();
            let sequence = usedCodes.size;
            for (const object of objects) {
                let furniture = keptIds.has(object.furnitureId) ? null : activeFurniture.get(object.furnitureId);
                if (furniture) {
                    Object.assign(furniture, { name: object.label, furnitureType: object.kind, seatUserId: object.userId, updatedAt: nowIso() });
                } else {
                    do { sequence++; } while (usedCodes.has(`fn${sequence}`));
                    furniture = newSpace('furniture', room.id, `FN${sequence}`, object.label, { furnitureType: object.kind, seatUserId: object.userId });
                    usedCodes.add(furniture.code.toLowerCase());
                    spaces.push(furniture);
                    object.furnitureId = furniture.id;
                }
                keptIds.add(furniture.id);
            }
            const removedIds = new Set([...activeFurniture.keys()].filter((id) => !keptIds.has(id)));
            for (const space of spaces) {
                if (removedIds.has(space.id)) Object.assign(space, { isActive: false, updatedAt: nowIso() });
            }
            for (const space of spaces) {
                if (space.kind === 'furniture' && space.parentId !== room.id && seatOwners.includes(space.seatUserId)) Object.assign(space, { seatUserId: null, updatedAt: nowIso() });
            }
            Object.assign(room, { gridWidth, gridDepth, updatedAt: nowIso() });
            await persistData(SPACES_FILE, spaces);
            if (removedIds.size) {
                await persistData(LOCATIONS_FILE, load(LOCATIONS_FILE).map((l) => (removedIds.has(l.furnitureId) ? { ...l, furnitureId: null, updatedAt: nowIso() } : l)));
            }

            const plans = load(FLOOR_PLANS_FILE);
            let plan = plans.find((p) => p.isActive && p.roomId === room.id);
            if (!plan) {
                plan = {
                    id: crypto.randomUUID(), roomId: room.id, name: `${room.name} 배치도`,
                    publishedVersionId: null, latestDraftVersionId: null, isActive: true,
                    createdBy: req.auth ? req.auth.id : null, createdAt: nowIso(), updatedAt: nowIso(),
                };
                await persistData(FLOOR_PLANS_FILE, [...plans, plan]);
            }
            const versions = load(FLOOR_PLAN_VERSIONS_FILE);
            const version = {
                id: crypto.randomUUID(), floorPlanId: plan.id,
                versionNumber: versions.filter((v) => v.floorPlanId === plan.id).reduce((m, v) => Math.max(m, v.versionNumber || 0), 0) + 1,
                status: 'DRAFT', gridWidth, gridDepth, changeSummary: null,
                createdBy: req.auth ? req.auth.id : null, publishedBy: null, publishedAt: null, createdAt: nowIso(),
            };
            await persistData(FLOOR_PLAN_VERSIONS_FILE, [...versions, version]);
            await replaceVersionObjects(version.id, objects.map((o) => ({
                id: o.id, objectType: 'FURNITURE', furnitureId: o.furnitureId, assetId: null, zoneId: null, label: o.label,
                coordX: o.x, coordY: o.y, widthCells: o.width, depthCells: o.depth, zLayer: o.zLayer, rotationDeg: o.rotation, colorHex: null,
            })));
            const published = await publishVersion(plan, version, req);
            if (published.error) return res.status(published.error.status).json(published.error.body);
            return res.json({ success: true, data: roomLayoutOf(room, req) });
        } catch (err) {
            console.error('[ROOM_LAYOUT_SAVE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '사무실 배치를 저장하는 중 오류가 발생했습니다.' });
        }
    });

    router.get('/floor-plans', (req, res) => {
        const roomId = asString(req.query.roomId);
        let plans = load(FLOOR_PLANS_FILE).filter((p) => p.isActive);
        if (roomId) plans = plans.filter((p) => p.roomId === roomId);
        return res.json({ success: true, data: plans.map(serializeFloorPlan), total: plans.length });
    });

    router.post('/floor-plans', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const roomId = asString(body.roomId);
            if (!roomId) return res.status(400).json({ success: false, error: '사무실(roomId)은 필수입니다.' });
            const room = load(SPACES_FILE).find((s) => s.id === roomId && s.kind === 'room' && s.isActive);
            if (!room) return res.status(400).json({ success: false, error: '존재하지 않는 사무실(roomId)입니다.' });
            if (load(FLOOR_PLANS_FILE).some((p) => p.isActive && p.roomId === roomId)) {
                return res.status(409).json({ success: false, error: '해당 사무실에 이미 배치도가 있습니다.', code: 'FLOOR_PLAN_EXISTS' });
            }
            const plan = {
                id: crypto.randomUUID(),
                roomId,
                name: asString(body.name) || `${room.name} 배치도`,
                publishedVersionId: null,
                latestDraftVersionId: null,
                isActive: true,
                createdBy: req.auth ? req.auth.id : null,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            };
            // 객체 검증은 persist 전에 마친다 (무효 객체로 계획이 남지 않게 한다).
            const objectCheck = validateDraftObjects(body.objects, roomId);
            if (!objectCheck.ok) return res.status(400).json({ success: false, error: objectCheck.error });
            const version = {
                id: crypto.randomUUID(),
                floorPlanId: plan.id,
                versionNumber: 1,
                status: 'DRAFT',
                gridWidth: room.gridWidth || 60,
                gridDepth: room.gridDepth || 40,
                changeSummary: asString(body.changeSummary) || null,
                createdBy: req.auth ? req.auth.id : null,
                publishedBy: null,
                publishedAt: null,
                createdAt: nowIso(),
            };
            plan.latestDraftVersionId = version.id;
            const plans = load(FLOOR_PLANS_FILE);
            plans.push(plan);
            await persistData(FLOOR_PLANS_FILE, plans);
            const versions = load(FLOOR_PLAN_VERSIONS_FILE);
            versions.push(version);
            await persistData(FLOOR_PLAN_VERSIONS_FILE, versions);
            if (objectCheck.value) await replaceVersionObjects(version.id, objectCheck.value);
            await appendAudit({ action: 'FLOOR_PLAN_CREATED', entityType: 'FloorPlan', entityId: plan.id, req, detail: { roomId } });
            return res.status(201).json({ success: true, data: serializeFloorPlan(plan) });
        } catch (err) {
            console.error('[FLOOR_PLAN_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 생성 중 오류가 발생했습니다.' });
        }
    });

    router.get('/floor-plans/:id/published', (req, res) => {
        const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
        if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
        if (!plan.publishedVersionId) return res.status(404).json({ success: false, error: '게시된 배치도 버전이 없습니다.' });
        const version = load(FLOOR_PLAN_VERSIONS_FILE).find((v) => v.id === plan.publishedVersionId) || null;
        if (!version) return res.status(404).json({ success: false, error: '게시된 배치도 버전을 찾을 수 없습니다.' });
        return res.json({ success: true, data: { ...version, objects: load(FLOOR_PLAN_OBJECTS_FILE).filter((o) => o.versionId === version.id) } });
    });

    router.get('/floor-plans/:id', (req, res) => {
        const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
        if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
        return res.json({ success: true, data: serializeFloorPlan(plan) });
    });

    router.put('/floor-plans/:id/draft', requireAdmin, async (req, res) => {
        try {
            const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
            const body = req.body || {};
            const objectCheck = validateDraftObjects(body.objects, plan.roomId);
            if (!objectCheck.ok) return res.status(400).json({ success: false, error: objectCheck.error });
            let version = getDraftVersion(plan);
            const versions = load(FLOOR_PLAN_VERSIONS_FILE);
            if (!version) {
                const maxNumber = versions.filter((v) => v.floorPlanId === plan.id)
                    .reduce((m, v) => Math.max(m, v.versionNumber || 0), 0);
                version = {
                    id: crypto.randomUUID(),
                    floorPlanId: plan.id,
                    versionNumber: maxNumber + 1,
                    status: 'DRAFT',
                    gridWidth: Number(body.gridWidth) || null,
                    gridDepth: Number(body.gridDepth) || null,
                    changeSummary: asString(body.changeSummary) || null,
                    createdBy: req.auth ? req.auth.id : null,
                    publishedBy: null,
                    publishedAt: null,
                    createdAt: nowIso(),
                };
                const room = load(SPACES_FILE).find((s) => s.id === plan.roomId) || null;
                if (!version.gridWidth) version.gridWidth = room ? (room.gridWidth || 60) : 60;
                if (!version.gridDepth) version.gridDepth = room ? (room.gridDepth || 40) : 40;
                versions.push(version);
                await persistData(FLOOR_PLAN_VERSIONS_FILE, versions);
            } else {
                // 기존 초안의 격자·요약만 갱신한다 (버전 번호는 유지).
                const nextVersions = versions.map((v) => (v.id === version.id ? {
                    ...v,
                    gridWidth: body.gridWidth !== undefined ? Number(body.gridWidth) : v.gridWidth,
                    gridDepth: body.gridDepth !== undefined ? Number(body.gridDepth) : v.gridDepth,
                    changeSummary: body.changeSummary !== undefined ? (asString(body.changeSummary) || null) : v.changeSummary,
                } : v));
                await persistData(FLOOR_PLAN_VERSIONS_FILE, nextVersions);
                version = nextVersions.find((v) => v.id === version.id);
            }
            if (objectCheck.value) await replaceVersionObjects(version.id, objectCheck.value);
            const plans = load(FLOOR_PLANS_FILE).map((p) => (p.id === plan.id
                ? { ...p, latestDraftVersionId: version.id, updatedAt: nowIso() } : p));
            await persistData(FLOOR_PLANS_FILE, plans);
            await appendAudit({ action: 'FLOOR_PLAN_DRAFT_SAVED', entityType: 'FloorPlan', entityId: plan.id, req, detail: { versionId: version.id, versionNumber: version.versionNumber } });
            return res.json({ success: true, data: serializeFloorPlan({ ...plan, latestDraftVersionId: version.id }) });
        } catch (err) {
            console.error('[FLOOR_PLAN_DRAFT_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 초안 저장 중 오류가 발생했습니다.' });
        }
    });

    router.post('/floor-plans/:id/publish', requireAdmin, async (req, res) => {
        try {
            const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
            const versionId = asString((req.body || {}).versionId) || null;
            const version = versionId
                ? load(FLOOR_PLAN_VERSIONS_FILE).find((v) => v.id === versionId && v.floorPlanId === plan.id)
                : getDraftVersion(plan);
            if (!version) return res.status(404).json({ success: false, error: '게시할 초안 버전을 찾을 수 없습니다.' });
            const result = await publishVersion(plan, version, req);
            if (result.error) return res.status(result.error.status).json(result.error.body);
            return res.json({ success: true, data: { planId: plan.id, publishedVersionId: version.id, previousArchivedId: result.previousArchivedId } });
        } catch (err) {
            console.error('[FLOOR_PLAN_PUBLISH_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 게시 중 오류가 발생했습니다.' });
        }
    });

    router.post('/floor-plans/:id/versions/:versionId/publish', requireAdmin, async (req, res) => {
        try {
            const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
            const version = load(FLOOR_PLAN_VERSIONS_FILE).find((v) => v.id === req.params.versionId && v.floorPlanId === plan.id);
            if (!version) return res.status(404).json({ success: false, error: '배치도 버전을 찾을 수 없습니다.' });
            const result = await publishVersion(plan, version, req);
            if (result.error) return res.status(result.error.status).json(result.error.body);
            return res.json({ success: true, data: { planId: plan.id, publishedVersionId: version.id, previousArchivedId: result.previousArchivedId } });
        } catch (err) {
            console.error('[FLOOR_PLAN_VERSION_PUBLISH_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 버전 게시 중 오류가 발생했습니다.' });
        }
    });

    // 복원: 아카이브(ARCHIVED) 버전을 그대로 다시 게시하지 않고, 그 배치·격자를 복사한
    // 새 초안(DRAFT)으로 되돌린다. 복원본은 편집·검증 후 게시 절차를 다시 밟는다.
    router.post('/floor-plans/:id/restore', requireAdmin, async (req, res) => {
        try {
            const plan = load(FLOOR_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
            const versionId = asString((req.body || {}).versionId) || null;
            const archived = load(FLOOR_PLAN_VERSIONS_FILE)
                .filter((v) => v.floorPlanId === plan.id && v.status === 'ARCHIVED')
                .sort((a, b) => b.versionNumber - a.versionNumber);
            const source = versionId ? archived.find((v) => v.id === versionId) : archived[0];
            if (!source) return res.status(404).json({ success: false, error: '복원할 아카이브 버전을 찾을 수 없습니다.' });
            const versions = load(FLOOR_PLAN_VERSIONS_FILE);
            const maxNumber = versions.filter((v) => v.floorPlanId === plan.id)
                .reduce((m, v) => Math.max(m, v.versionNumber || 0), 0);
            const draft = {
                id: crypto.randomUUID(),
                floorPlanId: plan.id,
                versionNumber: maxNumber + 1,
                status: 'DRAFT',
                gridWidth: source.gridWidth,
                gridDepth: source.gridDepth,
                changeSummary: `복원: v${source.versionNumber} 복사본`,
                createdBy: req.auth ? req.auth.id : null,
                publishedBy: null,
                publishedAt: null,
                createdAt: nowIso(),
            };
            versions.push(draft);
            await persistData(FLOOR_PLAN_VERSIONS_FILE, versions);
            const sourceObjects = load(FLOOR_PLAN_OBJECTS_FILE).filter((o) => o.versionId === source.id);
            await replaceVersionObjects(draft.id, sourceObjects.map((o) => ({ ...o, id: crypto.randomUUID() })));
            const plans = load(FLOOR_PLANS_FILE).map((p) => (p.id === plan.id
                ? { ...p, latestDraftVersionId: draft.id, updatedAt: nowIso() } : p));
            await persistData(FLOOR_PLANS_FILE, plans);
            await appendAudit({ action: 'FLOOR_PLAN_RESTORED', entityType: 'FloorPlan', entityId: plan.id, req, detail: { sourceVersionId: source.id, sourceVersionNumber: source.versionNumber, draftVersionId: draft.id, draftVersionNumber: draft.versionNumber } });
            return res.json({ success: true, data: serializeFloorPlan({ ...plan, latestDraftVersionId: draft.id }) });
        } catch (err) {
            console.error('[FLOOR_PLAN_RESTORE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 복원 중 오류가 발생했습니다.' });
        }
    });

    router.delete('/floor-plans/:id', requireAdmin, async (req, res) => {
        try {
            const plans = load(FLOOR_PLANS_FILE);
            const plan = plans.find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '배치도를 찾을 수 없습니다.' });
            plan.isActive = false;
            plan.updatedAt = nowIso();
            await persistData(FLOOR_PLANS_FILE, plans);
            await appendAudit({ action: 'FLOOR_PLAN_DELETED', entityType: 'FloorPlan', entityId: plan.id, req, detail: {} });
            return res.json({ success: true, data: { id: plan.id, isActive: false } });
        } catch (err) {
            console.error('[FLOOR_PLAN_DELETE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '배치도 삭제 중 오류가 발생했습니다.' });
        }
    });

    // ================= Stage 2: QR (Asset_QrCodes) =================
    // 자산당 유효 QR 1개 (ACTIVE·DAMAGED_REPORTED)를 저장 전 코드 검사로 유지한다.
    // 재발급 시 기존 유효 QR은 전부 REVOKED로 남기고(replacedByQrId 연결), 새 QR을 만든다.
    // 공개 토큰은 내부 ID와 무관한 base64url 난수 24자이며, 자산 정보를 포함하지 않는다.

    function generateQrToken() {
        return crypto.randomBytes(18).toString('base64url');
    }

    function serializeQr(q) {
        // 인증 호출자에게도 토큰 자체는 공개 식별자이므로 포함한다 (시리얼·취득가는 이 파일에 없음).
        return { ...q };
    }

    async function issueQrForAsset(asset, req, reason) {
        const qrs = load(QR_CODES_FILE);
        const newId = crypto.randomUUID();
        let token = generateQrToken();
        for (let i = 0; i < 5; i++) {
            if (!qrs.some((q) => q.publicToken === token)) break;
            token = generateQrToken();
        }
        const maxVersion = qrs.filter((q) => q.assetId === asset.id)
            .reduce((m, q) => Math.max(m, q.tokenVersion || 0), 0);
        const revokedIds = [];
        const nextQrs = qrs.map((q) => {
            if (q.assetId === asset.id && (q.status === 'ACTIVE' || q.status === 'DAMAGED_REPORTED')) {
                revokedIds.push(q.id);
                return { ...q, status: 'REVOKED', revokedBy: req.auth ? req.auth.id : null, revokedAt: nowIso(), revokeReason: reason || 'REISSUE', replacedByQrId: newId };
            }
            return q;
        });
        const created = {
            id: newId,
            assetId: asset.id,
            publicToken: token,
            tokenVersion: maxVersion + 1,
            status: 'ACTIVE',
            issuedBy: req.auth ? req.auth.id : null,
            issuedAt: nowIso(),
            revokedBy: null,
            revokedAt: null,
            revokeReason: null,
            replacedByQrId: null,
        };
        nextQrs.push(created);
        await persistData(QR_CODES_FILE, nextQrs);
        await appendAudit({ action: reason === 'REISSUE' ? 'QR_REISSUED' : 'QR_ISSUED', entityType: 'QrCode', entityId: created.id, req, detail: { assetId: asset.id, assetNumber: asset.assetNumber, tokenVersion: created.tokenVersion, revokedCount: revokedIds.length } });
        return { created, revokedCount: revokedIds.length, revokedIds };
    }

    router.get('/assets/:id/qr-codes', (req, res) => {
        const asset = load(ASSETS_FILE).find((a) => a.id === req.params.id && a.isActive);
        if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
        if (!inTeamScope(req, asset)) return res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' });
        const qrs = load(QR_CODES_FILE).filter((q) => q.assetId === asset.id)
            .sort((a, b) => (b.tokenVersion || 0) - (a.tokenVersion || 0));
        return res.json({ success: true, data: qrs.map(serializeQr), total: qrs.length });
    });

    async function handleIssueQr(req, res, reason) {
        try {
            const asset = load(ASSETS_FILE).find((a) => a.id === req.params.id && a.isActive);
            if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
            const result = await issueQrForAsset(asset, req, reason);
            return res.status(201).json({ success: true, data: serializeQr(result.created), revokedCount: result.revokedCount });
        } catch (err) {
            console.error('[QR_ISSUE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: 'QR 발급 중 오류가 발생했습니다.' });
        }
    }

    const isValidQr = (q) => q.status === 'ACTIVE' || q.status === 'DAMAGED_REPORTED';

    function newQrRow(owner, takenTokens, req, issuedAt) {
        let token = generateQrToken();
        while (takenTokens.has(token)) token = generateQrToken();
        takenTokens.add(token);
        return {
            id: crypto.randomUUID(), assetId: null, tokenVersion: 1, ...owner, publicToken: token,
            status: 'ACTIVE', issuedBy: req.auth ? req.auth.id : null, issuedAt,
            revokedBy: null, revokedAt: null, revokeReason: null, replacedByQrId: null,
        };
    }

    function placeOf(location, spaces) {
        const spaceOf = (id, kind) => (id ? spaces.find((s) => s.id === id && s.kind === kind) || null : null);
        const room = spaceOf(location && location.roomId, 'room');
        const furniture = spaceOf(location && location.furnitureId, 'furniture');
        return {
            roomId: room ? room.id : null, roomName: room ? room.name : null,
            furnitureId: furniture ? furniture.id : null, furnitureName: furniture ? furniture.name : null,
            shelfSlot: (location && location.shelfSlot) || null,
        };
    }

    function furnitureHoldingAssets(req) {
        const visible = new Map(load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a)).map((a) => [a.id, a]));
        const held = load(LOCATIONS_FILE).filter((l) => l.furnitureId && visible.has(l.assetId));
        return load(SPACES_FILE).filter((s) => s.kind === 'furniture' && s.isActive).flatMap((furniture) => {
            const items = held.filter((l) => l.furnitureId === furniture.id).map((l) => {
                const asset = visible.get(l.assetId);
                return { id: asset.id, name: asset.name, assetNumber: asset.assetNumber, shelfSlot: l.shelfSlot || null };
            });
            return items.length ? [{ furniture, items }] : [];
        });
    }

    const awaitsCheck = (target, checks) => {
        const check = checks.find((c) => c.targetId === target.id);
        return !check || check.processStatus === 'RECHECK_REQUESTED';
    };

    const surveysInProgress = () => load(INVENTORY_PLANS_FILE).filter((plan) => plan.isActive && plan.status === 'IN_PROGRESS');

    const inventorySettings = () => ({ allStaffCanSubmit: getData(SETTINGS_FILE, {}).allStaffCanSubmit === true });

    const canSubmitInventory = (req) => isAdmin(req) || isManager(req) || hasAuditFlag(req) || inventorySettings().allStaffCanSubmit;

    router.get('/inventory-settings', (req, res) => res.json({ success: true, data: { ...inventorySettings(), canSubmit: canSubmitInventory(req) } }));

    router.put('/inventory-settings', requireAdmin, async (req, res) => {
        try {
            const allStaffCanSubmit = (req.body || {}).allStaffCanSubmit;
            if (typeof allStaffCanSubmit !== 'boolean') return res.status(400).json({ success: false, error: '설정 값이 올바르지 않습니다.' });
            await persistData(SETTINGS_FILE, { ...getData(SETTINGS_FILE, {}), allStaffCanSubmit });
            await appendAudit({ action: 'INVENTORY_SETTINGS_CHANGED', entityType: 'Settings', entityId: null, req, detail: { allStaffCanSubmit } });
            return res.json({ success: true, data: { ...inventorySettings(), canSubmit: canSubmitInventory(req) } });
        } catch (err) {
            console.error('[INVENTORY_SETTINGS_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '설정을 저장하는 중 오류가 발생했습니다.' });
        }
    });

    router.get('/place-qr', (req, res) => {
        const spaces = load(SPACES_FILE);
        const qrs = load(QR_CODES_FILE).filter(isValidQr);
        const data = furnitureHoldingAssets(req).map(({ furniture, items }) => {
            const place = placeOf({ roomId: furniture.parentId, furnitureId: furniture.id }, spaces);
            const qr = qrs.find((q) => q.furnitureId === furniture.id);
            return { furnitureId: furniture.id, name: furniture.name, roomId: place.roomId, roomName: place.roomName, assetCount: items.length, publicToken: qr ? qr.publicToken : null };
        });
        return res.json({ success: true, data, total: data.length });
    });

    router.post('/place-qr/issue-missing', requireAdmin, async (req, res) => {
        try {
            const qrs = load(QR_CODES_FILE);
            const covered = new Set(qrs.filter(isValidQr).map((q) => q.furnitureId).filter(Boolean));
            const tokens = new Set(qrs.map((q) => q.publicToken));
            const now = nowIso();
            const issued = furnitureHoldingAssets(req).filter(({ furniture }) => !covered.has(furniture.id))
                .map(({ furniture }) => newQrRow({ furnitureId: furniture.id }, tokens, req, now));
            if (issued.length) {
                await persistData(QR_CODES_FILE, [...qrs, ...issued]);
                await appendAudit({ action: 'PLACE_QR_ISSUED', entityType: 'QrCode', entityId: null, req, detail: { issuedCount: issued.length } });
            }
            return res.json({ success: true, issuedCount: issued.length });
        } catch (err) {
            console.error('[PLACE_QR_ISSUE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '보관함 QR 발급 중 오류가 발생했습니다.' });
        }
    });

    router.post('/place-qr/:furnitureId/reissue', requireAdmin, async (req, res) => {
        try {
            const furniture = load(SPACES_FILE).find((s) => s.id === req.params.furnitureId && s.kind === 'furniture' && s.isActive);
            if (!furniture) return res.status(404).json({ success: false, error: '가구를 찾을 수 없습니다.' });
            const qrs = load(QR_CODES_FILE);
            const now = nowIso();
            const created = newQrRow({
                furnitureId: furniture.id,
                tokenVersion: qrs.filter((q) => q.furnitureId === furniture.id).reduce((m, q) => Math.max(m, q.tokenVersion || 0), 0) + 1,
            }, new Set(qrs.map((q) => q.publicToken)), req, now);
            const replaced = qrs.map((q) => (q.furnitureId === furniture.id && isValidQr(q)
                ? { ...q, status: 'REVOKED', revokedBy: req.auth ? req.auth.id : null, revokedAt: now, revokeReason: 'REISSUE', replacedByQrId: created.id }
                : q));
            await persistData(QR_CODES_FILE, [...replaced, created]);
            await appendAudit({ action: 'PLACE_QR_REISSUED', entityType: 'QrCode', entityId: created.id, req, detail: { furnitureId: furniture.id, tokenVersion: created.tokenVersion } });
            return res.json({ success: true, data: serializeQr(created) });
        } catch (err) {
            console.error('[PLACE_QR_REISSUE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '보관함 QR을 새로 만드는 중 오류가 발생했습니다.' });
        }
    });

    function scannedPlace(qr, req) {
        const spaces = load(SPACES_FILE);
        const furniture = spaces.find((s) => s.id === qr.furnitureId && s.kind === 'furniture' && s.isActive);
        if (!furniture) return null;
        const held = furnitureHoldingAssets(req).find((entry) => entry.furniture.id === furniture.id);
        const items = held ? held.items : [];
        const heldIds = new Set(items.map((item) => item.id));
        const targets = load(INVENTORY_TARGETS_FILE);
        const checks = load(INVENTORY_CHECKS_FILE);
        const surveys = surveysInProgress().flatMap((plan) => {
            const heldTargets = targets.filter((t) => t.planId === plan.id && heldIds.has(t.assetId));
            if (!heldTargets.length) return [];
            const waiting = heldTargets.filter((t) => awaitsCheck(t, checks));
            return [{
                planId: plan.id, planName: plan.name,
                waitingAssetIds: waiting.map((t) => t.assetId),
                results: Object.fromEntries(heldTargets.filter((t) => !waiting.includes(t)).map((t) => [t.assetId, checks.find((c) => c.targetId === t.id).resultStatus])),
            }];
        });
        return {
            kind: 'place',
            place: placeOf({ roomId: furniture.parentId, furnitureId: furniture.id }, spaces),
            items, surveys, canSubmit: canSubmitInventory(req),
        };
    }

    router.get('/qr-codes/active', (req, res) => {
        const visibleAssetIds = new Set(load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a)).map((a) => a.id));
        const qrs = load(QR_CODES_FILE).filter((q) => isValidQr(q) && visibleAssetIds.has(q.assetId));
        return res.json({ success: true, data: qrs.map(serializeQr), total: qrs.length });
    });

    router.post('/qr-codes/issue-missing', requireAdmin, async (req, res) => {
        try {
            const qrs = load(QR_CODES_FILE);
            const covered = new Set(qrs.filter(isValidQr).map((q) => q.assetId));
            const tokens = new Set(qrs.map((q) => q.publicToken));
            const now = nowIso();
            const issued = load(ASSETS_FILE).filter((a) => a.isActive && !covered.has(a.id)).map((asset) => newQrRow({
                assetId: asset.id,
                tokenVersion: qrs.filter((q) => q.assetId === asset.id).reduce((m, q) => Math.max(m, q.tokenVersion || 0), 0) + 1,
            }, tokens, req, now));
            if (issued.length) {
                await persistData(QR_CODES_FILE, [...qrs, ...issued]);
                await appendAudit({ action: 'QR_BULK_ISSUED', entityType: 'QrCode', entityId: null, req, detail: { issuedCount: issued.length } });
            }
            return res.json({ success: true, issuedCount: issued.length });
        } catch (err) {
            console.error('[QR_BULK_ISSUE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: 'QR 발급 중 오류가 발생했습니다.' });
        }
    });

    router.get('/qr/:token', (req, res) => {
        const qr = load(QR_CODES_FILE).find((q) => q.publicToken === req.params.token);
        if (!qr) return res.status(404).json({ success: false, error: '등록되지 않은 QR입니다.' });
        if (!isValidQr(qr)) {
            return res.status(410).json({ success: false, error: '새 라벨로 바뀐 예전 QR입니다. 새 라벨로 다시 붙여 주세요.', code: 'QR_REVOKED' });
        }
        if (qr.furnitureId) {
            const place = scannedPlace(qr, req);
            if (!place) return res.status(404).json({ success: false, error: '배치에서 빠진 가구의 QR입니다.' });
            return res.json({ success: true, data: place });
        }
        const asset = load(ASSETS_FILE).find((a) => a.id === qr.assetId && a.isActive);
        if (!asset) return res.status(404).json({ success: false, error: '삭제된 비품의 QR입니다.' });
        if (!inTeamScope(req, asset)) return res.status(403).json({ success: false, error: '다른 팀 비품입니다.' });
        const targets = load(INVENTORY_TARGETS_FILE);
        const checks = load(INVENTORY_CHECKS_FILE);
        const spaces = load(SPACES_FILE);
        const locations = load(LOCATIONS_FILE);
        const place = placeOf(locations.find((l) => l.assetId === asset.id), spaces);
        const visible = new Map(load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a)).map((a) => [a.id, a]));
        const surveys = surveysInProgress().flatMap((plan) => {
            const planTargets = targets.filter((t) => t.planId === plan.id);
            const target = planTargets.find((t) => t.assetId === asset.id);
            if (!target) return [];
            return [{
                planId: plan.id,
                planName: plan.name,
                status: target.status,
                check: checks.find((c) => c.targetId === target.id) || null,
                remaining: { unchecked: planTargets.filter((t) => t.status === 'UNCHECKED').length, total: planTargets.length },
                nearby: planTargets.filter((t) => t.assetId !== asset.id && visible.has(t.assetId) && awaitsCheck(t, checks)).flatMap((t) => {
                    const location = locations.find((l) => l.assetId === t.assetId);
                    if (!place.roomId || !location || location.roomId !== place.roomId) return [];
                    const spot = placeOf(location, spaces);
                    const other = visible.get(t.assetId);
                    return [{ assetId: other.id, name: other.name, assetNumber: other.assetNumber, furnitureId: spot.furnitureId, furnitureName: spot.furnitureName, shelfSlot: spot.shelfSlot }];
                }),
            }];
        });
        return res.json({
            success: true,
            data: { kind: 'asset', asset: serializeAsset(asset, req), place, surveys, canSubmit: canSubmitInventory(req) },
        });
    });

    router.post('/assets/:id/qr-codes', requireAdmin, (req, res) => handleIssueQr(req, res, 'ISSUE'));
    router.post('/assets/:id/qr-codes/reissue', requireAdmin, (req, res) => handleIssueQr(req, res, 'REISSUE'));

    // ================= Stage 2: 재물조사 (Plans / Targets / Checks) =================
    // 핵심 불변: 조사 제출은 Asset_Locations를 직접 바꾸지 않는다.
    // 관리자 승인 + followUpAction=UPDATE_OFFICIAL_LOCATION일 때만
    // Asset_Locations 갱신 + Asset_LocationHistory + Asset_AuditLogs를 기록한다.

    function hasAuditFlag(req) {
        const perms = req.auth ? req.auth.permissions : null;
        if (!perms) return false;
        if (Array.isArray(perms)) return perms.includes('ASSET_AUDIT_ACCESS');
        if (typeof perms === 'object') {
            return isPermissionFlagGranted(perms.ASSET_AUDIT_ACCESS);
        }
        return false;
    }

    // M-4 전용 가드: 조사 제출만 허용한다. 이 가드를 통과했다고 해서
    // 자산·배치도·QR·승인 쓰기가 허용되는 것은 아니다 (그 라우트들은 requireAdmin/requireAssetWrite가 별도로 막는다).
    const requireInventorySubmit = (req, res, next) => {
        if (canSubmitInventory(req)) return next();
        return res.status(403).json({ success: false, error: '재물조사 제출 권한이 없습니다.' });
    };

    async function stampLocationVerified(assetId) {
        const locations = load(LOCATIONS_FILE);
        const location = locations.find((l) => l.assetId === assetId);
        if (!location) return;
        location.lastVerifiedAt = nowIso();
        await persistData(LOCATIONS_FILE, locations);
    }

    function serializeInventoryPlan(plan, req) {
        const assets = load(ASSETS_FILE);
        const assetById = new Map(assets.map((a) => [a.id, a]));
        const allTargets = load(INVENTORY_TARGETS_FILE).filter((t) => t.planId === plan.id);
        const targets = allTargets.filter((t) => {
            const asset = assetById.get(t.assetId);
            return asset ? inTeamScope(req, asset) : isAdmin(req);
        });
        const scopedTargetIds = new Set(targets.map((t) => t.id));
        const checks = load(INVENTORY_CHECKS_FILE).filter((c) => {
            if (c.planId !== plan.id) return false;
            if (c.targetId && scopedTargetIds.has(c.targetId)) return true;
            const asset = assetById.get(c.assetId);
            return asset ? inTeamScope(req, asset) : isAdmin(req);
        });
        return {
            ...plan,
            progress: computeInventoryProgress(targets),
            targetCount: targets.length,
            targets: targets.map((t) => {
                const rawAsset = assetById.get(t.assetId) || null;
                return {
                    ...t,
                    asset: rawAsset ? serializeAsset(rawAsset, req) : null,
                    check: checks.find((c) => c.targetId === t.id) || null,
                };
            }),
            checks,
        };
    }

    router.get('/inventory-plans', (req, res) => {
        let plans = load(INVENTORY_PLANS_FILE).filter((p) => p.isActive);
        if (!isAdmin(req)) plans = plans.filter((p) => !p.team || p.team === req.auth?.team);
        const assets = load(ASSETS_FILE);
        const assetById = new Map(assets.map((a) => [a.id, a]));
        plans.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return res.json({ success: true, data: plans.map((p) => {
            const targets = load(INVENTORY_TARGETS_FILE)
                .filter((t) => t.planId === p.id)
                .filter((t) => {
                    const asset = assetById.get(t.assetId);
                    return asset ? inTeamScope(req, asset) : isAdmin(req);
                });
            return { ...p, progress: computeInventoryProgress(targets), targetCount: targets.length };
        }), total: plans.length });
    });

    router.post('/inventory-plans', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const name = asString(body.name);
            if (!name) return res.status(400).json({ success: false, error: '조사 계획명(name)은 필수입니다.' });
            const roomId = asString(body.roomId) || null;
            if (roomId) {
                const room = load(SPACES_FILE).find((s) => s.id === roomId && s.kind === 'room' && s.isActive);
                if (!room) return res.status(400).json({ success: false, error: '존재하지 않는 사무실(roomId)입니다.' });
            }
            const assetIds = Array.isArray(body.assetIds) ? body.assetIds.map((v) => String(v)).filter(Boolean) : [];
            if (assetIds.length) {
                const assets = load(ASSETS_FILE);
                for (const id of assetIds) {
                    if (!assets.some((a) => a.id === id && a.isActive)) {
                        return res.status(400).json({ success: false, error: '존재하지 않는 자산(assetIds)이 포함되어 있습니다.' });
                    }
                }
            }
            const plan = {
                id: crypto.randomUUID(),
                name,
                roomId,
                team: asString(body.team) || null,
                assetIds,
                status: 'DRAFT',
                createdBy: req.auth ? req.auth.id : null,
                startedAt: null,
                completedAt: null,
                isActive: true,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            };
            const plans = load(INVENTORY_PLANS_FILE);
            plans.push(plan);
            await persistData(INVENTORY_PLANS_FILE, plans);
            await appendAudit({ action: 'INVENTORY_PLAN_CREATED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: { name } });
            return res.status(201).json({ success: true, data: plan });
        } catch (err) {
            console.error('[INVENTORY_PLAN_CREATE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 계획 생성 중 오류가 발생했습니다.' });
        }
    });

    router.get('/inventory-plans/:id/progress', (req, res) => {
        const plan = load(INVENTORY_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
        if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
        if (!isAdmin(req) && plan.team && plan.team !== req.auth?.team) {
            return res.status(403).json({ success: false, error: '해당 팀 조사 계획이 아닙니다.' });
        }
        const assetById = new Map(load(ASSETS_FILE).map((a) => [a.id, a]));
        const targets = load(INVENTORY_TARGETS_FILE)
            .filter((t) => t.planId === plan.id)
            .filter((t) => {
                const asset = assetById.get(t.assetId);
                return asset ? inTeamScope(req, asset) : isAdmin(req);
            });
        const checks = load(INVENTORY_CHECKS_FILE)
            .filter((c) => c.planId === plan.id)
            .filter((c) => {
                const asset = assetById.get(c.assetId);
                return asset ? inTeamScope(req, asset) : isAdmin(req);
            });
        const counts = {};
        for (const t of targets) counts[t.status] = (counts[t.status] || 0) + 1;
        return res.json({ success: true, data: { planId: plan.id, status: plan.status, total: targets.length, progress: computeInventoryProgress(targets), counts, checkCount: checks.length } });
    });

    router.get('/inventory-plans/:id', (req, res) => {
        const plan = load(INVENTORY_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
        if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
        if (!isAdmin(req) && plan.team && plan.team !== req.auth?.team) {
            return res.status(403).json({ success: false, error: '해당 팀 조사 계획이 아닙니다.' });
        }
        return res.json({ success: true, data: serializeInventoryPlan(plan, req) });
    });

    // 시작 시점에 대상 스냅샷을 고정한다. 시작 이후 공식 위치가 바뀌어도
    // 대상의 registeredLocation은 시작 시점 값 그대로 남는다.
    router.post('/inventory-plans/:id/start', requireAdmin, async (req, res) => {
        try {
            const plans = load(INVENTORY_PLANS_FILE);
            const plan = plans.find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'DRAFT') {
                return res.status(409).json({ success: false, error: '초안(DRAFT) 상태인 계획만 시작할 수 있습니다.', code: 'PLAN_NOT_DRAFT' });
            }
            const assets = load(ASSETS_FILE).filter((a) => a.isActive);
            const locations = load(LOCATIONS_FILE);
            let selected = [];
            if (plan.assetIds && plan.assetIds.length) {
                selected = assets.filter((a) => plan.assetIds.includes(a.id));
            } else if (plan.roomId) {
                selected = assets.filter((a) => {
                    const loc = locations.find((l) => l.assetId === a.id);
                    return loc && loc.roomId === plan.roomId;
                });
            } else if (plan.team) {
                selected = assets.filter((a) => a.team === plan.team);
            } else {
                selected = assets;
            }
            if (!selected.length) {
                return res.status(400).json({ success: false, error: '조사 대상 자산이 없습니다.', code: 'PLAN_HAS_NO_TARGETS' });
            }
            const targets = load(INVENTORY_TARGETS_FILE);
            for (const asset of selected) {
                const loc = locations.find((l) => l.assetId === asset.id) || null;
                targets.push({
                    id: crypto.randomUUID(),
                    planId: plan.id,
                    assetId: asset.id,
                    registeredLocation: loc ? {
                        roomId: loc.roomId, zoneId: loc.zoneId, furnitureId: loc.furnitureId, shelfSlot: loc.shelfSlot,
                    } : { roomId: null, zoneId: null, furnitureId: null, shelfSlot: null },
                    status: 'UNCHECKED',
                    createdAt: nowIso(),
                });
            }
            await persistData(INVENTORY_TARGETS_FILE, targets);
            plan.status = 'IN_PROGRESS';
            plan.startedAt = nowIso();
            plan.updatedAt = nowIso();
            await persistData(INVENTORY_PLANS_FILE, plans);
            await appendAudit({ action: 'INVENTORY_PLAN_STARTED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: { targetCount: selected.length } });
            return res.json({ success: true, data: serializeInventoryPlan(plan, req) });
        } catch (err) {
            console.error('[INVENTORY_PLAN_START_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 계획 시작 중 오류가 발생했습니다.' });
        }
    });

    router.post('/inventory-plans/:id/complete', requireAdmin, async (req, res) => {
        try {
            const plans = load(INVENTORY_PLANS_FILE);
            const plan = plans.find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'IN_PROGRESS') {
                return res.status(409).json({ success: false, error: '진행 중(IN_PROGRESS)인 계획만 완료할 수 있습니다.', code: 'PLAN_NOT_IN_PROGRESS' });
            }
            const unchecked = load(INVENTORY_TARGETS_FILE).filter((t) => t.planId === plan.id && t.status === 'UNCHECKED');
            if (unchecked.length) {
                return res.status(409).json({ success: false, error: '미조사 대상이 남아 있어 완료할 수 없습니다.', code: 'PLAN_HAS_UNCHECKED_TARGETS' });
            }
            plan.status = 'COMPLETED';
            plan.completedAt = nowIso();
            plan.updatedAt = nowIso();
            await persistData(INVENTORY_PLANS_FILE, plans);
            await appendAudit({ action: 'INVENTORY_PLAN_COMPLETED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: {} });
            return res.json({ success: true, data: plan });
        } catch (err) {
            console.error('[INVENTORY_PLAN_COMPLETE_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 계획 완료 중 오류가 발생했습니다.' });
        }
    });

    router.post('/inventory-plans/:id/cancel', requireAdmin, async (req, res) => {
        try {
            const plans = load(INVENTORY_PLANS_FILE);
            const plan = plans.find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'DRAFT' && plan.status !== 'IN_PROGRESS') {
                return res.status(409).json({ success: false, error: '초안·진행 중인 계획만 취소할 수 있습니다.', code: 'PLAN_NOT_CANCELLABLE' });
            }
            plan.status = 'CANCELLED';
            plan.updatedAt = nowIso();
            await persistData(INVENTORY_PLANS_FILE, plans);
            await appendAudit({ action: 'INVENTORY_PLAN_CANCELLED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: {} });
            return res.json({ success: true, data: plan });
        } catch (err) {
            console.error('[INVENTORY_PLAN_CANCEL_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 계획 취소 중 오류가 발생했습니다.' });
        }
    });

    router.post('/inventory-plans/:id/mark-unfound', requireAdmin, async (req, res) => {
        try {
            const plan = load(INVENTORY_PLANS_FILE).find((p) => p.id === req.params.id && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'IN_PROGRESS') {
                return res.status(409).json({ success: false, error: '진행 중인 조사에서만 할 수 있습니다.', code: 'PLAN_NOT_IN_PROGRESS' });
            }
            const targets = load(INVENTORY_TARGETS_FILE);
            const unfound = targets.filter((t) => t.planId === plan.id && t.status === 'UNCHECKED');
            const now = nowIso();
            const checks = load(INVENTORY_CHECKS_FILE).concat(unfound.map((target) => ({
                id: crypto.randomUUID(), planId: plan.id, targetId: target.id, assetId: target.assetId,
                isLocationMatched: true, resultStatus: 'LOST_SUSPECTED', isQrScanned: false,
                actualRoomId: null, actualZoneId: null, actualFurnitureId: null, memo: '조사를 마칠 때까지 찾지 못함',
                approvalStatus: 'PENDING', autoApproved: false, followUpAction: null, processStatus: 'SUBMITTED',
                submittedBy: req.auth ? req.auth.id : null, submittedAt: now,
                reviewedBy: null, reviewedAt: null, reviewMemo: null,
            })));
            await persistData(INVENTORY_CHECKS_FILE, checks);
            const unfoundIds = new Set(unfound.map((t) => t.id));
            await persistData(INVENTORY_TARGETS_FILE, targets.map((t) => (unfoundIds.has(t.id) ? { ...t, status: 'SUBMITTED' } : t)));
            await appendAudit({ action: 'INVENTORY_UNFOUND_MARKED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: { markedCount: unfound.length } });
            return res.json({ success: true, markedCount: unfound.length, data: serializeInventoryPlan(plan, req) });
        } catch (err) {
            console.error('[INVENTORY_MARK_UNFOUND_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '못 찾은 비품을 기록하는 중 오류가 발생했습니다.' });
        }
    });

    router.get('/inventory/discrepancies', (req, res) => {
        const planId = asString(req.query.planId);
        const assetById = new Map(load(ASSETS_FILE).map((a) => [a.id, a]));
        let checks = load(INVENTORY_CHECKS_FILE);
        if (planId) checks = checks.filter((c) => c.planId === planId);
        const discrepancies = checks
            .filter((c) => {
                const asset = assetById.get(c.assetId);
                return asset ? inTeamScope(req, asset) : isAdmin(req);
            })
            .filter((c) => !c.isLocationMatched
                || ['INFO_MISMATCH', 'DAMAGED', 'LOST_SUSPECTED', 'QR_DAMAGED', 'QR_MISATTACHED', 'DUPLICATE_SUSPECTED'].includes(c.resultStatus))
            .map((c) => {
                const rawAsset = assetById.get(c.assetId) || null;
                return { ...c, asset: rawAsset ? serializeAsset(rawAsset, req) : null };
            });
        return res.json({ success: true, data: discrepancies, total: discrepancies.length });
    });

    router.get('/inventory-checks', (req, res) => {
        const planId = asString(req.query.planId);
        const assetId = asString(req.query.assetId);
        const assetById = new Map(load(ASSETS_FILE).map((a) => [a.id, a]));
        let checks = load(INVENTORY_CHECKS_FILE);
        if (planId) checks = checks.filter((c) => c.planId === planId);
        if (assetId) checks = checks.filter((c) => c.assetId === assetId);
        const scoped = checks
            .filter((c) => {
                const asset = assetById.get(c.assetId);
                return asset ? inTeamScope(req, asset) : isAdmin(req);
            })
            .map((c) => {
                const rawAsset = assetById.get(c.assetId) || null;
                return { ...c, asset: rawAsset ? serializeAsset(rawAsset, req) : null };
            });
        return res.json({ success: true, data: scoped, total: scoped.length });
    });

    router.get('/inventory-checks/:id', (req, res) => {
        const check = load(INVENTORY_CHECKS_FILE).find((c) => c.id === req.params.id);
        if (!check) return res.status(404).json({ success: false, error: '조사 기록을 찾을 수 없습니다.' });
        const rawAsset = load(ASSETS_FILE).find((a) => a.id === check.assetId) || null;
        if (rawAsset ? !inTeamScope(req, rawAsset) : !isAdmin(req)) {
            return res.status(403).json({ success: false, error: '해당 팀 자산의 조사 기록이 아닙니다.' });
        }
        return res.json({ success: true, data: { ...check, asset: rawAsset ? serializeAsset(rawAsset, req) : null } });
    });

    function submissionOf(req, { isLocationMatched, resultStatus, isQrScanned, actualRoomId = null, actualZoneId = null, actualFurnitureId = null, memo = null }) {
        const autoApproved = isLocationMatched && resultStatus === 'NORMAL';
        return {
            isLocationMatched, resultStatus, isQrScanned, actualRoomId, actualZoneId, actualFurnitureId, memo,
            approvalStatus: autoApproved ? 'APPROVED' : 'PENDING', autoApproved, followUpAction: null, processStatus: autoApproved ? 'APPROVED' : 'SUBMITTED',
            submittedBy: req.auth ? req.auth.id : null, submittedAt: nowIso(),
            reviewedBy: null, reviewedAt: null, reviewMemo: null,
        };
    }

    router.post('/inventory-checks/place', requireInventorySubmit, async (req, res) => {
        try {
            const body = req.body || {};
            const plan = load(INVENTORY_PLANS_FILE).find((p) => p.id === asString(body.planId) && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'IN_PROGRESS') {
                return res.status(409).json({ success: false, error: '진행 중인 조사에서만 할 수 있습니다.', code: 'PLAN_NOT_IN_PROGRESS' });
            }
            const furnitureId = asString(body.furnitureId);
            if (!load(SPACES_FILE).some((s) => s.id === furnitureId && s.kind === 'furniture' && s.isActive)) {
                return res.status(404).json({ success: false, error: '가구를 찾을 수 없습니다.' });
            }
            if (body.missingAssetIds !== undefined && !Array.isArray(body.missingAssetIds)) {
                return res.status(400).json({ success: false, error: '없는 비품 목록이 올바르지 않습니다.' });
            }
            const missing = new Set((body.missingAssetIds || []).map(asString));
            const held = furnitureHoldingAssets(req).find((entry) => entry.furniture.id === furnitureId);
            const heldIds = new Set(held ? held.items.map((item) => item.id) : []);
            const targets = load(INVENTORY_TARGETS_FILE);
            const checks = load(INVENTORY_CHECKS_FILE);
            const settled = new Map();
            const confirmedAssetIds = new Set();
            for (const target of targets.filter((t) => t.planId === plan.id && heldIds.has(t.assetId) && awaitsCheck(t, checks))) {
                const isMissing = missing.has(target.assetId);
                const submission = submissionOf(req, {
                    isLocationMatched: true, isQrScanned: false,
                    resultStatus: isMissing ? 'LOST_SUSPECTED' : 'NORMAL',
                    memo: isMissing ? '보관함을 확인했을 때 보이지 않음' : null,
                });
                const existing = checks.find((c) => c.targetId === target.id);
                if (existing) Object.assign(existing, submission);
                else checks.push({ id: crypto.randomUUID(), planId: plan.id, targetId: target.id, assetId: target.assetId, ...submission });
                settled.set(target.id, submission.processStatus);
                if (!isMissing) confirmedAssetIds.add(target.assetId);
            }
            const counts = { confirmedCount: confirmedAssetIds.size, missingCount: settled.size - confirmedAssetIds.size };
            if (settled.size) {
                await persistData(INVENTORY_CHECKS_FILE, checks);
                await persistData(INVENTORY_TARGETS_FILE, targets.map((t) => (settled.has(t.id) ? { ...t, status: settled.get(t.id) } : t)));
                const verifiedAt = nowIso();
                await persistData(LOCATIONS_FILE, load(LOCATIONS_FILE).map((l) => (confirmedAssetIds.has(l.assetId) ? { ...l, lastVerifiedAt: verifiedAt } : l)));
                await appendAudit({ action: 'INVENTORY_PLACE_CHECKED', entityType: 'InventoryPlan', entityId: plan.id, req, detail: { furnitureId, ...counts } });
            }
            return res.json({ success: true, ...counts });
        } catch (err) {
            console.error('[INVENTORY_PLACE_CHECK_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '보관함 확인을 기록하는 중 오류가 발생했습니다.' });
        }
    });

    // 조사 제출 — 공식 위치(사무실·구역·가구)를 바꾸지 않는다. 실제 위치는 체크 행의 actual* 필드에만 저장한다.
    // 위치가 맞고 결과가 정상인 제출은 검토할 내용이 없으므로 바로 승인 처리하고 위치 확인 시각만 찍는다.
    router.post('/inventory-checks', requireInventorySubmit, async (req, res) => {
        try {
            const body = req.body || {};
            const planId = asString(body.planId);
            const assetId = asString(body.assetId);
            if (!planId) return res.status(400).json({ success: false, error: '조사 계획(planId)은 필수입니다.' });
            if (!assetId) return res.status(400).json({ success: false, error: '자산(assetId)은 필수입니다.' });
            const plan = load(INVENTORY_PLANS_FILE).find((p) => p.id === planId && p.isActive);
            if (!plan) return res.status(404).json({ success: false, error: '조사 계획을 찾을 수 없습니다.' });
            if (plan.status !== 'IN_PROGRESS') {
                return res.status(409).json({ success: false, error: '진행 중(IN_PROGRESS)인 계획에만 조사할 수 있습니다.', code: 'PLAN_NOT_IN_PROGRESS' });
            }
            const target = load(INVENTORY_TARGETS_FILE).find((t) => t.planId === planId && t.assetId === assetId);
            if (!target) return res.status(404).json({ success: false, error: '해당 계획의 조사 대상이 아닙니다.' });
            const asset = load(ASSETS_FILE).find((a) => a.id === assetId && a.isActive);
            if (!asset) return res.status(404).json({ success: false, error: '자산을 찾을 수 없습니다.' });
            if (!isAdmin(req) && asset.team && asset.team !== req.auth.team) {
                return res.status(403).json({ success: false, error: '해당 팀 자산이 아닙니다.' });
            }
            const isLocationMatched = body.isLocationMatched === undefined ? true : Boolean(body.isLocationMatched);
            const resultStatus = asString(body.resultStatus) || 'NORMAL';
            if (!INVENTORY_RESULT_STATUSES.includes(resultStatus)) {
                return res.status(400).json({ success: false, error: '유효하지 않은 조사 결과(resultStatus)입니다.' });
            }
            const isQrScanned = Boolean(body.isQrScanned);
            const actualRoomId = asString(body.actualRoomId) || null;
            const actualZoneId = asString(body.actualZoneId) || null;
            const actualFurnitureId = asString(body.actualFurnitureId) || null;
            const memo = asString(body.memo) || null;
            const ruleCheck = validateInventorySubmissionRules({ isLocationMatched, resultStatus, isQrScanned, actualRoomId, memo });
            if (!ruleCheck.valid) return res.status(400).json({ success: false, error: ruleCheck.errors.join(' ') });
            const spaces = load(SPACES_FILE);
            if (actualRoomId && !spaces.some((s) => s.id === actualRoomId && s.kind === 'room' && s.isActive)) {
                return res.status(400).json({ success: false, error: '존재하지 않는 실제 사무실(actualRoomId)입니다.' });
            }
            if (actualZoneId) {
                const zone = spaces.find((s) => s.id === actualZoneId && s.kind === 'zone' && s.isActive);
                if (!zone) return res.status(400).json({ success: false, error: '존재하지 않는 실제 구역(actualZoneId)입니다.' });
                if (actualRoomId && zone.parentId !== actualRoomId) {
                    return res.status(400).json({ success: false, error: '실제 구역이 해당 사무실에 속하지 않습니다.' });
                }
            }
            if (actualFurnitureId) {
                const furniture = spaces.find((s) => s.id === actualFurnitureId && s.kind === 'furniture' && s.isActive);
                if (!furniture) return res.status(400).json({ success: false, error: '존재하지 않는 실제 가구(actualFurnitureId)입니다.' });
                if (actualRoomId && furniture.parentId !== actualRoomId) {
                    return res.status(400).json({ success: false, error: '실제 가구가 해당 사무실에 속하지 않습니다.' });
                }
            }
            const checks = load(INVENTORY_CHECKS_FILE);
            const existing = checks.find((c) => c.targetId === target.id);
            if (existing && existing.processStatus !== 'RECHECK_REQUESTED') {
                return res.status(409).json({ success: false, error: '이미 제출된 조사 기록입니다. 재조사 요청(RECHECK_REQUESTED) 상태일 때만 다시 제출할 수 있습니다.', code: 'CHECK_ALREADY_SUBMITTED' });
            }
            const submission = submissionOf(req, { isLocationMatched, resultStatus, isQrScanned, actualRoomId, actualZoneId, actualFurnitureId, memo });
            const { autoApproved } = submission;
            const check = existing
                ? Object.assign(existing, submission)
                : { id: crypto.randomUUID(), planId, targetId: target.id, assetId, ...submission };
            if (!existing) checks.push(check);
            await persistData(INVENTORY_CHECKS_FILE, checks);
            const targets = load(INVENTORY_TARGETS_FILE).map((t) => (t.id === target.id ? { ...t, status: submission.processStatus } : t));
            await persistData(INVENTORY_TARGETS_FILE, targets);
            if (autoApproved) await stampLocationVerified(assetId);
            await appendAudit({ action: existing ? 'INVENTORY_CHECK_RESUBMITTED' : 'INVENTORY_CHECK_SUBMITTED', entityType: 'InventoryCheck', entityId: check.id, req, detail: { planId, assetId, resultStatus, isLocationMatched, autoApproved } });
            return res.status(existing ? 200 : 201).json({ success: true, data: check });
        } catch (err) {
            console.error('[INVENTORY_CHECK_SUBMIT_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 제출 중 오류가 발생했습니다.' });
        }
    });

    // 검토·승인 — admin 전용. 공식 위치 변경은 APPROVE + UPDATE_OFFICIAL_LOCATION일 때만,
    // persist 전에 모든 검증을 마친 뒤 applyLocation(위치+이력) → 체크·대상 갱신 → 감사로그 순으로 수행한다.
    router.post('/inventory-checks/:id/review', requireAdmin, async (req, res) => {
        try {
            const checks = load(INVENTORY_CHECKS_FILE);
            const check = checks.find((c) => c.id === req.params.id);
            if (!check) return res.status(404).json({ success: false, error: '조사 기록을 찾을 수 없습니다.' });
            if (check.approvalStatus !== 'PENDING') {
                return res.status(409).json({ success: false, error: '이미 검토된 조사 기록입니다.', code: 'CHECK_ALREADY_REVIEWED' });
            }
            const decision = normalizeReviewDecision(asString((req.body || {}).decision));
            if (!decision) return res.status(400).json({ success: false, error: '검토 결정(decision)은 APPROVE·REJECT·RECHECK_REQUESTED 중 하나여야 합니다.' });
            const followUpAction = asString((req.body || {}).followUpAction) || 'NONE';
            if (!FOLLOW_UP_ACTIONS.includes(followUpAction)) {
                return res.status(400).json({ success: false, error: '유효하지 않은 후속 조치(followUpAction)입니다.' });
            }
            const reviewMemo = asString((req.body || {}).reviewMemo) || null;
            const applyLocationUpdate = canApplyOfficialLocationUpdate(decision, followUpAction);
            let locationValue = null;
            if (applyLocationUpdate) {
                if (!check.actualRoomId) {
                    return res.status(400).json({ success: false, error: '공식 위치 갱신에는 실제 사무실(actualRoomId)이 필요합니다.' });
                }
                const spaces = load(SPACES_FILE);
                if (!spaces.some((s) => s.id === check.actualRoomId && s.kind === 'room' && s.isActive)) {
                    return res.status(400).json({ success: false, error: '존재하지 않는 실제 사무실(actualRoomId)입니다.' });
                }
                if (check.actualZoneId) {
                    const zone = spaces.find((s) => s.id === check.actualZoneId && s.kind === 'zone' && s.isActive);
                    if (!zone || (check.actualRoomId && zone.parentId !== check.actualRoomId)) {
                        return res.status(400).json({ success: false, error: '실제 구역이 해당 사무실에 속하지 않습니다.' });
                    }
                }
                if (check.actualFurnitureId) {
                    const furniture = spaces.find((s) => s.id === check.actualFurnitureId && s.kind === 'furniture' && s.isActive);
                    if (!furniture || (check.actualRoomId && furniture.parentId !== check.actualRoomId)) {
                        return res.status(400).json({ success: false, error: '실제 가구가 해당 사무실에 속하지 않습니다.' });
                    }
                }
                const currentLocation = load(LOCATIONS_FILE).find((l) => l.assetId === check.assetId) || null;
                locationValue = {
                    roomId: check.actualRoomId,
                    zoneId: check.actualZoneId,
                    furnitureId: check.actualFurnitureId,
                    shelfSlot: currentLocation ? currentLocation.shelfSlot : null,
                    note: currentLocation ? currentLocation.note : null,
                };
            }
            // 검증 완료 후에만 쓰기를 시작한다.
            if (applyLocationUpdate) {
                await applyLocation(check.assetId, locationValue, req, 'INVENTORY_APPROVED');
            }
            const processStatus = decision === 'APPROVE'
                ? (applyLocationUpdate ? 'ACTION_COMPLETED' : 'APPROVED')
                : (decision === 'REJECT' ? 'REJECTED' : 'RECHECK_REQUESTED');
            const approvalStatus = decision === 'APPROVE' ? 'APPROVED' : (decision === 'REJECT' ? 'REJECTED' : 'RECHECK_REQUESTED');
            Object.assign(check, {
                approvalStatus, followUpAction, processStatus,
                reviewedBy: req.auth ? req.auth.id : null, reviewedAt: nowIso(), reviewMemo,
            });
            await persistData(INVENTORY_CHECKS_FILE, checks);
            const targets = load(INVENTORY_TARGETS_FILE).map((t) => (t.id === check.targetId ? { ...t, status: processStatus } : t));
            await persistData(INVENTORY_TARGETS_FILE, targets);
            // Stage 3: 승인(APPROVE)은 위치 확인 시각을 갱신한다. 대시보드 365일 미확인
            // 지표의 기준이 되며, 원본 lastVerifiedAt 규칙의 JSON 대응이다.
            // 위치 행이 없을 때(위치 미지정 자산)는 행을 새로 만들지 않고 미확인으로 둔다.
            if (decision === 'APPROVE') await stampLocationVerified(check.assetId);
            await appendAudit({ action: 'INVENTORY_CHECK_REVIEWED', entityType: 'InventoryCheck', entityId: check.id, req, detail: { planId: check.planId, assetId: check.assetId, decision, followUpAction, locationUpdated: applyLocationUpdate } });
            if (applyLocationUpdate) {
                await appendAudit({ action: 'INVENTORY_LOCATION_UPDATED', entityType: 'AssetLocation', entityId: check.assetId, req, detail: { planId: check.planId, roomId: locationValue.roomId } });
            }
            return res.json({ success: true, data: check });
        } catch (err) {
            console.error('[INVENTORY_CHECK_REVIEW_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '조사 검토 중 오류가 발생했습니다.' });
        }
    });

    // ================= Stage 3: 엑셀/JSON 가져오기·롤백·내보내기·대시보드·관리자 플래그 =================
    // 원본(fullstack Stage 3) 규칙을 JSON 저장에 맞게 옮긴 것이다. 의도적 차이점은
    // STAGE3_CHECK.md에 명시한다. 핵심만 적으면:
    // - 가져오기: 검증·미리보기 → 커밋 → 롤백. 커밋 가능 행은 VALID·WARNING만, ERROR 행은 SKIPPED.
    // - 롤백: 신규 삽입은 물리 삭제 없이 소프트 삭제(+QR 폐기), 수정은 반영 전 스냅샷 복원, 재롤백 409.
    // - 수식 주입 방어: utils/assetExcelSanitizer.ts의 서버 미러(server/assets/assetExcelSanitizer.js)를
    //   가져오기 검증(경고+중화)과 내보내기(텍스트 셀 중화, 숫자 셀은 숫자 유지)에 연결한다.
    // - XLSX 업로드는 multipart가 아니라 JSON 본문의 base64로 받는다. 신규 multipart 의존성
    //   (multer 등)을 추가하지 않기 위함이며, xlsx 파싱·생성은 이미 의존성에 있는 xlsx를 쓴다.
    // - 감사로그에 대한 쓰기·수정·삭제 API는 만들지 않는다. 아래는 조회·필터 확장(기존 라우트)과
    //   IMPORT_*/DATA_EXPORTED 감사 기록뿐이다.
    const MAX_IMPORT_ROWS = 1000;
    const STALE_DAYS = 365;
    const DISCREPANCY_RESULT_STATUSES = ['INFO_MISMATCH', 'DAMAGED', 'LOST_SUSPECTED', 'QR_DAMAGED', 'QR_MISATTACHED', 'DUPLICATE_SUSPECTED'];

    function normalizeSerial(value) {
        const text = asString(value);
        if (!text) return null;
        return text.replace(/[\s-]+/g, '').toUpperCase();
    }

    const STATUS_BY_KOREAN_LABEL = {
        사용중: 'IN_USE', 보관중: 'IN_STORAGE', 대여중: 'RENTED', 수리중: 'REPAIRING', 외부반출: 'EXTERNAL_OUT',
        폐기예정: 'DISPOSAL_PLANNED', 폐기완료: 'DISPOSED', 분실: 'LOST', 미확인: 'UNVERIFIED',
    };

    function parseImportDate(text) {
        const match = text.match(/^(\d{4})\D{0,2}(\d{1,2})\D{0,2}(\d{1,2})\D*$/);
        if (!match) return null;
        const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
        return `${match[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }

    function parseImportCost(text) {
        const digits = text.replace(/[\s,원₩]/g, '');
        return /^\d+(\.\d+)?$/.test(digits) ? Number(digits) : null;
    }

    /** 가져오기 행 검증. 품명만 필수다. 자산번호가 비면 등록할 때 자동으로 붙이고,
     *  분류·사무실은 파일에 적힌 이름으로 찾되 없으면 등록할 때 새로 만든다. */
    function validateImportRows(rawRows, opts) {
        const importText = (v) => (v === null || v === undefined ? '' : String(v).trim());
        const seenNumbers = new Map();
        const seenSerials = new Map();
        return rawRows.map((row, idx) => {
            const rowNumber = idx + 1;
            const errors = [];
            const warnings = [];
            const assetNumber = importText(row.assetNumber);
            const name = importText(row.name);
            const category = importText(row.categoryName) || importText(row.categoryCode) || null;
            const roomName = importText(row.roomName) || null;
            const manufacturer = importText(row.manufacturer) || null;
            const modelName = importText(row.modelName) || null;
            const serialNumber = normalizeSerial(importText(row.serialNumber));
            const departmentCode = importText(row.departmentCode) || null;
            const notes = importText(row.notes) || null;
            const custodianName = importText(row.custodianName) || null;
            const deputyCustodianName = importText(row.deputyCustodianName) || null;
            const statusText = importText(row.operationalStatus);
            const operationalStatusProvided = Boolean(statusText);
            const operationalStatus = STATUS_BY_KOREAN_LABEL[statusText.replace(/\s/g, '')] || statusText || 'IN_USE';
            const dateText = importText(row.acquisitionDate);
            const acquisitionDate = dateText ? parseImportDate(dateText) : null;
            const costText = importText(row.acquisitionCost);
            const acquisitionCost = costText ? parseImportCost(costText) : null;
            if (!name) errors.push(['MISSING_NAME', '품명이 비어 있습니다.']);
            if (!OPERATIONAL_STATUSES.includes(operationalStatus)) errors.push(['INVALID_OPERATIONAL_STATUS', `알 수 없는 상태입니다: ${statusText}`]);
            if (dateText && !acquisitionDate) warnings.push(['DATE_IGNORED', `취득일을 날짜로 읽지 못해 비워 둡니다: ${dateText}`]);
            if (costText && acquisitionCost === null) warnings.push(['COST_IGNORED', `취득가를 숫자로 읽지 못해 비워 둡니다: ${costText}`]);
            if (assetNumber) {
                const prev = seenNumbers.get(assetNumber);
                if (prev !== undefined) errors.push(['DUPLICATE_IN_FILE', `파일 안의 ${prev}번째 줄과 자산번호가 같습니다.`]);
                else seenNumbers.set(assetNumber, rowNumber);
                const existingAsset = opts.dbAssetNumbers.get(assetNumber);
                if (existingAsset && opts.mode === 'INSERT_ONLY') errors.push(['DUPLICATE_IN_DB', '이미 등록된 자산번호입니다.']);
                if (
                    existingAsset &&
                    opts.mode === 'UPSERT' &&
                    operationalStatusProvided &&
                    OPERATIONAL_STATUSES.includes(operationalStatus) &&
                    !canTransitionOperationalStatus(existingAsset.operationalStatus, operationalStatus)
                ) {
                    errors.push([
                        'INVALID_STATUS_TRANSITION',
                        `운영 상태 전이가 허용되지 않습니다: ${existingAsset.operationalStatus} -> ${operationalStatus}`,
                    ]);
                }
            }
            if (serialNumber) {
                const prev = seenSerials.get(serialNumber);
                if (prev !== undefined) errors.push(['DUPLICATE_SERIAL_IN_FILE', `파일 안의 ${prev}번째 줄과 시리얼번호가 같습니다.`]);
                else seenSerials.set(serialNumber, rowNumber);
                const dbOwnerId = opts.dbSerials.get(serialNumber);
                const sameAsset = dbOwnerId && assetNumber && opts.dbAssetNumbers.get(assetNumber) && opts.dbAssetNumbers.get(assetNumber).id === dbOwnerId;
                if (dbOwnerId && !sameAsset) errors.push(['DUPLICATE_SERIAL_IN_DB', '이미 다른 비품에 등록된 시리얼번호입니다.']);
            }
            if (Object.values(row || {}).some(containsFormulaInjectionRisk)) {
                warnings.push(['FORMULA_CELL_DETECTED', '수식으로 실행될 수 있는 칸이 있어 글자로 바꿔 저장합니다.']);
            }
            const clean = (value) => (value === null ? null : sanitizeExcelCell(value));
            return {
                rowNumber,
                raw: (row && typeof row === 'object' && !Array.isArray(row)) ? row : {},
                normalized: errors.length ? null : {
                    assetNumber: clean(assetNumber), name: clean(name), category: clean(category), roomName: clean(roomName),
                    manufacturer: clean(manufacturer), modelName: clean(modelName), serialNumber,
                    departmentCode: clean(departmentCode), operationalStatus, operationalStatusProvided, acquisitionDate, acquisitionCost, notes: clean(notes),
                    custodianName: clean(custodianName), deputyCustodianName: clean(deputyCustodianName),
                },
                validationStatus: errors.length ? 'ERROR' : (warnings.length ? 'WARNING' : 'VALID'),
                errorCodes: [...errors, ...warnings].map(([code]) => code),
                errorMessages: [...errors, ...warnings].map(([, message]) => message),
                isUpdate: Boolean(assetNumber && opts.dbAssetNumbers.get(assetNumber) && opts.mode === 'UPSERT'),
            };
        });
    }

    function buildValidatedRows(rawRows, mode) {
        const assets = load(ASSETS_FILE).filter((a) => a.isActive);
        const dbAssetNumbers = new Map(assets.map((a) => [a.assetNumber, a]));
        const dbSerials = new Map();
        for (const a of assets) {
            const s = normalizeSerial(a.serialNumber);
            if (s && !dbSerials.has(s)) dbSerials.set(s, a.id);
        }
        return { validated: validateImportRows(rawRows, { mode, dbAssetNumbers, dbSerials }) };
    }

    async function createImportJob(req, { filename, fileSha256, importMode, autoIssueQr, rawRows, validated }) {
        const job = {
            id: crypto.randomUUID(),
            filename,
            fileSha256,
            importMode,
            autoIssueQr,
            status: 'VALIDATED',
            totalRows: validated.length,
            validRows: validated.filter((r) => r.validationStatus === 'VALID' || r.validationStatus === 'WARNING').length,
            errorRows: validated.filter((r) => r.validationStatus === 'ERROR').length,
            committedRows: 0,
            createdBy: req.auth ? req.auth.id : null,
            createdAt: nowIso(),
            committedAt: null,
            rolledBackAt: null,
        };
        const jobs = load(IMPORTS_FILE);
        jobs.push(job);
        await persistData(IMPORTS_FILE, jobs);
        const rows = validated.map((r) => ({
            id: crypto.randomUUID(),
            jobId: job.id,
            rowNumber: r.rowNumber,
            rawDataJson: r.raw,
            normalizedDataJson: r.normalized,
            validationStatus: r.validationStatus,
            errorCodes: r.errorCodes,
            errorMessages: r.errorMessages,
            actionTaken: null,
            targetAssetId: null,
            beforeAssetSnapshot: null,
        }));
        const allRows = load(IMPORT_ROWS_FILE);
        allRows.push(...rows);
        await persistData(IMPORT_ROWS_FILE, allRows);
        return { job, rows };
    }

    function serializeImportJob(job) { return { ...job }; }
    function serializeImportRow(row) {
        const { beforeAssetSnapshot, ...rest } = row;
        return { ...rest, hasBeforeSnapshot: beforeAssetSnapshot !== null && beforeAssetSnapshot !== undefined };
    }

    // JSON 행 배열 가져오기 검증 (관리자 전용). 커밋 전에는 원장에 아무것도 쓰지 않는다.
    router.post('/imports', requireAdmin, async (req, res) => {
        try {
            const body = req.body || {};
            const rawRows = body.rows;
            if (!Array.isArray(rawRows) || rawRows.length === 0) {
                return res.status(400).json({ success: false, error: '가져올 행(rows 배열)이 필요합니다.' });
            }
            if (rawRows.length > MAX_IMPORT_ROWS) {
                return res.status(400).json({ success: false, error: `가져오기는 최대 ${MAX_IMPORT_ROWS}행까지 가능합니다.`, code: 'IMPORT_TOO_MANY_ROWS' });
            }
            const importMode = asString(body.importMode) || 'INSERT_ONLY';
            if (importMode !== 'INSERT_ONLY' && importMode !== 'UPSERT') {
                return res.status(400).json({ success: false, error: 'importMode는 INSERT_ONLY 또는 UPSERT여야 합니다.' });
            }
            const autoIssueQr = body.autoIssueQr === undefined ? true : Boolean(body.autoIssueQr);
            const { validated } = buildValidatedRows(rawRows, importMode);
            const fileSha256 = crypto.createHash('sha256').update(JSON.stringify(rawRows)).digest('hex');
            const { job } = await createImportJob(req, {
                filename: asString(body.filename) || 'import.json',
                fileSha256, importMode, autoIssueQr, rawRows, validated,
            });
            await appendAudit({ action: 'IMPORT_UPLOADED', entityType: 'DataImport', entityId: job.id, req, detail: { filename: job.filename, importMode, totalRows: job.totalRows, validRows: job.validRows, errorRows: job.errorRows } });
            return res.status(201).json({ success: true, data: serializeImportJob(job) });
        } catch (err) {
            console.error('[ASSET_IMPORT_UPLOAD_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '가져오기 검증 중 오류가 발생했습니다.' });
        }
    });


    router.get('/imports', requireAdmin, (req, res) => {
        const jobs = load(IMPORTS_FILE);
        jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        const sliced = jobs.slice(0, 100);
        return res.json({ success: true, data: sliced.map(serializeImportJob), total: jobs.length });
    });

    router.get('/imports/:id', requireAdmin, (req, res) => {
        const job = load(IMPORTS_FILE).find((j) => j.id === req.params.id);
        if (!job) return res.status(404).json({ success: false, error: '가져오기 작업을 찾을 수 없습니다.' });
        const statusFilter = asString(req.query.validationStatus);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        let rows = load(IMPORT_ROWS_FILE).filter((r) => r.jobId === job.id);
        if (statusFilter) rows = rows.filter((r) => r.validationStatus === statusFilter);
        rows.sort((a, b) => a.rowNumber - b.rowNumber);
        const total = rows.length;
        return res.json({ success: true, data: { job: serializeImportJob(job), rows: rows.slice(offset, offset + limit).map(serializeImportRow), total } });
    });

    // 커밋: VALID·WARNING 행만 원장 반영, ERROR 행은 SKIPPED. 재커밋 409.
    // 커밋 직전 중복을 재검사해 충돌이 있으면 아무것도 쓰지 않고 409로 남긴다
    // (업로드 이후 원장이 바뀐 경우, 미리보기가 동결된다는 원본 규칙과 같은 취지).
    router.post('/imports/:id/commit', requireAdmin, async (req, res) => {
        try {
            const jobs = load(IMPORTS_FILE);
            const job = jobs.find((j) => j.id === req.params.id);
            if (!job) return res.status(404).json({ success: false, error: '가져오기 작업을 찾을 수 없습니다.' });
            if (job.status === 'COMMITTED') return res.status(409).json({ success: false, error: '이미 커밋된 작업입니다.', code: 'IMPORT_ALREADY_COMMITTED' });
            if (job.status === 'ROLLED_BACK') return res.status(409).json({ success: false, error: '이미 롤백된 작업입니다.', code: 'IMPORT_ALREADY_ROLLED_BACK' });
            if (job.status !== 'VALIDATED') return res.status(409).json({ success: false, error: '커밋할 수 없는 작업 상태입니다.', code: 'IMPORT_NOT_VALIDATED' });
            const rows = load(IMPORT_ROWS_FILE).filter((r) => r.jobId === job.id).sort((a, b) => a.rowNumber - b.rowNumber);
            const committable = rows.filter((r) => r.validationStatus === 'VALID' || r.validationStatus === 'WARNING');
            // 커밋 직전 재검사
            const currentAssets = load(ASSETS_FILE).filter((a) => a.isActive);
            const currentByNumber = new Map(currentAssets.map((a) => [a.assetNumber, a]));
            const currentSerials = new Map();
            for (const a of currentAssets) {
                const s = normalizeSerial(a.serialNumber);
                if (s && !currentSerials.has(s)) currentSerials.set(s, a.id);
            }
            const conflicts = [];
            for (const row of committable) {
                const n = row.normalizedDataJson;
                if (!n) { conflicts.push({ rowNumber: row.rowNumber, codes: ['MISSING_NORMALIZED'] }); continue; }
                const existing = n.assetNumber ? currentByNumber.get(n.assetNumber) : null;
                if (job.importMode === 'INSERT_ONLY' && existing) conflicts.push({ rowNumber: row.rowNumber, codes: ['DUPLICATE_IN_DB'] });
                if (
                    job.importMode === 'UPSERT' &&
                    existing &&
                    n.operationalStatusProvided !== false &&
                    n.operationalStatus &&
                    !canTransitionOperationalStatus(existing.operationalStatus, n.operationalStatus)
                ) {
                    conflicts.push({ rowNumber: row.rowNumber, codes: ['INVALID_STATUS_TRANSITION'] });
                }
                if (n.serialNumber) {
                    const ownerId = currentSerials.get(n.serialNumber);
                    const sameAsset = ownerId && existing && ownerId === existing.id;
                    if (ownerId && !sameAsset) conflicts.push({ rowNumber: row.rowNumber, codes: ['DUPLICATE_SERIAL_IN_DB'] });
                }
            }
            // UPSERT 수정 대상 소실은 별도 충돌로 삼지 않는다: 커밋 시점에 대상이 없으면
            // 위 분기대로 신규 삽입으로 처리한다. 대상이 사라진 뒤 다시 생긴 자산과
            // 시리얼이 겹치는 경우는 위 시리얼 재검사에서 충돌로 잡힌다.
            if (conflicts.length) {
                return res.status(409).json({ success: false, error: '커밋 직전 재검사에서 충돌이 발견되어 커밋하지 않았습니다. 다시 업로드해 주세요.', code: 'IMPORT_COMMIT_CONFLICT', conflicts });
            }
            const sameText = (a, b) => asString(a).toLowerCase() === asString(b).toLowerCase();
            const categories = load(CATEGORIES_FILE);
            const createdCategories = [];
            const categoryOf = (text) => {
                if (!text) return null;
                const active = categories.filter((c) => c.isActive);
                let category = active.find((c) => sameText(c.code, text)) || active.find((c) => sameText(c.name, text));
                if (!category) {
                    category = {
                        id: crypto.randomUUID(), parentId: null, code: text, name: text, managementType: 'CAPITAL_ASSET',
                        defaultUsefulLifeYears: null, isActive: true, createdAt: nowIso(), updatedAt: nowIso(),
                    };
                    categories.push(category);
                    createdCategories.push(category);
                }
                return category;
            };
            const spaces = load(SPACES_FILE);
            const createdRooms = [];
            const roomOf = (name) => {
                if (!name) return null;
                let room = spaces.find((s) => s.isActive && s.kind === 'room' && sameText(s.name, name));
                if (!room) {
                    room = appendRoom(spaces, name);
                    createdRooms.push(room);
                }
                return room;
            };
            const assets = load(ASSETS_FILE);
            const locations = load(LOCATIONS_FILE);
            const takenNumbers = assets.map((a) => a.assetNumber);
            const thisYear = new Date(Date.now() + KST_OFFSET_MS).getUTCFullYear();
            let insertedCount = 0;
            let updatedCount = 0;
            let qrIssuedCount = 0;
            const insertedAssets = [];
            const roomIdByAssetId = new Map();
            for (const row of committable) {
                const n = row.normalizedDataJson;
                const category = categoryOf(n.category ?? n.categoryCode ?? null);
                const room = roomOf(n.roomName);
                const existing = n.assetNumber ? assets.find((a) => a.isActive && a.assetNumber === n.assetNumber) : null;
                if (job.importMode === 'UPSERT' && existing) {
                    const loc = locations.find((l) => l.assetId === existing.id) || null;
                    row.beforeAssetSnapshot = {
                        asset: {
                            name: existing.name, categoryId: existing.categoryId, manufacturer: existing.manufacturer,
                            modelName: existing.modelName, serialNumber: existing.serialNumber, team: existing.team,
                            operationalStatus: existing.operationalStatus,
                            acquisitionDate: existing.acquisitionDate, acquisitionCost: existing.acquisitionCost, notes: existing.notes,
                            custodianName: existing.custodianName ?? null, deputyCustodianName: existing.deputyCustodianName ?? null,
                        },
                        location: loc ? { ...loc } : null,
                    };
                    if (n.name) existing.name = n.name;
                    if (category) existing.categoryId = category.id;
                    if (n.acquisitionDate) existing.acquisitionDate = n.acquisitionDate;
                    if (n.acquisitionCost !== null && n.acquisitionCost !== undefined) existing.acquisitionCost = n.acquisitionCost;
                    if (n.notes) existing.notes = n.notes;
                    if (n.custodianName) existing.custodianName = n.custodianName;
                    if (n.deputyCustodianName) existing.deputyCustodianName = n.deputyCustodianName;
                    if (room) roomIdByAssetId.set(existing.id, room.id);
                    if (n.manufacturer) existing.manufacturer = n.manufacturer;
                    if (n.modelName) existing.modelName = n.modelName;
                    if (n.serialNumber) existing.serialNumber = n.serialNumber;
                    if (n.departmentCode) existing.team = n.departmentCode;
                    if (n.operationalStatusProvided !== false && n.operationalStatus) {
                        existing.operationalStatus = n.operationalStatus;
                    }
                    existing.updatedAt = nowIso();
                    row.actionTaken = 'UPDATED';
                    row.targetAssetId = existing.id;
                    updatedCount++;
                } else {
                    const [assetNumber] = n.assetNumber ? [n.assetNumber] : nextAssetNumbers({
                        existingNumbers: takenNumbers,
                        prefix: category ? category.code : UNCATEGORIZED_NUMBER_PREFIX,
                        year: n.acquisitionDate ? Number(n.acquisitionDate.slice(0, 4)) : thisYear,
                        count: 1,
                    });
                    takenNumbers.push(assetNumber);
                    const asset = {
                        id: crypto.randomUUID(),
                        assetNumber,
                        name: n.name,
                        categoryId: category ? category.id : null,
                        manufacturer: n.manufacturer,
                        modelName: n.modelName,
                        serialNumber: n.serialNumber,
                        acquisitionDate: n.acquisitionDate ?? null,
                        acquisitionCost: n.acquisitionCost ?? null,
                        acquisitionMethod: null,
                        usefulLifeYears: null,
                        team: n.departmentCode,
                        custodianUserId: null,
                        custodianName: n.custodianName ?? null,
                        deputyCustodianName: n.deputyCustodianName ?? null,
                        operationalStatus: n.operationalStatus,
                        usageType: 'DEDICATED',
                        notes: n.notes ?? null,
                        isActive: true,
                        deactivatedAt: null,
                        deactivationReason: null,
                        createdBy: req.auth ? req.auth.id : null,
                        createdAt: nowIso(),
                        updatedAt: nowIso(),
                    };
                    assets.push(asset);
                    insertedAssets.push(asset);
                    roomIdByAssetId.set(asset.id, room ? room.id : null);
                    row.actionTaken = 'INSERTED';
                    row.targetAssetId = asset.id;
                    insertedCount++;
                }
            }
            for (const row of rows) {
                if (row.validationStatus === 'ERROR') row.actionTaken = 'SKIPPED';
            }
            if (createdCategories.length) await persistData(CATEGORIES_FILE, categories);
            if (createdRooms.length) await persistData(SPACES_FILE, spaces);
            await persistData(ASSETS_FILE, assets);
            for (const [assetId, roomId] of roomIdByAssetId) {
                await applyLocation(assetId, { roomId, zoneId: null, furnitureId: null, shelfSlot: null, note: null }, req, 'IMPORT_PLACEMENT');
            }
            for (const asset of insertedAssets) {
                if (job.autoIssueQr) {
                    await issueQrForAsset(asset, req, 'IMPORT');
                    qrIssuedCount++;
                }
            }
            job.status = 'COMMITTED';
            job.createdCategoryIds = createdCategories.map((c) => c.id);
            job.createdRoomIds = createdRooms.map((r) => r.id);
            job.committedRows = insertedCount + updatedCount;
            job.committedAt = nowIso();
            await persistData(IMPORT_ROWS_FILE, load(IMPORT_ROWS_FILE).map((r) => {
                const updated = rows.find((x) => x.id === r.id);
                return updated || r;
            }));
            await persistData(IMPORTS_FILE, jobs);
            await appendAudit({ action: 'IMPORT_COMMITTED', entityType: 'DataImport', entityId: job.id, req, detail: { filename: job.filename, importMode: job.importMode, insertedCount, updatedCount, skippedErrorCount: rows.filter((r) => r.actionTaken === 'SKIPPED').length, qrIssuedCount } });
            return res.json({ success: true, data: { job: serializeImportJob(job), insertedCount, updatedCount, skippedErrorCount: rows.filter((r) => r.actionTaken === 'SKIPPED').length, qrIssuedCount } });
        } catch (err) {
            console.error('[ASSET_IMPORT_COMMIT_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '가져오기 커밋 중 오류가 발생했습니다.' });
        }
    });

    // 롤백: 커밋된 작업만 되돌린다. 신규 삽입은 소프트 삭제(+QR 폐기), 수정은 스냅샷 복원, 재롤백 409.
    router.post('/imports/:id/rollback', requireAdmin, async (req, res) => {
        try {
            const jobs = load(IMPORTS_FILE);
            const job = jobs.find((j) => j.id === req.params.id);
            if (!job) return res.status(404).json({ success: false, error: '가져오기 작업을 찾을 수 없습니다.' });
            if (job.status === 'ROLLED_BACK') return res.status(409).json({ success: false, error: '이미 롤백된 작업입니다.', code: 'IMPORT_ALREADY_ROLLED_BACK' });
            if (job.status !== 'COMMITTED') return res.status(409).json({ success: false, error: '커밋된 작업만 롤백할 수 있습니다.', code: 'IMPORT_NOT_COMMITTED' });
            const rows = load(IMPORT_ROWS_FILE).filter((r) => r.jobId === job.id).sort((a, b) => a.rowNumber - b.rowNumber);
            const assets = load(ASSETS_FILE);
            const qrs = load(QR_CODES_FILE);
            const locations = load(LOCATIONS_FILE);
            let insertedRolledBack = 0;
            let updatedRestored = 0;
            let qrRevoked = false;
            let locationChanged = false;
            for (const row of rows) {
                if (row.actionTaken === 'INSERTED') {
                    const asset = assets.find((a) => a.id === row.targetAssetId);
                    if (asset && asset.isActive) {
                        asset.isActive = false;
                        asset.deactivatedAt = nowIso();
                        asset.deactivationReason = 'IMPORT_ROLLBACK';
                        asset.updatedAt = nowIso();
                        insertedRolledBack++;
                    }
                    for (const q of qrs) {
                        if (q.assetId === row.targetAssetId && (q.status === 'ACTIVE' || q.status === 'DAMAGED_REPORTED')) {
                            q.status = 'REVOKED';
                            q.revokedBy = req.auth ? req.auth.id : null;
                            q.revokedAt = nowIso();
                            q.revokeReason = 'IMPORT_ROLLBACK';
                            qrRevoked = true;
                        }
                    }
                    row.actionTaken = 'ROLLED_BACK';
                } else if (row.actionTaken === 'UPDATED') {
                    const asset = assets.find((a) => a.id === row.targetAssetId);
                    const snap = row.beforeAssetSnapshot;
                    if (asset && snap && snap.asset) {
                        Object.assign(asset, {
                            name: snap.asset.name, categoryId: snap.asset.categoryId, manufacturer: snap.asset.manufacturer,
                            modelName: snap.asset.modelName, serialNumber: snap.asset.serialNumber, team: snap.asset.team,
                            operationalStatus: snap.asset.operationalStatus, updatedAt: nowIso(),
                            ...('notes' in snap.asset ? { acquisitionDate: snap.asset.acquisitionDate, acquisitionCost: snap.asset.acquisitionCost, notes: snap.asset.notes } : {}),
                            ...('custodianName' in snap.asset ? { custodianName: snap.asset.custodianName, deputyCustodianName: snap.asset.deputyCustodianName } : {}),
                        });
                        updatedRestored++;
                    }
                    if (snap && snap.location) {
                        const loc = locations.find((l) => l.assetId === row.targetAssetId);
                        if (loc) Object.assign(loc, { ...snap.location });
                        else locations.push({ ...snap.location });
                        locationChanged = true;
                    }
                    // 스냅샷 위치가 null이었던 경우(가져오기가 위치를 바꾸지 않으므로) 커밋 이후
                    // 별도 경로로 생긴 위치 행은 지우지 않는다. 가져오기 롤백 범위를 넘기 때문이다.
                    row.actionTaken = 'ROLLED_BACK';
                }
            }
            await persistData(ASSETS_FILE, assets);
            if (qrRevoked) await persistData(QR_CODES_FILE, qrs);
            if (locationChanged) await persistData(LOCATIONS_FILE, locations);
            const activeAssetIds = new Set(assets.filter((a) => a.isActive).map((a) => a.id));
            const categories = load(CATEGORIES_FILE);
            const removedCategories = categories.filter((c) => (job.createdCategoryIds || []).includes(c.id) && c.isActive
                && !assets.some((a) => a.isActive && a.categoryId === c.id));
            for (const category of removedCategories) Object.assign(category, { isActive: false, updatedAt: nowIso() });
            if (removedCategories.length) await persistData(CATEGORIES_FILE, categories);
            const spaces = load(SPACES_FILE);
            const removedRooms = spaces.filter((s) => (job.createdRoomIds || []).includes(s.id) && s.isActive
                && !locations.some((l) => l.roomId === s.id && activeAssetIds.has(l.assetId))
                && !spaces.some((child) => child.parentId === s.id && child.isActive));
            for (const room of removedRooms) Object.assign(room, { isActive: false, updatedAt: nowIso() });
            if (removedRooms.length) await persistData(SPACES_FILE, spaces);
            job.status = 'ROLLED_BACK';
            job.rolledBackAt = nowIso();
            await persistData(IMPORT_ROWS_FILE, load(IMPORT_ROWS_FILE).map((r) => {
                const updated = rows.find((x) => x.id === r.id);
                return updated || r;
            }));
            await persistData(IMPORTS_FILE, jobs);
            await appendAudit({ action: 'IMPORT_ROLLED_BACK', entityType: 'DataImport', entityId: job.id, req, detail: { filename: job.filename, insertedRolledBack, updatedRestored } });
            return res.json({ success: true, data: { job: serializeImportJob(job), insertedRolledBack, updatedRestored, removedCategoryCount: removedCategories.length, removedRoomCount: removedRooms.length } });
        } catch (err) {
            console.error('[ASSET_IMPORT_ROLLBACK_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '가져오기 롤백 중 오류가 발생했습니다.' });
        }
    });

    // 내보내기: 프리셋 ALL_ASSETS·DISCREPANCY_ASSETS·UNCHECKED_ASSETS·AUDIT_LOGS.
    // XLSX는 ALL_ASSETS 1종만 지원한다 (원본 규칙). AUDIT_LOGS는 관리자 전용·최대 5000행.
    // 모든 텍스트 셀은 수식 주입 방어, 숫자 셀은 숫자 타입을 유지한다.
    router.get('/exports', async (req, res) => {
        try {
            const preset = asString(req.query.preset) || 'ALL_ASSETS';
            const format = asString(req.query.format) || 'csv';
            const PRESETS = ['ALL_ASSETS', 'DISCREPANCY_ASSETS', 'UNCHECKED_ASSETS', 'AUDIT_LOGS'];
            if (!PRESETS.includes(preset)) return res.status(400).json({ success: false, error: '유효하지 않은 내보내기 프리셋(preset)입니다.' });
            if (format !== 'csv' && format !== 'xlsx') return res.status(400).json({ success: false, error: 'format은 csv 또는 xlsx여야 합니다.' });
            if (format === 'xlsx' && preset !== 'ALL_ASSETS') {
                return res.status(400).json({ success: false, error: 'XLSX 내보내기는 전체 자산(ALL_ASSETS)만 지원합니다.', code: 'EXPORT_FORMAT_NOT_SUPPORTED' });
            }
            if (preset === 'AUDIT_LOGS' && !isAdmin(req)) {
                return res.status(403).json({ success: false, error: '관리자 권한이 필요합니다.' });
            }
            const dateStamp = todayKst().replace(/-/g, '');
            const scopedAssets = load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a));
            const categories = load(CATEGORIES_FILE);
            const spaces = load(SPACES_FILE);
            const locations = load(LOCATIONS_FILE);
            const assetRow = (a) => {
                const category = a.categoryId ? categories.find((c) => c.id === a.categoryId) || null : null;
                const loc = locations.find((l) => l.assetId === a.id) || null;
                const room = loc && loc.roomId ? spaces.find((s) => s.id === loc.roomId && s.kind === 'room') || null : null;
                return [
                    a.assetNumber, a.name, category ? category.name : '', a.manufacturer || '', a.modelName || '',
                    a.serialNumber || '', a.operationalStatus, a.team || '', room ? room.name : '',
                    a.acquisitionDate || '', (isAdmin(req) || isManager(req)) ? (a.acquisitionCost ?? '') : '',
                    a.custodianName || '', a.deputyCustodianName || '',
                ];
            };
            let headers;
            let aoa;
            if (preset === 'AUDIT_LOGS') {
                headers = ['일시', '액션', '카테고리(대상 종류)', '대상ID', '행위자', '행위자 역할', '상세'];
                const logs = load(AUDIT_FILE);
                logs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
                const sliced = logs.slice(0, 5000);
                aoa = [headers, ...sliced.map((l) => [
                    l.createdAt, l.action, l.entityType, l.entityId || '', l.actorName || '', l.actorRole || '',
                    l.detail ? JSON.stringify(l.detail) : '',
                ])];
            } else {
                headers = ['자산번호', '품명', '분류', '제조사', '모델명', '시리얼', '운영상태', '팀', '사무실', '취득일', '취득가', '관리책임자(정)', '관리책임자(부)'];
                let list = scopedAssets;
                if (preset === 'DISCREPANCY_ASSETS') {
                    const badIds = new Set(load(INVENTORY_CHECKS_FILE)
                        .filter((c) => !c.isLocationMatched || DISCREPANCY_RESULT_STATUSES.includes(c.resultStatus))
                        .map((c) => c.assetId));
                    list = scopedAssets.filter((a) => badIds.has(a.id));
                } else if (preset === 'UNCHECKED_ASSETS') {
                    const activePlans = load(INVENTORY_PLANS_FILE).filter((p) => p.isActive && p.status !== 'CANCELLED');
                    const activePlanIds = new Set(activePlans.map((p) => p.id));
                    const checkedTargetIds = new Set(load(INVENTORY_CHECKS_FILE).filter((c) => activePlanIds.has(c.planId)).map((c) => c.targetId));
                    const uncheckedAssetIds = new Set(load(INVENTORY_TARGETS_FILE)
                        .filter((t) => activePlanIds.has(t.planId) && !checkedTargetIds.has(t.id))
                        .map((t) => t.assetId));
                    list = scopedAssets.filter((a) => uncheckedAssetIds.has(a.id));
                }
                aoa = [headers, ...list.map(assetRow)];
            }
            const rowCount = aoa.length - 1;
            await appendAudit({ action: 'DATA_EXPORTED', entityType: 'Export', entityId: null, req, detail: { preset, format, rowCount } });
            if (format === 'xlsx') {
                const sanitized = aoa.map((row, ri) => row.map((cell) => (ri === 0 ? sanitizeExcelCell(cell) : formatExportCell(cell))));
                const ws = XLSX.utils.aoa_to_sheet(sanitized);
                sanitizeWorksheetStrings(ws);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'assets');
                const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
                res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
                res.setHeader('Content-Disposition', `attachment; filename="assets_${dateStamp}.xlsx"`);
                return res.send(buffer);
            }
            const lines = aoa.map((row, ri) => row.map((cell) => {
                const value = ri === 0 ? String(cell) : formatExportCell(cell);
                return csvEscape(value);
            }).join(','));
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="asset-export_${preset}_${dateStamp}.csv"`);
            return res.send(`\uFEFF${lines.join('\n')}`);
        } catch (err) {
            console.error('[ASSET_EXPORT_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '내보내기 중 오류가 발생했습니다.' });
        }
    });

    // 대시보드 지표 (로그인 전체, 비관리자는 팀 스코프 적용).
    // 미확인(365일): 현재 위치 행이 없거나 lastVerifiedAt이 없거나 365일보다 오래된 활성 자산.
    // 신규 자산은 lastVerifiedAt이 null이므로 승인으로 확인되기 전까지 미확인으로 센다 (원본 의도 동일).
    router.get('/dashboard/metrics', (req, res) => {
        const scopedAssets = load(ASSETS_FILE).filter((a) => a.isActive && inTeamScope(req, a));
        const scopedIds = new Set(scopedAssets.map((a) => a.id));
        const byOperationalStatus = {};
        for (const s of OPERATIONAL_STATUSES) byOperationalStatus[s] = 0;
        for (const a of scopedAssets) {
            if (byOperationalStatus[a.operationalStatus] === undefined) byOperationalStatus[a.operationalStatus] = 0;
            byOperationalStatus[a.operationalStatus]++;
        }
        const checks = load(INVENTORY_CHECKS_FILE).filter((c) => scopedIds.has(c.assetId));
        const discrepancyCount = checks.filter((c) => !c.isLocationMatched).length;
        const unapprovedCount = checks.filter((c) => c.approvalStatus === 'PENDING').length;
        const locations = load(LOCATIONS_FILE);
        const locByAsset = new Map(locations.map((l) => [l.assetId, l]));
        const spaces = load(SPACES_FILE);
        const categories = load(CATEGORIES_FILE);
        const countedBy = (nameOf) => {
            const counts = new Map();
            for (const a of scopedAssets) counts.set(nameOf(a), (counts.get(nameOf(a)) || 0) + 1);
            return [...counts].map(([name, count]) => ({ name, count }))
                .sort((a, b) => (a.name === null) - (b.name === null) || b.count - a.count || String(a.name).localeCompare(String(b.name), 'ko'));
        };
        const byRoom = countedBy((a) => placeOf(locByAsset.get(a.id), spaces).roomName);
        const byCategory = countedBy((a) => (categories.find((c) => c.id === a.categoryId) || {}).name || null);
        const cutoff = Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000;
        let staleOver365Days = 0;
        for (const a of scopedAssets) {
            const loc = locByAsset.get(a.id);
            if (!loc || !loc.lastVerifiedAt || Date.parse(loc.lastVerifiedAt) < cutoff) staleOver365Days++;
        }
        let plans = load(INVENTORY_PLANS_FILE).filter((p) => p.isActive);
        if (!isAdmin(req) && req.auth.team) plans = plans.filter((p) => !p.team || p.team === req.auth.team);
        plans.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        const latest = plans[0] || null;
        let latestPlan = null;
        if (latest) {
            const targets = load(INVENTORY_TARGETS_FILE).filter((t) => t.planId === latest.id);
            const processedCount = targets.filter((t) => t.status !== 'UNCHECKED' && t.status !== 'DRAFT').length;
            latestPlan = {
                id: latest.id, name: latest.name, status: latest.status,
                targetCount: targets.length, processedCount, progress: computeInventoryProgress(targets),
            };
        }
        return res.json({
            success: true,
            data: {
                totalAssets: scopedAssets.length,
                byOperationalStatus,
                byVerificationStatus: { VERIFIED: scopedAssets.length - staleOver365Days, UNVERIFIED: staleOver365Days },
                byRoom,
                byCategory,
                discrepancyCount,
                unapprovedCount,
                staleOver365Days,
                latestPlan,
                generatedAt: nowIso(),
            },
        });
    });

    // 관리자: ASSET_AUDIT_ACCESS 플래그 부여·회수 (admin 전용).
    // AccountsPage 토글 UI는 이번 단계에서 붙이지 않는다 (아래 사유, STAGE3_CHECK.md 참조).
    // 부여 방식은 기존 voice-access/online-survey-access 엔드포인트와 동일하며,
    // 세션에 권한이 스냅샷으로 들어 있으므로 부여 후에는 재로그인이 필요하다.
    router.post('/admin/asset-audit-access/:userId', requireAdmin, async (req, res) => {
        try {
            if (!req.body || typeof req.body.granted !== 'boolean') {
                return res.status(400).json({ success: false, error: 'granted 값은 true 또는 false여야 합니다.' });
            }
            const granted = req.body.granted;
            const users = getData('Users', []);
            const targetIndex = users.findIndex((u) => u && String(u.id) === String(req.params.userId));
            if (targetIndex === -1) return res.status(404).json({ success: false, error: '대상 사용자를 찾을 수 없습니다.' });
            const targetUser = users[targetIndex];
            if (targetUser.status !== 'active') {
                return res.status(400).json({ success: false, error: '비활성 또는 정지된 사용자에게는 권한을 부여할 수 없습니다.' });
            }
            let updatedPermissions;
            if (Array.isArray(targetUser.permissions)) {
                updatedPermissions = granted
                    ? (targetUser.permissions.includes('ASSET_AUDIT_ACCESS') ? [...targetUser.permissions] : [...targetUser.permissions, 'ASSET_AUDIT_ACCESS'])
                    : targetUser.permissions.filter((p) => p !== 'ASSET_AUDIT_ACCESS');
            } else if (typeof targetUser.permissions === 'object' && targetUser.permissions !== null) {
                updatedPermissions = { ...targetUser.permissions, ASSET_AUDIT_ACCESS: granted };
            } else {
                updatedPermissions = { ASSET_AUDIT_ACCESS: granted };
            }
            const updatedUser = { ...targetUser, permissions: updatedPermissions };
            const updatedUsers = [...users.slice(0, targetIndex), updatedUser, ...users.slice(targetIndex + 1)];
            await persistData('Users', updatedUsers);
            await appendAudit({ action: granted ? 'ASSET_AUDIT_ACCESS_GRANTED' : 'ASSET_AUDIT_ACCESS_REVOKED', entityType: 'User', entityId: updatedUser.id, req, detail: {} });
            const { password, ...safeUser } = updatedUser;
            return res.json({ success: true, user: safeUser, note: '권한 변경 후 대상 사용자는 재로그인해야 적용됩니다.' });
        } catch (err) {
            console.error('[ASSET_AUDIT_ACCESS_ERROR]:', err.message);
            return res.status(500).json({ success: false, error: '감사자 권한 변경 중 오류가 발생했습니다.' });
        }
    });

    return router;
}
