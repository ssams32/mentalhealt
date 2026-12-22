import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractReferral, classifyReferralPath } from '../server/mail-intake/referralExtractor.js';

const RECEIVED_AT = '2026-11-30T01:00:00.000Z';
const fromText = (text, source = 'attachment-1.pdf') => extractReferral({ documents: [{ source, text }], receivedAt: RECEIVED_AT });

const PDF_TABLE = [
    '# 정신건강 서비스 의뢰서',
    '',
    '| 성명 | 홍길동 | 성별 | 남 |',
    '|---|---|---|---|',
    '| 생년월일 | 1985. 3. 12. | 연락처 | 010-1234-5678 |',
    '| 주소 | 경기도 | 이천시 부발읍 | 경충대로 1 |',
    '| 의뢰기관 | 이천경찰서 | 의뢰자 | 김경사 (031-000-0000) |',
    '| 의뢰일 | 2026-11-28 |  |  |',
    '| 의뢰사유 자살 | 시도 후 | 귀가 조치, | 우울감 호소 |',
].join('\n');

describe('extractReferral: PDF form table', () => {
    const { fields, evidence, needsCheck } = fromText(PDF_TABLE);

    it('reads each labelled value and stops at the next label in the row', () => {
        assert.equal(fields.name, '홍길동');
        assert.equal(fields.gender, '남성');
        assert.equal(fields.birthDate, '1985-03-12');
        assert.equal(fields.phone, '010-1234-5678');
        assert.equal(fields.agency, '이천경찰서');
        assert.equal(fields.requesterName, '김경사');
        assert.equal(fields.requesterPhone, '031-000-0000');
        assert.equal(fields.requestDate, '2026-11-28');
    });

    it('joins values split across merged cells', () => {
        assert.equal(fields.address, '경기도 이천시 부발읍 경충대로 1');
        assert.equal(fields.reason, '자살 시도 후 귀가 조치, 우울감 호소');
    });

    it('works out the age on the referral date', () => {
        assert.equal(fields.age, 41);
    });

    it('classifies the referral path from the agency', () => {
        assert.equal(fields.referralPath, '경찰서');
    });

    it('keeps the source line for each value', () => {
        assert.deepEqual(evidence.name, { source: 'attachment-1.pdf', text: '| 성명 | 홍길동 | 성별 | 남 |' });
        assert.deepEqual(needsCheck, []);
    });
});

describe('extractReferral: HWP paragraphs', () => {
    const { fields } = fromText('정신건강 의뢰서\n성  명\n홍길동\n연락처\t010-1234-5678\n주소\n경기도 이천시 중리천로 1\n의뢰사유\n수면 곤란,\n우울감 호소\n비고 가가가', 'attachment-1.hwp');

    it('takes the value from the next line when the label stands alone', () => {
        assert.equal(fields.name, '홍길동');
        assert.equal(fields.phone, '010-1234-5678');
        assert.equal(fields.address, '경기도 이천시 중리천로 1');
    });

    it('collects a multi-line reason until the next label', () => {
        assert.equal(fields.reason, '수면 곤란,\n우울감 호소');
    });
});

describe('extractReferral: mail body', () => {
    const body = [
        '안녕하세요. 아래 대상자 의뢰드립니다.',
        '대상자 성명: 김영희(여, 만 34세), 연락처: 010 9876 5432',
        '주소: 이천시 마장면 서이천로 2',
        '의뢰 사유: 불면, 우울',
        '',
        '담당자 박지원 드림 / 이천시 보건소 031-644-0000',
    ].join('\n');
    const { fields } = fromText(body, 'body');

    it('reads "label: value" pairs written in a sentence', () => {
        assert.equal(fields.name, '김영희');
        assert.equal(fields.phone, '010-9876-5432');
        assert.equal(fields.address, '이천시 마장면 서이천로 2');
        assert.equal(fields.reason, '불면, 우울');
        assert.equal(fields.requesterName, '박지원');
        assert.equal(fields.requesterPhone, '031-644-0000');
    });

    it('does not guess values that are not labelled', () => {
        assert.equal(fields.agency, undefined);
        assert.equal(fields.gender, undefined);
    });
});

describe('extractReferral: resident registration numbers', () => {
    it('takes only the birth date and gender, and hides the back digits everywhere', () => {
        const result = fromText('| 성명 | 이순자 |\n| 주민등록번호 | 850312-2345678 |');
        assert.equal(result.fields.birthDate, '1985-03-12');
        assert.equal(result.fields.gender, '여성');
        assert.equal(JSON.stringify(result).includes('2345678'), false);
        assert.equal(result.evidence.birthDate.text, '| 주민등록번호 | 850312-******* |');
    });

    it('reads the century from the gender digit', () => {
        const { fields } = fromText('주민번호: 050101-3123456');
        assert.equal(fields.birthDate, '2005-01-01');
        assert.equal(fields.gender, '남성');
    });
});

describe('extractReferral: edge cases', () => {
    it('leaves a field empty when its cell is blank instead of taking the next label', () => {
        const { fields, needsCheck } = fromText('| 성명 |  | 연락처 | 010-1111-2222 |');
        assert.equal(fields.name, undefined);
        assert.equal(fields.phone, '010-1111-2222');
        assert.ok(needsCheck.includes('name'));
    });

    it('keeps the requester and guardian numbers out of the client phone', () => {
        const { fields } = fromText('의뢰자 연락처: 031-111-2222\n보호자 연락처: 010-5555-6666\n대상자 연락처: 010-3333-4444');
        assert.equal(fields.phone, '010-3333-4444');
        assert.equal(fields.requesterPhone, '031-111-2222');
    });

    it('uses a stated age when there is no birth date', () => {
        assert.equal(fromText('| 나이 | 34세 |').fields.age, 34);
    });

    it('falls back to the mail date for the referral date', () => {
        const { fields, evidence } = fromText('성명: 홍길동');
        assert.equal(fields.requestDate, '2026-11-30');
        assert.equal(evidence.requestDate.source, 'mail');
    });

    it('prefers the first document that has a value', () => {
        const result = extractReferral({
            documents: [{ source: 'attachment-1.pdf', text: '성명: 홍길동' }, { source: 'body', text: '성명: 김철수\n연락처: 010-2222-3333' }],
            receivedAt: RECEIVED_AT,
        });
        assert.equal(result.fields.name, '홍길동');
        assert.equal(result.fields.phone, '010-2222-3333');
        assert.equal(result.evidence.phone.source, 'body');
    });

    it('lists what it could not find', () => {
        assert.deepEqual(fromText('관계없는 메일입니다.').needsCheck, ['name', 'phone', 'age', 'gender', 'address', 'agency', 'reason']);
    });
});

describe('extractReferral: evidence narrowing', () => {
    it('narrows each field evidence to its matched label-value span on a single-line PDF paragraph', () => {
        const singleLinePdf = [
            '# 의뢰서 (테스트용)',
            '',
            '아래 내용은 테스트용 가짜 정보입니다. 성명: 홍길동 생년월일: 1990-01-01 연락처: 010-0000-0000 주소: 경기도 이천시 테스트로 123 의뢰기관: 테스트보건소 의뢰사유: 우울감 지속으로 인한 상담 의뢰 담당자: 김테스트 의뢰일: 2026-12-05',
        ].join('\n');
        const { evidence } = fromText(singleLinePdf, '테스트-의뢰서.pdf');

        assert.deepEqual(evidence.name, { source: '테스트-의뢰서.pdf', text: '성명: 홍길동' });
        assert.deepEqual(evidence.birthDate, { source: '테스트-의뢰서.pdf', text: '생년월일: 1990-01-01' });
        assert.deepEqual(evidence.age, evidence.birthDate);
        assert.deepEqual(evidence.phone, { source: '테스트-의뢰서.pdf', text: '연락처: 010-0000-0000' });
        assert.deepEqual(evidence.address, { source: '테스트-의뢰서.pdf', text: '주소: 경기도 이천시 테스트로 123' });
        assert.deepEqual(evidence.agency, { source: '테스트-의뢰서.pdf', text: '의뢰기관: 테스트보건소' });
        assert.deepEqual(evidence.reason, { source: '테스트-의뢰서.pdf', text: '의뢰사유: 우울감 지속으로 인한 상담' });
        assert.deepEqual(evidence.requesterName, { source: '테스트-의뢰서.pdf', text: '의뢰 담당자: 김테스트' });
        assert.deepEqual(evidence.requestDate, { source: '테스트-의뢰서.pdf', text: '의뢰일: 2026-12-05' });

        for (const entry of Object.values(evidence)) {
            assert.ok(entry.text.length <= 30, `expected <= 30 chars, got ${entry.text.length}: ${entry.text}`);
            assert.equal(entry.text.includes('아래 내용은'), false);
        }
    });

    it('keeps short table row and multi-line evidence while narrowing wide table rows and isolating masked RRNs', () => {
        const tableResult = fromText(PDF_TABLE);
        assert.equal(tableResult.evidence.name.text, '| 성명 | 홍길동 | 성별 | 남 |');
        assert.equal(tableResult.evidence.address.text, '| 주소 | 경기도 | 이천시 부발읍 | 경충대로 1 |');
        assert.equal(tableResult.evidence.reason.text, '| 의뢰사유 자살 | 시도 후 | 귀가 조치, | 우울감 호소 |');

        const wideTable = '| 성명 | 홍길동 | 생년월일 | 1990-01-01 | 연락처 | 010-0000-0000 | 주소 | 경기도 이천시 테스트로 123 | 의뢰기관 | 테스트보건소 |';
        const wideResult = fromText(wideTable);
        assert.equal(wideResult.evidence.name.text, '| 성명 | 홍길동 |');
        assert.equal(wideResult.evidence.address.text, '| 주소 | 경기도 이천시 테스트로 123 |');

        const hwpResult = fromText('의뢰사유\n수면 곤란,\n우울감 호소\n비고 가가가', 'attachment-1.hwp');
        assert.equal(hwpResult.evidence.reason.text, '의뢰사유\n수면 곤란,\n우울감 호소');

        const rrnParagraph = fromText('성명: 홍길동 주민등록번호: 850312-2345678 연락처: 010-1234-5678');
        assert.equal(rrnParagraph.evidence.name.text, '성명: 홍길동');
        assert.equal(rrnParagraph.evidence.birthDate.text, '주민등록번호: 850312-*******');
        assert.equal(rrnParagraph.evidence.phone.text, '연락처: 010-1234-5678');
        assert.equal(JSON.stringify(rrnParagraph).includes('2345678'), false);
    });
});

describe('classifyReferralPath', () => {
    it('maps agency names to the ledger referral paths', () => {
        assert.equal(classifyReferralPath('이천시 보건소'), '보건소');
        assert.equal(classifyReferralPath('하은정신건강의학과의원'), '의료기관');
        assert.equal(classifyReferralPath('부발읍 행정복지센터'), '읍면동 행정복지센터');
        assert.equal(classifyReferralPath('이천소방서'), '소방');
        assert.equal(classifyReferralPath('이천시청 복지정책과'), '이천시청');
        assert.equal(classifyReferralPath('사랑나눔'), '의뢰기관');
        assert.equal(classifyReferralPath(undefined), undefined);
    });
});
