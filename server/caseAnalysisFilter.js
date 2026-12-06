const normalizeName = (value) =>
    String(value ?? '').normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, '');

const cleanRegNo = (value) =>
    String(value ?? '').replace(/[^a-zA-Z0-9]/g, '');

export function mergeAnalysisComments(existingData, incomingData) {
    const existingComments = (existingData && typeof existingData.briefingComments === 'object' && existingData.briefingComments) || {};
    const incoming = incomingData && typeof incomingData === 'object' ? incomingData : {};
    const incomingComments = (incoming.briefingComments && typeof incoming.briefingComments === 'object') ? incoming.briefingComments : {};

    const mergedComments = { ...existingComments };
    for (const [key, list] of Object.entries(incomingComments)) {
        if (Array.isArray(list) && list.length > 0) {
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
    if (!userTeam) return allowed;
    allowed.add(userTeam);
    if (settings && settings.subTeamParent === userTeam && Array.isArray(settings.subTeams)) {
        for (const sub of settings.subTeams) {
            if (sub && sub.name) allowed.add(sub.name);
        }
    }
    return allowed;
}

export function filterAnalysisForUser(data, { role, userTeam, users = [], settings = null } = {}) {
    if (!data || role !== 'user' || !userTeam) return data;

    const allowedDepts = resolveAllowedDepartments(userTeam, settings);
    const counselorPerf = Array.isArray(data.counselorPerformance) ? data.counselorPerformance : [];
    const filteredCounselors = counselorPerf.filter(c => allowedDepts.has(c.department));

    const allowedCounselorNames = new Set(filteredCounselors.map(c => c.counselorName));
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

    // 우리 팀 담당 회원 식별: ISP 등록자 또는 주상담자가 우리 팀 소속인 회원
    const allowedRegNos = new Set();
    const allowedNames = new Set();

    for (const plan of ispPlans) {
        if (isAllowedCounselor(plan.registrant)) {
            const reg = cleanRegNo(plan.normalizedRegistrationNo || plan.registrationNo);
            if (reg) allowedRegNos.add(reg);
            const n = normalizeName(plan.memberName || plan.normalizedName);
            if (n) allowedNames.add(n);
        }
    }

    for (const member of briefingMembers) {
        if (isAllowedCounselor(member.mainCounselor)) {
            const reg = cleanRegNo(member.normalizedRegistrationNo || member.registrationNo);
            if (reg) allowedRegNos.add(reg);
            const n = normalizeName(member.memberName || member.normalizedName);
            if (n) allowedNames.add(n);
        }
    }

    const isAllowedMember = (item, counselorField) => {
        if (isAllowedCounselor(item[counselorField])) return true;
        const reg = cleanRegNo(item.normalizedRegistrationNo || item.registrationNo);
        if (reg) return allowedRegNos.has(reg);
        const n = normalizeName(item.memberName || item.normalizedName);
        return Boolean(n && allowedNames.has(n));
    };

    const filteredIspPlans = ispPlans.filter(plan => isAllowedMember(plan, 'registrant'));
    const filteredBriefingMembers = Array.isArray(data.briefingMembers)
        ? briefingMembers.filter(member => isAllowedMember(member, 'mainCounselor'))
        : data.briefingMembers;

    const filteredMemberPerf = Array.isArray(data.memberPerformance)
        ? data.memberPerformance.filter(m => isAllowedCounselor(m.counselorName) || isAllowedCounselor(m.mainCounselor) || isAllowedCounselor(m.registrant))
        : [];

    const filteredISP = Array.isArray(data.ispExpiringMembers)
        ? data.ispExpiringMembers.filter(m => isAllowedCounselor(m.counselorName) || isAllowedCounselor(m.mainCounselor) || isAllowedCounselor(m.registrant))
        : [];

    return {
        ...data,
        counselorPerformance: filteredCounselors,
        memberPerformance: filteredMemberPerf,
        ispExpiringMembers: filteredISP,
        ispPlans: filteredIspPlans,
        briefingMembers: filteredBriefingMembers,
    };
}
