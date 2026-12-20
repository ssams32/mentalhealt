import React from 'react';
import { CaseManagementNumbers, CaseMeetingOverview, CaseMeetingReportInput } from '../../types';
import {
    AGE_BANDS, CaseMeetingReport, DepartmentCounselingRow, DepartmentCounselingSummary,
    DepartmentLedgerRow, DepartmentLedgerSummary, EmergencyCandidate, TeamCaseManagementSummary,
    buildDepartmentCounselingSummary, buildDepartmentLedgerSummary, buildTeamCaseManagementSummary,
    caseManagementTotals, selectedEmergencyKeys,
} from '../../utils/caseMeetingReport';
import { MonthlyReferralCharts, emptyPerformanceReportCharts, monthDateRange } from '../../utils/performanceReport';
import { AGE_BAR_CHART_COLOR, ReportBarChart, ReportPieChart } from './ReportCharts';

export interface Photo { url: string; caption: string }

const NAVY = '#1f3864';
const LINE = '1px solid #333';
const PINK_BAR = '#f2dcdb';
const FONT = "'맑은 고딕', 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
const CASE_MEETING_DONUT_SIZE = { width: 310, height: 185 };
const CASE_MEETING_BAR_WIDTH = 580;

const PURPOSE = [
    '정신적 어려움, 자살 위기, 경제적 문제 등 다양한 욕구를 가진 대상자에게 다각적인 대안을 모색하여 능동적으로 대응하고, 개별화된 맞춤형 서비스를 제공하여 지역사회 내에서 더 나은 삶을 살 수 있도록 지원',
    '대상자의 미충족 욕구를 해결하기 위해 개별화된 개입 전략을 수립하고, 슈퍼비전과 피드백을 통해 보다 효율적이고 전문화된 서비스를 제공',
];
const MONTH_LABELS = Array.from({ length: 12 }, (_, i) => `${i + 1}월`);
const BAND_LABELS = [AGE_BANDS[0], '20대', '30대', '40대', '50세\n~64세', '노인\n(65세 이상)'];

type GroupId = 'adult' | 'youth' | 'suicide';
const CASE_GROUPS: { id: GroupId; title: string; headLabel: string; firstBand: string; bar: string; head: string; support: string }[] = [
    { id: 'adult', title: '성인 등록대상자 사례관리 현황', headLabel: '당반기 말\n사례관리\n(명)', firstBand: '10대', bar: PINK_BAR, head: '#e6b8b7', support: '치료비\n지원\n(국도비)' },
    { id: 'youth', title: '아동/청소년 등록대상자 사례관리 현황', headLabel: '당반기 말\n사례관리\n(명)', firstBand: '~ 10대', bar: '#fbd5b5', head: '#fbd5b5', support: '치료비\n지원' },
    { id: 'suicide', title: '자살 등록대상자 사례관리 현황', headLabel: '당반기 말\n자살사례관리\n(명)', firstBand: '10대', bar: '#c6cdea', head: '#c6cdea', support: '치료비\n지원' },
];

const cell: React.CSSProperties = { border: LINE, padding: '5px 4px', textAlign: 'center', verticalAlign: 'middle', wordBreak: 'keep-all', overflowWrap: 'anywhere' };
const headCell: React.CSSProperties = { ...cell, fontWeight: 700 };
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' };
const inputStyle: React.CSSProperties = { width: '100%', minWidth: 0, background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 4, padding: '2px 4px', font: 'inherit', textAlign: 'inherit' };

const SectionTitle: React.FC<{ numeral: string; children: React.ReactNode }> = ({ numeral, children }) => {
    const box: React.CSSProperties = { border: `1px solid ${NAVY}`, borderRightWidth: 3, borderBottomWidth: 3, fontWeight: 700, fontSize: 17, padding: '4px 0' };
    return (
        <div style={{ display: 'flex', gap: 6, margin: '26px 0 12px', breakAfter: 'avoid' }}>
            <span style={{ ...box, width: 36, textAlign: 'center' }}>{numeral}</span>
            <span style={{ ...box, flex: 1, paddingLeft: 12 }}>{children}</span>
        </div>
    );
};

const Bar: React.CSSProperties = { borderBottom: LINE, borderTop: LINE, fontWeight: 700, padding: '4px 10px', breakAfter: 'avoid' };

interface CaseMeetingDocumentProps {
    centerName: string;
    computed: CaseMeetingReport;
    monthlyCharts?: MonthlyReferralCharts;
    teamSummary?: TeamCaseManagementSummary;
    departmentLedgerSummary?: DepartmentLedgerSummary;
    departmentCounselingSummary?: DepartmentCounselingSummary;
    input: CaseMeetingReportInput;
    photos: Photo[];
    editable: boolean;
    onInput: (next: CaseMeetingReportInput) => void;
    onPhoto: (index: number, photo: Photo) => void;
}

/**
 * The monthly case-meeting report laid out like the centre's own form. With `editable` the
 * hand-entered parts are inputs; without it the same layout renders as plain text for printing.
 */
const CaseMeetingDocument: React.FC<CaseMeetingDocumentProps> = ({
    centerName,
    computed,
    monthlyCharts,
    teamSummary,
    departmentLedgerSummary,
    departmentCounselingSummary,
    input,
    photos,
    editable,
    onInput,
    onPhoto,
}) => {
    const [year, month] = computed.month.split('-').map(Number);
    const chartSection: MonthlyReferralCharts = monthlyCharts ?? (() => {
        const { from, to, monthNumber, lastDay } = monthDateRange(computed.month);
        return {
            period: { from, to, label: `해당 월(${monthNumber}월 1일~${lastDay}일) 기준` },
            totalReferrals: 0,
            charts: emptyPerformanceReportCharts(),
        };
    })();
    const ageBarHeight = Math.max(160, chartSection.charts.age.length * 30 + 40);
    const resolvedTeamSummary = teamSummary ?? buildTeamCaseManagementSummary({ source: null, registrations: [], month: computed.month, teams: [] });
    const fallbackTeams = resolvedTeamSummary.rows.filter(row => !row.isUnassigned).map(row => row.team);
    const resolvedDepartmentLedger = departmentLedgerSummary ?? buildDepartmentLedgerSummary({ month: computed.month, teams: fallbackTeams });
    const resolvedDepartmentCounseling = departmentCounselingSummary ?? buildDepartmentCounselingSummary({ month: computed.month, teams: fallbackTeams });
    const selectedKeys = selectedEmergencyKeys(computed.emergencyCandidates, input);
    const selected = computed.emergencyCandidates.filter(candidate => selectedKeys.includes(candidate.key));
    const noteOf = (candidate: EmergencyCandidate) => ({
        intervention: input.emergencyNotes[candidate.key]?.intervention ?? candidate.intervention,
        action: input.emergencyNotes[candidate.key]?.action ?? candidate.action,
        remark: input.emergencyNotes[candidate.key]?.remark ?? '',
        police: input.emergencyNotes[candidate.key]?.police ?? candidate.police,
    });
    const setNote = (candidate: EmergencyCandidate, change: Partial<ReturnType<typeof noteOf>>) => onInput({
        ...input,
        emergencyNotes: { ...input.emergencyNotes, [candidate.key]: { ...noteOf(candidate), ...change } },
    });
    const setOverview = (field: keyof CaseMeetingOverview) => (value: string) => onInput({ ...input, overview: { ...input.overview, [field]: value } });
    const setNumbers = (group: GroupId, numbers: CaseManagementNumbers) => onInput({ ...input, caseManagement: { ...input.caseManagement, [group]: numbers } });

    const text = (value: string, onChange: (value: string) => void, label: string, rows = 1) => (editable
        ? <textarea aria-label={label} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} style={{ ...inputStyle, resize: 'vertical', display: 'block' }} />
        : <span style={{ whiteSpace: 'pre-wrap' }}>{value}</span>);
    const number = (value: number | null, onChange: (value: number | null) => void, label: string) => (editable
        ? <input aria-label={label} type="number" min={0} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))))} style={{ ...inputStyle, textAlign: 'center' }} />
        : <span>{value === null ? '' : value.toLocaleString('ko-KR')}</span>);

    const overviewLine = (label: string, body: React.ReactNode) => (
        <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
            <span style={{ whiteSpace: 'pre', flexShrink: 0 }}>○ {label} :</span>
            <div style={{ flex: 1 }}>{body}</div>
        </div>
    );
    const scheduleLine = (label: string, field: 'regularMeetings' | 'advisoryMeetings', rows: number) => (
        <div style={{ display: 'flex', gap: 6, marginBottom: 2 }}>
            <span style={{ whiteSpace: 'pre', flexShrink: 0 }}>{label} :</span>
            <div style={{ flex: 1 }}>{text(input.overview[field], setOverview(field), `일정 ${label}`, rows)}</div>
        </div>
    );

    return (
        <div style={{ fontFamily: FONT, fontSize: 13, lineHeight: 1.6, color: '#000', maxWidth: 720, margin: '0 auto' }}>
            <div style={{ color: NAVY, fontWeight: 900, fontSize: 25, letterSpacing: -0.5, lineHeight: 1.45, textShadow: `0.4px 0.4px 0 ${NAVY}` }}>
                {centerName.trim() ? (
                    <>
                        <div>{year}년 {month}월 {centerName.trim()}</div>
                        <div style={{ textAlign: 'right' }}>및 자살예방센터 사례회의 결과보고</div>
                    </>
                ) : (
                    <div>{year}년 {month}월 사례회의 결과보고</div>
                )}
            </div>

            <SectionTitle numeral="Ⅰ">목적</SectionTitle>
            <div style={{ fontSize: 14, textAlign: 'justify' }}>
                {PURPOSE.map(line => <p key={line} style={{ paddingLeft: 14, textIndent: -14, margin: '0 0 2px' }}>- {line}</p>)}
            </div>

            <SectionTitle numeral="Ⅱ">개요</SectionTitle>
            <div style={{ fontSize: 14, paddingLeft: 6 }}>
                {overviewLine('일  정', (
                    <>
                        {scheduleLine('1)정기 사례회의', 'regularMeetings', 3)}
                        {scheduleLine('2)자문 회의', 'advisoryMeetings', 4)}
                    </>
                ))}
                <div style={{ height: 14 }} />
                {overviewLine('장  소', text(input.overview.place, setOverview('place'), '장소'))}
                {overviewLine('참석자', text(input.overview.attendees, setOverview('attendees'), '참석자'))}
                {overviewLine('방  법', text(input.overview.method, setOverview('method'), '방법'))}
            </div>

            <SectionTitle numeral="Ⅲ">내용</SectionTitle>
            <div style={{ borderLeft: LINE, borderRight: LINE, borderBottom: LINE }}>
                <div>
                    <div style={{ ...Bar, background: PINK_BAR }}>1.{month}월 등록자 현황</div>
                    <div style={{ padding: '3px 5px' }}>
                        <table style={table}>
                            <colgroup>{['7%', '10%', '11%', '9%', '15%', '9%', '14%', '25%'].map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
                            <thead><tr>{['연번', '담당자', '회원명', '성별', '사업구분', '나이', '등록일', '진단명'].map(title => <th key={title} style={{ ...cell, fontWeight: 400 }}>{title}</th>)}</tr></thead>
                            <tbody>
                                {computed.registrants.map((row, index) => (
                                    <tr key={`${row.name}-${row.registeredDate}-${index}`} style={{ breakInside: 'avoid' }}>
                                        <td style={cell}>{index + 1}</td>
                                        <td style={cell}>{row.assignee}</td>
                                        <td style={cell}>{row.name}</td>
                                        <td style={cell}>{row.gender}</td>
                                        <td style={cell}>{row.program}</td>
                                        <td style={cell}>{row.age === null ? '' : `${row.age}세`}</td>
                                        <td style={cell}>{row.registeredDate.replace(/-/g, '.')}</td>
                                        <td style={cell}>{row.diagnosis}</td>
                                    </tr>
                                ))}
                                {computed.registrants.length === 0 && <tr><td style={cell} colSpan={8}>해당 없음</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div>
                    <div style={{ ...Bar, background: PINK_BAR, display: 'flex', justifyContent: 'space-between' }}>
                        <span>2. 의뢰대상자 현황(기관, 본인, 가족 등)</span><span style={{ paddingRight: 20 }}>(명)</span>
                    </div>
                    <MonthlyTable rows={computed.monthlyReferrals} rowHeight={40} />
                </div>

                <div>
                    <div style={{ ...Bar, background: PINK_BAR }}>3. 자살 시도자 개인정보의뢰 (경찰.소방)</div>
                    <MonthlyTable rows={computed.attempterConsent} rowHeight={30} />
                </div>

                {CASE_GROUPS.map((group, index) => {
                    const numbers = input.caseManagement[group.id];
                    const totals = caseManagementTotals(numbers);
                    const headCount = numbers.ages.some(age => age !== null) ? totals.headCount.toLocaleString('ko-KR') : '';
                    const contacts = [numbers.phone, numbers.online, numbers.visit, numbers.walkIn].some(value => value !== null) ? totals.contacts.toLocaleString('ko-KR') : '';
                    const set = (field: keyof Omit<CaseManagementNumbers, 'ages'>) => (value: number | null) => setNumbers(group.id, { ...numbers, [field]: value });
                    const bands = [group.firstBand, ...BAND_LABELS.slice(1)];
                    const at = (start: number, span: number, row: string): React.CSSProperties => ({ gridColumn: `${start + 2} / span ${span}`, gridRow: row });
                    const box: React.CSSProperties = { borderRight: LINE, borderBottom: LINE, padding: '4px 2px', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', whiteSpace: 'pre-line', minHeight: 28, minWidth: 0 };
                    const head: React.CSSProperties = { ...box, background: group.head, fontWeight: 700 };
                    const label = (name: string) => `${group.title} ${name}`;
                    return (
                        <div key={group.id} style={{ breakInside: 'avoid' }}>
                            <div style={{ ...Bar, background: group.bar }}>{index + 4}. {month}월 당반기말 {group.title}</div>
                            <div style={{ display: 'grid', gridTemplateColumns: '14% repeat(72, minmax(0, 1fr))', borderTop: 'none', borderLeft: 'none' }}>
                                <div style={{ ...head, gridColumn: '1', gridRow: '1 / span 2' }}>{group.headLabel}</div>
                                <div style={{ ...head, ...at(0, 54, '1') }}>등록자 ( 연령별 실인원)</div>
                                <div style={{ ...head, ...at(54, 9, '1 / span 2') }}>등록</div>
                                <div style={{ ...head, ...at(63, 9, '1 / span 2'), borderRight: 'none' }}>퇴록</div>
                                {bands.map((band, i) => <div key={band} style={{ ...head, ...at(i * 9, 9, '2') }}>{band}</div>)}

                                <div style={{ ...box, gridColumn: '1', gridRow: '3 / span 4', fontSize: 15, borderBottom: 'none' }}>{headCount}</div>
                                {bands.map((band, i) => (
                                    <div key={band} style={{ ...box, ...at(i * 9, 9, '3') }}>
                                        {number(numbers.ages[i] ?? null, value => setNumbers(group.id, { ...numbers, ages: numbers.ages.map((age, k) => (k === i ? value : age)) }), label(AGE_BANDS[i]))}
                                    </div>
                                ))}
                                <div style={{ ...box, ...at(54, 9, '3') }}>{number(numbers.registered, set('registered'), label('등록'))}</div>
                                <div style={{ ...box, ...at(63, 9, '3'), borderRight: 'none' }}>{number(numbers.discharged, set('discharged'), label('퇴록'))}</div>

                                <div style={{ ...head, ...at(0, 8, '4 / span 2') }}>총</div>
                                <div style={{ ...head, ...at(8, 16, '4') }}>등록 (실인원)</div>
                                <div style={{ ...head, ...at(24, 40, '4') }}>사례관리 건수 (연인원)</div>
                                <div style={{ ...head, ...at(64, 8, '4 / span 2'), borderRight: 'none' }}>{group.support}</div>
                                {['남', '여', '소계', '전화', '온라인', '방문', '내소'].map((title, i) => <div key={title} style={{ ...head, ...at(8 + i * 8, 8, '5') }}>{title}</div>)}

                                <div style={{ ...box, ...at(0, 8, '6'), borderBottom: 'none' }}>{headCount}</div>
                                <div style={{ ...box, ...at(8, 8, '6'), borderBottom: 'none' }}>{number(numbers.male, set('male'), label('남'))}</div>
                                <div style={{ ...box, ...at(16, 8, '6'), borderBottom: 'none' }}>{number(numbers.female, set('female'), label('여'))}</div>
                                <div style={{ ...box, ...at(24, 8, '6'), borderBottom: 'none' }}>{contacts}</div>
                                <div style={{ ...box, ...at(32, 8, '6'), borderBottom: 'none' }}>{number(numbers.phone, set('phone'), label('전화'))}</div>
                                <div style={{ ...box, ...at(40, 8, '6'), borderBottom: 'none' }}>{number(numbers.online, set('online'), label('온라인'))}</div>
                                <div style={{ ...box, ...at(48, 8, '6'), borderBottom: 'none' }}>{number(numbers.visit, set('visit'), label('방문'))}</div>
                                <div style={{ ...box, ...at(56, 8, '6'), borderBottom: 'none' }}>{number(numbers.walkIn, set('walkIn'), label('내소'))}</div>
                                <div style={{ ...box, ...at(64, 8, '6'), borderBottom: 'none', borderRight: 'none' }}>{number(numbers.treatmentSupport, set('treatmentSupport'), label('치료비 지원'))}</div>
                            </div>
                        </div>
                    );
                })}

                <TeamCaseManagementTable month={month} summary={resolvedTeamSummary} />

                <div style={{ ...Bar, background: PINK_BAR, textAlign: 'center' }}>7. 응급개입 현황 ({selected.length}건)</div>
                <table style={{ ...table, margin: '-1px 0 -1px -1px', width: 'calc(100% + 2px)' }}>
                    <colgroup>{['6%', '13%', '9%', '12%', '19%', '7%', '17%', '11%', '6%'].map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
                    <thead><tr>{['번호', '일자', '대상자', '의뢰\n기관', '개입내용', '경찰\n개입', '조치사항', '담당자', '비고'].map(title => <th key={title} style={{ ...headCell, whiteSpace: 'pre-line' }}>{title}</th>)}</tr></thead>
                    <tbody>
                        {selected.map((candidate, index) => {
                            const note = noteOf(candidate);
                            return (
                                <tr key={candidate.key} style={{ height: 64, breakInside: 'avoid' }}>
                                    <td style={cell}>{index + 1}</td>
                                    <td style={{ ...cell, whiteSpace: 'nowrap' }}>{candidate.date}</td>
                                    <td style={cell}>{candidate.name}</td>
                                    <td style={cell}>{candidate.agency}</td>
                                    <td style={cell}>{text(note.intervention, value => setNote(candidate, { intervention: value }), `${candidate.name} 개입내용`, 2)}</td>
                                    <td style={cell}>
                                        {editable
                                            ? <input aria-label={`${candidate.name} 경찰개입`} type="checkbox" checked={note.police} onChange={(e) => setNote(candidate, { police: e.target.checked })} />
                                            : (note.police ? '○' : '-')}
                                    </td>
                                    <td style={cell}>{text(note.action, value => setNote(candidate, { action: value }), `${candidate.name} 조치사항`, 2)}</td>
                                    <td style={cell}>{candidate.assignee}</td>
                                    <td style={cell}>{editable ? text(note.remark, value => setNote(candidate, { remark: value }), `${candidate.name} 비고`) : (note.remark || '-')}</td>
                                </tr>
                            );
                        })}
                        {selected.length === 0 && <tr style={{ height: 40 }}><td style={cell} colSpan={9}>해당 없음</td></tr>}
                    </tbody>
                </table>

                <div data-testid="case-meeting-dept-tables">
                    <LedgerSummaryTable
                        title={`부서별 등록 · 퇴록 · 당반기말 현원 실적 (${month}월)`}
                        subtitle="(등퇴록대장 · 담당자 소속팀 기준 · 단위: 명)"
                        ariaLabel="부서별 등록·퇴록·당반기말 현원 실적"
                        firstHeader="부서 구분"
                        year={year}
                        month={month}
                        rows={resolvedDepartmentLedger.rows}
                        total={resolvedDepartmentLedger.total}
                    />
                    {resolvedDepartmentLedger.areaTables.map(areaTable => (
                        <LedgerSummaryTable
                            key={`ledger-area-${areaTable.team}`}
                            title={`${areaTable.team} 영역별 등록 · 퇴록 · 당반기말 현원 실적 (${month}월)`}
                            subtitle={`(등퇴록대장 · ${areaTable.team} 영역별 합계 · 단위: 명)`}
                            ariaLabel={`${areaTable.team} 영역별 등록·퇴록·당반기말 현원 실적`}
                            firstHeader="영역 구분"
                            year={year}
                            month={month}
                            rows={areaTable.rows}
                            total={areaTable.total}
                            isAreaBreakdown
                        />
                    ))}
                    <CounselingSummaryTable
                        title={`부서별 상담 실적 — 개별상담 + 자원조정 (${month}월)`}
                        subtitle="(등록자 · 담당자 소속팀 기준 · 단위: 건)"
                        ariaLabel="부서별 상담 실적 (개별상담+자원조정)"
                        firstHeader="부서 구분"
                        rows={resolvedDepartmentCounseling.rows}
                        total={resolvedDepartmentCounseling.total}
                    />
                    {resolvedDepartmentCounseling.areaTables.map(areaTable => (
                        <CounselingSummaryTable
                            key={`counseling-area-${areaTable.team}`}
                            title={`${areaTable.team} 영역별 상담 실적 — 개별상담 + 자원조정 (${month}월)`}
                            subtitle={`(등록자 · ${areaTable.team} 영역별 합계 · 단위: 건)`}
                            ariaLabel={`${areaTable.team} 영역별 상담 실적 (개별상담+자원조정)`}
                            firstHeader="영역 구분"
                            rows={areaTable.rows}
                            total={areaTable.total}
                            isAreaBreakdown
                        />
                    ))}
                </div>
            </div>
            <p style={{ fontWeight: 700, fontSize: 14, margin: '18px 0 0' }}>* 난이사례 브리핑 회의 자료(수퍼비전 내용 포함)는 별도 첨부</p>

            <section aria-label="분포 그래프">
                {chartSection.totalReferrals === 0 ? (
                    <div style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                        <SectionTitle numeral="Ⅳ">분포 그래프</SectionTitle>
                        <p style={{ fontSize: 13, color: '#475569', margin: '-6px 0 10px 4px' }}>{chartSection.period.label}</p>
                        <div
                            data-case-meeting-charts-empty="true"
                            style={{ border: LINE, padding: '24px 12px', textAlign: 'center', fontSize: 13 }}
                        >
                            해당 월 의뢰가 없습니다
                        </div>
                    </div>
                ) : (
                    <div>
                        <div style={{ breakInside: 'avoid', pageBreakInside: 'avoid', marginBottom: 12 }}>
                            <SectionTitle numeral="Ⅳ">분포 그래프</SectionTitle>
                            <p style={{ fontSize: 13, color: '#475569', margin: '-6px 0 10px 4px' }}>{chartSection.period.label}</p>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                                <ReportPieChart
                                    title="의뢰경로별 분포"
                                    data={chartSection.charts.referralPath}
                                    colorIndexOffset={0}
                                    fixedSize={CASE_MEETING_DONUT_SIZE}
                                    titleColor={NAVY}
                                />
                                <ReportPieChart
                                    title="팀별 분포"
                                    data={chartSection.charts.team}
                                    colorIndexOffset={4}
                                    fixedSize={CASE_MEETING_DONUT_SIZE}
                                    titleColor={NAVY}
                                />
                            </div>
                        </div>
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 1fr',
                                gap: 12,
                                marginBottom: 12,
                                breakInside: 'avoid',
                                pageBreakInside: 'avoid',
                            }}
                        >
                            <ReportPieChart
                                title="위기등급별 분포"
                                data={chartSection.charts.crisisLevel}
                                colorIndexOffset={2}
                                fixedSize={CASE_MEETING_DONUT_SIZE}
                                titleColor={NAVY}
                            />
                            <ReportPieChart
                                title="진단명별 분포"
                                data={chartSection.charts.diagnosis}
                                colorIndexOffset={0}
                                fixedSize={CASE_MEETING_DONUT_SIZE}
                                titleColor={NAVY}
                            />
                        </div>
                        <div style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                            <ReportBarChart
                                title="연령대별 분포"
                                data={chartSection.charts.age}
                                color={AGE_BAR_CHART_COLOR}
                                fixedSize={{ width: CASE_MEETING_BAR_WIDTH, height: ageBarHeight }}
                                titleColor={NAVY}
                            />
                        </div>
                    </div>
                )}
            </section>

            {(editable || photos.some(photo => photo.url)) && (
                <div style={{ breakBefore: 'page' }}>
                    <SectionTitle numeral="Ⅴ">관련사진</SectionTitle>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderTop: LINE, borderLeft: LINE, margin: '0 12px' }}>
                        {photos.map((photo, index) => (
                            <div key={index} style={{ borderRight: LINE, borderBottom: LINE, breakInside: 'avoid' }}>
                                <div style={{ height: 225, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', padding: 3 }}>
                                    {photo.url
                                        ? <img src={photo.url} alt={photo.caption || `사진 ${index + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        : editable && <span style={{ color: '#cbd5e1', fontWeight: 700 }}>사진 {index + 1}</span>}
                                </div>
                                <div style={{ borderTop: LINE, padding: '3px 6px', textAlign: 'center', minHeight: 28 }}>
                                    {editable ? (
                                        <>
                                            <input aria-label={`사진 ${index + 1} 파일`} type="file" accept="image/*" style={{ fontSize: 11, width: '100%', marginBottom: 3 }} onChange={(e) => { const file = e.target.files?.[0]; if (file) onPhoto(index, { ...photo, url: URL.createObjectURL(file) }); }} />
                                            <input aria-label={`사진 ${index + 1} 설명`} value={photo.caption} placeholder="예: 9월 8일 - 회복지원팀" onChange={(e) => onPhoto(index, { ...photo, caption: e.target.value })} style={{ ...inputStyle, textAlign: 'center' }} />
                                        </>
                                    ) : photo.caption}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

const TEAM_SUMMARY_BAR = '#dce6f1';
const TEAM_SUMMARY_HEAD = '#edf2f8';
const TEAM_SUMMARY_WIDTHS = ['18%', '8%', '8%', '8%', '8%', '10%', '10%', '10%', '10%', '10%'];
const formatSummaryValue = (value: number | null) => (value === null ? '-' : value.toLocaleString('ko-KR'));

const TeamCaseManagementTable: React.FC<{ month: number; summary: TeamCaseManagementSummary }> = ({ month, summary }) => {
    const summaryHead: React.CSSProperties = { ...headCell, background: TEAM_SUMMARY_HEAD };
    const hasUnknownContacts = summary.rows.some(row => row.contacts === null);
    return (
        <div style={{ breakInside: 'avoid' }}>
            <div style={{ ...Bar, background: TEAM_SUMMARY_BAR, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>팀별 사례관리 현황 요약 ({month}월)</span>
                <span style={{ fontSize: 12, fontWeight: 600, paddingRight: 6 }}>(단위: 명, 건)</span>
            </div>
            <div style={{ borderBottom: LINE, padding: '3px 10px', fontSize: 11, color: '#334155', background: '#f8fafc' }}>
                담당자 소속팀 기준 · 팀을 알 수 없는 건은 팀 미지정으로 표시 · 부서별 당월·당해연도 누적 등록·퇴록·당반기말 현원 실적과 상담 실적(개별상담+자원조정) 및 다영역 팀 별도 표는 하단에 표시되며 치료비 지원은 위 전체 표에만 표시
                {hasUnknownContacts && ' · 팀별 건수가 비어 있으면 엑셀을 다시 분석해 주세요.'}
            </div>
            <table aria-label="팀별 사례관리 현황 요약" style={{ ...table, margin: '-1px 0 -1px -1px', width: 'calc(100% + 2px)' }}>
                <colgroup>{TEAM_SUMMARY_WIDTHS.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
                <thead>
                    <tr>
                        <th rowSpan={2} style={summaryHead}>팀 구분</th>
                        <th colSpan={3} style={summaryHead}>{month}월 등록 (명)</th>
                        <th rowSpan={2} style={{ ...summaryHead, whiteSpace: 'pre-line' }}>{`${month}월\n퇴록 (명)`}</th>
                        <th colSpan={5} style={summaryHead}>사례관리 건수 (연인원)</th>
                    </tr>
                    <tr>
                        {['계', '남', '여', '소계', '전화', '온라인', '방문', '내소'].map(title => <th key={title} style={summaryHead}>{title}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {summary.rows.map(row => (
                        <tr key={row.team} style={{ breakInside: 'avoid', background: row.isUnassigned ? '#fffaf5' : undefined }}>
                            <th scope="row" style={{ ...headCell, background: row.isUnassigned ? '#fff7ed' : '#fafafa', color: row.isUnassigned ? '#9a3412' : '#000' }}>{row.team}</th>
                            <td style={{ ...cell, fontWeight: 700 }}>{formatSummaryValue(row.registered)}</td>
                            <td style={cell}>{formatSummaryValue(row.registeredMale)}</td>
                            <td style={cell}>{formatSummaryValue(row.registeredFemale)}</td>
                            <td style={cell}>{formatSummaryValue(row.discharged)}</td>
                            <td style={{ ...cell, fontWeight: 700 }}>{formatSummaryValue(row.contacts)}</td>
                            <td style={cell}>{formatSummaryValue(row.phone)}</td>
                            <td style={cell}>{formatSummaryValue(row.online)}</td>
                            <td style={cell}>{formatSummaryValue(row.visit)}</td>
                            <td style={cell}>{formatSummaryValue(row.walkIn)}</td>
                        </tr>
                    ))}
                </tbody>
                <tfoot>
                    <tr style={{ breakInside: 'avoid', background: TEAM_SUMMARY_HEAD, fontWeight: 700 }}>
                        <th scope="row" style={summaryHead}>{summary.total.team}</th>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.registered)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.registeredMale)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.registeredFemale)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.discharged)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.contacts)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.phone)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.online)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.visit)}</td>
                        <td style={summaryHead}>{formatSummaryValue(summary.total.walkIn)}</td>
                    </tr>
                </tfoot>
            </table>
        </div>
    );
};

const AREA_BREAKDOWN_BAR = '#e8eef7';
const AREA_BREAKDOWN_HEAD = '#f1f5f9';
const DEPT_LEDGER_WIDTHS = ['18%', '16%', '17%', '16%', '17%', '16%'];
const DEPT_COUNSELING_WIDTHS = ['17%', '11%', '11%', '12%', '10%', '10%', '10%', '10%', '9%'];

const LedgerSummaryTable: React.FC<{
    title: string;
    subtitle: string;
    ariaLabel: string;
    firstHeader: string;
    year: number;
    month: number;
    rows: readonly DepartmentLedgerRow[];
    total: DepartmentLedgerRow;
    isAreaBreakdown?: boolean;
}> = ({ title, subtitle, ariaLabel, firstHeader, year, month, rows, total, isAreaBreakdown = false }) => {
    const headBg = isAreaBreakdown ? AREA_BREAKDOWN_HEAD : TEAM_SUMMARY_HEAD;
    const barBg = isAreaBreakdown ? AREA_BREAKDOWN_BAR : TEAM_SUMMARY_BAR;
    const compactCell: React.CSSProperties = { ...cell, padding: '4px 4px', fontSize: 12 };
    const compactHead: React.CSSProperties = { ...compactCell, fontWeight: 700, background: headBg };
    const hasMissingHeadcount = rows.some(row => row.activeHeadcount === null);
    const cumulativePeriodLabel = month > 1 ? `${year}년 1~${month}월 누적` : `${year}년 1월 누적`;
    return (
        <div style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
            <div style={{ ...Bar, background: barBg, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{title}</span>
                <span style={{ fontSize: 12, fontWeight: 600, paddingRight: 6 }}>{subtitle}</span>
            </div>
            {!isAreaBreakdown && hasMissingHeadcount && (
                <div style={{ borderBottom: LINE, padding: '3px 10px', fontSize: 11, color: '#334155', background: '#f8fafc' }}>
                    등퇴록대장(등록_리스트 · 퇴록_리스트 · 기준일 회원수_리스트) 엑셀을 사례분석시스템에서 다시 분석하면 당월 · 당해연도 누적 등록 · 퇴록 및 당반기말 현원수가 자동 표시됩니다.
                </div>
            )}
            <table aria-label={ariaLabel} style={{ ...table, margin: '-1px 0 -1px -1px', width: 'calc(100% + 2px)' }}>
                <colgroup>{DEPT_LEDGER_WIDTHS.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
                <thead>
                    <tr>
                        <th rowSpan={2} style={compactHead}>{firstHeader}</th>
                        <th colSpan={2} style={compactHead}>등록자 수 (당월 · {cumulativePeriodLabel})</th>
                        <th colSpan={2} style={compactHead}>퇴록자 수 (당월 · {cumulativePeriodLabel})</th>
                        <th rowSpan={2} style={compactHead}>당반기말 현원수</th>
                    </tr>
                    <tr>
                        <th style={compactHead}>{month}월 등록자 수</th>
                        <th style={compactHead}>누적 등록자 수</th>
                        <th style={compactHead}>{month}월 퇴록자 수</th>
                        <th style={compactHead}>누적 퇴록자 수</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(row => {
                        const isMuted = Boolean(row.isUnassigned || row.isUnclassified);
                        return (
                            <tr key={row.team} style={{ breakInside: 'avoid', background: isMuted ? '#fffaf5' : undefined }}>
                                <th
                                    scope="row"
                                    style={{
                                        ...compactCell,
                                        fontWeight: 700,
                                        background: isMuted ? '#fff7ed' : '#fafafa',
                                        color: isMuted ? '#9a3412' : '#000',
                                    }}
                                >
                                    {row.team}
                                </th>
                                <td style={compactCell}>{formatSummaryValue(row.registered)}</td>
                                <td style={{ ...compactCell, fontWeight: 600 }}>{formatSummaryValue(row.cumulativeRegistered)}</td>
                                <td style={compactCell}>{formatSummaryValue(row.discharged)}</td>
                                <td style={{ ...compactCell, fontWeight: 600 }}>{formatSummaryValue(row.cumulativeDischarged)}</td>
                                <td style={{ ...compactCell, fontWeight: 700, background: isMuted ? '#fff7ed' : '#f8fafc' }}>
                                    {formatSummaryValue(row.activeHeadcount)}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
                <tfoot>
                    <tr style={{ breakInside: 'avoid', background: headBg, fontWeight: 700 }}>
                        <th scope="row" style={compactHead}>{total.team}</th>
                        <td style={compactHead}>{formatSummaryValue(total.registered)}</td>
                        <td style={compactHead}>{formatSummaryValue(total.cumulativeRegistered)}</td>
                        <td style={compactHead}>{formatSummaryValue(total.discharged)}</td>
                        <td style={compactHead}>{formatSummaryValue(total.cumulativeDischarged)}</td>
                        <td style={compactHead}>{formatSummaryValue(total.activeHeadcount)}</td>
                    </tr>
                </tfoot>
            </table>
        </div>
    );
};

const CounselingSummaryTable: React.FC<{
    title: string;
    subtitle: string;
    ariaLabel: string;
    firstHeader: string;
    rows: readonly DepartmentCounselingRow[];
    total: DepartmentCounselingRow;
    isAreaBreakdown?: boolean;
}> = ({ title, subtitle, ariaLabel, firstHeader, rows, total, isAreaBreakdown = false }) => {
    const headBg = isAreaBreakdown ? AREA_BREAKDOWN_HEAD : TEAM_SUMMARY_HEAD;
    const barBg = isAreaBreakdown ? AREA_BREAKDOWN_BAR : TEAM_SUMMARY_BAR;
    const compactCell: React.CSSProperties = { ...cell, padding: '4px 2px', fontSize: 12 };
    const compactHead: React.CSSProperties = { ...compactCell, fontWeight: 700, background: headBg };
    return (
        <div style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
            <div style={{ ...Bar, background: barBg, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{title}</span>
                <span style={{ fontSize: 12, fontWeight: 600, paddingRight: 6 }}>{subtitle}</span>
            </div>
            <table aria-label={ariaLabel} style={{ ...table, margin: '-1px 0 -1px -1px', width: 'calc(100% + 2px)' }}>
                <colgroup>{DEPT_COUNSELING_WIDTHS.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
                <thead>
                    <tr>
                        <th rowSpan={2} style={compactHead}>{firstHeader}</th>
                        <th colSpan={3} style={compactHead}>등록자 상담 실적 (개별+자원조정)</th>
                        <th colSpan={5} style={compactHead}>상담형태별 내역 (건)</th>
                    </tr>
                    <tr>
                        {['개별상담', '자원조정', '합계', '전화', '온라인', '방문', '내소', '기타'].map(colTitle => (
                            <th key={colTitle} style={compactHead}>{colTitle}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map(row => {
                        const isMuted = Boolean(row.isUnassigned || row.isUnclassified);
                        return (
                            <tr key={row.team} style={{ breakInside: 'avoid', background: isMuted ? '#fffaf5' : undefined }}>
                                <th
                                    scope="row"
                                    style={{
                                        ...compactCell,
                                        fontWeight: 700,
                                        background: isMuted ? '#fff7ed' : '#fafafa',
                                        color: isMuted ? '#9a3412' : '#000',
                                    }}
                                >
                                    {row.team}
                                </th>
                                <td style={compactCell}>{formatSummaryValue(row.individual)}</td>
                                <td style={compactCell}>{formatSummaryValue(row.resource)}</td>
                                <td style={{ ...compactCell, fontWeight: 700, background: isMuted ? '#fff7ed' : '#f8fafc' }}>
                                    {row.total.toLocaleString('ko-KR')}
                                </td>
                                <td style={compactCell}>{row.phone.toLocaleString('ko-KR')}</td>
                                <td style={compactCell}>{row.online.toLocaleString('ko-KR')}</td>
                                <td style={compactCell}>{row.visit.toLocaleString('ko-KR')}</td>
                                <td style={compactCell}>{row.walkIn.toLocaleString('ko-KR')}</td>
                                <td style={compactCell}>{row.other.toLocaleString('ko-KR')}</td>
                            </tr>
                        );
                    })}
                </tbody>
                <tfoot>
                    <tr style={{ breakInside: 'avoid', background: headBg, fontWeight: 700 }}>
                        <th scope="row" style={compactHead}>{total.team}</th>
                        <td style={compactHead}>{formatSummaryValue(total.individual)}</td>
                        <td style={compactHead}>{formatSummaryValue(total.resource)}</td>
                        <td style={compactHead}>{total.total.toLocaleString('ko-KR')}</td>
                        <td style={compactHead}>{total.phone.toLocaleString('ko-KR')}</td>
                        <td style={compactHead}>{total.online.toLocaleString('ko-KR')}</td>
                        <td style={compactHead}>{total.visit.toLocaleString('ko-KR')}</td>
                        <td style={compactHead}>{total.walkIn.toLocaleString('ko-KR')}</td>
                        <td style={compactHead}>{total.other.toLocaleString('ko-KR')}</td>
                    </tr>
                </tfoot>
            </table>
        </div>
    );
};

const MonthlyTable: React.FC<{ rows: { label: string; counts: (number | string | null)[] }[]; rowHeight: number }> = ({ rows, rowHeight }) => (
    <table style={{ ...table, margin: '-1px 0 0 -1px', width: 'calc(100% + 2px)' }}>
        <colgroup><col style={{ width: '10%' }} />{MONTH_LABELS.map(label => <col key={label} />)}</colgroup>
        <thead><tr style={{ height: 30 }}><th style={headCell}>구분</th>{MONTH_LABELS.map(label => <th key={label} style={headCell}>{label}</th>)}</tr></thead>
        <tbody>
            {rows.map(row => (
                <tr key={row.label} style={{ height: rowHeight, breakInside: 'avoid' }}>
                    <th style={headCell}>{row.label === '아동/청소년' ? <>아동/<br />청소년</> : row.label}</th>
                    {row.counts.map((count, i) => <td key={i} style={cell}>{count === null ? '' : count}</td>)}
                </tr>
            ))}
        </tbody>
    </table>
);

export default CaseMeetingDocument;
