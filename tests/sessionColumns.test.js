import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, '../utils/sessionColumns.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'session-columns-')), 'sessionColumns.mjs');
fs.writeFileSync(tmpFile, outputText);
const { resolveSessionColumns } = await import(pathToFileURL(tmpFile).href);

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWX'.split('');
const asRow = (cells) => Object.fromEntries(cells.map((cell, i) => [letters[i], cell]));

const INDIVIDUAL = ['No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드', '상담시작시간', '상담종료시간', '소요시간', '관련기관', '장소', '상담대상', '상담형태', '부재여부', '응급개입', '프로그램영역', '프로그램세부', '문제영역', '욕구항목', '상담주제', '상담내용', '상담자'];
const RESOURCE_WITH_AGENCY_FIRST = ['No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드', '관련기관', '상담일자', '상담시작시간', '상담종료시간', '소요시간', '상담대상', '상담형태', 'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목', '상담주제', '상담내용', '상담자'];
const RESOURCE_WITH_DATE_FIRST = ['No', '기관명', '구분', '회원명', '성별', '나이', '진단명', '진단코드', '상담일자', '상담시작시간', '상담종료시간', '소요시간', '관련기관', '상담대상', '상담형태', 'ISP관리구분', '부재여부', '응급개입', '관리구분', '문제영역', '욕구항목', '상담주제', '상담내용', '상담자'];

describe('resolveSessionColumns', () => {
    it('finds the individual-counselling columns by their titles', () => {
        const columns = resolveSessionColumns([asRow(INDIVIDUAL), asRow([1, 'x', '성인', '김철수'])]);
        assert.deepEqual(
            { date: columns.date, type: columns.type, absent: columns.absent, emergency: columns.emergency, counselor: columns.counselor, memberName: columns.memberName, division: columns.division, agency: columns.agency, topic: columns.topic },
            { date: 'I', type: 'O', absent: 'P', emergency: 'Q', counselor: 'X', memberName: 'D', division: 'C', agency: 'L', topic: 'V' },
        );
    });

    it('reads both resource-coordination layouts, wherever the date column sits', () => {
        const agencyFirst = resolveSessionColumns([asRow(RESOURCE_WITH_AGENCY_FIRST)]);
        assert.deepEqual([agencyFirst.date, agencyFirst.agency, agencyFirst.type, agencyFirst.absent, agencyFirst.emergency], ['J', 'I', 'O', 'Q', 'R']);
        const dateFirst = resolveSessionColumns([asRow(RESOURCE_WITH_DATE_FIRST)]);
        assert.deepEqual([dateFirst.date, dateFirst.agency, dateFirst.type, dateFirst.absent, dateFirst.emergency], ['I', 'M', 'O', 'Q', 'R']);
    });

    it('accepts a title row below a banner row and ignores spaces in titles', () => {
        const spaced = INDIVIDUAL.map(title => (title === '상담형태' ? '상담 형태' : title));
        const columns = resolveSessionColumns([asRow(['개별상담내역']), asRow(spaced)]);
        assert.equal(columns.type, 'O');
    });

    it('returns null for sheets without the new-layout titles, so the fixed-column reading is used', () => {
        assert.equal(resolveSessionColumns([asRow([1, 'x', '김민수', '2026-08-05'])]), null);
        assert.equal(resolveSessionColumns([asRow(['No', '기관', '상담자', '일자', '', '등록번호', '성명', '성별', '나이', '응급개입', '상담유형', '상담일자2'])]), null);
        assert.equal(resolveSessionColumns([]), null);
    });

    it('returns null when the title row has no date column, so no session is dropped for a missing date', () => {
        assert.equal(resolveSessionColumns([asRow(['No', '상담자', '회원명', '상담형태', '부재여부'])]), null);
    });
});
