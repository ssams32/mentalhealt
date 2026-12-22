import {
    AnalysisResult,
    CounselorPerformance,
    MemberPerformance,
    ISPExpiringMember,
    IspPlan,
    BriefingMember,
    BriefingSession,
    FileCountDiagnostics
} from '../types';
import { ISP_NEED_LABELS, normalizePersonName } from '../utils/briefingUtils';
import { addAssigneeContact, addContact, caseGroupOf, maskName, parseMemberSheetWithRegNo } from '../utils/caseMeetingReport';
import type { CaseMeetingSource, ContactMethod, RegistrationEntry } from '../types';
import { resolveColumnsByTitles, resolveSessionColumns, SessionField } from '../utils/sessionColumns';
import { createCrossFileDuplicateCheck } from '../utils/crossFileDuplicates';
import { formatLocalDateKey, parseExcelDateKey } from '../utils/date';

import * as XLSX from 'xlsx';
declare var _: any;

export { parseExcelDateKey };

const localDateKey = (date: Date) => formatLocalDateKey(date);

const isYes = (value: unknown) => /^(y|yes|o|예|유|출동)/i.test(String(value ?? '').trim());

const readFileBuffer = (file: File): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            if (!e.target?.result) {
                reject(new Error('File could not be read.'));
                return;
            }
            resolve(new Uint8Array(e.target.result as ArrayBuffer));
        };
        reader.onerror = () => reject(new Error(`"${file.name}" 읽기 오류: ${reader.error?.message ?? '알 수 없는 오류가 발생했습니다.'}`));
        reader.readAsArrayBuffer(file);
    });

/** Rows (as arrays) of all sheets whose name contains `sheetName`; empty when none match. */
const readSheetRows = async (file: File, sheetName: string, excludeSheetName?: string): Promise<unknown[][]> => {
    const workbook = XLSX.read(await readFileBuffer(file), { type: 'array' });
    const matched = workbook.SheetNames.filter(
        (name: string) => name.includes(sheetName) && (!excludeSheetName || !name.includes(excludeSheetName))
    );
    return matched.flatMap((name: string) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }) as unknown[][]);
};

const readExcelMatchingSheets = async (
    file: File,
    options: XLSX.Sheet2JSONOpts = {},
    preferSheetIncludes?: string | string[]
): Promise<{ sheetName: string; rows: any[] }[]> => {
    try {
        const data = await readFileBuffer(file);
        const workbook = XLSX.read(data, { type: 'array' });
        let matchedNames: string[] = [];
        if (preferSheetIncludes) {
            const prefers = Array.isArray(preferSheetIncludes) ? preferSheetIncludes : [preferSheetIncludes];
            matchedNames = workbook.SheetNames.filter((name: string) =>
                prefers.some(pref => name.includes(pref))
            );
        }
        if (matchedNames.length === 0 && workbook.SheetNames.length > 0) {
            matchedNames = [workbook.SheetNames[0]];
        }
        return matchedNames.map(sheetName => ({
            sheetName,
            rows: XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], options) as any[],
        }));
    } catch (error: any) {
        throw new Error(`"${file.name}" 파싱 오류: ${error.message}`);
    }
};

const readExcelFile = async (file: File, options: XLSX.Sheet2JSONOpts = {}, preferSheetIncludes?: string | string[]): Promise<any[]> => {
    const sheets = await readExcelMatchingSheets(file, options, preferSheetIncludes);
    return sheets.flatMap(s => s.rows);
};

/**
 * 워크북 시트명 배열을 빠르게 추출하는 유틸 (파일 판별 보조용)
 */
const getWorkbookSheetNames = async (file: File): Promise<string[]> => {
    try {
        const data = await readFileBuffer(file);
        const workbook = XLSX.read(data, { type: 'array', bookSheets: true });
        return workbook.SheetNames || [];
    } catch {
        return [];
    }
};

export const normalizeMemberRegistrationNo = (raw: any): string => {
    if (raw == null) return '';
    let str = String(raw).trim();
    if (str.includes('.') || str.includes('e')) {
        const num = Number(str);
        if (!isNaN(num)) str = String(BigInt(Math.floor(num)));
    }
    return str.replace(/[^a-zA-Z0-9]/g, '');
};

export const parseDate = (dateRaw: any): Date | null => {
    const key = parseExcelDateKey(dateRaw);
    if (!key) return null;
    const [year, month, day] = key.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isNaN(date.getTime()) ? null : date;
};

type IspField =
    | 'registrationNo' | 'memberName' | 'gender' | 'age' | 'establishedDate' | 'registrant'
    | 'managementCategory' | 'suicideRiskFlag' | 'thoughtScore' | 'thoughtReason'
    | 'planFlag' | 'planMethod' | 'suicideContent' | 'ispResultText' | 'goalsRaw';

const ISP_TITLES: Record<IspField, string[]> = {
    registrationNo: ['회원등록번호', '등록번호', '회원번호'],
    memberName: ['이름', '성명', '회원명'],
    gender: ['성별'],
    age: ['나이', '연령'],
    establishedDate: ['수립일자', '수립일'],
    registrant: ['등록자', '담당자', '사례관리자'],
    managementCategory: ['관리구분'],
    suicideRiskFlag: ['자살위험여부', '자살위험'],
    thoughtScore: ['자살생각점수'],
    thoughtReason: ['자살생각사유'],
    planFlag: ['자살계획여부'],
    planMethod: ['자살계획방법'],
    suicideContent: ['자살관련내용', '자살내용'],
    ispResultText: ['ISP결과', 'ISP 결과'],
    goalsRaw: ['장단기목표수립', '장단기목표', '목표수립'],
};

const DEREG_TITLES = {
    registrationNo: ['회원등록번호', '등록번호', '회원번호'],
    memberName: ['회원명', '성명', '이름'],
    deregDate: ['퇴록일', '퇴록일자'],
};

const ROSTER_TITLES = {
    registrationNo: ['회원등록번호', '등록번호', '회원번호'],
    memberName: ['회원명', '성명', '이름'],
};

const REG_TITLES = {
    registrationNo: ['회원등록번호', '등록번호', '회원번호'],
    memberName: ['회원명', '성명', '이름'],
    regDate: ['등록일', '등록일자'],
};

export interface StaffRosterEntry {
    name: string;
    team: string;
}
export interface StaffRosterOptions {
    /** 시스템 등록 직원 명단 (계정 관리의 직원 계정) */
    systemStaff?: StaffRosterEntry[];
    /** 직원 설정 메뉴에서 추가한 직원 (최우선) */
    extraStaff?: StaffRosterEntry[];
}

export const analyzeAllFiles = async (
    files: File[],
    staffOptions?: StaffRosterOptions
): Promise<AnalysisResult> => {
    const fileRegexes: Record<string, RegExp> = {
        '1.개별상담': /1.*개별상담|개별상담.*1/i,
        '2.자원조정': /2.*자원조정|자원조정.*2/i,
        '3.일반상담': /3.*일반상담|일반상담.*3/i,
        '4.등퇴록대장': /등퇴록|퇴록|기준일\s*회원|회원수/,
        '5.ISP수립': /5.*(isp|수립)|(isp|수립).*5|ISP.*수립/i,
        '6.팀구별': /6.*팀구별|팀구별.*6/i,
    };

    const fileMap: { [key: string]: File } = {};
    const multiFiles: { [key: string]: File[] } = {
        '1.개별상담': [],
        '2.자원조정': [],
        '3.일반상담': [],
        '4.등퇴록대장': [],
        '5.ISP수립': [],
    };
    let availableFiles = files.filter(f => !f.name.startsWith('~$'));

    // 1차: 파일명 정규식으로 매핑
    for (const [key, regex] of Object.entries(fileRegexes)) {
        if (multiFiles[key]) {
            const matched = availableFiles.filter(file => regex.test(file.name));
            multiFiles[key].push(...matched);
            availableFiles = availableFiles.filter(file => !matched.includes(file));
            continue;
        }
        const foundIndex = availableFiles.findIndex(file => regex.test(file.name));
        if (foundIndex !== -1) {
            fileMap[key] = availableFiles[foundIndex];
            availableFiles.splice(foundIndex, 1);
        }
    }

    // 2차: 미매칭 파일에 대해 시트명 기반 판별
    if (availableFiles.length > 0) {
        const sheetMapList = await Promise.all(
            availableFiles.map(async file => ({
                file,
                sheets: await getWorkbookSheetNames(file)
            }))
        );

        const slotSheetMatchers: { key: string; test: (sheets: string[]) => boolean }[] = [
            { key: '1.개별상담', test: sheets => sheets.some(s => s.includes('개별상담')) },
            { key: '2.자원조정', test: sheets => sheets.some(s => s.includes('자원조정')) },
            { key: '3.일반상담', test: sheets => sheets.some(s => s.includes('접수상담대장') || s.includes('일반상담')) },
            { key: '5.ISP수립', test: sheets => sheets.some(s => s.includes('중증정신질환') || s.includes('ISP') || s.includes('수립')) },
            { key: '4.등퇴록대장', test: sheets => sheets.some(s => s.includes('퇴록') || s.includes('등록_리스트') || s.includes('등록리스트') || s.includes('기준일') || s.includes('회원수') || s.includes('현원')) },
            { key: '6.팀구별', test: sheets => sheets.some(s => s.includes('팀구별')) },
        ];

        for (const matcher of slotSheetMatchers) {
            const matching = sheetMapList.filter(item => availableFiles.includes(item.file) && matcher.test(item.sheets)).map(item => item.file);
            if (multiFiles[matcher.key]) {
                multiFiles[matcher.key].push(...matching);
                availableFiles = availableFiles.filter(f => !matching.includes(f));
            } else if (!fileMap[matcher.key] && matching.length > 0) {
                fileMap[matcher.key] = matching[0];
                availableFiles = availableFiles.filter(f => f !== matching[0]);
            }
        }
    }

    if (availableFiles.length > 0) {
        const stillUnmatched: File[] = [];
        for (const file of availableFiles) {
            const wb = XLSX.read(await readFileBuffer(file), { type: 'array' });
            const sheets = wb.SheetNames.map((sheetName: string) => ({
                sheetName,
                rows: XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 'A', defval: '' }) as any[],
            }));
            const rows = sheets.flatMap(s => s.rows.slice(0, 30));
            const ispCols = resolveColumnsByTitles(rows, ISP_TITLES, ['memberName', 'establishedDate'], 30);
            if (ispCols) {
                multiFiles['5.ISP수립'].push(file);
                continue;
            }
            const deregCols = resolveColumnsByTitles(rows, DEREG_TITLES, ['registrationNo', 'deregDate'], 30);
            const rosterCols = resolveColumnsByTitles(rows, ROSTER_TITLES, ['registrationNo', 'memberName'], 30);
            const sessionCols = resolveSessionColumns(rows, { includeLegacy: true });
            const hasParsedLedgerSheet = wb.SheetNames.some((sheetName: string) => {
                if (sheetName.includes('합계')) return false;
                const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' }) as unknown[][];
                return parseMemberSheetWithRegNo(aoa, '등록일').length > 0
                    || parseMemberSheetWithRegNo(aoa, '퇴록일').length > 0
                    || parseMemberSheetWithRegNo(aoa, null).length > 0;
            });
            if (deregCols && !sessionCols) {
                multiFiles['4.등퇴록대장'].push(file);
                continue;
            }
            if (sessionCols) {
                if (sessionCols.agency || /자원/.test(file.name)) {
                    multiFiles['2.자원조정'].push(file);
                } else {
                    multiFiles['1.개별상담'].push(file);
                }
                continue;
            }
            if (rosterCols || hasParsedLedgerSheet) {
                multiFiles['4.등퇴록대장'].push(file);
                continue;
            }
            stillUnmatched.push(file);
        }
        availableFiles = stillUnmatched;
    }

    const unmatchedFiles = availableFiles.map(f => f.name);

    const missingFiles: string[] = [];
    ['1.개별상담', '2.자원조정', '3.일반상담', '5.ISP수립'].forEach(k => {
        if (!fileMap[k] && !multiFiles[k]?.length) missingFiles.push(k);
    });
    // [2026-10-27 jun 지시] 6.팀구별 파일은 선택사항 — 없어도 분석이 진행된다.

    if (missingFiles.length > 0) {
        throw new Error(`필수 파일 누락: ${missingFiles.join(', ')}`);
    }

    // 부서(팀) 매핑 — 우선순위: 직원 설정 추가 > 시스템 등록 직원 명단 > 팀구별 파일(선택사항, 최후순위)
    // [2026-10-27 jun 지시] 팀 구분은 시스템 등록 직원 명단 + 설정 추가 직원 기준. 팀구별 파일은 더 이상 필수가 아니다.
    const counselorMap: { [key: string]: string } = {};
    if (fileMap['6.팀구별']) {
        const teamData = await readExcelFile(fileMap['6.팀구별'], { header: 1, defval: '' });
        teamData.forEach((row: any[]) => {
            const counselorName = row[0] ? String(row[0]).trim() : null;
            const departmentName = row[1] ? String(row[1]).trim() : '부서정보없음';
            const isHeaderRow = counselorName === '상담자' || counselorName === '상담사'
                || departmentName === '부서별' || departmentName === '부서';
            if (counselorName && !isHeaderRow) {
                counselorMap[counselorName] = departmentName;
            }
        });
    }
    (staffOptions?.systemStaff || []).forEach(s => {
        if (s.name) counselorMap[String(s.name).trim()] = s.team || '부서정보없음';
    });
    (staffOptions?.extraStaff || []).forEach(s => {
        if (s.name) counselorMap[String(s.name).trim()] = s.team || '부서정보없음';
    });

    // 파일 1, 2, 3 읽기
    const readSessionFiles = async (key: string, category: 'individual' | 'resource', sheetNames: string[]) => {
        const perFileSheets = await Promise.all(
            multiFiles[key].map(file => readExcelMatchingSheets(file, { header: 'A', defval: '' }, sheetNames))
        );
        return perFileSheets.flatMap((sheets, fileIndex) =>
            sheets.flatMap(({ rows }) => {
                const columns = resolveSessionColumns(rows, { includeLegacy: true });
                return rows.map((r: any) => ({ ...r, _category: category, _columns: columns, _fileIndex: fileIndex }));
            })
        );
    };
    const individualData = await readSessionFiles('1.개별상담', 'individual', ['개별상담내역', '개별상담', '리스트']);
    const resourceData = await readSessionFiles('2.자원조정', 'resource', ['자원조정내역', '자원조정', '리스트']);
    const generalData = (await Promise.all(
        multiFiles['3.일반상담'].map(file => readExcelFile(file, { header: 'A', defval: '' }, ['접수상담대장', '일반상담']))
    )).flat();

    const allSessionsData = [...individualData, ...resourceData];
    const isCrossFileDuplicate = createCrossFileDuplicateCheck();

    // [2026-10-27 jun 지시] 상담사 구분은 데이터 파일의 상담자 이름 기준 (개별/자원 X열, 일반 N열).
    // 팀구별 파일은 부서명 매핑용으로만 사용하고, 팀구별에 없는 상담사라도 행을 제외하지 않는다.
    // 따라서 상담사 실적 엔트리는 데이터에서 등장할 때 동적으로 생성한다.
    const counselorPerformance: { [key: string]: CounselorPerformance } = {};
    const getOrCreatePerf = (name: string): CounselorPerformance => {
        if (!counselorPerformance[name]) {
            counselorPerformance[name] = {
                counselorName: name,
                department: counselorMap[name] || '부서정보없음',
                types: { inOffice: 0, visit: 0, online: 0, emergency: 0, phone: 0, message: 0, other: 0 },
                faceToFaceSessions: [],
                allSessions: [],
                totalSessions: 0,
                totalEmergency: 0,
                totalGeneral: 0
            };
        }
        return counselorPerformance[name];
    };

    const memberPerformanceMap: { [key: string]: MemberPerformance } = {};

    // 브리핑 전용 중간 데이터 구조: 대상자 정규화 이름별 세션 및 메타데이터 수집
    interface BriefingRowMeta {
        counselor: string;
        date: string;
        rawDate: any;
        category: 'individual' | 'resource';
        type: 'inOffice' | 'visit' | 'online' | 'emergency' | 'phone' | 'message' | 'other';
        rawType: string;
        emergency: boolean;
        absent: boolean;
        topic: string;
        problemArea?: string;
        needItem?: string;
        content?: string;
        memberName: string;
        normalizedName: string;
        registrationNo?: string;
        gender?: string;
        age?: number;
        diagnosis?: string;
        diagnosisCode?: string;
    }

    const briefingRows: BriefingRowMeta[] = [];

    // 건수 진단 (개인정보 없이 사유별 건수만 집계)
    const newDiag = (fileLabel: string): FileCountDiagnostics => ({
        fileLabel, totalRows: 0, counted: 0, absentCounted: 0,
        dropNoCounselor: 0, dropCounselorNotInTeam: 0, dropBadDate: 0, dropTypeUnknown: 0, dropDuplicate: 0
    });
    const caseMeeting: CaseMeetingSource = { contacts: {}, contactsByAssignee: {}, roster: [], discharges: [], emergencies: [] };
    const sessionLedgerLinks: {
        session: CounselorPerformance['allSessions'][number];
        regNo: string;
        division: string;
    }[] = [];

    const diagIndividual = newDiag('1.개별상담');
    const diagResource = newDiag('2.자원조정');
    const diagGeneral = newDiag('3.일반상담');
    const diagIsp = newDiag('5.ISP수립');

    allSessionsData.forEach((row: any) => {
        let counselorRaw: any;
        let memberNameRaw: any;
        let dateRaw: any;
        let typeRaw: any;
        let emergencyRaw: any;
        let absentRaw: any;
        let topicRaw: any;
        let contentRaw: any;
        let problemAreaRaw: any;
        let needItemRaw: any;
        let genderRaw: any;
        let ageRaw: any;
        let diagnosisRaw: any;
        let diagnosisCodeRaw: any;
        let regNoRaw: any;

        const titled = (field: SessionField) => (row._columns?.[field] ? row[row._columns[field]] : undefined);
        if (row._columns) {
            counselorRaw = titled('counselor');
            memberNameRaw = titled('memberName');
            regNoRaw = titled('registrationNo');
            genderRaw = titled('gender');
            ageRaw = titled('age');
            diagnosisRaw = titled('diagnosis');
            diagnosisCodeRaw = titled('diagnosisCode');
            dateRaw = titled('date');
            typeRaw = titled('type');
            absentRaw = titled('absent');
            emergencyRaw = titled('emergency');
            problemAreaRaw = titled('problemArea');
            needItemRaw = titled('needItem');
            topicRaw = titled('topic');
            contentRaw = titled('content');
        } else {
            counselorRaw = row['C'];
            memberNameRaw = row['G'];
            genderRaw = row['H'];
            ageRaw = row['I'];
            dateRaw = row['L'] || row['D'];
            typeRaw = row['K'];
            emergencyRaw = row['J'];
            regNoRaw = row['F'];
        }

        const counselor = counselorRaw ? String(counselorRaw).trim() : null;
        const memberNameStr = memberNameRaw ? String(memberNameRaw).trim() : '';

        // 헤더 행은 진단 집계에서 제외하고 스킵
        const isHeaderRow = counselor === '상담자' || counselor === '상담사' || counselor === '담당자' || counselor === '등록자' ||
            memberNameStr === '회원명' || memberNameStr === '성명' || memberNameStr === '이름' || memberNameStr === '대상자';
        if (isHeaderRow) return;

        // 건수 진단: 상담사 기준 제외 사유
        // [2026-10-27 jun 지시] 팀구별 파일에 없어도 제외하지 않으므로 dropCounselorNotInTeam은 항상 0이다.
        const diag = row._category === 'individual' ? diagIndividual : diagResource;
        diag.totalRows++;
        if (!counselor) { diag.dropNoCounselor++; return; }

        const isoDate = parseExcelDateKey(dateRaw);
        const date = isoDate ? parseDate(isoDate) : null;

        const absentStr = String(absentRaw || '').trim().toLowerCase();
        const typeStr = String(typeRaw || '').toLowerCase();
        const isAbsent = absentStr === 'y' || absentStr.includes('부재') || typeStr.includes('부재');

        const emergStr = String(emergencyRaw || '').trim().toLowerCase();
        const isEmergency = emergStr === 'y' || (emergStr.includes('응급') && !emergStr.includes('비응급'));

        const isInOffice = typeStr.includes('내소');
        const isVisit = typeStr.includes('방문') || typeStr.includes('대면') || typeStr.includes('출장') || typeStr.includes('현장');
        const isOnline = typeStr.includes('온라인');
        const isPhone = typeStr.includes('유선') || typeStr.includes('전화');
        // [2026-10-28 jun 지시] 문자·기타도 상담유형으로 인정 (개별 O열·자원 O열 실측 값)
        const isMessage = typeStr.includes('문자');
        const isOther = typeStr.includes('기타');

        let sessionType: 'inOffice' | 'visit' | 'online' | 'emergency' | 'phone' | 'message' | 'other' | null = null;
        if (isEmergency) sessionType = 'emergency';
        else if (isInOffice) sessionType = 'inOffice';
        else if (isVisit) sessionType = 'visit';
        else if (isOnline) sessionType = 'online';
        else if (isPhone) sessionType = 'phone';
        else if (isMessage) sessionType = 'message';
        else if (isOther) sessionType = 'other';

        if (isoDate) {
            const normalizedTypeKey = sessionType || typeStr.replace(/\s/g, '');
            const sessionKey = [
                row._category,
                normalizePersonName(counselor),
                normalizePersonName(memberNameStr),
                isoDate,
                normalizedTypeKey,
            ].join('|');
            if (isCrossFileDuplicate(row._fileIndex, sessionKey)) { diag.dropDuplicate++; return; }
        }

        if (isoDate) {
            const method: ContactMethod | null = isInOffice ? 'walkIn' : isVisit ? 'visit' : isOnline ? 'online' : isPhone ? 'phone' : null;
            const sourceLabel = row._category === 'individual' ? '개별상담' : '자원조정';
            if (method) {
                const group = caseGroupOf({ department: counselorMap[counselor], division: String(titled('division') ?? (row._columns ? '' : row['C']) ?? '') });
                addContact(caseMeeting.contacts, { date: isoDate, group, method });
                if (caseMeeting.contactsByAssignee) {
                    addAssigneeContact(caseMeeting.contactsByAssignee, { date: isoDate, assignee: counselor, method });
                }
            }
            if (isEmergency) {
                caseMeeting.emergencies.push({
                    source: sourceLabel,
                    date: isoDate,
                    name: maskName(memberNameStr),
                    agency: String(titled('agency') ?? '').trim(),
                    intervention: String(topicRaw ?? '').trim().slice(0, 100),
                    action: '',
                    assignee: counselor,
                });
            }
        }

        // 4. [2026-10-26 jun 결정 변경] 부재(노쇼) 건도 건수에 포함한다.
        //    단, faceToFaceSessions(연도 자동감지용)는 실제 진행 건만 유지한다.
        //    적절성 판정은 briefingUtils에서 별도로 부재를 제외한다.
        {
            const perf = getOrCreatePerf(counselor);
            perf.totalSessions++;

            if (!isAbsent && (isInOffice || isVisit) && isoDate) {
                perf.faceToFaceSessions.push({ date: isoDate });
            }

            let isGeneralSession = false;
            if (isEmergency) {
                perf.types.emergency++;
                perf.totalEmergency++;
                isGeneralSession = true;
            } else if (isInOffice) {
                perf.types.inOffice++;
                isGeneralSession = true;
            } else if (isVisit) {
                perf.types.visit++;
                isGeneralSession = true;
            } else if (isOnline) {
                perf.types.online++;
                isGeneralSession = true;
            } else if (isPhone) {
                perf.types.phone++;
                isGeneralSession = true;
            } else if (isMessage) {
                perf.types.message++;
                isGeneralSession = true;
            } else if (isOther) {
                perf.types.other++;
                isGeneralSession = true;
            }
            if (isGeneralSession) perf.totalGeneral++;

            if (isGeneralSession && isoDate && sessionType) {
                const divisionStr = String(titled('division') ?? (row._columns ? '' : row['C']) ?? '').trim();
                const parsedAge = ageRaw != null && String(ageRaw).trim() !== '' && !Number.isNaN(Number(ageRaw)) && Number(ageRaw) >= 0
                    ? Math.floor(Number(ageRaw))
                    : undefined;
                const sessionRecord: CounselorPerformance['allSessions'][number] = {
                    date: isoDate,
                    type: sessionType,
                    category: row._category as any,
                    absent: isAbsent,
                    ...(divisionStr ? { program: divisionStr } : {}),
                    ...(parsedAge !== undefined ? { age: parsedAge } : {}),
                };
                perf.allSessions.push(sessionRecord);
                sessionLedgerLinks.push({
                    session: sessionRecord,
                    regNo: normalizeMemberRegistrationNo(regNoRaw),
                    division: divisionStr,
                });
                diag.counted++;
                if (isAbsent) diag.absentCounted++;
            } else if (!isoDate) {
                diag.dropBadDate++;
            } else if (!sessionType) {
                diag.dropTypeUnknown++;
            }

            if (!isAbsent && memberNameStr && date) {
                const regNo = normalizeMemberRegistrationNo(regNoRaw);
                const memberKey = regNo ? `reg:${regNo}` : `name:${normalizePersonName(memberNameStr) || memberNameStr}`;
                if (!memberPerformanceMap[memberKey]) {
                    memberPerformanceMap[memberKey] = {
                        memberName: memberNameStr,
                        registrationNo: regNo,
                        department: '',
                        mainCounselor: '',
                        totalSessions: 0,
                        detailedSessions: [],
                        _counselorStats: {}
                    } as any;
                }

                const memberStat = memberPerformanceMap[memberKey] as any;
                if (!memberStat.registrationNo && regNo) {
                    memberStat.registrationNo = regNo;
                }
                memberStat.totalSessions++;

                if (!memberStat._counselorStats[counselor]) {
                    memberStat._counselorStats[counselor] = { count: 0, lastDate: 0 };
                }
                const cStat = memberStat._counselorStats[counselor];
                cStat.count++;
                if (date.getTime() > cStat.lastDate) {
                    cStat.lastDate = date.getTime();
                }

                const month = date.getMonth() + 1;
                let finalType: 'inOffice' | 'visit' | 'online' | 'phone' | 'message' | 'other' | null = null;
                if (isInOffice) finalType = 'inOffice';
                else if (isVisit) finalType = 'visit';
                else if (isOnline) finalType = 'online';
                else if (isPhone) finalType = 'phone';
                else if (isMessage) finalType = 'message';
                else if (isOther) finalType = 'other';

                if (finalType) {
                    memberStat.detailedSessions.push({
                        year: date.getFullYear(),
                        date: isoDate,
                        month,
                        category: row._category as 'individual' | 'resource',
                        type: finalType,
                    });
                }
            }
        }

        // 브리핑 전용 세션 행 수집 (부재 건도 absent: true로 함께 수집)
        if (memberNameStr && isoDate) {
            const ageNum = ageRaw != null && !isNaN(Number(ageRaw)) ? Number(ageRaw) : undefined;
            const normRegNo = normalizeMemberRegistrationNo(regNoRaw);
            briefingRows.push({
                counselor,
                date: isoDate,
                rawDate: dateRaw,
                category: row._category,
                type: sessionType || 'inOffice',
                rawType: String(typeRaw || '').trim(),
                emergency: isEmergency,
                absent: isAbsent,
                topic: String(topicRaw || '').trim() || (isAbsent ? '부재(미진행)' : '상담 진행'),
                problemArea: problemAreaRaw ? String(problemAreaRaw).trim() : undefined,
                needItem: needItemRaw ? String(needItemRaw).trim() : undefined,
                content: contentRaw ? String(contentRaw).trim() : undefined,
                memberName: memberNameStr,
                normalizedName: normalizePersonName(memberNameStr),
                registrationNo: normRegNo || undefined,
                gender: genderRaw ? String(genderRaw).trim() : undefined,
                age: ageNum,
                diagnosis: diagnosisRaw ? String(diagnosisRaw).trim() : undefined,
                diagnosisCode: diagnosisCodeRaw ? String(diagnosisCodeRaw).trim() : undefined,
            });
        }
    });

    // MemberPerformance 주 상담자 산정
    Object.values(memberPerformanceMap).forEach((member: any) => {
        let maxCount = -1;
        let bestCounselor = '미지정';
        let bestDate = 0;

        Object.entries(member._counselorStats || {}).forEach(([cName, stats]: [string, any]) => {
            if (stats.count > maxCount) {
                maxCount = stats.count;
                bestCounselor = cName;
                bestDate = stats.lastDate;
            } else if (stats.count === maxCount) {
                if (stats.lastDate > bestDate) {
                    bestCounselor = cName;
                    bestDate = stats.lastDate;
                }
            }
        });

        member.mainCounselor = bestCounselor;
        member.department = counselorMap[bestCounselor] || '부서정보없음';
        delete member._counselorStats;
    });

    // 3. 일반상담 데이터 처리 (File 3) — 건수 진단 포함
    generalData.forEach((row: any) => {
        const counselorRaw = row['N'];
        const counselor = counselorRaw ? String(counselorRaw).trim() : '';

        // 헤더 행은 진단 집계에서 제외하고 스킵
        if (counselor === '상담자' || counselor === '상담사') return;

        diagGeneral.totalRows++;
        if (!counselor) { diagGeneral.dropNoCounselor++; return; }
        // [2026-10-27 jun 지시] 일반상담도 N열 상담자 이름 기준으로 구분하고 팀구별 게이트를 적용하지 않는다.

        const dateRaw = row['D'];
        const isoDate = parseExcelDateKey(dateRaw);
        if (!isoDate) { diagGeneral.dropBadDate++; return; }

        // [2026-10-28 jun 지시] 일반상담 유형은 AH열 우선, AH에 목록 값이 없으면 AI열 확인.
        // 일부 행이 한 열 밀려 있어 AH에 '초기기록' 같은 비유형 값이 들어간다.
        // 목록(방문/전화/내소/문자/온라인/기타/이동상담 + 기존 유선/대면/출장/현장)에 없는 값은 유형 없음으로 제외.
        const resolveGeneralType = (raw: string): 'inOffice' | 'visit' | 'online' | 'emergency' | 'phone' | 'message' | 'other' | 'mobile' | null => {
            const t = raw.toLowerCase();
            if (t.includes('응급')) return 'emergency';
            if (t.includes('내소')) return 'inOffice';
            if (t.includes('방문') || t.includes('대면') || t.includes('출장') || t.includes('현장')) return 'visit';
            if (t.includes('온라인')) return 'online';
            if (t.includes('유선') || t.includes('전화')) return 'phone';
            if (t.includes('문자')) return 'message';
            if (t.includes('기타')) return 'other';
            if (t.includes('이동상담')) return 'mobile';
            return null;
        };
        const sessionType = resolveGeneralType(String(row['AH'] || '')) ?? resolveGeneralType(String(row['AI'] || ''));

        const urgency = String(row['G'] ?? '');
        const dispatched = isYes(row['H']);
        if (sessionType === 'emergency' || dispatched || (urgency.includes('응급') && !urgency.includes('비응급'))) {
            caseMeeting.emergencies.push({
                source: '접수상담',
                date: isoDate,
                name: maskName(String(row['S'] ?? '').trim()),
                agency: [row['AO'], row['AP']].map(value => String(value ?? '').trim()).filter(Boolean).join(' '),
                intervention: dispatched ? '응급출동' : '응급개입',
                action: [row['BB'], row['BC']].map(value => String(value ?? '').trim()).filter(Boolean).join(' ').slice(0, 100),
                assignee: counselor,
            });
        }

        if (sessionType) {
            const perf = getOrCreatePerf(counselor);
            perf.allSessions.push({ date: isoDate, type: sessionType, category: 'general' });
            diagGeneral.counted++;
        } else {
            diagGeneral.dropTypeUnknown++;
        }
    });

    // 5. ISP수립 파일 파싱: 복수 파일·복수 시트 + 제목 기반 열 매핑
    const ispSheets = (await Promise.all(
        multiFiles['5.ISP수립'].map(file =>
            readExcelMatchingSheets(file, { header: 'A', defval: '' }, ['중증정신질환', 'ISP', '수립'])
        )
    )).flat();

    const ispPlans: IspPlan[] = [];
    const ispExpiringMembers: ISPExpiringMember[] = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const ISP_REVIEW_CYCLE_DAYS = 180;

    const defaultNeedCols = ['R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG'];
    const normalizeTitle = (v: unknown) => String(v ?? '').replace(/[\s·,]/g, '');

    const resolveIspNeedCols = (rows: Record<string, unknown>[]): string[] => {
        for (const row of rows.slice(0, 15)) {
            const colByTitle = new Map(Object.entries(row || {}).map(([col, val]) => [normalizeTitle(val), col]));
            const resolved = ISP_NEED_LABELS.map(label => colByTitle.get(normalizeTitle(label)));
            if (resolved.filter(Boolean).length >= 8) {
                return resolved.map((col, idx) => col || defaultNeedCols[idx]);
            }
        }
        return defaultNeedCols;
    };

    ispSheets.forEach(({ rows: ispData }) => {
        const ispCols = resolveColumnsByTitles(ispData, ISP_TITLES, ['memberName', 'establishedDate'], 15);
        const needCols = resolveIspNeedCols(ispData);
        const col = (row: any, field: IspField, fallbackCol: string) => row[ispCols?.[field] || fallbackCol];

        ispData.forEach((row: any, arrayIndex: number) => {
            const rawName = col(row, 'memberName', 'D');
            const memberName = rawName ? String(rawName).trim() : '';
            const regNoCell = col(row, 'registrationNo', 'C');
            const estDateCell = col(row, 'establishedDate', 'G');

            if (
                !memberName ||
                memberName === '이름' ||
                memberName === '성명' ||
                memberName === '회원명' ||
                regNoCell === '회원등록번호' ||
                regNoCell === '회원번호' ||
                regNoCell === '등록번호' ||
                estDateCell === '수립일자' ||
                estDateCell === '수립일' ||
                row['R'] === '자살, 자해 및 타해 위험' ||
                row['R'] === '자살·자해 및 타해 위험'
            ) {
                return;
            }

            diagIsp.totalRows++;

            const normalizedName = normalizePersonName(memberName);
            const registrationNo = normalizeMemberRegistrationNo(regNoCell);
            const establishedDateKey = parseExcelDateKey(estDateCell);
            const establishedDate = establishedDateKey ? parseDate(establishedDateKey) : null;
            const registrantRaw = col(row, 'registrant', 'H');
            const registrant = registrantRaw ? String(registrantRaw).trim() : '';
            const managementCategoryRaw = col(row, 'managementCategory', 'I');
            const managementCategory = managementCategoryRaw ? String(managementCategoryRaw).trim() : '미분류';
            const genderRaw = col(row, 'gender', 'E');
            const gender = genderRaw ? String(genderRaw).trim() : undefined;
            const ageRaw = col(row, 'age', 'F');
            const ageNum = ageRaw != null && ageRaw !== '' && !isNaN(Number(ageRaw)) ? Number(ageRaw) : undefined;
            const actualExcelRowNum = arrayIndex + 1;

            if (!establishedDateKey || !establishedDate) {
                diagIsp.dropBadDate++;
                return;
            }

            diagIsp.counted++;

            const suicideInfo = {
                riskFlag: col(row, 'suicideRiskFlag', 'J') ? String(col(row, 'suicideRiskFlag', 'J')).trim() : '',
                thoughtScore: col(row, 'thoughtScore', 'K') !== undefined ? col(row, 'thoughtScore', 'K') : '',
                thoughtReason: col(row, 'thoughtReason', 'L') ? String(col(row, 'thoughtReason', 'L')).trim() : '',
                planFlag: col(row, 'planFlag', 'M') ? String(col(row, 'planFlag', 'M')).trim() : '',
                planMethod: col(row, 'planMethod', 'N') ? String(col(row, 'planMethod', 'N')).trim() : '',
                content: col(row, 'suicideContent', 'O') ? String(col(row, 'suicideContent', 'O')).trim() : ''
            };

            const ispResultRaw = col(row, 'ispResultText', 'P');
            const ispResultText = ispResultRaw ? String(ispResultRaw).trim() : '';
            const goalsRawCell = col(row, 'goalsRaw', 'Q');
            const goalsRaw = goalsRawCell ? String(goalsRawCell).trim() : '';

            const needs = needCols.map((needCol, idx) => ({
                label: ISP_NEED_LABELS[idx],
                score: Number(row[needCol]) || 0
            }));

            ispPlans.push({
                registrationNo: regNoCell ? String(regNoCell).trim() : '',
                normalizedRegistrationNo: registrationNo,
                memberName,
                normalizedName,
                managementCategory,
                establishedDate: establishedDateKey,
                registrant,
                gender,
                age: ageNum,
                excelRowNumber: actualExcelRowNum,
                parseStatus: 'success',
                needs,
                ispResultText,
                goalsRaw,
                suicideInfo
            });

            if (registrant && counselorMap[registrant]) {
                const dueDate = new Date(establishedDate);
                dueDate.setHours(0, 0, 0, 0);
                dueDate.setDate(dueDate.getDate() + ISP_REVIEW_CYCLE_DAYS);
                const timeDiff = dueDate.getTime() - today.getTime();
                const daysDiff = Math.ceil(timeDiff / (1000 * 3600 * 24));
                if (daysDiff <= 30) {
                    ispExpiringMembers.push({
                        id: registrationNo || `N/A-${actualExcelRowNum}`,
                        name: memberName,
                        registrant,
                        date: formatLocalDateKey(dueDate),
                        daysPassed: -daysDiff,
                        rowNum: actualExcelRowNum
                    });
                }
            }
        });
    });

    // 브리핑 회원 전용 컬렉션 구성: 등록번호 우선, 없으면 (정규화 이름, 상담사) 단위로 세션 묶음 생성
    interface MemberCluster {
        memberName: string;
        normalizedName: string;
        registrationNo?: string;
        normalizedRegistrationNo?: string;
        gender?: string;
        age?: number;
        diagnosis?: string;
        diagnosisCode?: string;
        mainCounselor: string;
        sessions: BriefingSession[];
        counselorCounts: Record<string, number>;
    }

    const clusterMap = new Map<string, MemberCluster>();

    briefingRows.forEach(row => {
        const normName = row.normalizedName;
        const normRegNo = row.registrationNo || '';
        const clusterKey = normRegNo ? `reg:${normRegNo}` : `name:${normName}::${row.counselor}`;
        if (!clusterMap.has(clusterKey)) {
            clusterMap.set(clusterKey, {
                memberName: row.memberName,
                normalizedName: row.normalizedName,
                registrationNo: normRegNo || undefined,
                normalizedRegistrationNo: normRegNo || undefined,
                gender: row.gender,
                age: row.age,
                diagnosis: row.diagnosis,
                diagnosisCode: row.diagnosisCode,
                mainCounselor: row.counselor,
                sessions: [],
                counselorCounts: {}
            });
        }

        const cluster = clusterMap.get(clusterKey)!;
        if (!cluster.gender && row.gender) cluster.gender = row.gender;
        if (!cluster.age && row.age) cluster.age = row.age;
        if (!cluster.diagnosis && row.diagnosis) cluster.diagnosis = row.diagnosis;
        if (!cluster.diagnosisCode && row.diagnosisCode) cluster.diagnosisCode = row.diagnosisCode;

        cluster.counselorCounts[row.counselor] = (cluster.counselorCounts[row.counselor] || 0) + 1;
        cluster.sessions.push({
            date: row.date,
            category: row.category,
            type: row.type,
            rawType: row.rawType,
            counselor: row.counselor,
            emergency: row.emergency,
            absent: row.absent,
            topic: row.topic,
            problemArea: row.problemArea,
            needItem: row.needItem,
            content: row.content
        });
    });

    // 주 상담자 확정 및 BriefingMember 배열 생성
    const briefingMembers: BriefingMember[] = [];
    clusterMap.forEach((cluster) => {
        let maxCount = -1;
        let bestCounselor = cluster.mainCounselor;
        Object.entries(cluster.counselorCounts).forEach(([cName, cnt]) => {
            if (cnt > maxCount) {
                maxCount = cnt;
                bestCounselor = cName;
            }
        });

        briefingMembers.push({
            memberName: cluster.memberName,
            normalizedName: cluster.normalizedName,
            registrationNo: cluster.registrationNo,
            normalizedRegistrationNo: cluster.normalizedRegistrationNo,
            gender: cluster.gender,
            age: cluster.age,
            diagnosis: cluster.diagnosis,
            diagnosisCode: cluster.diagnosisCode,
            mainCounselor: bestCounselor,
            department: counselorMap[bestCounselor] || '부서정보없음',
            sessions: cluster.sessions.sort((a, b) => (b.date > a.date ? 1 : -1))
        });
    });

    const deregisteredRegNos: string[] = [];
    const registrations: RegistrationEntry[] = [];
    const ledgerFiles = multiFiles['4.등퇴록대장'];
    if (ledgerFiles.length > 0) {
        const latestDeregDateByRegNo = new Map<string, string>();
        const latestRegDateByRegNo = new Map<string, string>();
        const activeRosterRegNos = new Set<string>();
        const latestIspDateByRegNo = new Map<string, string>();
        const ispAssigneeByRegNo = new Map<string, { date: string; assignee: string }>();
        const briefingAssigneeByRegNo = new Map<string, string>();
        const briefingMetaByRegNo = new Map<string, { gender?: string; division?: string }>();
        const regMetaByRegNo = new Map<string, { date: string; assignee: string; program: string; birthDate: string; gender: string }>();
        const rosterMetaByRegNo = new Map<string, { assignee: string; program: string; birthDate: string; gender: string }>();
        const deregMetaByRegNo = new Map<string, { date: string; assignee: string; program: string; birthDate: string; gender: string }>();
        const regAssigneeByMaskedBirth = new Map<string, string | null>();
        const pendingRegistrations: { regNo: string; entry: RegistrationEntry }[] = [];
        const pendingRosters: ReturnType<typeof parseMemberSheetWithRegNo> = [];
        const pendingDischarges: ReturnType<typeof parseMemberSheetWithRegNo> = [];

        ispPlans.forEach(plan => {
            if (!plan.normalizedRegistrationNo || !plan.establishedDate) return;
            const prev = latestIspDateByRegNo.get(plan.normalizedRegistrationNo);
            if (!prev || plan.establishedDate > prev) {
                latestIspDateByRegNo.set(plan.normalizedRegistrationNo, plan.establishedDate);
            }
            const assignee = String(plan.registrant ?? '').trim();
            if (assignee) {
                const prevIsp = ispAssigneeByRegNo.get(plan.normalizedRegistrationNo);
                if (!prevIsp || plan.establishedDate >= prevIsp.date) {
                    ispAssigneeByRegNo.set(plan.normalizedRegistrationNo, { date: plan.establishedDate, assignee });
                }
            }
        });

        briefingMembers.forEach(member => {
            const regNo = member.normalizedRegistrationNo || normalizeMemberRegistrationNo(member.registrationNo);
            const counselor = String(member.mainCounselor ?? '').trim();
            if (regNo && counselor && !briefingAssigneeByRegNo.has(regNo)) {
                briefingAssigneeByRegNo.set(regNo, counselor);
            }
            if (regNo && !briefingMetaByRegNo.has(regNo)) {
                briefingMetaByRegNo.set(regNo, { gender: member.gender });
            }
        });

        for (const link of sessionLedgerLinks) {
            if (link.regNo && link.division) {
                const cur = briefingMetaByRegNo.get(link.regNo) || {};
                if (!cur.division) {
                    briefingMetaByRegNo.set(link.regNo, { ...cur, division: link.division });
                }
            }
        }

        const isSummarySheetName = (sheetName: string): boolean => {
            if (sheetName.includes('합계')) return true;
            return !sheetName.includes('리스트') && /총계|통계|요약/.test(sheetName);
        };

        for (const ledger of ledgerFiles) {
            const deregSheets = await readExcelMatchingSheets(ledger, { header: 'A', defval: '' }, ['퇴록_리스트', '퇴록리스트', '퇴록']);
            deregSheets.forEach(({ sheetName, rows }) => {
                if (isSummarySheetName(sheetName)) return;
                const cols = resolveColumnsByTitles<keyof typeof DEREG_TITLES>(rows, DEREG_TITLES, ['registrationNo'], 30);
                const regCol = cols?.registrationNo || 'D';
                const dateCol = cols?.deregDate;
                rows.forEach((row: any) => {
                    const raw = row[regCol];
                    const rawStr = raw == null ? '' : String(raw).trim();
                    if (!rawStr || rawStr === '회원등록번호' || rawStr === '등록번호' || rawStr === '회원번호') return;
                    const no = normalizeMemberRegistrationNo(raw);
                    if (!no) return;
                    const deregDate = (dateCol ? parseExcelDateKey(row[dateCol]) : null) || '';
                    const prev = latestDeregDateByRegNo.get(no);
                    if (prev === undefined || deregDate > prev) {
                        latestDeregDateByRegNo.set(no, deregDate);
                    }
                });
            });

            const workbook = XLSX.read(await readFileBuffer(ledger), { type: 'array' });
            const regSheetsAoa: unknown[][][] = [];
            const rosterSheetsAoa: unknown[][][] = [];
            const deregSheetsAoa: unknown[][][] = [];

            for (const sheetName of workbook.SheetNames) {
                const isSummary = isSummarySheetName(sheetName);
                const isRosterNamed = /기준일|회원수|현원|재적/.test(sheetName);
                const isRegNamed = sheetName.includes('등록') && !sheetName.includes('퇴록') && !isRosterNamed;
                const isDeregNamed = sheetName.includes('퇴록');

                if (isRosterNamed) {
                    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 'A', defval: '' }) as any[];
                    const cols = resolveColumnsByTitles(rows, ROSTER_TITLES, ['registrationNo'], 30);
                    if (cols?.registrationNo) {
                        rows.forEach((row: any) => {
                            const no = normalizeMemberRegistrationNo(row[cols.registrationNo!]);
                            if (no) activeRosterRegNos.add(no);
                        });
                    }
                    if (!isSummary) {
                        const aoa = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' }) as unknown[][];
                        rosterSheetsAoa.push(aoa);
                    }
                } else if (isRegNamed) {
                    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 'A', defval: '' }) as any[];
                    const cols = resolveColumnsByTitles<keyof typeof REG_TITLES>(rows, REG_TITLES, ['registrationNo'], 30);
                    if (cols?.registrationNo) {
                        rows.forEach((row: any) => {
                            const no = normalizeMemberRegistrationNo(row[cols.registrationNo!]);
                            if (!no) return;
                            const regDate = (cols.regDate ? parseExcelDateKey(row[cols.regDate]) : null) || '';
                            const prev = latestRegDateByRegNo.get(no);
                            if (prev === undefined || regDate > prev) {
                                latestRegDateByRegNo.set(no, regDate);
                            }
                        });
                    }
                    if (!isSummary) {
                        const aoa = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' }) as unknown[][];
                        regSheetsAoa.push(aoa);
                    }
                } else if (isDeregNamed) {
                    if (!isSummary) {
                        const aoa = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' }) as unknown[][];
                        deregSheetsAoa.push(aoa);
                    }
                } else if (!isSummary) {
                    const aoa = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' }) as unknown[][];
                    const asReg = parseMemberSheetWithRegNo(aoa, '등록일');
                    const asDereg = parseMemberSheetWithRegNo(aoa, '퇴록일');
                    if (asReg.length > 0 && asDereg.length === 0) {
                        regSheetsAoa.push(aoa);
                    } else if (asDereg.length > 0 && asReg.length === 0) {
                        deregSheetsAoa.push(aoa);
                    } else if (asReg.length === 0 && asDereg.length === 0 && parseMemberSheetWithRegNo(aoa, null).length > 0) {
                        rosterSheetsAoa.push(aoa);
                    }
                }
            }

            for (const regRows of regSheetsAoa) {
                const parsedRegs = parseMemberSheetWithRegNo(regRows, '등록일');
                for (const { regNo, date, ...rest } of parsedRegs) {
                    const entry: RegistrationEntry = { ...rest, registeredDate: date };
                    pendingRegistrations.push({ regNo, entry });
                    if (regNo) {
                        const prevReq = latestRegDateByRegNo.get(regNo);
                        if (prevReq === undefined || entry.registeredDate > prevReq) {
                            latestRegDateByRegNo.set(regNo, entry.registeredDate);
                        }
                        const prev = regMetaByRegNo.get(regNo);
                        if (!prev || entry.registeredDate >= prev.date) {
                            regMetaByRegNo.set(regNo, {
                                date: entry.registeredDate,
                                assignee: entry.assignee || prev?.assignee || '',
                                program: entry.program || prev?.program || '',
                                birthDate: entry.birthDate || prev?.birthDate || '',
                                gender: entry.gender || prev?.gender || '',
                            });
                        }
                    }
                    if (entry.name && entry.birthDate && entry.assignee) {
                        const mbKey = `${entry.name}|${entry.birthDate}`;
                        if (!regAssigneeByMaskedBirth.has(mbKey)) {
                            regAssigneeByMaskedBirth.set(mbKey, entry.assignee);
                        } else if (regAssigneeByMaskedBirth.get(mbKey) !== entry.assignee) {
                            regAssigneeByMaskedBirth.set(mbKey, null);
                        }
                    }
                }
            }

            for (const rosterRows of rosterSheetsAoa) {
                const parsedRosters = parseMemberSheetWithRegNo(rosterRows, null);
                for (const item of parsedRosters) {
                    if (item.regNo) {
                        activeRosterRegNos.add(item.regNo);
                        const prev = rosterMetaByRegNo.get(item.regNo);
                        rosterMetaByRegNo.set(item.regNo, {
                            assignee: item.assignee || prev?.assignee || '',
                            program: item.program || prev?.program || '',
                            birthDate: item.birthDate || prev?.birthDate || '',
                            gender: item.gender || prev?.gender || '',
                        });
                    }
                    pendingRosters.push(item);
                }
            }

            for (const deregRows of deregSheetsAoa) {
                const parsedDischarges = parseMemberSheetWithRegNo(deregRows, '퇴록일');
                for (const item of parsedDischarges) {
                    if (item.regNo) {
                        const prevDereg = latestDeregDateByRegNo.get(item.regNo);
                        if (prevDereg === undefined || item.date > prevDereg) {
                            latestDeregDateByRegNo.set(item.regNo, item.date);
                        }
                        const prev = deregMetaByRegNo.get(item.regNo);
                        if (!prev || item.date >= prev.date) {
                            deregMetaByRegNo.set(item.regNo, {
                                date: item.date,
                                assignee: item.assignee || prev?.assignee || '',
                                program: item.program || prev?.program || '',
                                birthDate: item.birthDate || prev?.birthDate || '',
                                gender: item.gender || prev?.gender || '',
                            });
                        }
                    }
                    pendingDischarges.push(item);
                }
            }
        }

        const resolveFallbackAssignee = (regNo: string, maskedName: string, birthDate: string): string =>
            (regNo
                ? (regMetaByRegNo.get(regNo)?.assignee
                    || rosterMetaByRegNo.get(regNo)?.assignee
                    || ispAssigneeByRegNo.get(regNo)?.assignee
                    || briefingAssigneeByRegNo.get(regNo)
                    || deregMetaByRegNo.get(regNo)?.assignee
                    || '')
                : '')
            || (maskedName && birthDate ? (regAssigneeByMaskedBirth.get(`${maskedName}|${birthDate}`) || '') : '');

        const resolveFallbackProgram = (regNo: string): string =>
            regNo
                ? (regMetaByRegNo.get(regNo)?.program
                    || rosterMetaByRegNo.get(regNo)?.program
                    || deregMetaByRegNo.get(regNo)?.program
                    || briefingMetaByRegNo.get(regNo)?.division
                    || '')
                : '';

        const resolveFallbackBirthDate = (regNo: string): string =>
            regNo
                ? (regMetaByRegNo.get(regNo)?.birthDate
                    || rosterMetaByRegNo.get(regNo)?.birthDate
                    || deregMetaByRegNo.get(regNo)?.birthDate
                    || '')
                : '';

        const resolveFallbackGender = (regNo: string): string =>
            regNo
                ? (regMetaByRegNo.get(regNo)?.gender
                    || rosterMetaByRegNo.get(regNo)?.gender
                    || deregMetaByRegNo.get(regNo)?.gender
                    || briefingMetaByRegNo.get(regNo)?.gender
                    || '')
                : '';

        for (const { regNo, entry } of pendingRegistrations) {
            registrations.push({
                ...entry,
                assignee: entry.assignee || resolveFallbackAssignee(regNo, entry.name, entry.birthDate),
                program: entry.program || resolveFallbackProgram(regNo),
                birthDate: entry.birthDate || resolveFallbackBirthDate(regNo),
                gender: entry.gender || resolveFallbackGender(regNo),
            });
        }

        for (const item of pendingRosters) {
            const birthDate = item.birthDate || resolveFallbackBirthDate(item.regNo);
            const assignee = item.assignee || resolveFallbackAssignee(item.regNo, item.name, birthDate);
            const program = item.program || resolveFallbackProgram(item.regNo);
            const gender = item.gender || resolveFallbackGender(item.regNo);
            caseMeeting.roster.push({
                assignee,
                program,
                birthDate,
                gender,
                ...(item.name ? { name: item.name } : {}),
            });
        }

        for (const item of pendingDischarges) {
            const birthDate = item.birthDate || resolveFallbackBirthDate(item.regNo);
            const assignee = item.assignee || resolveFallbackAssignee(item.regNo, item.name, birthDate);
            const program = item.program || resolveFallbackProgram(item.regNo);
            caseMeeting.discharges.push({
                assignee,
                program,
                date: item.date,
                ...(birthDate ? { birthDate } : {}),
                ...(item.name ? { name: item.name } : {}),
            });
        }

        for (const link of sessionLedgerLinks) {
            if (!link.regNo) continue;
            const ledgerProg = regMetaByRegNo.get(link.regNo)?.program
                || rosterMetaByRegNo.get(link.regNo)?.program
                || deregMetaByRegNo.get(link.regNo)?.program
                || '';
            if (ledgerProg) {
                link.session.program = ledgerProg;
            }
            if (link.session.age === undefined) {
                const birth = resolveFallbackBirthDate(link.regNo);
                if (birth && link.session.date) {
                    const [by, bm, bd] = birth.split('-').map(Number);
                    const [sy, sm, sd] = link.session.date.split('-').map(Number);
                    const computedAge = sy - by - (sm < bm || (sm === bm && sd < bd) ? 1 : 0);
                    if (Number.isFinite(computedAge) && computedAge >= 0) {
                        link.session.age = computedAge;
                    }
                }
            }
        }

        latestDeregDateByRegNo.forEach((deregDate, regNo) => {
            if (activeRosterRegNos.has(regNo)) return;
            const latestRegDate = latestRegDateByRegNo.get(regNo);
            if (latestRegDate && (!deregDate || latestRegDate > deregDate)) return;
            const latestIspDate = latestIspDateByRegNo.get(regNo);
            if (latestIspDate && (!deregDate || latestIspDate > deregDate)) return;
            deregisteredRegNos.push(regNo);
        });
    }

    return {
        counselorPerformance: Object.values(counselorPerformance),
        memberPerformance: Object.values(memberPerformanceMap),
        ispExpiringMembers: ispExpiringMembers.sort((a, b) => a.daysPassed - b.daysPassed),
        ispPlans: ispPlans,
        briefingMembers: briefingMembers,
        deregisteredRegNos: deregisteredRegNos,
        registrations,
        caseMeeting,
        diagnostics: {
            files: [diagIndividual, diagResource, diagGeneral, diagIsp],
            ...(unmatchedFiles.length > 0 ? { unmatchedFiles } : {}),
        }
    };
};
