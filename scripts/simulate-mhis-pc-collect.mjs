#!/usr/bin/env node
/**
 * MHIS 원큐 가져오기 — PC 수집 단계 시뮬레이션 스크립트
 *
 * 주의:
 * - 실제 MHIS 접속 금지 (127.0.0.1 로컬 인메모리 테스트 서버만 사용)
 * - 실제 개인정보 사용 금지 (100% 가상 데이터만 사용)
 *
 * 시뮬레이션 단계:
 * 1. MHIS 다운로드 형태를 재현한 가짜 원본 파일 5종 생성
 *    - 일반 엑셀(.xlsx/BIFF)이 아닌 Office HTML 표 기반 .xls 형식
 *    - 모든 행 높이가 비정상적으로 큰 상태(120pt = 160px)
 *    - 시트명은 services/excelAnalysisService.ts 파서 규칙과 일치
 * 2. PC 수집 프로그램의 변환 재현 및 수치 검증
 *    - 전체 행 높이를 15pt로 정규화 후 통합 문서(.xlsx, OOXML)로 변환 저장
 *    - 변환 전후 파일 형식(매직 바이트/컨테이너), 파일 크기, 행 높이(SheetJS + OOXML XML) 수치 검증
 * 3. 변환된 5종을 의뢰대장 서버 API(/api/mhis/*)에 업로드하여 작업 완료(COMPLETED) 확인
 * 4. 의뢰대장 실제 파서(services/excelAnalysisService.ts -> analyzeAllFiles)로 슬롯 인식 검증
 *    - 1차 파일명 정규식 매칭 + 2차 임의 파일명에서의 시트명 폴백 매칭 모두 검증
 * 5. 암호가 걸린 파일 1종(5.ISP수립, OLE2 CFB + MS-OFFCRYPTO AES-256 암호화 컨테이너) 혼입 시뮬레이션
 *    - 암호 해제 실패 시 수집기가 HALTED_AWAITING_MHIS_CREDENTIALS 상태로 멈추고,
 *      서버 상태를 LOGGED_OUT(mhisLoggedIn=false) 및 작업 진행 중 멈춤(IN_PROGRESS + 슬롯 실패 사유)으로 전이하는 흐름 검증
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

import express from 'express';
import _ from 'lodash';
import ts from 'typescript';
import XLSX from 'xlsx';

import {
    createMhisTransferSystem,
    STATS_DOWNLOAD_JOB_TYPE,
    STATS_DOWNLOAD_SLOTS,
} from '../server/mhis/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SIM_AGENT_TOKEN = 'sim-pc-collector-token-2026-fake';
const FAKE_ORG = '00시정신건강복지센터';
const RAW_EXCESSIVE_ROW_HEIGHT_PT = 120;
const NORMALIZED_ROW_HEIGHT_PT = 15;

// ============================================================================
// 1. 가짜 MHIS 통계 데이터 정의 (개인정보 없음, excelAnalysisService.ts 열/시트 규격 준수)
// ============================================================================

function buildFakeSlotSheetDefinitions(startDate = '2026-12-01', endDate = '2026-12-22') {
    const date1 = startDate;
    const date2 = '2026-12-10';
    const date3 = endDate;
    const compactDate1 = date1.replace(/-/g, '');
    const compactDate2 = date2.replace(/-/g, '');

    // 1.개별상담 (24열 A~X: D=회원명, I=상담시작시간, O=상담형태, P=부재여부, Q=응급개입, X=상담자)
    const individualHeader = [
        'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
        '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상', '상담형태',
        '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역', '욕구항목',
        '상담주제', '상담내용', '상담자',
    ];
    const individualRows = [
        individualHeader,
        [
            1, FAKE_ORG, '성인', '가상회원가', '남', 41, '우울장애', 'F32.9',
            `${date1} 10:00`, `${date1} 10:40`, 40, '', '상담실', '본인', '내소',
            'N', '비응급', '사례관리', '개별상담', '정신과적 증상', '증상 모니터링',
            '가짜 개별상담 주제 1', '시뮬레이션용 가짜 내소 상담 기록', '가상상담사1',
        ],
        [
            2, FAKE_ORG, '성인', '가상회원나', '여', 34, '불안장애', 'F41.9',
            `${date2} 14:00`, `${date2} 14:45`, 45, '', '가정', '본인', '방문',
            'N', '비응급', '사례관리', '개별상담', '일상생활관리', '생활 점검',
            '가짜 개별상담 주제 2', '시뮬레이션용 가짜 방문 상담 기록', '가상상담사2',
        ],
        [
            3, FAKE_ORG, '성인', '가상회원다', '남', 29, '조현병', 'F20.9',
            `${date3} 11:00`, `${date3} 11:20`, 20, '', '유선', '본인', '전화',
            'N', '비응급', '사례관리', '개별상담', '정신약물관리', '복약 확인',
            '가짜 개별상담 주제 3', '시뮬레이션용 가짜 전화 상담 기록', '가상상담사1',
        ],
    ];

    // 2.자원조정 (24열 A~X: excelAnalysisService.ts L378 기준 I열=상담일자, O열=상담형태, Q열=부재여부, R열=응급개입, X열=상담자)
    const resourceHeader = [
        'No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드',
        '상담일자', '관련기관', '상담시작시간', '상담종료시간', '소요시간', '상담대상', '상담형태',
        'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목',
        '상담주제', '상담내용', '상담자',
    ];
    const resourceRows = [
        resourceHeader,
        [
            1, FAKE_ORG, '성인', '가상회원가', '남', 41, '우울장애', 'F32.9',
            date1, '가상복지관', `${date1} 15:00`, `${date1} 15:25`, 25,
            '본인', '전화', '집중관리', 'N', '비응급', '집중관리', '공공서비스 활용능력',
            '자원연계', '가짜 자원조정 주제 1', '시뮬레이션용 가짜 자원조정 기록 1', '가상상담사1',
        ],
        [
            2, FAKE_ORG, '성인', '가상회원나', '여', 34, '불안장애', 'F41.9',
            date2, '가상행정복지센터', `${date2} 16:00`, `${date2} 16:30`, 30,
            '본인', '방문', '유지관리', 'N', '비응급', '유지관리', '경제활동 지원',
            '복지서비스 협의', '가짜 자원조정 주제 2', '시뮬레이션용 가짜 자원조정 기록 2', '가상상담사2',
        ],
    ];

    // 3.일반상담 (105열 A~DA: D=상담일자, N=상담자, S=성명, AH=상담유형(대분류), AI=상담유형(중분류))
    const generalHeader = new Array(105).fill('');
    generalHeader[0] = 'No';
    generalHeader[1] = '기관명';
    generalHeader[2] = '접수번호';
    generalHeader[3] = '상담일자';
    generalHeader[4] = '상담시간';
    generalHeader[5] = '소요시간';
    generalHeader[6] = '응급성';
    generalHeader[13] = '상담자';
    generalHeader[18] = '성명';
    generalHeader[19] = '성별';
    generalHeader[20] = '나이';
    generalHeader[32] = '상담이력';
    generalHeader[33] = '상담유형(대분류)';
    generalHeader[34] = '상담유형(중분류)';

    const makeGeneralRow = (no, rcptSuffix, dateStr, timeStr, counselor, clientName, typeMajor) => {
        const r = new Array(105).fill('');
        r[0] = no;
        r[1] = FAKE_ORG;
        r[2] = `${dateStr.replace(/-/g, '')}${rcptSuffix}`;
        r[3] = dateStr;
        r[4] = timeStr;
        r[5] = 20;
        r[6] = '비응급';
        r[13] = counselor;
        r[18] = clientName;
        r[19] = '여';
        r[20] = 38;
        r[32] = '최초상담';
        r[33] = typeMajor;
        r[34] = '일반상담';
        return r;
    };
    const generalRows = [
        generalHeader,
        makeGeneralRow(1, '000001', date1, '09:30', '가상상담사1', '가상민원인가', '전화'),
        makeGeneralRow(2, '000002', date3, '13:15', '가상상담사2', '가상민원인나', '내소'),
    ];

    // 4.등퇴록대장 (다중 시트, 핵심 시트: 퇴록_리스트 -> D열 회원등록번호)
    const deregHeader = [
        'No', '기관명', '퇴록처리자', '회원등록번호', '신규사업구분', '회원명',
        '생년월일', '성별', '1순위 진단코드', '1순위 진단명', '연락처(자택)', '연락처(HP)',
        '퇴록일', '퇴록형태', '퇴록 세부항목', '퇴록 상세내용',
    ];
    const deregRows = [
        deregHeader,
        [
            1, FAKE_ORG, '가상상담사1', '20260000000098', '', '가상퇴록회원가',
            '19850101', '남성', 'F32.9', '우울장애', '--', '010-0000-0001',
            compactDate1, '서비스종결', '증상호전', '가짜 퇴록 사유 1',
        ],
        [
            2, FAKE_ORG, '가상상담사2', '20260000000099', '', '가상퇴록회원나',
            '19900101', '여성', 'F41.9', '불안장애', '--', '010-0000-0002',
            compactDate2, '서비스종결', '협의종결', '가짜 퇴록 사유 2',
        ],
    ];

    // 5.ISP수립 (시트: 중증정신질환(ISP 수립정보), 2행 헤더 + 데이터 2행, 33열 A~AG)
    const ispHeader1 = [
        'No', 'ISP수립기관', '회원등록번호', '이름', '성별', '나이', '수립일자', '등록자', '관리구분',
        '자살,자해\n/타해 여부', '자살사고\n점수', '자살사고\n이유', '자살계획\n여부', '자살계획\n방법',
        '자살,자해\n/타해 내용', 'ISP결과', '장단기 목표수립', '상태평가', '', '',
        '', '', '', '기본생활관리능력', '', '사회적기능평가', '', '', '', '사회서비스평가',
        '', '', '',
    ];
    const ispHeader2 = [
        '', '', '', '', '', '', '', '', '',
        '', '', '', '', '', '', '', '',
        '자살, 자해 및 타해 위험', '정신과적 증상', '정신약물관리', '스트레스 상태', '신체질환',
        '음주 및 중독문제', '개인위생관리', '일상생활관리', '가족자원', '가족관계', '사회적 관계',
        '공공서비스 활용능력', '주거', '경제활동 지원', '취업 및 학업욕구', '고용 및 교육가능성',
    ];
    const ispScoresA = [0, 2, 1, 1, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0];
    const ispScoresB = [0, 1, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0];
    const ispRows = [
        ispHeader1,
        ispHeader2,
        [
            1, FAKE_ORG, '20260000000001', '가상회원가', '남', 41, date1,
            '가상상담사1', '집중관리', 'N', '', '', 'N', '', '',
            '정신과적 증상(2): 가짜 ISP 평가 서술문 1',
            '<장기목표>\n가짜 장기목표 1\n<단기목표>\n1. 가짜 단기목표 1',
            ...ispScoresA,
        ],
        [
            2, FAKE_ORG, '20260000000002', '가상회원나', '여', 34, date2,
            '가상상담사2', '유지관리', 'N', '', '', 'N', '', '',
            '스트레스 상태(2): 가짜 ISP 평가 서술문 2',
            '<장기목표>\n가짜 장기목표 2\n<단기목표>\n1. 가짜 단기목표 2',
            ...ispScoresB,
        ],
    ];

    return {
        '1.개별상담': {
            rawDownloadName: '1.개별상담.xls',
            sheets: [['개별상담내역', individualRows]],
        },
        '2.자원조정': {
            rawDownloadName: '2.자원조정.xls',
            sheets: [['자원조정내역', resourceRows]],
        },
        '3.일반상담': {
            rawDownloadName: '3.일반상담.xls',
            sheets: [['접수상담대장', generalRows]],
        },
        '4.등퇴록대장': {
            rawDownloadName: '4.등퇴록대장.xls',
            sheets: [
                ['기준일 회원수_리스트', [['No', '기관명', '회원등록번호', '회원명']]],
                ['기준일 회원수_합계', [['구분', '인원']]],
                ['퇴록_리스트', deregRows],
                ['퇴록_합계', [['구분', '인원']]],
                ['등록_리스트', [['No', '기관명', '회원등록번호', '회원명']]],
                ['등록_합계', [['구분', '인원']]],
            ],
        },
        '5.ISP수립': {
            rawDownloadName: '5.ISP수립.xls',
            sheets: [['중증정신질환(ISP 수립정보)', ispRows]],
        },
    };
}

// ============================================================================
// 2. HTML-as-.xls 생성기 (행 높이 120pt) 및 수집기 정규화 변환기 (.xlsx + 행 높이 15pt)
// ============================================================================

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/\n/g, '&#10;');
}

function unescapeHtml(text) {
    return String(text)
        .replace(/&#10;/g, '\n')
        .replace(/&#13;/g, '\r')
        .replace(/&quot;/g, '"')
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&');
}

/**
 * MHIS 등 웹 시스템에서 흔히 내려주는 Office HTML 표 기반 .xls 파일 생성.
 * 모든 <tr>에 height="160" style="mso-height-source:userset;height:120.0pt"가 지정된 비정상 행 높이 상태를 재현한다.
 */
export function buildFakeMhisHtmlXlsBuffer(sheets, rowHeightPt = RAW_EXCESSIVE_ROW_HEIGHT_PT) {
    const rowHeightPx = Math.round((rowHeightPt * 96) / 72);
    const worksheetXmlBlocks = sheets
        .map(
            ([sheetName]) =>
                `      <x:ExcelWorksheet>\n` +
                `        <x:Name>${escapeHtml(sheetName)}</x:Name>\n` +
                `        <x:WorksheetOptions><x:Print><x:ValidPrinterInfo/></x:Print></x:WorksheetOptions>\n` +
                `      </x:ExcelWorksheet>`,
        )
        .join('\n');

    const tableBlocks = sheets
        .map(([sheetName, rows]) => {
            const trBlocks = rows
                .map((row) => {
                    const tds = row
                        .map((cell) => {
                            if (cell === null || cell === undefined || cell === '') {
                                return '<td data-type="empty"></td>';
                            }
                            if (typeof cell === 'number' && Number.isFinite(cell)) {
                                return `<td data-type="number">${String(cell)}</td>`;
                            }
                            return `<td data-type="string" style="mso-number-format:'\\@'">${escapeHtml(cell)}</td>`;
                        })
                        .join('');
                    return `    <tr height="${rowHeightPx}" style="mso-height-source:userset;height:${rowHeightPt.toFixed(1)}pt">${tds}</tr>`;
                })
                .join('\n');
            return `  <table border="1" data-sheet-name="${escapeHtml(sheetName)}">\n${trBlocks}\n  </table>`;
        })
        .join('\n');

    const html =
        `<!DOCTYPE html>\n` +
        `<html xmlns:o="urn:schemas-microsoft-com:office:office"\n` +
        `      xmlns:x="urn:schemas-microsoft-com:office:excel"\n` +
        `      xmlns="http://www.w3.org/TR/REC-html40">\n` +
        `<head>\n` +
        `  <meta http-equiv="Content-Type" content="text/html; charset=utf-8">\n` +
        `  <!--[if gte mso 9]><xml>\n` +
        `  <x:ExcelWorkbook>\n` +
        `    <x:ExcelWorksheets>\n${worksheetXmlBlocks}\n` +
        `    </x:ExcelWorksheets>\n` +
        `  </x:ExcelWorkbook>\n` +
        `  </xml><![endif]-->\n` +
        `</head>\n` +
        `<body>\n${tableBlocks}\n</body>\n` +
        `</html>\n`;

    return Buffer.from(html, 'utf8');
}

/**
 * 바이너리 헤더 및 구조로 실제 파일 포맷 판별
 */
export function detectSpreadsheetContainerFormat(buf) {
    const magicHex = buf.subarray(0, 8).toString('hex');
    if (buf.subarray(0, 4).toString('hex') === '504b0304') {
        return { format: 'OOXML_XLSX_ZIP', magicHex };
    }
    if (magicHex === 'd0cf11e0a1b11ae1') {
        try {
            const cfb = XLSX.CFB.read(buf, { type: 'buffer' });
            const paths = cfb.FullPaths || [];
            const isEncrypted = paths.some((p) => p.includes('EncryptedPackage')) &&
                paths.some((p) => p.includes('EncryptionInfo'));
            return {
                format: isEncrypted ? 'OLE2_ENCRYPTED_WORKBOOK' : 'OLE2_BIFF_XLS',
                magicHex,
            };
        } catch {
            return { format: 'OLE2_CFB_UNKNOWN', magicHex };
        }
    }
    const headText = buf.subarray(0, 256).toString('utf8').trimStart();
    if (/^(<!DOCTYPE\s+html|<html)/i.test(headText)) {
        return { format: 'HTML_TABLE_AS_XLS', magicHex };
    }
    if (/^<\?xml/i.test(headText)) {
        return { format: 'SPREADSHEETML_XML_XLS', magicHex };
    }
    return { format: 'UNKNOWN', magicHex };
}

/**
 * 원본 HTML .xls에서 시트 목록, 셀 데이터, 각 행의 원본 행 높이(pt)를 추출한다.
 */
export function inspectAndParseHtmlXls(buf) {
    const text = buf.toString('utf8');
    const xmlSheetNames = [];
    const nameRegex = /<x:Name>([\s\S]*?)<\/x:Name>/gi;
    let m;
    while ((m = nameRegex.exec(text)) !== null) {
        xmlSheetNames.push(unescapeHtml(m[1].trim()));
    }

    const sheets = [];
    const allRowHeightsPt = [];
    const tableRegex = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
    let tableIdx = 0;
    let tm;
    while ((tm = tableRegex.exec(text)) !== null) {
        const attrs = tm[1] || '';
        const body = tm[2] || '';
        const attrNameMatch = attrs.match(/data-sheet-name="([^"]*)"/i);
        const sheetName = attrNameMatch
            ? unescapeHtml(attrNameMatch[1])
            : xmlSheetNames[tableIdx] || `Sheet${tableIdx + 1}`;
        tableIdx += 1;

        const rows = [];
        const sheetHeightsPt = [];
        const trRegex = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
        let trm;
        while ((trm = trRegex.exec(body)) !== null) {
            const trAttrs = trm[1] || '';
            const trInner = trm[2] || '';

            let heightPt = null;
            const ptMatch = trAttrs.match(/height\s*:\s*([0-9.]+)\s*pt/i);
            if (ptMatch) {
                heightPt = Number(ptMatch[1]);
            } else {
                const pxMatch = trAttrs.match(/\bheight="([0-9.]+)"/i);
                if (pxMatch) {
                    heightPt = Number(((Number(pxMatch[1]) * 72) / 96).toFixed(2));
                }
            }
            if (heightPt !== null) {
                sheetHeightsPt.push(heightPt);
                allRowHeightsPt.push(heightPt);
            }

            const rowCells = [];
            const tdRegex = /<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi;
            let tdm;
            while ((tdm = tdRegex.exec(trInner)) !== null) {
                const tdAttrs = tdm[1] || '';
                const rawVal = unescapeHtml(tdm[2].replace(/<[^>]+>/g, ''));
                const typeMatch = tdAttrs.match(/data-type="([^"]+)"/i);
                const cellType = typeMatch ? typeMatch[1] : 'auto';
                if (cellType === 'empty' && rawVal === '') {
                    rowCells.push('');
                } else if (cellType === 'number') {
                    rowCells.push(Number(rawVal));
                } else if (cellType === 'string') {
                    rowCells.push(rawVal);
                } else if (rawVal !== '' && !Number.isNaN(Number(rawVal)) && !/^0\d+/.test(rawVal)) {
                    rowCells.push(Number(rawVal));
                } else {
                    rowCells.push(rawVal);
                }
            }
            rows.push(rowCells);
        }

        sheets.push({
            sheetName,
            rows,
            rowCount: rows.length,
            rowHeightsPt: sheetHeightsPt,
        });
    }

    const minHeightPt = allRowHeightsPt.length > 0 ? Math.min(...allRowHeightsPt) : null;
    const maxHeightPt = allRowHeightsPt.length > 0 ? Math.max(...allRowHeightsPt) : null;

    return {
        sheets,
        totalRows: allRowHeightsPt.length,
        minHeightPt,
        maxHeightPt,
    };
}

// ============================================================================
// 3. 암호 걸린 엑셀 파일 생성·해제 ([MS-OFFCRYPTO] OLE2 CFB + AES-256-CBC 컨테이너)
// ============================================================================

const AGILE_SPIN_COUNT = 10000;
const BLOCK_VERIFIER_INPUT = Buffer.from([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]);
const BLOCK_VERIFIER_VALUE = Buffer.from([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]);
const BLOCK_ENCRYPTED_KEY = Buffer.from([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);

function deriveAgileKey(password, salt, blockKey, spinCount = AGILE_SPIN_COUNT) {
    const pwUtf16 = Buffer.from(String(password), 'utf16le');
    let h = crypto.createHash('sha512').update(salt).update(pwUtf16).digest();
    for (let i = 0; i < spinCount; i += 1) {
        const iterBuf = Buffer.allocUnsafe(4);
        iterBuf.writeUInt32LE(i, 0);
        h = crypto.createHash('sha512').update(iterBuf).update(h).digest();
    }
    h = crypto.createHash('sha512').update(h).update(blockKey).digest();
    return h.subarray(0, 32);
}

function aes256CbcEncryptNoPad(data, key, iv) {
    const rem = data.length % 16;
    const padded = rem === 0 ? data : Buffer.concat([data, Buffer.alloc(16 - rem, 0)]);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(padded), cipher.final()]);
}

function aes256CbcDecryptNoPad(data, key, iv) {
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    decipher.setAutoPadding(false);
    return Buffer.concat([decipher.update(data), decipher.final()]);
}

/**
 * OLE2 Compound File Binary(D0CF11E0A1B11AE1) 내부에 /EncryptionInfo 와 /EncryptedPackage 를 담아
 * SheetJS(XLSX.read)가 즉시 "File is password-protected" 예외를 발생시키고,
 * 올바른 비밀번호가 아니면 AES-256 검증자 해시 대조에서 실패하는 암호화 통합문서를 생성한다.
 */
export function createPasswordProtectedExcelBuffer(plainInnerBuffer, password) {
    const keyDataSalt = crypto.randomBytes(16);
    const verifierSalt = crypto.randomBytes(16);
    const verifierInputPlain = crypto.randomBytes(16);
    const verifierInputHash = crypto.createHash('sha512').update(verifierInputPlain).digest();
    const secretPackageKey = crypto.randomBytes(32);

    const kVerifierInput = deriveAgileKey(password, verifierSalt, BLOCK_VERIFIER_INPUT);
    const kVerifierValue = deriveAgileKey(password, verifierSalt, BLOCK_VERIFIER_VALUE);
    const kSecretKey = deriveAgileKey(password, verifierSalt, BLOCK_ENCRYPTED_KEY);

    const encVerifierInput = aes256CbcEncryptNoPad(verifierInputPlain, kVerifierInput, verifierSalt);
    const encVerifierValue = aes256CbcEncryptNoPad(verifierInputHash, kVerifierValue, verifierSalt);
    const encKeyValue = aes256CbcEncryptNoPad(secretPackageKey, kSecretKey, verifierSalt);

    const encPackagePayload = aes256CbcEncryptNoPad(plainInnerBuffer, secretPackageKey, keyDataSalt);
    const sizeHeader = Buffer.alloc(8);
    sizeHeader.writeBigUInt64LE(BigInt(plainInnerBuffer.length), 0);
    const encryptedPackageStream = Buffer.concat([sizeHeader, encPackagePayload]);

    const xmlDescriptor =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" ` +
        `xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password">` +
        `<keyData saltSize="16" blockSize="16" keyBits="256" hashSize="64" ` +
        `cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" ` +
        `saltValue="${keyDataSalt.toString('base64')}"/>` +
        `<keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password">` +
        `<p:encryptedKey spinCount="${AGILE_SPIN_COUNT}" saltSize="16" blockSize="16" keyBits="256" hashSize="64" ` +
        `cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" ` +
        `saltValue="${verifierSalt.toString('base64')}" ` +
        `encryptedVerifierHashInput="${encVerifierInput.toString('base64')}" ` +
        `encryptedVerifierHashValue="${encVerifierValue.toString('base64')}" ` +
        `encryptedKeyValue="${encKeyValue.toString('base64')}"/>` +
        `</keyEncryptor></keyEncryptors></encryption>`;

    const versionHeader = Buffer.from([0x04, 0x00, 0x04, 0x00, 0x40, 0x00, 0x00, 0x00]);
    const encryptionInfoStream = Buffer.concat([versionHeader, Buffer.from(xmlDescriptor, 'utf8')]);

    const cfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(cfb, '/EncryptionInfo', encryptionInfoStream);
    XLSX.CFB.utils.cfb_add(cfb, '/EncryptedPackage', encryptedPackageStream);
    const out = XLSX.CFB.write(cfb, { type: 'buffer' });
    return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

export function decryptPasswordProtectedExcelBuffer(cfbBuffer, password) {
    if (!password) {
        const err = new Error('비밀번호가 제공되지 않아 암호가 걸린 파일을 열 수 없습니다.');
        err.code = 'PASSWORD_REQUIRED';
        throw err;
    }
    const cfb = XLSX.CFB.read(cfbBuffer, { type: 'buffer' });
    const infoEntry = XLSX.CFB.find(cfb, '/EncryptionInfo');
    const pkgEntry = XLSX.CFB.find(cfb, '/EncryptedPackage');
    if (!infoEntry || !pkgEntry) {
        const err = new Error('암호화 스트림(EncryptionInfo/EncryptedPackage)을 찾을 수 없습니다.');
        err.code = 'INVALID_ENCRYPTED_CONTAINER';
        throw err;
    }

    const infoBuf = Buffer.from(infoEntry.content);
    const xml = infoBuf.subarray(8).toString('utf8');
    const pickAttr = (tagFragment, attrName) => {
        const tagMatch = xml.match(new RegExp(`<${tagFragment}[^>]*>`, 'i'));
        if (!tagMatch) return null;
        const attrMatch = tagMatch[0].match(new RegExp(`${attrName}="([^"]+)"`, 'i'));
        return attrMatch ? attrMatch[1] : null;
    };

    const keyDataSalt = Buffer.from(pickAttr('keyData', 'saltValue'), 'base64');
    const spinCount = Number(pickAttr('p:encryptedKey', 'spinCount'));
    const verifierSalt = Buffer.from(pickAttr('p:encryptedKey', 'saltValue'), 'base64');
    const encVerifierInput = Buffer.from(pickAttr('p:encryptedKey', 'encryptedVerifierHashInput'), 'base64');
    const encVerifierValue = Buffer.from(pickAttr('p:encryptedKey', 'encryptedVerifierHashValue'), 'base64');
    const encKeyValue = Buffer.from(pickAttr('p:encryptedKey', 'encryptedKeyValue'), 'base64');

    const kVerifierInput = deriveAgileKey(password, verifierSalt, BLOCK_VERIFIER_INPUT, spinCount);
    const kVerifierValue = deriveAgileKey(password, verifierSalt, BLOCK_VERIFIER_VALUE, spinCount);

    const verifierInputPlain = aes256CbcDecryptNoPad(encVerifierInput, kVerifierInput, verifierSalt).subarray(0, 16);
    const actualHash = crypto.createHash('sha512').update(verifierInputPlain).digest();
    const expectedHash = aes256CbcDecryptNoPad(encVerifierValue, kVerifierValue, verifierSalt).subarray(0, 64);

    if (!crypto.timingSafeEqual(actualHash, expectedHash)) {
        const err = new Error('파일 암호 해제 실패: 저장된 MHIS 계정 비밀번호가 일치하지 않습니다.');
        err.code = 'PASSWORD_UNLOCK_FAILED';
        throw err;
    }

    const kSecretKey = deriveAgileKey(password, verifierSalt, BLOCK_ENCRYPTED_KEY, spinCount);
    const secretPackageKey = aes256CbcDecryptNoPad(encKeyValue, kSecretKey, verifierSalt).subarray(0, 32);

    const pkgBuf = Buffer.from(pkgEntry.content);
    const origLen = Number(pkgBuf.readBigUInt64LE(0));
    const decryptedPadded = aes256CbcDecryptNoPad(pkgBuf.subarray(8), secretPackageKey, keyDataSalt);
    return decryptedPadded.subarray(0, origLen);
}

// ============================================================================
// 4. 수집 프로그램 변환기: 원본(.xls HTML 또는 암호 해제된 버퍼) -> 행 높이 15pt .xlsx
// ============================================================================

export function convertRawMhisBufferToNormalizedXlsx(rawBuffer, options = {}) {
    const targetRowHeightPt = options.targetRowHeightPt ?? NORMALIZED_ROW_HEIGHT_PT;
    const beforeContainer = detectSpreadsheetContainerFormat(rawBuffer);

    let workingBuffer = rawBuffer;
    if (beforeContainer.format === 'OLE2_ENCRYPTED_WORKBOOK') {
        // 먼저 SheetJS 기본 열기 시도 -> 실제로 password-protected 예외가 나는지 확인 후 복호화 시도
        let sheetJsRejectedAsEncrypted = false;
        try {
            XLSX.read(rawBuffer, { type: 'buffer' });
        } catch (err) {
            if (/password-protected/i.test(String(err?.message))) {
                sheetJsRejectedAsEncrypted = true;
            }
        }
        assert.equal(sheetJsRejectedAsEncrypted, true, '암호화 파일은 일반 열기에서 거부되어야 합니다.');
        workingBuffer = decryptPasswordProtectedExcelBuffer(rawBuffer, options.password);
    }

    const workingContainer = detectSpreadsheetContainerFormat(workingBuffer);
    let parsedSheets = [];
    let beforeMinHeightPt = null;
    let beforeMaxHeightPt = null;
    let totalRows = 0;

    if (workingContainer.format === 'HTML_TABLE_AS_XLS') {
        const parsed = inspectAndParseHtmlXls(workingBuffer);
        parsedSheets = parsed.sheets;
        beforeMinHeightPt = parsed.minHeightPt;
        beforeMaxHeightPt = parsed.maxHeightPt;
        totalRows = parsed.totalRows;
    } else {
        const wbIn = XLSX.read(workingBuffer, { type: 'buffer', cellStyles: true });
        for (const sheetName of wbIn.SheetNames) {
            const wsIn = wbIn.Sheets[sheetName];
            const rows = XLSX.utils.sheet_to_json(wsIn, { header: 1, defval: '' });
            const heights = (wsIn['!rows'] || []).map((r) => r?.hpt).filter((v) => typeof v === 'number');
            if (heights.length > 0) {
                beforeMinHeightPt = beforeMinHeightPt === null ? Math.min(...heights) : Math.min(beforeMinHeightPt, ...heights);
                beforeMaxHeightPt = beforeMaxHeightPt === null ? Math.max(...heights) : Math.max(beforeMaxHeightPt, ...heights);
            }
            totalRows += rows.length;
            parsedSheets.push({ sheetName, rows, rowCount: rows.length });
        }
    }

    const wbOut = XLSX.utils.book_new();
    for (const sheet of parsedSheets) {
        const wsOut = XLSX.utils.aoa_to_sheet(sheet.rows);
        wsOut['!rows'] = Array.from({ length: sheet.rows.length }, () => ({ hpt: targetRowHeightPt }));
        XLSX.utils.book_append_sheet(wbOut, wsOut, sheet.sheetName);
    }

    const rawOut = XLSX.write(wbOut, { bookType: 'xlsx', type: 'buffer' });
    const xlsxBuffer = Buffer.isBuffer(rawOut) ? rawOut : Buffer.from(rawOut);

    return {
        xlsxBuffer,
        before: {
            format: beforeContainer.format,
            magicHex: beforeContainer.magicHex,
            sizeBytes: rawBuffer.length,
            totalRows,
            minRowHeightPt: beforeMinHeightPt,
            maxRowHeightPt: beforeMaxHeightPt,
        },
    };
}

/**
 * ZIP(OOXML .xlsx) 내부 엔트리를 직접 파싱하여 xl/worksheets/sheet*.xml의 <row ht="..." customHeight="1"> 수치를 교차 검증한다.
 */
function readZipEntries(zipBuf) {
    const entries = new Map();
    let offset = 0;
    while (offset + 30 <= zipBuf.length) {
        const sig = zipBuf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;
        const compression = zipBuf.readUInt16LE(offset + 8);
        const compressedSize = zipBuf.readUInt32LE(offset + 18);
        const nameLen = zipBuf.readUInt16LE(offset + 26);
        const extraLen = zipBuf.readUInt16LE(offset + 28);
        const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
        const dataStart = offset + 30 + nameLen + extraLen;
        const rawSlice = zipBuf.subarray(dataStart, dataStart + compressedSize);
        let content = null;
        if (compression === 0) {
            content = rawSlice;
        } else if (compression === 8) {
            content = zlib.inflateRawSync(rawSlice);
        }
        entries.set(name, content);
        offset = dataStart + compressedSize;
    }
    return entries;
}

export function verifyConvertedXlsxMetrics(xlsxBuffer) {
    const container = detectSpreadsheetContainerFormat(xlsxBuffer);
    assert.equal(container.format, 'OOXML_XLSX_ZIP');

    // 1차: SheetJS 워크북 메타데이터 검증
    const wb = XLSX.read(xlsxBuffer, { type: 'buffer', cellStyles: true });
    const sheetJsHeights = [];
    for (const sName of wb.SheetNames) {
        const ws = wb.Sheets[sName];
        const rowMeta = ws['!rows'] || [];
        for (const r of rowMeta) {
            if (r && typeof r.hpt === 'number') {
                sheetJsHeights.push(r.hpt);
            }
        }
    }

    // 2차: OOXML 내부 XML(<row r="..." ht="15" customHeight="1">) 직접 검증
    const zipEntries = readZipEntries(xlsxBuffer);
    assert.equal(zipEntries.has('[Content_Types].xml'), true);
    assert.equal(zipEntries.has('xl/workbook.xml'), true);

    const ooxmlHeights = [];
    let customHeightRowCount = 0;
    for (const [entryName, content] of zipEntries.entries()) {
        if (/^xl\/worksheets\/sheet\d+\.xml$/.test(entryName) && content) {
            const xmlText = content.toString('utf8');
            const rowTagRegex = /<row\b([^>]*)>/g;
            let rm;
            while ((rm = rowTagRegex.exec(xmlText)) !== null) {
                const attrs = rm[1];
                const htMatch = attrs.match(/\bht="([0-9.]+)"/);
                const customMatch = attrs.match(/\bcustomHeight="1"/);
                if (htMatch) ooxmlHeights.push(Number(htMatch[1]));
                if (customMatch) customHeightRowCount += 1;
            }
        }
    }

    return {
        format: container.format,
        magicHex: container.magicHex,
        sizeBytes: xlsxBuffer.length,
        sheetNames: wb.SheetNames,
        totalRowsChecked: ooxmlHeights.length,
        customHeightRowCount,
        sheetJsMinHeightPt: Math.min(...sheetJsHeights),
        sheetJsMaxHeightPt: Math.max(...sheetJsHeights),
        ooxmlMinHeightPt: Math.min(...ooxmlHeights),
        ooxmlMaxHeightPt: Math.max(...ooxmlHeights),
    };
}

// ============================================================================
// 5. 로컬 인메모리 의뢰대장 서버 하네스 및 실제 파서(services/excelAnalysisService.ts) 로더
// ============================================================================

async function startLocalReferralMhisServer(tempRoot) {
    const store = new Map();
    const statsTempDir = fs.mkdtempSync(path.join(tempRoot, 'server-stats-temp-'));

    const getData = (key, fallback) => {
        if (!store.has(key)) return structuredClone(fallback);
        return structuredClone(store.get(key));
    };
    const persistData = async (key, value) => {
        store.set(key, structuredClone(value));
    };
    const requireAuth = (req, res, next) => {
        if (req.headers['x-sim-auth'] !== 'staff') {
            return res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: '인증 필요' });
        }
        req.auth = { id: req.headers['x-user-id'] || 'sim-staff-1', role: 'user' };
        return next();
    };
    const requireAdmin = (req, res, next) => {
        if (req.headers['x-sim-auth'] !== 'admin') {
            return res.status(401).json({ success: false, code: 'ADMIN_REQUIRED', message: '관리자 필요' });
        }
        req.auth = { id: 'sim-admin', role: 'admin' };
        return next();
    };

    const mhis = createMhisTransferSystem({
        getData,
        persistData,
        requireAuth,
        requireAdmin,
        getAgentToken: () => SIM_AGENT_TOKEN,
        statsTempDir,
    });

    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api/mhis', mhis.router);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    return {
        baseUrl: `http://127.0.0.1:${port}/api/mhis`,
        statsTempDir,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
}

async function loadRealExcelAnalysisParser(tempRoot) {
    const tsOutDir = path.join(tempRoot, 'ts-parser');
    fs.mkdirSync(tsOutDir, { recursive: true });
    fs.writeFileSync(path.join(tsOutDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tsOutDir, 'node_modules'), 'dir');
    fs.writeFileSync(
        path.join(tsOutDir, 'fileSaverStub.mjs'),
        'export function saveAs() {}\nexport default { saveAs };\n',
        'utf8',
    );

    const filesToTranspile = ['utils/briefingUtils.ts', 'services/excelAnalysisService.ts'];
    for (const rel of filesToTranspile) {
        const absSrc = path.join(REPO_ROOT, rel);
        const raw = fs.readFileSync(absSrc, 'utf8');
        const { outputText } = ts.transpileModule(raw, {
            fileName: absSrc,
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
            },
        });
        const rewritten = outputText
            .replace(/from\s+['"]file-saver['"]/g, "from '../fileSaverStub.mjs'")
            .replace(
                /(from\s+['"])(\.[^'"]+)(['"])/g,
                (_full, p1, spec, p3) => {
                    if (spec.endsWith('.js') || spec.endsWith('.mjs')) return `${p1}${spec}${p3}`;
                    return `${p1}${spec}.mjs${p3}`;
                },
            );
        const absOut = path.join(tsOutDir, rel.replace(/\.ts$/, '.mjs'));
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, rewritten, 'utf8');
    }

    // excelAnalysisService.ts가 사용하는 브라우저 전역(FileReader, XLSX, _) 폴리필 주입
    globalThis.XLSX = XLSX;
    globalThis._ = _;
    if (typeof globalThis.FileReader === 'undefined') {
        globalThis.FileReader = class NodeFileReaderPolyfill {
            constructor() {
                this.onload = null;
                this.onerror = null;
                this.error = null;
                this.result = null;
            }
            readAsArrayBuffer(blobOrFile) {
                Promise.resolve()
                    .then(() => blobOrFile.arrayBuffer())
                    .then((ab) => {
                        this.result = ab;
                        if (typeof this.onload === 'function') {
                            this.onload({ target: { result: ab } });
                        }
                    })
                    .catch((err) => {
                        this.error = err;
                        if (typeof this.onerror === 'function') {
                            this.onerror(err);
                        }
                    });
            }
        };
    }

    const mod = await import(pathToFileURL(path.join(tsOutDir, 'services/excelAnalysisService.mjs')).href);
    return mod.analyzeAllFiles;
}

// ============================================================================
// 6. PC 수집 프로그램 상태 머신 (정상 배치 & 암호 파일 멈춤 시나리오 공용)
// ============================================================================

async function runSimulatedPcCollectorBatch({
    baseUrl,
    agentToken,
    rawFilesBySlot,
    cachedMhisPassword = '',
}) {
    const collectorState = {
        phase: 'IDLE',
        halted: false,
        requiresMhisAccountInput: false,
        userPromptMessage: null,
        blockedSlot: null,
        queueId: null,
        convertedSlots: [],
        uploadedSlots: [],
        serverJobStatus: null,
        serverAgentState: null,
        serverMhisLoggedIn: null,
    };

    const authHeaders = { 'x-mhis-agent-token': agentToken };

    // 1) 초기 Heartbeat: 로그인 상태로 보고
    collectorState.phase = 'HEARTBEAT_CONNECTED';
    const hbRes = await fetch(`${baseUrl}/agent/heartbeat`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'CONNECTED', mhisLoggedIn: true }),
    });
    assert.equal(hbRes.ok, true);

    // 2) 대기 중인 STATS_DOWNLOAD 작업 POP
    collectorState.phase = 'POPPING_JOB';
    const popRes = await fetch(`${baseUrl}/agent/pop`, {
        method: 'POST',
        headers: authHeaders,
    });
    assert.equal(popRes.ok, true);
    const { item } = await popRes.json();
    assert.ok(item && item.jobType === STATS_DOWNLOAD_JOB_TYPE, 'POP된 STATS_DOWNLOAD 작업이 있어야 합니다.');
    collectorState.queueId = item.queueId;

    const { queueId, reportToken } = item;

    // 3) 슬롯별 변환 및 업로드 루프
    for (const slot of STATS_DOWNLOAD_SLOTS) {
        const rawEntry = rawFilesBySlot[slot];
        collectorState.phase = `CONVERTING:${slot}`;

        let conversionResult;
        try {
            conversionResult = convertRawMhisBufferToNormalizedXlsx(rawEntry.buffer, {
                password: cachedMhisPassword,
                targetRowHeightPt: NORMALIZED_ROW_HEIGHT_PT,
            });
        } catch (err) {
            if (err?.code === 'PASSWORD_REQUIRED' || err?.code === 'PASSWORD_UNLOCK_FAILED') {
                // 암호 해제 실패 -> 즉시 수집 멈춤 & 사용자에게 MHIS 계정 입력 요청 상태로 전이
                collectorState.phase = 'HALTED_AWAITING_MHIS_CREDENTIALS';
                collectorState.halted = true;
                collectorState.requiresMhisAccountInput = true;
                collectorState.blockedSlot = slot;
                collectorState.userPromptMessage =
                    `[${slot}] 파일에 암호가 걸려 있으며 암호 해제에 실패했습니다(${err.code}). ` +
                    `수집 프로그램에서 MHIS 계정(아이디/비밀번호)을 입력해 주세요.`;

                // 서버에 에이전트 로그아웃(계정 재입력 필요) 상태 Heartbeat 전파
                const hbLogoutRes = await fetch(`${baseUrl}/agent/heartbeat`, {
                    method: 'POST',
                    headers: { ...authHeaders, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ state: 'LOGGED_OUT', mhisLoggedIn: false }),
                });
                assert.equal(hbLogoutRes.ok, true);

                // 서버에 progressOnly=true 중간 보고: 작업을 완료(COMPLETED)시키지 않고 IN_PROGRESS에서 멈춘 채 해당 슬롯 사유 기록
                const progressRes = await fetch(`${baseUrl}/agent/report`, {
                    method: 'POST',
                    headers: { ...authHeaders, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        queueId,
                        reportToken,
                        progressOnly: true,
                        slotResults: {
                            [slot]: {
                                status: 'FAILED',
                                failureReason: '암호 해제 실패 — MHIS 계정(비밀번호) 입력 대기 중',
                            },
                        },
                    }),
                });
                assert.equal(progressRes.ok, true);
                const progressBody = await progressRes.json();
                collectorState.serverJobStatus = progressBody.job?.status ?? null;

                const statusSummary = await fetch(`${baseUrl}/status`, {
                    headers: { 'x-sim-auth': 'staff' },
                }).then((r) => r.json());
                collectorState.serverAgentState = statusSummary.effectiveAgentState;
                collectorState.serverMhisLoggedIn = statusSummary.mhisLoggedIn;

                return collectorState;
            }
            throw err;
        }

        const afterMetrics = verifyConvertedXlsxMetrics(conversionResult.xlsxBuffer);
        collectorState.convertedSlots.push({
            slot,
            before: conversionResult.before,
            after: afterMetrics,
            xlsxBuffer: conversionResult.xlsxBuffer,
        });

        collectorState.phase = `UPLOADING:${slot}`;
        const upRes = await fetch(`${baseUrl}/agent/upload`, {
            method: 'POST',
            headers: {
                ...authHeaders,
                'Content-Type': 'application/octet-stream',
                'x-mhis-queue-id': queueId,
                'x-mhis-report-token': reportToken,
                'x-mhis-slot': encodeURIComponent(slot),
                'x-mhis-filename': encodeURIComponent(`${slot}.xlsx`),
            },
            body: conversionResult.xlsxBuffer,
        });
        assert.equal(upRes.status, 200, `${slot} 업로드가 200으로 성공해야 합니다.`);
        const upMeta = await upRes.json();
        collectorState.uploadedSlots.push(upMeta);
    }

    // 4) 5종 모두 업로드 완료 보고
    collectorState.phase = 'REPORTING_COMPLETION';
    const reportRes = await fetch(`${baseUrl}/agent/report`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ queueId, reportToken }),
    });
    assert.equal(reportRes.status, 200);
    const reportData = await reportRes.json();

    collectorState.phase = 'COMPLETED';
    collectorState.serverJobStatus = reportData.job?.status ?? null;

    const statusSummary = await fetch(`${baseUrl}/status`, {
        headers: { 'x-sim-auth': 'staff' },
    }).then((r) => r.json());
    collectorState.serverAgentState = statusSummary.effectiveAgentState;
    collectorState.serverMhisLoggedIn = statusSummary.mhisLoggedIn;

    return collectorState;
}

// ============================================================================
// 7. 전체 시뮬레이션 실행 엔트리포인트
// ============================================================================

export async function runFullSimulation({ keepTemp = false } = {}) {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mhis-pc-collect-sim-'));
    const rawDir = path.join(tempRoot, '01-raw-mhis-xls');
    const convertedDir = path.join(tempRoot, '02-converted-xlsx');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(convertedDir, { recursive: true });

    const srv = await startLocalReferralMhisServer(tempRoot);

    try {
        // --------------------------------------------------------------------
        // [단계 1] 가짜 원본 파일 5종 생성 (HTML 표 기반 .xls, 행 높이 120pt)
        // --------------------------------------------------------------------
        const defs = buildFakeSlotSheetDefinitions('2026-12-01', '2026-12-22');
        const rawFilesBySlot = {};
        const step1Summary = [];

        for (const slot of STATS_DOWNLOAD_SLOTS) {
            const def = defs[slot];
            const rawBuf = buildFakeMhisHtmlXlsBuffer(def.sheets, RAW_EXCESSIVE_ROW_HEIGHT_PT);
            const rawFilePath = path.join(rawDir, def.rawDownloadName);
            fs.writeFileSync(rawFilePath, rawBuf);

            const container = detectSpreadsheetContainerFormat(rawBuf);
            const inspected = inspectAndParseHtmlXls(rawBuf);

            assert.equal(container.format, 'HTML_TABLE_AS_XLS');
            assert.equal(inspected.minHeightPt, 120);
            assert.equal(inspected.maxHeightPt, 120);

            rawFilesBySlot[slot] = {
                fileName: def.rawDownloadName,
                filePath: rawFilePath,
                buffer: rawBuf,
            };

            step1Summary.push({
                slot,
                rawFileName: def.rawDownloadName,
                format: container.format,
                magicHex: container.magicHex,
                sizeBytes: rawBuf.length,
                sheetNames: inspected.sheets.map((s) => s.sheetName),
                totalRows: inspected.totalRows,
                rowHeightPt: `${inspected.minHeightPt}~${inspected.maxHeightPt}pt`,
            });
        }

        // --------------------------------------------------------------------
        // [단계 2 & 3] 행 높이 15pt 정규화 + .xlsx 변환 + 의뢰대장 서버 업로드 완료 검증
        // --------------------------------------------------------------------
        const enqueueRes1 = await fetch(`${srv.baseUrl}/queue`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-sim-auth': 'staff',
                'x-user-id': 'sim-analyst',
            },
            body: JSON.stringify({
                jobType: STATS_DOWNLOAD_JOB_TYPE,
                startDate: '2026-12-01',
                endDate: '2026-12-22',
            }),
        });
        assert.equal(enqueueRes1.status, 201);
        const createdJob1 = await enqueueRes1.json();
        assert.equal(createdJob1.status, 'QUEUED');

        const normalBatchResult = await runSimulatedPcCollectorBatch({
            baseUrl: srv.baseUrl,
            agentToken: SIM_AGENT_TOKEN,
            rawFilesBySlot,
        });

        assert.equal(normalBatchResult.halted, false);
        assert.equal(normalBatchResult.phase, 'COMPLETED');
        assert.equal(normalBatchResult.serverJobStatus, 'COMPLETED');

        const step2ConversionMetrics = [];
        for (const item of normalBatchResult.convertedSlots) {
            const outPath = path.join(convertedDir, `${item.slot}.xlsx`);
            fs.writeFileSync(outPath, item.xlsxBuffer);

            assert.equal(item.before.format, 'HTML_TABLE_AS_XLS');
            assert.equal(item.before.minRowHeightPt, 120);
            assert.equal(item.before.maxRowHeightPt, 120);

            assert.equal(item.after.format, 'OOXML_XLSX_ZIP');
            assert.equal(item.after.sheetJsMinHeightPt, 15);
            assert.equal(item.after.sheetJsMaxHeightPt, 15);
            assert.equal(item.after.ooxmlMinHeightPt, 15);
            assert.equal(item.after.ooxmlMaxHeightPt, 15);
            assert.equal(item.after.customHeightRowCount, item.before.totalRows);

            step2ConversionMetrics.push({
                slot: item.slot,
                beforeFormat: item.before.format,
                beforeSizeBytes: item.before.sizeBytes,
                beforeRowHeightPt: item.before.minRowHeightPt,
                afterFormat: item.after.format,
                afterSizeBytes: item.after.sizeBytes,
                afterRowHeightSheetJsPt: item.after.sheetJsMinHeightPt,
                afterRowHeightOoxmlPt: item.after.ooxmlMinHeightPt,
                totalRows: item.after.totalRowsChecked,
                sheetNames: item.after.sheetNames,
            });
        }

        // 서버 측 작업 상태 및 다운로드 파일 무결성 검증
        const finalJob1 = await fetch(`${srv.baseUrl}/queue/${createdJob1.queueId}`, {
            headers: { 'x-sim-auth': 'staff' },
        }).then((r) => r.json());

        assert.equal(finalJob1.status, 'COMPLETED');
        assert.equal(finalJob1.statusLabel, '완료');
        assert.deepEqual(finalJob1.summary, {
            totalSlots: 5,
            successCount: 5,
            failedCount: 0,
            noDataCount: 0,
            pendingCount: 0,
        });

        const downloadedServerFiles = [];
        for (const slot of STATS_DOWNLOAD_SLOTS) {
            const dlRes = await fetch(
                `${srv.baseUrl}/queue/${createdJob1.queueId}/files/${encodeURIComponent(slot)}`,
                { headers: { 'x-sim-auth': 'staff' } },
            );
            assert.equal(dlRes.status, 200);
            const buf = Buffer.from(await dlRes.arrayBuffer());
            const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
            const slotMeta = finalJob1.files.find((f) => f.slot === slot);
            assert.equal(sha256, slotMeta.sha256);
            assert.equal(buf.length, slotMeta.sizeBytes);

            downloadedServerFiles.push({
                slot,
                fileName: slotMeta.fileName,
                sizeBytes: buf.length,
                sha256,
                buffer: buf,
            });
        }

        // --------------------------------------------------------------------
        // [단계 4] 의뢰대장 파서(services/excelAnalysisService.ts) 슬롯 인식 및 파싱 검증
        // --------------------------------------------------------------------
        const analyzeAllFiles = await loadRealExcelAnalysisParser(tempRoot);

        // 4-A: 서버에서 내려받은 정규 파일명(1.개별상담.xlsx ~ 5.ISP수립.xlsx) 기반 1차 파일명 매칭 + 실파싱
        const canonicalFileObjs = downloadedServerFiles.map(
            (f) =>
                new File([f.buffer], f.fileName, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                }),
        );
        const parsedByFileName = await analyzeAllFiles(canonicalFileObjs, {
            systemStaff: [
                { name: '가상상담사1', team: '사례관리1팀' },
                { name: '가상상담사2', team: '사례관리2팀' },
            ],
        });

        // 4-B: 슬롯 번호·키워드가 전혀 없는 임의 파일명(opaque_1.xlsx ~ opaque_5.xlsx)으로 2차 시트명 폴백 매칭 검증
        const opaqueFileObjs = downloadedServerFiles.map(
            (f, idx) =>
                new File([f.buffer], `opaque_export_0${idx + 1}.xlsx`, {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                }),
        );
        const parsedBySheetFallback = await analyzeAllFiles(opaqueFileObjs, {
            systemStaff: [
                { name: '가상상담사1', team: '사례관리1팀' },
                { name: '가상상담사2', team: '사례관리2팀' },
            ],
        });

        const diagMapA = Object.fromEntries(
            parsedByFileName.diagnostics.files.map((d) => [d.fileLabel, d]),
        );
        const diagMapB = Object.fromEntries(
            parsedBySheetFallback.diagnostics.files.map((d) => [d.fileLabel, d]),
        );

        assert.equal(diagMapA['1.개별상담'].counted, 3);
        assert.equal(diagMapA['1.개별상담'].dropBadDate, 0);
        assert.equal(diagMapA['2.자원조정'].counted, 2);
        assert.equal(diagMapA['2.자원조정'].dropBadDate, 0);
        assert.equal(diagMapA['3.일반상담'].counted, 2);
        assert.equal(diagMapA['3.일반상담'].dropBadDate, 0);
        assert.equal(parsedByFileName.deregisteredRegNos.length, 2);
        assert.equal(parsedByFileName.ispPlans.length, 2);

        // 파일명 매칭 결과와 시트명 폴백 매칭 결과가 동일해야 함
        assert.deepEqual(diagMapB, diagMapA);
        assert.deepEqual(parsedBySheetFallback.deregisteredRegNos, parsedByFileName.deregisteredRegNos);
        assert.equal(parsedBySheetFallback.ispPlans.length, parsedByFileName.ispPlans.length);

        const step4ParserCheck = {
            canonicalFileNameMatchPassed: true,
            sheetNameFallbackMatchPassed: true,
            countedRows: {
                '1.개별상담': diagMapA['1.개별상담'].counted,
                '2.자원조정': diagMapA['2.자원조정'].counted,
                '3.일반상담': diagMapA['3.일반상담'].counted,
                '4.등퇴록대장(퇴록회원번호)': parsedByFileName.deregisteredRegNos.length,
                '5.ISP수립(수립계획)': parsedByFileName.ispPlans.length,
            },
            counselorsRecognized: parsedByFileName.counselorPerformance.map((c) => ({
                name: c.counselorName,
                department: c.department,
                allSessionsCount: c.allSessions.length,
            })),
        };

        // --------------------------------------------------------------------
        // [단계 5] 암호 걸린 파일 1종(5.ISP수립) 혼입 -> 암호 해제 실패 시 MHIS 계정 입력 요청 상태로 멈춤 검증
        // --------------------------------------------------------------------
        const encryptedIspBuf = createPasswordProtectedExcelBuffer(
            rawFilesBySlot['5.ISP수립'].buffer,
            'fake-mhis-real-pw-2026!',
        );
        const encryptedContainerInfo = detectSpreadsheetContainerFormat(encryptedIspBuf);
        assert.equal(encryptedContainerInfo.format, 'OLE2_ENCRYPTED_WORKBOOK');

        const mixedFilesBySlot = {
            ...rawFilesBySlot,
            '5.ISP수립': {
                fileName: '5.ISP수립_encrypted.xls',
                buffer: encryptedIspBuf,
            },
        };

        const enqueueRes2 = await fetch(`${srv.baseUrl}/queue`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-sim-auth': 'staff',
                'x-user-id': 'sim-analyst',
            },
            body: JSON.stringify({
                jobType: STATS_DOWNLOAD_JOB_TYPE,
                startDate: '2026-12-01',
                endDate: '2026-12-22',
            }),
        });
        assert.equal(enqueueRes2.status, 201);
        const createdJob2 = await enqueueRes2.json();

        // 틀린 캐시 비밀번호('wrong-cached-pw')로 실행 -> 1~4번 성공 후 5.ISP수립에서 암호 해제 실패로 즉시 멈춤
        const haltedBatchResult = await runSimulatedPcCollectorBatch({
            baseUrl: srv.baseUrl,
            agentToken: SIM_AGENT_TOKEN,
            rawFilesBySlot: mixedFilesBySlot,
            cachedMhisPassword: 'wrong-cached-pw',
        });

        assert.equal(haltedBatchResult.halted, true);
        assert.equal(haltedBatchResult.phase, 'HALTED_AWAITING_MHIS_CREDENTIALS');
        assert.equal(haltedBatchResult.requiresMhisAccountInput, true);
        assert.equal(haltedBatchResult.blockedSlot, '5.ISP수립');
        assert.equal(haltedBatchResult.uploadedSlots.length, 4);
        assert.equal(haltedBatchResult.serverAgentState, 'LOGGED_OUT');
        assert.equal(haltedBatchResult.serverMhisLoggedIn, false);
        assert.equal(haltedBatchResult.serverJobStatus, 'IN_PROGRESS');

        const haltedJob2 = await fetch(`${srv.baseUrl}/queue/${createdJob2.queueId}`, {
            headers: { 'x-sim-auth': 'staff' },
        }).then((r) => r.json());

        assert.equal(haltedJob2.status, 'IN_PROGRESS');
        assert.deepEqual(haltedJob2.summary, {
            totalSlots: 5,
            successCount: 4,
            failedCount: 1,
            noDataCount: 0,
            pendingCount: 0,
        });
        const slot5OnServer = haltedJob2.files.find((f) => f.slot === '5.ISP수립');
        assert.equal(slot5OnServer.status, 'FAILED');
        assert.match(slot5OnServer.failureReason, /암호 해제 실패/);

        // 암호화된 원본이 서버에 잘못 업로드되지 않았는지(404) 확인
        const blockedDownloadRes = await fetch(
            `${srv.baseUrl}/queue/${createdJob2.queueId}/files/${encodeURIComponent('5.ISP수립')}`,
            { headers: { 'x-sim-auth': 'staff' } },
        );
        assert.equal(blockedDownloadRes.status, 404);

        const step5EncryptedFlow = {
            encryptedSlot: '5.ISP수립',
            encryptedFormat: encryptedContainerInfo.format,
            encryptedMagicHex: encryptedContainerInfo.magicHex,
            encryptedSizeBytes: encryptedIspBuf.length,
            collectorPhase: haltedBatchResult.phase,
            halted: haltedBatchResult.halted,
            requiresMhisAccountInput: haltedBatchResult.requiresMhisAccountInput,
            userPromptMessage: haltedBatchResult.userPromptMessage,
            uploadedBeforeHaltCount: haltedBatchResult.uploadedSlots.length,
            serverAgentStateAfterHalt: haltedBatchResult.serverAgentState,
            serverMhisLoggedInAfterHalt: haltedBatchResult.serverMhisLoggedIn,
            serverJobStatusWhileHalted: haltedJob2.status,
            serverJobSummaryWhileHalted: haltedJob2.summary,
            blockedSlotServerStatus: slot5OnServer.status,
            blockedSlotFailureReason: slot5OnServer.failureReason,
            unconvertedEncryptedUploadBlockedHttp404: blockedDownloadRes.status === 404,
        };

        return {
            ok: true,
            tempRoot: keepTemp ? tempRoot : '(cleaned)',
            step1_rawFakeFiles: step1Summary,
            step2_conversionMetrics: step2ConversionMetrics,
            step3_serverUploadJob: {
                queueId: finalJob1.queueId,
                status: finalJob1.status,
                statusLabel: finalJob1.statusLabel,
                summary: finalJob1.summary,
                files: finalJob1.files.map((f) => ({
                    slot: f.slot,
                    status: f.status,
                    fileName: f.fileName,
                    sizeBytes: f.sizeBytes,
                    sha256Prefix: f.sha256?.slice(0, 12),
                })),
            },
            step4_parserVerification: step4ParserCheck,
            step5_encryptedFileHaltFlow: step5EncryptedFlow,
        };
    } finally {
        await srv.close();
        if (!keepTemp && fs.existsSync(tempRoot)) {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
    const keepTemp = process.argv.includes('--keep-temp');
    runFullSimulation({ keepTemp })
        .then((report) => {
            console.log(JSON.stringify(report, null, 2));
        })
        .catch((err) => {
            console.error('[SIMULATE_MHIS_PC_COLLECT_FAILED]', err);
            process.exit(1);
        });
}
