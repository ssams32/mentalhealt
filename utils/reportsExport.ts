export type ReportsTabType = 'all' | 'team' | 'suicide' | 'suicideStats' | 'nambu';

export interface DistributionDatum {
    name: string;
    value: number;
}

export interface SuicideQuarterSummary {
    total: number;
    agreeRate: number;
    maxAge: string;
    process: {
        consent: number;
        disposal: number;
        processing: number;
    };
}

export interface SuicidePrintStats {
    year: string;
    q1: SuicideQuarterSummary;
    q2: SuicideQuarterSummary;
    q3: SuicideQuarterSummary;
    q4: SuicideQuarterSummary;
    total: SuicideQuarterSummary;
    processingDistribution: DistributionDatum[];
    registrationDistribution: DistributionDatum[];
}

export interface BulkExportInput<TRef, TSa> {
    activeTab: ReportsTabType;
    selectedTeam: string;
    branchTeam: string;
    filteredReferrals: TRef[];
    filteredSaReferrals: TSa[];
    anonymizeDestroyedSuicide?: boolean;
}

export type BulkExportPlan<TRow = unknown> =
    | { kind: 'empty'; message: string }
    | {
          kind: 'download';
          rows: TRow[];
          fileName: string;
          logAction: string;
          logDetail: string;
      };

export const EMPTY_EXPORT_NOTICE = '내보낼 데이터가 없습니다.';

export function resolveReportsBulkExport<TRef, TSa>(
    input: BulkExportInput<TRef, TSa>
): BulkExportPlan<TRef | TSa> {
    if (input.activeTab === 'suicide') {
        if (input.filteredSaReferrals.length === 0) {
            return { kind: 'empty', message: EMPTY_EXPORT_NOTICE };
        }
        const shouldAnonymize = input.anonymizeDestroyedSuicide === true;
        const rows = shouldAnonymize
            ? input.filteredSaReferrals.map((row) => {
                  if (
                      row &&
                      typeof row === 'object' &&
                      !Array.isArray(row) &&
                      (row as Record<string, unknown>).processingStatus === '개인정보파기'
                  ) {
                      return {
                          ...(row as Record<string, unknown>),
                          name: '',
                          gender: '',
                          age: '',
                          birthDate: '',
                          phoneNumber: '',
                          address: '',
                          notes: [],
                      } as unknown as TSa;
                  }
                  return row;
              })
            : input.filteredSaReferrals;
        return {
            kind: 'download',
            rows,
            fileName: '자살시도자데이터',
            logAction: '자살시도자 데이터 엑셀 다운로드',
            logDetail: `자살시도자데이터.xlsx (${input.filteredSaReferrals.length}건)`,
        };
    }

    if (input.filteredReferrals.length === 0) {
        return { kind: 'empty', message: EMPTY_EXPORT_NOTICE };
    }

    const teamLabel = input.activeTab === 'nambu' ? (input.branchTeam || '분소') : input.selectedTeam;
    return {
        kind: 'download',
        rows: input.filteredReferrals,
        fileName: '전체데이터',
        logAction: '전체 데이터 엑셀 다운로드',
        logDetail: `전체데이터.xlsx (${input.filteredReferrals.length}건, 팀: ${teamLabel})`,
    };
}

export interface PrintSummaryMetric {
    label: string;
    value: string;
}

export interface PrintSummaryTable {
    title: string;
    columns: string[];
    rows: (string | number)[][];
    emphasizeLastRow?: boolean;
}

export interface ReportsPrintSummaryModel {
    title: string;
    tabLabel: string;
    periodLabel: string;
    printedDate: string;
    metrics: PrintSummaryMetric[];
    tables: PrintSummaryTable[];
}

export interface BuildReportsPrintSummaryInput {
    centerName: string;
    activeTab: ReportsTabType;
    selectedTeam: string;
    branchTeam: string;
    startDate: string;
    endDate: string;
    printedDate: string;
    totalReferrals: number;
    closedReferrals: number;
    suicideReferralsCount: number;
    pathData: DistributionDatum[];
    teamData: DistributionDatum[];
    subTeamData?: DistributionDatum[];
    criData: DistributionDatum[];
    diagnosisData: DistributionDatum[];
    regionData: DistributionDatum[];
    ageData: DistributionDatum[];
    genderData: DistributionDatum[];
    actionResultData: DistributionDatum[];
    suicideStats: SuicidePrintStats | null;
}

function formatRatio(count: number, total: number): string {
    if (total <= 0) return '0%';
    return `${Number(((count / total) * 100).toFixed(1))}%`;
}

function buildDistributionTable(
    title: string,
    columnHeader: string,
    items: DistributionDatum[],
    hideZeroWhenNonEmpty = false
): PrintSummaryTable {
    const safeItems = Array.isArray(items) ? items : [];
    const total = safeItems.reduce((sum, item) => sum + (item.value || 0), 0);
    const visible = hideZeroWhenNonEmpty && total > 0
        ? safeItems.filter(item => item.value > 0)
        : safeItems;

    if (visible.length === 0 || total === 0) {
        return {
            title,
            columns: [columnHeader, '건수', '비율'],
            rows: [['데이터 없음', 0, '0%']],
            emphasizeLastRow: false,
        };
    }

    const rows: (string | number)[][] = visible.map(item => [
        item.name || '미입력',
        item.value,
        formatRatio(item.value, total),
    ]);
    rows.push(['합계', total, '100%']);

    return {
        title,
        columns: [columnHeader, '건수', '비율'],
        rows,
        emphasizeLastRow: true,
    };
}

function resolveTabLabel(activeTab: ReportsTabType, selectedTeam: string, branchTeam: string): string {
    if (activeTab === 'suicide') return '자살시도자';
    if (activeTab === 'suicideStats') return '자살 통계';
    if (activeTab === 'nambu') return branchTeam || '분소';
    if (activeTab === 'team') return `팀별 분석 (${selectedTeam || '전체'})`;
    return '일반 의뢰';
}

export function buildReportsPrintSummary(input: BuildReportsPrintSummaryInput): ReportsPrintSummaryModel {
    const trimmedCenter = (input.centerName || '').trim();
    const periodLabel = input.startDate || input.endDate
        ? `${input.startDate || '전체'} ~ ${input.endDate || '전체'}`
        : '전체 기간';
    const tabLabel = resolveTabLabel(input.activeTab, input.selectedTeam, input.branchTeam);

    if (input.activeTab === 'suicide') {
        const stats = input.suicideStats;
        const yearTotal = stats?.total.total ?? 0;
        const agreeRate = stats?.total.agreeRate ?? 0;
        const quarterRows: (string | number)[][] = stats
            ? [
                  ['1분기', stats.q1.total, stats.q1.process.consent, `${stats.q1.agreeRate}%`, stats.q1.maxAge],
                  ['2분기', stats.q2.total, stats.q2.process.consent, `${stats.q2.agreeRate}%`, stats.q2.maxAge],
                  ['3분기', stats.q3.total, stats.q3.process.consent, `${stats.q3.agreeRate}%`, stats.q3.maxAge],
                  ['4분기', stats.q4.total, stats.q4.process.consent, `${stats.q4.agreeRate}%`, stats.q4.maxAge],
                  ['총 합계', stats.total.total, stats.total.process.consent, `${stats.total.agreeRate}%`, stats.total.maxAge],
              ]
            : [['데이터 없음', 0, 0, '0%', '미상']];

        return {
            title: trimmedCenter ? `${trimmedCenter} 통계 및 보고서 요약` : '통계 및 보고서 요약',
            tabLabel,
            periodLabel,
            printedDate: input.printedDate,
            metrics: [
                { label: '자살시도자 접수', value: `${input.suicideReferralsCount}건` },
                { label: '통계 기준 연도', value: stats?.year ? `${stats.year}년` : '전체' },
                { label: '기준 연도 집계', value: `${yearTotal}건` },
                { label: '서비스 동의율', value: `${agreeRate}%` },
            ],
            tables: [
                buildDistributionTable('처리구분별 분포', '처리구분', stats?.processingDistribution ?? []),
                buildDistributionTable('등록 여부별 분포', '등록여부', stats?.registrationDistribution ?? []),
                {
                    title: '분기별 요약',
                    columns: ['분기', '접수 건수', '서비스 동의', '동의율', '최다 연령층'],
                    rows: quarterRows,
                    emphasizeLastRow: Boolean(stats),
                },
            ],
        };
    }

    const openReferrals = Math.max(0, input.totalReferrals - input.closedReferrals);
    const closureRate = input.totalReferrals > 0
        ? Math.round((input.closedReferrals / input.totalReferrals) * 100)
        : 0;

    const tables: PrintSummaryTable[] = [
        buildDistributionTable('의뢰경로별 분포', '의뢰경로', input.pathData),
        buildDistributionTable('팀별 분포', '팀', input.teamData),
    ];

    if (input.activeTab === 'nambu' && input.subTeamData) {
        tables.push(buildDistributionTable(`${input.branchTeam || '분소'} 세부팀별 분포`, '세부팀', input.subTeamData));
    }

    tables.push(
        buildDistributionTable('위기등급별 분포', '위기등급', input.criData),
        buildDistributionTable('진단명별 분포', '진단명', input.diagnosisData, true),
        buildDistributionTable('지역별 분포', '지역', input.regionData),
        buildDistributionTable('연령대별 분포', '연령대', input.ageData, true),
        buildDistributionTable('성별 분포', '성별', input.genderData),
        buildDistributionTable('조치결과별 분포', '조치결과', input.actionResultData)
    );

    return {
        title: trimmedCenter ? `${trimmedCenter} 통계 및 보고서 요약` : '통계 및 보고서 요약',
        tabLabel,
        periodLabel,
        printedDate: input.printedDate,
        metrics: [
            { label: '전체 의뢰', value: `${input.totalReferrals}건` },
            { label: '종결 / 미종결', value: `${input.closedReferrals}건 / ${openReferrals}건` },
            { label: '종결율', value: `${closureRate}%` },
            { label: '자살시도자', value: `${input.suicideReferralsCount}건` },
        ],
        tables,
    };
}
