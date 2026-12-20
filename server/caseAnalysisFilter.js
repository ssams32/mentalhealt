const normalizeName = (value) =>
    String(value ?? '').normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');

const cleanRegNo = (value) =>
    String(value ?? '').replace(/[^a-zA-Z0-9]/g, '');

const ALLOWED_META_KEYS = [
    'diagnostics',
    'period',
    'dateRange',
    'analysisDate',
    'createdAt',
    'updatedAt',
    'version',
];

const REQUIRED_ANALYSIS_ARRAY_KEYS = [
    'counselorPerformance',
    'memberPerformance',
    'ispExpiringMembers',
    'ispPlans',
    'briefingMembers',
];

export function validateIncomingCaseAnalysis(incomingData, existingData = null) {
    if (!incomingData || typeof incomingData !== 'object' || Array.isArray(incomingData)) {
        return {
            ok: false,
            code: 'INVALID_ANALYSIS_PAYLOAD',
            message: '유효한 사례분석 데이터가 아닙니다.',
        };
    }

    for (const key of REQUIRED_ANALYSIS_ARRAY_KEYS) {
        if (!Array.isArray(incomingData[key])) {
            return {
                ok: false,
                code: 'PARTIAL_ANALYSIS_PAYLOAD',
                message: `필수 분석 항목(${key})이 누락되었거나 형식이 올바르지 않아 기존 분석 결과를 보호했습니다.`,
            };
        }
    }

    if (incomingData.registrations !== undefined && !Array.isArray(incomingData.registrations)) {
        return {
            ok: false,
            code: 'PARTIAL_ANALYSIS_PAYLOAD',
            message: '등퇴록 등록 목록 형식이 올바르지 않아 기존 분석 결과를 보호했습니다.',
        };
    }

    if (incomingData.deregisteredRegNos !== undefined && !Array.isArray(incomingData.deregisteredRegNos)) {
        return {
            ok: false,
            code: 'PARTIAL_ANALYSIS_PAYLOAD',
            message: '퇴록 번호 목록 형식이 올바르지 않아 기존 분석 결과를 보호했습니다.',
        };
    }

    if (
        incomingData.caseMeeting !== undefined &&
        incomingData.caseMeeting !== null &&
        (typeof incomingData.caseMeeting !== 'object' || Array.isArray(incomingData.caseMeeting))
    ) {
        return {
            ok: false,
            code: 'PARTIAL_ANALYSIS_PAYLOAD',
            message: '사례회의 집계 데이터 형식이 올바르지 않아 기존 분석 결과를 보호했습니다.',
        };
    }

    const totalPrimaryCount =
        incomingData.counselorPerformance.length +
        incomingData.memberPerformance.length +
        incomingData.ispPlans.length +
        incomingData.briefingMembers.length;

    if (totalPrimaryCount === 0) {
        return {
            ok: false,
            code: 'EMPTY_ANALYSIS_PAYLOAD',
            message: '분석된 상담 및 ISP 데이터가 비어 있어 기존 분석 결과를 덮어쓰지 않았습니다.',
        };
    }

    const existingCounselorCount = Array.isArray(existingData?.counselorPerformance)
        ? existingData.counselorPerformance.length
        : 0;
    if (existingCounselorCount > 0 && incomingData.counselorPerformance.length === 0) {
        return {
            ok: false,
            code: 'PARTIAL_ANALYSIS_PAYLOAD',
            message: '상담 실적 데이터가 비어 있는 부분 데이터로는 기존 분석 결과를 덮어쓸 수 없습니다.',
        };
    }

    const existingIspCount = Array.isArray(existingData?.ispPlans) ? existingData.ispPlans.length : 0;
    if (existingIspCount > 0 && incomingData.ispPlans.length === 0) {
        return {
            ok: false,
            code: 'PARTIAL_ANALYSIS_PAYLOAD',
            message: 'ISP 수립 데이터가 비어 있는 부분 데이터로는 기존 분석 결과를 덮어쓸 수 없습니다.',
        };
    }

    return { ok: true };
}

export function mergeAnalysisComments(existingData, incomingData) {
    const existingComments = (existingData && typeof existingData.briefingComments === 'object' && existingData.briefingComments) || {};
    const incoming = incomingData && typeof incomingData === 'object' ? incomingData : {};
    const incomingComments = (incoming.briefingComments && typeof incoming.briefingComments === 'object') ? incoming.briefingComments : {};

    const mergedComments = { ...existingComments };
    for (const [key, list] of Object.entries(incomingComments)) {
        if (Array.isArray(list)) {
            mergedComments[key] = list;
        }
    }
    return {
        ...incoming,
        briefingComments: mergedComments,
    };
}

export function resolveAllowedDepartments(userTeam, settings) {
    const allowed = new Set();
    const trimmedTeam = typeof userTeam === 'string' ? userTeam.trim() : '';
    if (!trimmedTeam) return allowed;
    allowed.add(trimmedTeam);
    if (settings && settings.subTeamParent === trimmedTeam && Array.isArray(settings.subTeams)) {
        for (const sub of settings.subTeams) {
            const name = typeof sub === 'string' ? sub.trim() : sub?.name?.trim();
            if (name) allowed.add(name);
        }
    }
    return allowed;
}

function caseGroupOfProgramOrDept(text = '') {
    const raw = String(text ?? '');
    if (raw.includes('자살')) return 'suicide';
    if (raw.includes('아동') || raw.includes('청소년') || raw.includes('아청')) return 'youth';
    return 'adult';
}

function resolveAllowedCaseGroups(allowedDepts, settings) {
    const groups = new Set();
    if (allowedDepts.size === 0) return groups;

    const teamMap = new Map();
    if (Array.isArray(settings?.teams)) {
        for (const t of settings.teams) {
            if (t?.name) teamMap.set(String(t.name).trim(), t.report || '');
        }
    }
    const subTeamReports = (settings && typeof settings.subTeamReports === 'object' && settings.subTeamReports) || {};

    for (const dept of allowedDepts) {
        const report = subTeamReports[dept] ?? teamMap.get(dept) ?? '';
        if (report === '나이') {
            groups.add('youth');
            groups.add('adult');
        } else if (report) {
            groups.add(caseGroupOfProgramOrDept(report));
        } else if (settings?.subTeamParent !== dept) {
            groups.add(caseGroupOfProgramOrDept(dept));
        }
    }
    return groups;
}

function filterCaseMeetingForTeam(caseMeeting, allowedDepts, settings, isAllowedCounselor) {
    if (!caseMeeting || typeof caseMeeting !== 'object') return undefined;

    const allowedGroups = resolveAllowedCaseGroups(allowedDepts, settings);
    const filteredContacts = {};
    if (caseMeeting.contacts && typeof caseMeeting.contacts === 'object' && allowedGroups.size > 0) {
        for (const [monthKey, groupCounts] of Object.entries(caseMeeting.contacts)) {
            if (!groupCounts || typeof groupCounts !== 'object') continue;
            const monthFiltered = {};
            for (const group of allowedGroups) {
                if (groupCounts[group] !== undefined) {
                    monthFiltered[group] = groupCounts[group];
                }
            }
            if (Object.keys(monthFiltered).length > 0) {
                filteredContacts[monthKey] = monthFiltered;
            }
        }
    }

    const filteredRoster = Array.isArray(caseMeeting.roster)
        ? caseMeeting.roster.filter(item => {
            if (!item) return false;
            if (typeof item.assignee === 'string' && item.assignee.trim()) {
                return isAllowedCounselor(item.assignee);
            }
            return allowedGroups.size > 0 && allowedGroups.has(caseGroupOfProgramOrDept(item.program));
        })
        : [];

    const filteredDischarges = Array.isArray(caseMeeting.discharges)
        ? caseMeeting.discharges.filter(item => {
            if (!item) return false;
            if (typeof item.assignee === 'string' && item.assignee.trim()) {
                return isAllowedCounselor(item.assignee);
            }
            return allowedGroups.size > 0 && allowedGroups.has(caseGroupOfProgramOrDept(item.program));
        })
        : [];

    const filteredEmergencies = Array.isArray(caseMeeting.emergencies)
        ? caseMeeting.emergencies.filter(e => e && isAllowedCounselor(e.assignee))
        : [];

    const result = {
        contacts: filteredContacts,
        roster: filteredRoster,
        discharges: filteredDischarges,
        emergencies: filteredEmergencies,
    };

    if (caseMeeting.contactsByAssignee && typeof caseMeeting.contactsByAssignee === 'object') {
        const filteredByAssignee = {};
        for (const [monthKey, assigneeCounts] of Object.entries(caseMeeting.contactsByAssignee)) {
            if (!assigneeCounts || typeof assigneeCounts !== 'object') continue;
            const monthFiltered = {};
            for (const [assignee, counts] of Object.entries(assigneeCounts)) {
                if (isAllowedCounselor(assignee)) {
                    monthFiltered[assignee] = counts;
                }
            }
            if (Object.keys(monthFiltered).length > 0) {
                filteredByAssignee[monthKey] = monthFiltered;
            }
        }
        result.contactsByAssignee = filteredByAssignee;
    }

    return result;
}

export function filterAnalysisForUser(data, { role, userTeam, users = [], settings = null } = {}) {
    if (!data || typeof data !== 'object') return data;

    if (!Array.isArray(data.counselorPerformance) && data.data && typeof data.data === 'object') {
        return {
            data: filterAnalysisForUser(data.data, { role, userTeam, users, settings }),
        };
    }

    const normalizedRole = String(role || 'user').toLowerCase();
    if (normalizedRole === 'admin' || normalizedRole === 'manager') {
        return data;
    }

    const allowedDepts = resolveAllowedDepartments(userTeam, settings);
    const counselorPerf = Array.isArray(data.counselorPerformance) ? data.counselorPerformance : [];
    const filteredCounselors = counselorPerf.filter(c => c && allowedDepts.has(c.department));

    const allowedCounselorNames = new Set(filteredCounselors.map(c => c.counselorName).filter(Boolean));
    for (const u of users) {
        if (u && u.name && allowedDepts.has(u.team)) {
            allowedCounselorNames.add(String(u.name).trim());
        }
    }
    const extraStaff = Array.isArray(settings?.caseAnalysisExtraStaff) ? settings.caseAnalysisExtraStaff : [];
    for (const s of extraStaff) {
        if (s && s.name && allowedDepts.has(s.team)) {
            allowedCounselorNames.add(String(s.name).trim());
        }
    }

    const allowedCounselorNormNames = new Set([...allowedCounselorNames].map(normalizeName).filter(Boolean));
    const isAllowedCounselor = (name) => {
        if (!name) return false;
        return allowedCounselorNames.has(name) || allowedCounselorNormNames.has(normalizeName(name));
    };

    const ispPlans = Array.isArray(data.ispPlans) ? data.ispPlans : [];
    const briefingMembers = Array.isArray(data.briefingMembers) ? data.briefingMembers : [];
    const memberPerf = Array.isArray(data.memberPerformance) ? data.memberPerformance : [];
    const ispExpiring = Array.isArray(data.ispExpiringMembers) ? data.ispExpiringMembers : [];

    const allowedRegNos = new Set();
    const allowedNames = new Set();
    const allowedCommentKeys = new Set();

    const registerAllowedMemberIdentity = (item, counselorFields) => {
        const reg = cleanRegNo(item.normalizedRegistrationNo || item.registrationNo);
        if (reg) {
            allowedRegNos.add(reg);
            allowedCommentKeys.add(`reg:${reg}`);
        }
        const normName = normalizeName(item.memberName || item.normalizedName || item.name);
        if (normName) {
            allowedNames.add(normName);
            for (const cf of counselorFields) {
                const cNorm = normalizeName(item[cf]);
                if (cNorm) allowedCommentKeys.add(`name:${normName}::${cNorm}`);
            }
        }
    };

    for (const plan of ispPlans) {
        if (plan && isAllowedCounselor(plan.registrant)) {
            registerAllowedMemberIdentity(plan, ['registrant']);
        }
    }

    for (const member of briefingMembers) {
        if (member && isAllowedCounselor(member.mainCounselor)) {
            registerAllowedMemberIdentity(member, ['mainCounselor']);
        }
    }

    for (const m of memberPerf) {
        if (m && (isAllowedCounselor(m.counselorName) || isAllowedCounselor(m.mainCounselor) || isAllowedCounselor(m.registrant))) {
            registerAllowedMemberIdentity(m, ['counselorName', 'mainCounselor', 'registrant']);
        }
    }

    for (const m of ispExpiring) {
        if (m && (isAllowedCounselor(m.counselorName) || isAllowedCounselor(m.mainCounselor) || isAllowedCounselor(m.registrant))) {
            registerAllowedMemberIdentity(m, ['counselorName', 'mainCounselor', 'registrant']);
        }
    }

    const isAllowedMember = (item, counselorField) => {
        if (!item) return false;
        if (isAllowedCounselor(item[counselorField])) return true;
        const reg = cleanRegNo(item.normalizedRegistrationNo || item.registrationNo);
        if (reg) return allowedRegNos.has(reg);
        const n = normalizeName(item.memberName || item.normalizedName || item.name);
        return Boolean(n && allowedNames.has(n));
    };

    const isAllowedAnyCounselorMember = (item) => {
        if (!item) return false;
        if (isAllowedCounselor(item.counselorName) || isAllowedCounselor(item.mainCounselor) || isAllowedCounselor(item.registrant)) {
            return true;
        }
        const reg = cleanRegNo(item.normalizedRegistrationNo || item.registrationNo);
        if (reg) return allowedRegNos.has(reg);
        return false;
    };

    const filteredIspPlans = ispPlans.filter(plan => isAllowedMember(plan, 'registrant'));
    const filteredBriefingMembers = briefingMembers.filter(member => isAllowedMember(member, 'mainCounselor'));
    const filteredMemberPerf = memberPerf.filter(isAllowedAnyCounselorMember);
    const filteredISP = ispExpiring.filter(isAllowedAnyCounselorMember);

    const filteredRegistrations = Array.isArray(data.registrations)
        ? data.registrations.filter(r => r && isAllowedCounselor(r.assignee))
        : [];

    const filteredDeregisteredRegNos = Array.isArray(data.deregisteredRegNos)
        ? data.deregisteredRegNos.filter(reg => {
            const cleaned = cleanRegNo(reg);
            return Boolean(cleaned && allowedRegNos.has(cleaned));
        })
        : [];

    const isAllowedBriefingCommentKey = (memberKey) => {
        if (!memberKey || typeof memberKey !== 'string') return false;
        if (allowedCommentKeys.has(memberKey)) return true;
        if (memberKey.startsWith('reg:')) {
            const reg = cleanRegNo(memberKey.slice(4));
            return Boolean(reg && allowedRegNos.has(reg));
        }
        if (memberKey.startsWith('name:')) {
            const body = memberKey.slice(5);
            const sepIdx = body.indexOf('::');
            if (sepIdx >= 0) {
                const counselorPart = body.slice(sepIdx + 2);
                return isAllowedCounselor(counselorPart);
            }
            const normName = normalizeName(body);
            return Boolean(normName && allowedNames.has(normName));
        }
        if (memberKey.includes('::')) {
            const [left, right] = memberKey.split('::');
            if (isAllowedCounselor(right)) return true;
            const reg = cleanRegNo(left);
            return Boolean(reg && allowedRegNos.has(reg));
        }
        const reg = cleanRegNo(memberKey);
        if (reg && allowedRegNos.has(reg)) return true;
        const normName = normalizeName(memberKey);
        return Boolean(normName && allowedNames.has(normName));
    };

    const filteredBriefingComments = {};
    if (data.briefingComments && typeof data.briefingComments === 'object') {
        for (const [key, comments] of Object.entries(data.briefingComments)) {
            if (Array.isArray(comments) && isAllowedBriefingCommentKey(key)) {
                filteredBriefingComments[key] = comments;
            }
        }
    }

    const filtered = {
        counselorPerformance: filteredCounselors,
        memberPerformance: filteredMemberPerf,
        ispExpiringMembers: filteredISP,
        ispPlans: filteredIspPlans,
        briefingMembers: filteredBriefingMembers,
        briefingComments: filteredBriefingComments,
        registrations: filteredRegistrations,
        deregisteredRegNos: filteredDeregisteredRegNos,
    };

    const filteredCaseMeeting = filterCaseMeetingForTeam(
        data.caseMeeting,
        allowedDepts,
        settings,
        isAllowedCounselor,
    );
    if (filteredCaseMeeting !== undefined) {
        filtered.caseMeeting = filteredCaseMeeting;
    }

    for (const metaKey of ALLOWED_META_KEYS) {
        if (data[metaKey] !== undefined) {
            filtered[metaKey] = data[metaKey];
        }
    }

    return filtered;
}
