import { fileURLToPath } from 'node:url';
import path from 'node:path';
import XLSX from 'xlsx';
import { STATS_DOWNLOAD_SLOTS } from '../server/mhis/index.js';

const FAKE_ORG = '00시정신건강복지센터';

const INDIVIDUAL_HEADER = [
    'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
    '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상', '상담형태',
    '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역', '욕구항목',
    '상담주제', '상담내용', '상담자',
];

const RESOURCE_HEADER = [
    'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
    '관련기관', '상담일자', '상담시작시간', '상담종료시간', '소요시간', '상담대상', '상담형태',
    'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목',
    '상담주제', '상담내용', '상담자',
];

const GENERAL_HEADER = (() => {
    const cols = new Array(105).fill('');
    cols[2] = '접수번호';
    cols[3] = '상담일자';
    cols[4] = '상담시간';
    cols[5] = '소요시간';
    cols[6] = '응급성';
    cols[13] = '상담자';
    cols[18] = '성명';
    cols[19] = '성별';
    cols[20] = '나이';
    cols[32] = '상담이력';
    cols[33] = '상담유형(대분류)';
    cols[34] = '상담유형(중분류)';
    return cols;
})();

const DEREG_HEADER = [
    'No', '기관명', '퇴록처리자', '회원등록번호', '신규사업구분', '회원명',
    '생년월일', '성별', '1순위 진단코드', '1순위 진단명', '연락처(자택)', '연락처(HP)',
    '퇴록일', '퇴록형태', '퇴록 세부항목', '퇴록 상세내용',
];

const ISP_HEADER_ROW1 = [
    'No', 'ISP수립기관', '회원등록번호', '이름', '성별', '나이', '수립일자', '등록자', '관리구분',
    '자살,자해\n/타해 여부', '자살사고\n점수', '자살사고\n이유', '자살계획\n여부', '자살계획\n방법',
    '자살,자해\n/타해 내용', 'ISP결과', '장단기 목표수립', '상태평가', '', '',
    '', '', '', '기본생활관리능력', '', '사회적기능평가', '', '', '', '사회서비스평가',
    '', '', '',
];

const ISP_HEADER_ROW2 = [
    '', '', '', '', '', '', '', '', '',
    '', '', '', '', '', '', '', '',
    '자살, 자해 및 타해 위험', '정신과적 증상', '정신약물관리', '스트레스 상태', '신체질환',
    '음주 및 중독문제', '개인위생관리', '일상생활관리', '가족자원', '가족관계', '사회적 관계',
    '공공서비스 활용능력', '주거', '경제활동 지원', '취업 및 학업욕구', '고용 및 교육가능성',
];

function createWorkbookBuffer(sheets) {
    const wb = XLSX.utils.book_new();
    for (const [sheetName, rows] of sheets) {
        const ws = XLSX.utils.aoa_to_sheet(rows);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
    }
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' });
    return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

export function buildFakeStatsExcelBuffers(startDate, endDate) {
    const sampleDateA = startDate || '2026-12-01';
    const sampleDateB = endDate || sampleDateA;
    const compactDateA = sampleDateA.replace(/-/g, '');

    const individualBuf = createWorkbookBuffer([
        [
            '개별상담내역',
            [
                INDIVIDUAL_HEADER,
                [
                    1, FAKE_ORG, '성인', '가상회원가', '남', 40, '우울장애', 'F32.9',
                    `${sampleDateA} 10:00`, `${sampleDateA} 10:40`, 40, '', '상담실', '본인', '내소',
                    'N', '비응급', '사례관리', '개별상담', '정신과적 증상', '증상 모니터링',
                    '가짜 개별상담 주제 1', '테스트용 가짜 개별상담 기록입니다.', '가상상담사1',
                ],
                [
                    2, FAKE_ORG, '성인', '가상회원나', '여', 35, '불안장애', 'F41.9',
                    `${sampleDateB} 14:00`, `${sampleDateB} 14:30`, 30, '', '가정', '본인', '방문',
                    'N', '비응급', '사례관리', '개별상담', '일상생활관리', '생활 점검',
                    '가짜 개별상담 주제 2', '테스트용 가짜 방문상담 기록입니다.', '가상상담사2',
                ],
            ],
        ],
    ]);

    const resourceBuf = createWorkbookBuffer([
        [
            '자원조정내역',
            [
                RESOURCE_HEADER,
                [
                    1, FAKE_ORG, '성인', '가상회원가', '남', 40, '우울장애', 'F32.9',
                    '가상연계기관', sampleDateA, `${sampleDateA} 15:00`, `${sampleDateA} 15:20`, 20,
                    '본인', '전화', '집중관리', 'N', '비응급', '집중관리', '공공서비스 활용능력',
                    '자원연계', '가짜 자원조정 주제', '테스트용 가짜 자원조정 기록입니다.', '가상상담사1',
                ],
            ],
        ],
    ]);

    const generalRow = new Array(105).fill('');
    generalRow[0] = 1;
    generalRow[1] = FAKE_ORG;
    generalRow[2] = `${compactDateA}000001`;
    generalRow[3] = sampleDateA;
    generalRow[4] = '09:30';
    generalRow[5] = 15;
    generalRow[6] = '비응급';
    generalRow[13] = '가상상담사1';
    generalRow[18] = '가상민원인';
    generalRow[19] = '여';
    generalRow[20] = 32;
    generalRow[32] = '최초상담';
    generalRow[33] = '전화';
    generalRow[34] = '일반상담';

    const generalBuf = createWorkbookBuffer([
        ['접수상담대장', [GENERAL_HEADER, generalRow]],
    ]);

    const deregBuf = createWorkbookBuffer([
        ['기준일 회원수_리스트', [['No', '기관명', '회원등록번호', '회원명']]],
        ['기준일 회원수_합계', [['구분', '인원']]],
        [
            '퇴록_리스트',
            [
                DEREG_HEADER,
                [
                    1, FAKE_ORG, '가상상담사2', '20260000000099', '', '가상퇴록회원',
                    '19900101', '여성', 'F41.9', '불안장애', '--', '010-0000-0000',
                    compactDateA, '서비스종결', '협의종결', '테스트용 가짜 퇴록 사유',
                ],
            ],
        ],
        ['퇴록_합계', [['구분', '인원']]],
        ['등록_리스트', [['No', '기관명', '회원등록번호', '회원명']]],
        ['등록_합계', [['구분', '인원']]],
    ]);

    const ispScores = new Array(16).fill(0);
    ispScores[1] = 1;
    ispScores[2] = 1;
    const ispBuf = createWorkbookBuffer([
        [
            '중증정신질환(ISP 수립정보)',
            [
                ISP_HEADER_ROW1,
                ISP_HEADER_ROW2,
                [
                    1, FAKE_ORG, '20260000000001', '가상회원가', '남', 40, sampleDateA,
                    '가상상담사1', '집중관리', 'N', '', '', 'N', '', '',
                    '정신과적 증상(1): 테스트용 가짜 ISP 결과 서술문',
                    '<장기목표>\n테스트 장기목표\n<단기목표>\n1. 테스트 단기목표',
                    ...ispScores,
                ],
            ],
        ],
    ]);

    return {
        '1.개별상담': individualBuf,
        '2.자원조정': resourceBuf,
        '3.일반상담': generalBuf,
        '4.등퇴록대장': deregBuf,
        '5.ISP수립': ispBuf,
    };
}

export async function runFakeStatsAgentOnce({
    baseUrl,
    agentToken,
    mhisLoggedIn = true,
    failSlots = {},
    noDataSlots = [],
    fetchImpl = globalThis.fetch,
}) {
    if (!baseUrl) throw new Error('baseUrl is required');
    if (!agentToken) throw new Error('agentToken is required');

    const cleanBase = baseUrl.replace(/\/+$/, '');
    const authHeaders = { 'x-mhis-agent-token': agentToken };

    const hbRes = await fetchImpl(`${cleanBase}/agent/heartbeat`, {
        method: 'POST',
        headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: Boolean(mhisLoggedIn) }),
    });
    if (!hbRes.ok) {
        throw new Error(`Heartbeat failed with HTTP ${hbRes.status}`);
    }

    const popRes = await fetchImpl(`${cleanBase}/agent/pop`, {
        method: 'POST',
        headers: authHeaders,
    });
    if (!popRes.ok) {
        throw new Error(`Pop failed with HTTP ${popRes.status}`);
    }
    const { item } = await popRes.json();
    if (!item) {
        return { processed: false, reason: 'NO_DUE_JOB' };
    }

    const jobType = item.jobType || item.payload?.jobType;
    if (jobType !== 'STATS_DOWNLOAD') {
        throw new Error(`Unexpected jobType popped by fake stats agent: ${jobType}`);
    }

    const { queueId, reportToken, payload } = item;
    const buffersBySlot = buildFakeStatsExcelBuffers(payload.startDate, payload.endDate);
    const noDataSet = new Set(noDataSlots);
    const slotResults = {};
    const uploadedSlots = [];

    for (const slot of STATS_DOWNLOAD_SLOTS) {
        if (Object.prototype.hasOwnProperty.call(failSlots, slot)) {
            slotResults[slot] = {
                status: 'FAILED',
                failureReason: failSlots[slot] || '가짜 수집 실패',
            };
            continue;
        }
        if (noDataSet.has(slot)) {
            slotResults[slot] = { status: 'NO_DATA' };
            continue;
        }

        const fileBuffer = buffersBySlot[slot];
        const uploadRes = await fetchImpl(`${cleanBase}/agent/upload`, {
            method: 'POST',
            headers: {
                ...authHeaders,
                'Content-Type': 'application/octet-stream',
                'x-mhis-queue-id': queueId,
                'x-mhis-report-token': reportToken,
                'x-mhis-slot': encodeURIComponent(slot),
                'x-mhis-filename': encodeURIComponent(`${slot}.xlsx`),
            },
            body: fileBuffer,
        });

        if (uploadRes.status === 409) {
            const conflictBody = await uploadRes.json().catch(() => ({}));
            if (conflictBody?.code === 'JOB_CANCELLED') {
                return {
                    processed: true,
                    cancelledMidRun: true,
                    queueId,
                    uploadedSlots,
                };
            }
        }

        if (!uploadRes.ok) {
            const errBody = await uploadRes.json().catch(() => ({}));
            throw new Error(
                `Upload failed for ${slot}: HTTP ${uploadRes.status} (${errBody?.code || errBody?.message || 'unknown'})`,
            );
        }

        const uploadedMeta = await uploadRes.json();
        uploadedSlots.push({
            slot: uploadedMeta.slot,
            fileName: uploadedMeta.fileName,
            sizeBytes: uploadedMeta.sizeBytes,
            sha256: uploadedMeta.sha256,
        });
    }

    const reportRes = await fetchImpl(`${cleanBase}/agent/report`, {
        method: 'POST',
        headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            queueId,
            reportToken,
            ...(Object.keys(slotResults).length > 0 ? { slotResults } : {}),
        }),
    });

    if (reportRes.status === 409) {
        const conflictBody = await reportRes.json().catch(() => ({}));
        if (conflictBody?.code === 'JOB_CANCELLED') {
            return {
                processed: true,
                cancelledMidRun: true,
                queueId,
                uploadedSlots,
            };
        }
    }

    if (!reportRes.ok) {
        const errBody = await reportRes.json().catch(() => ({}));
        throw new Error(
            `Report failed: HTTP ${reportRes.status} (${errBody?.code || errBody?.message || 'unknown'})`,
        );
    }

    const reportData = await reportRes.json();
    return {
        processed: true,
        cancelledMidRun: false,
        queueId,
        status: reportData?.job?.status ?? 'COMPLETED',
        uploadedSlots,
        job: reportData?.job ?? null,
    };
}

function parseCliArgs(argv) {
    const opts = {
        baseUrl: process.env.MHIS_BASE_URL || 'http://127.0.0.1:8889/api/mhis',
        agentToken: process.env.MHIS_AGENT_TOKEN || '',
        once: true,
        pollMs: 2000,
        failSlots: {},
        noDataSlots: [],
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--base-url' && argv[i + 1]) {
            opts.baseUrl = argv[++i];
        } else if (arg === '--token' && argv[i + 1]) {
            opts.agentToken = argv[++i];
        } else if (arg === '--watch') {
            opts.once = false;
        } else if (arg === '--once') {
            opts.once = true;
        } else if (arg === '--poll-ms' && argv[i + 1]) {
            opts.pollMs = Number(argv[++i]) || 2000;
        } else if (arg === '--fail-slot' && argv[i + 1]) {
            const raw = argv[++i];
            const sep = raw.indexOf(':');
            if (sep === -1) {
                opts.failSlots[raw] = '가짜 수집 실패';
            } else {
                opts.failSlots[raw.slice(0, sep)] = raw.slice(sep + 1);
            }
        } else if (arg === '--no-data-slot' && argv[i + 1]) {
            opts.noDataSlots.push(argv[++i]);
        }
    }
    return opts;
}

async function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    if (!opts.agentToken) {
        console.error('MHIS_AGENT_TOKEN 환경변수 또는 --token 인자가 필요합니다.');
        process.exit(1);
    }

    do {
        const result = await runFakeStatsAgentOnce(opts);
        console.log(
            JSON.stringify({
                processed: result.processed,
                queueId: result.queueId ?? null,
                status: result.status ?? null,
                uploadedCount: result.uploadedSlots?.length ?? 0,
                summary: result.job?.summary ?? null,
            }),
        );
        if (opts.once) break;
        await new Promise((resolve) => setTimeout(resolve, opts.pollMs));
    } while (true);
}

const isDirectRun =
    process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
    main().catch((err) => {
        console.error('[FAKE_MHIS_STATS_AGENT_ERROR]', err instanceof Error ? err.message : err);
        process.exit(1);
    });
}
