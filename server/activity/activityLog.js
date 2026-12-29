import { safeDecodeURIComponent } from '../http/asyncRouter.js';

const ACTIVITY_FILE = 'ActivityLogs';
const SESSION_FILE = 'Logs';
const MAX_ENTRIES = 20000;
const DEFAULT_LIMIT = 300;
const MAX_LIMIT = 2000;

const REFERRAL_FIELD_LABELS = {
    name: '이름', phone: '연락처', gender: '성별', age: '연령', birthDate: '생년월일', address: '주소',
    team: '소속팀', subTeam: '세부팀', assignee: '담당자', assignedStaffId: '담당자', assignedUserId: '담당자',
    requestDate: '의뢰날짜', referralPath: '의뢰경로', requestAgency: '의뢰기관', agency: '의뢰기관',
    requestorName: '의뢰자', requesterName: '의뢰자', agencyPhone: '의뢰기관 연락처', requesterPhone: '의뢰자 연락처',
    requesterFax: '의뢰자 팩스', requesterEmail: '의뢰자 이메일',
    diagnosisProtectionRequest: '진단보호신청', writtenRequest: '서면의뢰', phoneRequest: '전화의뢰',
    diagnosisName: '진단명', interventionContent: '개입내용', actionResult: '조치결과', closureStatus: '종결여부',
    registrationStatus: '등록여부', policeIntervention: '경찰개입', criLevel: '위기등급', region: '지역',
    reply: '회신', replyStatus: '회신상태', isUnregistered: '미등록 모니터링', isWebsiteReferral: '홈페이지 의뢰',
    referralStatus: '의뢰상태', medicalInsurance: '의료보장', disabilityStatus: '장애여부',
    guardianPresence: '보호자 유무', guardianName: '보호자 이름', guardianRelation: '보호자 관계',
    guardianPhone: '보호자 연락처', guardianNotes: '보호자 메모', consentToReferral: '의뢰 동의',
    consentNotes: '동의 메모', problem: '주호소', reason: '의뢰사유',
    attachments: '첨부파일', officialDoc: '공문', notes: '상담기록', nextContactDate: '다음 연락일',
};

const UNTRACKED_REFERRAL_FIELDS = new Set([
    'version', 'updatedAt', 'lastModifiedBy', 'latestNote', 'latestNoteDate',
    'isSeen', 'websiteReferralSeenAt', 'externalReceivedAt', 'firstScrapedAt', 'lastSyncedAt',
]);

const ROUTE_ACTIONS = [
    ['POST', /^\/api\/users$/, '계정', '계정 추가', req => req.body?.id],
    ['PUT', /^\/api\/users$/, '계정', '계정 수정', req => req.body?.id],
    ['DELETE', /^\/api\/users\/([^/]+)$/, '계정', '계정 삭제', (req, m) => safeDecodeURIComponent(m[1])],
    ['PATCH', /^\/api\/users\/([^/]+)\/online-survey-access$/, '계정', '온라인 설문 권한 변경', (req, m) => safeDecodeURIComponent(m[1])],
    ['PATCH', /^\/api\/users\/([^/]+)\/voice-access$/, '계정', '음성 분석 권한 변경', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/users\/import$/, '계정', '계정 엑셀 가져오기'],
    ['POST', /^\/api\/users\/reset-password$/, '계정', '비밀번호 초기화', req => req.body?.targetId],
    ['POST', /^\/api\/users\/change-password$/, '계정', '비밀번호 변경', req => req.body?.userId],
    ['PUT', /^\/api\/settings$/, '기관 설정', '기관 설정 변경'],
    ['POST', /^\/api\/system\/manual-update$/, '시스템 업데이트', '수동 업데이트 확인·적용 요청'],
    ['PUT', /^\/api\/case-meeting-reports\/([^/]+)$/, '통계/보고서', '사례회의 결과보고 저장', (req, m) => safeDecodeURIComponent(m[1])],
    ['PUT', /^\/api\/intake-assignment\/settings$/, '기관 설정', '신규 의뢰 팀 배정 담당 변경'],
    ['PUT', /^\/api\/intake-assignment\/pending\/([^/]+)\/team$/, '신규 의뢰', '팀 배정', req => req.body?.team || '배정 취소'],
    ['PUT', /^\/api\/intake-assignment\/pending\/([^/]+)\/staff$/, '신규 의뢰', '담당자 지정', req => req.body?.userId || '지정 취소'],
    ['POST', /^\/api\/intake-assignment\/pending\/([^/]+)\/claim$/, '자살시도자 검토함', '직접 접수', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/suicideattempters$/, '자살시도자', '등록', req => req.body?.name],
    ['PUT', /^\/api\/suicideattempters$/, '자살시도자', '수정', req => req.body?.name],
    ['PATCH', /^\/api\/suicideattempters\/([^/]+)$/, '자살시도자', '수정', (req, m) => safeDecodeURIComponent(m[1])],
    ['DELETE', /^\/api\/suicideattempters\/([^/]+)$/, '자살시도자', '삭제', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/suicideattempters\/bulk-delete$/, '자살시도자', '일괄 삭제', req => `${(req.body?.uids || []).length}건`],
    ['POST', /^\/api\/unregistered$/, '미등록 모니터링', '등록', req => req.body?.name],
    ['PUT', /^\/api\/unregistered$/, '미등록 모니터링', '수정', req => req.body?.name],
    ['DELETE', /^\/api\/unregistered\/([^/]+)$/, '미등록 모니터링', '삭제'],
    ['POST', /^\/api\/trash\/restore$/, '휴지통', '복원'],
    ['DELETE', /^\/api\/trash\/([^/]+)$/, '휴지통', '영구 삭제'],
    ['POST', /^\/api\/budget\/plans$/, '예산', '예산 계획 저장'],
    ['POST', /^\/api\/budget\/transactions$/, '예산', '품의 내역 저장'],
    ['POST', /^\/api\/budget\/metadata$/, '예산', '예산 설정 저장'],
    ['POST', /^\/api\/budget\/hierarchy$/, '예산', '예산 항목 구조 저장', req => req.query?.year],
    ['POST', /^\/api\/pcassets$/, '자산', '자산 저장'],
    ['POST', /^\/api\/upload$/, '첨부파일', '업로드', req => req.body?.fileName || req.body?.name],
    ['DELETE', /^\/api\/deleteFile\/([^/]+)\/([^/]+)$/, '첨부파일', '삭제', (req, m) => safeDecodeURIComponent(m[2])],
    ['POST', /^\/api\/analysis-results$/, '사례분석', '분석 결과 저장', req => req.body?.name],
    ['DELETE', /^\/api\/analysis-results\/([^/]+)$/, '사례분석', '분석 결과 삭제', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/analysis\/current$/, '사례분석', '현재 분석 저장'],
    ['POST', /^\/api\/analysis\/briefing-comments$/, '사례분석', '브리핑 코멘트 등록'],
    ['PUT', /^\/api\/analysis\/briefing-comments$/, '사례분석', '브리핑 코멘트 수정'],
    ['DELETE', /^\/api\/analysis\/briefing-comments$/, '사례분석', '브리핑 코멘트 삭제'],
    ['DELETE', /^\/api\/pending-referrals\/([^/]+)$/, '홈페이지 의뢰', '의뢰 제외', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/website-referrals\/sync$/, '홈페이지 의뢰', '새로고침(동기화)'],
    ['POST', /^\/api\/pending-referrals\/([^/]+)\/restore$/, '홈페이지 의뢰', '제외 취소', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/surveys\/import$/, '온라인 설문', '수동 가져오기'],
    ['POST', /^\/api\/surveys\/campaigns$/, '온라인 설문', '캠페인 생성', req => req.body?.code],
    ['PATCH', /^\/api\/surveys\/campaigns\/([^/]+)$/, '온라인 설문', '캠페인 수정', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/surveys\/bulk-campaign$/, '온라인 설문', '캠페인 일괄 지정', req => `${(req.body?.submissionIds || []).length}건 → ${req.body?.campaignCode || ''}`],
    ['POST', /^\/api\/surveys\/bulk-delete$/, '온라인 설문', '일괄 삭제', req => `${(req.body?.submissionIds || []).length}건`],
    ['POST', /^\/api\/surveys\/bulk-assign$/, '온라인 설문', '담당자 일괄 배정', req => `${(req.body?.submissionIds || []).length}건 → ${req.body?.targetUserId || ''}`],
    ['POST', /^\/api\/surveys\/([^/]+)\/assign$/, '온라인 설문', '담당자 배정', (req, m) => `${m[1]} → ${req.body?.assignedUserId || ''}`],
    ['POST', /^\/api\/surveys\/([^/]+)\/reassign$/, '온라인 설문', '담당자 변경', (req, m) => `${m[1]} → ${req.body?.assignedUserId || ''}`],
    ['POST', /^\/api\/surveys\/([^/]+)\/unassign$/, '온라인 설문', '담당자 배정 해제', (req, m) => m[1]],
    ['POST', /^\/api\/surveys\/([^/]+)\/consultation-status$/, '온라인 설문', '상담 상태 변경', (req, m) => `${m[1]} → ${req.body?.consultationStatus || ''}`],
    ['POST', /^\/api\/surveys\/submissions\/([^/]+)\/soft-delete$/, '온라인 설문', '응답 삭제', (req, m) => m[1]],
    ['POST', /^\/api\/surveys\/admin\/submissions\/([^/]+)\/restore$/, '온라인 설문', '응답 복원', (req, m) => m[1]],
    ['DELETE', /^\/api\/surveys\/admin\/submissions\/([^/]+)$/, '온라인 설문', '응답 영구 삭제', (req, m) => m[1]],
    ['POST', /^\/api\/mhis\/templates$/, 'MHIS 채우기', '화면 추가', req => req.body?.name],
    ['PUT', /^\/api\/mhis\/templates\/[^/]+$/, 'MHIS 채우기', '칸 순서 저장', req => req.body?.name],
    ['DELETE', /^\/api\/mhis\/templates\/[^/]+$/, 'MHIS 채우기', '화면 삭제'],
    ['POST', /^\/api\/mhis\/jobs$/, 'MHIS 채우기', '채우기 준비', req => req.body?.referralId],
    ['POST', /^\/api\/software\/licenses$/, '소프트웨어', '소프트웨어 등록', req => req.body?.name],
    ['PATCH', /^\/api\/software\/licenses\/[^/]+$/, '소프트웨어', '소프트웨어 고침', req => req.body?.name],
    ['DELETE', /^\/api\/software\/licenses\/[^/]+$/, '소프트웨어', '소프트웨어 뺌'],
    ['POST', /^\/api\/software\/pcs$/, '소프트웨어', 'PC 등록', req => req.body?.name],
    ['POST', /^\/api\/software\/pcs\/self-report$/, '소프트웨어', '내 PC 사양 자동 입력', req => req.body?.name],
    ['PATCH', /^\/api\/software\/pcs\/[^/]+$/, '소프트웨어', 'PC 고침', req => req.body?.name],
    ['DELETE', /^\/api\/software\/pcs\/[^/]+$/, '소프트웨어', 'PC 뺌'],
    ['POST', /^\/api\/software\/installs$/, '소프트웨어', '설치 기록 추가'],
    ['DELETE', /^\/api\/software\/installs\/[^/]+$/, '소프트웨어', '설치 기록 뺌'],
    ['POST', /^\/api\/assets-v2\/assets$/, '자산관리', '자산 등록', req => req.body?.name],
    ['POST', /^\/api\/assets-v2\/assets\/custodians$/, '자산관리', '관리책임자 한꺼번에 지정'],
    ['PUT', /^\/api\/assets-v2\/assets\/[^/]+\/photo$/, '자산관리', '비품 사진 넣기'],
    ['DELETE', /^\/api\/assets-v2\/assets\/[^/]+\/photo$/, '자산관리', '비품 사진 빼기'],
    ['PATCH', /^\/api\/assets-v2\/assets\/([^/]+)$/, '자산관리', '자산 수정', (req, m) => safeDecodeURIComponent(m[1])],
    ['DELETE', /^\/api\/assets-v2\/assets\/([^/]+)$/, '자산관리', '자산 삭제', (req, m) => safeDecodeURIComponent(m[1])],
    ['POST', /^\/api\/assets-v2\/inventory-checks$/, '자산관리', '재물조사 제출'],
    ['POST', /^\/api\/assets-v2\/inventory-plans\/[^/]+\/mark-unfound$/, '자산관리', '재물조사 못 찾은 비품 기록'],
    ['POST', /^\/api\/assets-v2\/qr-codes\/issue-missing$/, '자산관리', 'QR 일괄 발급'],
    ['POST', /^\/api\/assets-v2\/place-qr\/issue-missing$/, '자산관리', '보관함 QR 발급'],
    ['POST', /^\/api\/assets-v2\/inventory-checks\/place$/, '자산관리', '재물조사 보관함 확인'],
    ['POST', /^\/api\/assets-v2\/place-qr\/[^/]+\/reissue$/, '자산관리', '보관함 QR 새로 만들기'],
    ['PUT', /^\/api\/assets-v2\/inventory-settings$/, '자산관리', '재물조사 참여 설정 변경'],
    ['PUT', /^\/api\/assets-v2\/rooms\/[^/]+\/layout$/, '자산관리', '사무실 배치 저장'],
    ['PUT', /^\/api\/assets-v2\/avatars\/me$/, '자산관리', '내 캐릭터 저장'],
    ['POST', /^\/api\/assets-v2\/rooms$/, '자산관리', '사무실 추가', req => req.body?.name],
    ['PATCH', /^\/api\/assets-v2\/categories\/[^/]+$/, '자산관리', '분류 수정', req => req.body?.name],
    ['DELETE', /^\/api\/assets-v2\/categories\/[^/]+$/, '자산관리', '분류 삭제'],
    ['POST', /^\/api\/assets-v2\/imports(\/xlsx)?$/, '자산관리', '자산 가져오기'],
];

const UNRECORDED_ROUTES = [
    /^\/api\/auth\//,
    /^\/api\/activity$/,
    /^\/api\/referrals/,
    /^\/api\/saveNotes$/,
    /^\/api\/setup$/,
    /^\/api\/website-referrals\/mark-seen$/,
    /^\/api\/surveys\/admin\/purge-demo\/dry-run$/,
    /^\/api\/suicide-share\//,
    /^\/api\/ocro\/feedback(?:\/|$)/,
];

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MERGE_WINDOW_MS = 10 * 60 * 1000;

const KO_DATE = /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(오전|오후)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/;

export function parseLogTime(value) {
    if (!value) return null;
    const text = String(value);
    const ko = text.match(KO_DATE);
    if (ko) {
        const [, y, mo, d, meridiem, h, mi, s] = ko;
        let hour = Number(h);
        if (meridiem === '오전' && hour === 12) hour = 0;
        if (meridiem === '오후' && hour !== 12) hour += 12;
        const kst = Date.UTC(Number(y), Number(mo) - 1, Number(d), hour, Number(mi), Number(s || 0)) - 9 * 3600_000;
        return new Date(kst).toISOString();
    }
    const ms = Date.parse(text);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const isEqual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function changedReferralFields(before, after) {
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    const labels = [];
    for (const key of keys) {
        if (UNTRACKED_REFERRAL_FIELDS.has(key) || isEqual(before?.[key], after?.[key])) continue;
        const label = REFERRAL_FIELD_LABELS[key] || key;
        if (!labels.includes(label)) labels.push(label);
    }
    return labels;
}

export function referralChangeEntries(before, after) {
    const beforeById = new Map(before.filter(Boolean).map(r => [r.referralId, r]));
    const afterById = new Map(after.filter(Boolean).map(r => [r.referralId, r]));
    const target = r => [r.refNo, r.name].filter(Boolean).join(' ');
    const entries = [];
    for (const [id, record] of afterById) {
        const previous = beforeById.get(id);
        if (!previous) {
            entries.push({ action: '등록', target: target(record), details: '' });
            continue;
        }
        const fields = changedReferralFields(previous, record);
        if (fields.length) entries.push({ action: '수정', target: target(record), details: `변경 항목: ${fields.join(', ')}` });
    }
    for (const [id, record] of beforeById) {
        if (!afterById.has(id)) entries.push({ action: '삭제', target: target(record), details: '휴지통으로 이동' });
    }
    return entries.map(e => ({ ...e, menu: '의뢰 관리' }));
}

export function createActivityLog({ getData, persistData }) {
    const userNameOf = id => (getData('Users', []).find(u => u && u.id === id) || {}).name || '';

    const record = async (actorId, entries) => {
        if (!entries.length) return;
        const at = new Date().toISOString();
        const logs = getData(ACTIVITY_FILE, []);
        entries.forEach((entry, i) => {
            const next = {
                id: `act_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
                at,
                kind: entry.kind || 'work',
                userId: actorId || '',
                user: entry.user || userNameOf(actorId) || actorId || 'system',
                menu: entry.menu || '',
                action: entry.action,
                target: entry.target ? String(entry.target) : '',
                details: entry.details || '',
            };
            const previous = logs.findLast(l => l && l.userId === next.userId && l.kind === next.kind && l.menu === next.menu && l.action === next.action && l.target === next.target);
            const isRepeat = previous && previous.details === next.details && Date.parse(at) - Date.parse(previous.at) < MERGE_WINDOW_MS;
            if (isRepeat) previous.at = at;
            else logs.push(next);
        });
        if (logs.length > MAX_ENTRIES) logs.splice(0, logs.length - MAX_ENTRIES);
        await persistData(ACTIVITY_FILE, logs);
    };

    const routeRecorder = (req, res, next) => {
        if (!MUTATING_METHODS.has(req.method)) return next();
        const path = req.originalUrl.split('?')[0];
        if (UNRECORDED_ROUTES.some(pattern => pattern.test(path))) return next();
        const rule = ROUTE_ACTIONS.find(([method, pattern]) => method === req.method && pattern.test(path));
        res.on('finish', () => {
            if (res.statusCode >= 400 || !req.auth) return;
            const entry = rule
                ? { menu: rule[2], action: rule[3], target: rule[4] ? rule[4](req, path.match(rule[1])) : '' }
                : { menu: '기타', action: `${req.method} 요청`, details: path };
            record(req.auth.id, [entry]).catch(err => console.error('❌ activity log write failed:', err.message));
        });
        next();
    };

    const list = ({ user = '', kind = '', q = '', from = '', to = '', limit = DEFAULT_LIMIT } = {}) => {
        const names = new Map(getData('Users', []).filter(Boolean).map(u => [u.id, u.name]));
        const work = getData(ACTIVITY_FILE, []).filter(Boolean).map(l => ({
            kind: l.kind || 'work',
            at: l.at || parseLogTime(l.timestamp),
            userId: l.userId || [...names].find(([, name]) => name === l.user)?.[0] || '',
            user: l.user || names.get(l.userId) || l.userId || '',
            menu: l.menu || '',
            action: l.action || '',
            target: l.target || '',
            details: l.details || '',
        }));
        const sessions = getData(SESSION_FILE, []).filter(Boolean).flatMap(l => {
            if (l.action) {
                return [{ kind: 'work', at: parseLogTime(l.timestamp || l.loginTime), userId: l.userId || '', user: l.user || names.get(l.userId) || l.userId || '', menu: '', action: l.action, target: '', details: l.details || '' }];
            }
            const base = { kind: 'access', userId: l.userId || '', user: names.get(l.userId) || l.userId || '', menu: '', target: '' };
            const events = [{ ...base, at: parseLogTime(l.loginTime), action: '로그인', details: '' }];
            if (l.logoutTime) events.push({ ...base, at: parseLogTime(l.logoutTime), action: '로그아웃', details: '' });
            return events;
        });

        const fromMs = from ? Date.parse(`${from}T00:00:00+09:00`) : -Infinity;
        const toMs = to ? Date.parse(`${to}T23:59:59.999+09:00`) : Infinity;
        const needle = q.trim().toLowerCase();
        const filtered = [...work, ...sessions]
            .filter(e => e.at)
            .filter(e => !user || e.userId === user || e.user === user)
            .filter(e => !kind || e.kind === kind)
            .filter(e => { const ms = Date.parse(e.at); return ms >= fromMs && ms <= toMs; })
            .filter(e => !needle || [e.user, e.userId, e.menu, e.action, e.target, e.details].some(v => String(v).toLowerCase().includes(needle)))
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
        const cap = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
        return { total: filtered.length, entries: filtered.slice(0, cap) };
    };

    return { record, routeRecorder, list };
}
