export const CANONICAL_DEPARTMENTS = Object.freeze({
    PROMOTION: 'dept_promotion',
    RECOVERY: 'dept_recovery',
    PREVENTION: 'dept_prevention',
    COUNSEL_1: 'dept_counsel_1',
    COUNSEL_2: 'dept_counsel_2',
    CHILD_YOUTH: 'dept_child_youth',
    NAMBU: 'dept_nambu',
    OPERATIONS: 'dept_operations',
    ADDICTION: 'dept_addiction',
    COMMUNITY: 'dept_community',
    PUBLIC_RELATIONS: 'dept_public_relations',
    CRISIS: 'dept_crisis',
});

export const DEPARTMENT_CANONICAL_MAP = Object.freeze({
    'dept_promotion': CANONICAL_DEPARTMENTS.PROMOTION,
    'dept_recovery': CANONICAL_DEPARTMENTS.RECOVERY,
    'dept_prevention': CANONICAL_DEPARTMENTS.PREVENTION,
    'dept_counsel_1': CANONICAL_DEPARTMENTS.COUNSEL_1,
    'dept_counsel_2': CANONICAL_DEPARTMENTS.COUNSEL_2,
    'dept_child_youth': CANONICAL_DEPARTMENTS.CHILD_YOUTH,
    'dept_nambu': CANONICAL_DEPARTMENTS.NAMBU,
    'dept_operations': CANONICAL_DEPARTMENTS.OPERATIONS,
    'dept_addiction': CANONICAL_DEPARTMENTS.ADDICTION,
    'dept_community': CANONICAL_DEPARTMENTS.COMMUNITY,
    'dept_public_relations': CANONICAL_DEPARTMENTS.PUBLIC_RELATIONS,
    'dept_crisis': CANONICAL_DEPARTMENTS.CRISIS,

    'JJ': CANONICAL_DEPARTMENTS.PROMOTION,
    'HB': CANONICAL_DEPARTMENTS.PROMOTION,
    'JY': CANONICAL_DEPARTMENTS.PREVENTION,
    'YP': CANONICAL_DEPARTMENTS.PREVENTION,
    'AC': CANONICAL_DEPARTMENTS.CHILD_YOUTH,
    'AD': CANONICAL_DEPARTMENTS.CHILD_YOUTH,
    'NB': CANONICAL_DEPARTMENTS.NAMBU,
    'JD': CANONICAL_DEPARTMENTS.ADDICTION,
    'ET': CANONICAL_DEPARTMENTS.COMMUNITY,
    'GH': CANONICAL_DEPARTMENTS.PUBLIC_RELATIONS,
    'WG': CANONICAL_DEPARTMENTS.CRISIS,

    '정신건강증진팀': CANONICAL_DEPARTMENTS.PROMOTION,
    '예방관리팀': CANONICAL_DEPARTMENTS.PREVENTION,
    '중독관리팀': CANONICAL_DEPARTMENTS.ADDICTION,
    '지역복지팀': CANONICAL_DEPARTMENTS.COMMUNITY,
    '기획홍보팀': CANONICAL_DEPARTMENTS.PUBLIC_RELATIONS,
    '위기관리팀': CANONICAL_DEPARTMENTS.CRISIS,
    '남부분소': CANONICAL_DEPARTMENTS.NAMBU,
    '증진팀': CANONICAL_DEPARTMENTS.PROMOTION,
    '증진': CANONICAL_DEPARTMENTS.PROMOTION,
    '회복팀': CANONICAL_DEPARTMENTS.RECOVERY,
    '회복': CANONICAL_DEPARTMENTS.RECOVERY,
    '자살예방센터': CANONICAL_DEPARTMENTS.PREVENTION,
    '자살예방팀': CANONICAL_DEPARTMENTS.PREVENTION,
    '자살예방': CANONICAL_DEPARTMENTS.PREVENTION,
    '상담1팀': CANONICAL_DEPARTMENTS.COUNSEL_1,
    '상담2팀': CANONICAL_DEPARTMENTS.COUNSEL_2,
    '아동청소년팀': CANONICAL_DEPARTMENTS.CHILD_YOUTH,
    '아동청소년': CANONICAL_DEPARTMENTS.CHILD_YOUTH,
    '남부지원팀': CANONICAL_DEPARTMENTS.NAMBU,
    '남부센터': CANONICAL_DEPARTMENTS.NAMBU,
    '운영팀': CANONICAL_DEPARTMENTS.OPERATIONS,
    '기획운영팀': CANONICAL_DEPARTMENTS.OPERATIONS,
});

export function validateCanonicalDepartmentMappings() {
    for (const [alias, canonical] of Object.entries(DEPARTMENT_CANONICAL_MAP)) {
        if (!alias || typeof alias !== 'string' || !canonical || typeof canonical !== 'string') {
            return false;
        }
        if (DEPARTMENT_CANONICAL_MAP[canonical] !== canonical) {
            return false;
        }
    }
    return true;
}

let branchTeamName = () => '';
let orgSettingsSource = () => null;

export function setBranchTeamSource(read) {
    branchTeamName = typeof read === 'function' ? read : () => '';
}

export function setOrgSettingsSource(read) {
    orgSettingsSource = typeof read === 'function' ? read : () => null;
}

export function resolveCanonicalDepartmentId(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (DEPARTMENT_CANONICAL_MAP[trimmed]) {
        return DEPARTMENT_CANONICAL_MAP[trimmed];
    }

    const settings = orgSettingsSource();
    const branch = String(branchTeamName() || settings?.subTeamParent || '').trim();
    if (branch && trimmed === branch) {
        return CANONICAL_DEPARTMENTS.NAMBU;
    }

    if (settings && typeof settings === 'object') {
        if (Array.isArray(settings.subTeams)) {
            for (const sub of settings.subTeams) {
                const subName = typeof sub === 'string' ? sub.trim() : sub?.name?.trim();
                if (subName && (trimmed === subName || trimmed === `dept_org_${subName}`)) {
                    return DEPARTMENT_CANONICAL_MAP[subName] || (branch ? CANONICAL_DEPARTMENTS.NAMBU : `dept_org_${subName}`);
                }
            }
        }
        if (Array.isArray(settings.teams)) {
            const matchedByName = settings.teams.find(t => t && typeof t.name === 'string' && (t.name.trim() === trimmed || `dept_org_${t.name.trim()}` === trimmed));
            if (matchedByName) {
                const teamName = matchedByName.name.trim();
                if (branch && teamName === branch) return CANONICAL_DEPARTMENTS.NAMBU;
                return DEPARTMENT_CANONICAL_MAP[teamName] || `dept_org_${teamName}`;
            }
            const matchedByCode = settings.teams.filter(t => t && typeof t.code === 'string' && t.code.trim() === trimmed);
            if (matchedByCode.length === 1 && typeof matchedByCode[0].name === 'string') {
                const teamName = matchedByCode[0].name.trim();
                if (branch && teamName === branch) return CANONICAL_DEPARTMENTS.NAMBU;
                return DEPARTMENT_CANONICAL_MAP[teamName] || `dept_org_${teamName}`;
            }
        }
    }

    return null;
}
