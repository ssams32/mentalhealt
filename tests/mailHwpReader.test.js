import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHwp, readHwpx } from '../server/mail-intake/hwpReader.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mail-intake');
const load = (name) => fs.readFileSync(path.join(fixtures, name));

describe('readHwp (HWP 5.0)', () => {
    for (const name of ['referral-form.hwp', 'referral-form-uncompressed.hwp']) {
        it(`reads paragraph text from ${name}`, () => {
            const doc = readHwp(load(name));
            assert.equal(doc.locked, false);
            const lines = doc.sections[0].split('\n');
            assert.ok(lines.includes('성명'));
            assert.ok(lines.includes('홍길동'));
            assert.ok(lines.includes('연락처\t010-1234-5678'), 'tab kept, its control payload dropped');
            assert.ok(lines.includes('경기도 이천시 중리천로 1'));
            assert.ok(lines.includes('수면 곤란, 우울감 호소'), 'line break inside a paragraph');
            assert.ok(lines.some(line => line.startsWith('비고 가가') && line.length === 2103), 'long record with extended size');
        });
    }

    it('reports a password-protected HWP as locked without reading it', () => {
        assert.deepEqual(readHwp(load('locked.hwp')), { sections: [], locked: true, reason: 'HWP_PASSWORD_PROTECTED' });
    });

    it('reports a distribution-only HWP as locked', () => {
        assert.deepEqual(readHwp(load('distribution.hwp')), { sections: [], locked: true, reason: 'HWP_DISTRIBUTION_DOCUMENT' });
    });

    it('decrypts a password-protected HWP with the first matching candidate', () => {
        const doc = readHwp(load('referral-form-encrypted.hwp'), {
            passwords: [{ value: '0000', source: 'subject' }, { value: '1234', source: 'body' }],
        });
        assert.equal(doc.locked, false);
        assert.equal(doc.passwordSource, 'body');
        assert.match(doc.sections[0], /홍길동/);
        assert.equal(JSON.stringify(doc).includes('1234'), false);
    });

    it('reports a password-protected HWP as locked when no candidate matches', () => {
        const doc = readHwp(load('referral-form-encrypted.hwp'), {
            passwords: [{ value: '0000', source: 'subject' }],
        });
        assert.deepEqual(doc, { sections: [], locked: true, reason: 'HWP_PASSWORD_PROTECTED' });
    });

    it('throws on a file that is not HWP', () => {
        assert.throws(() => readHwp(Buffer.from('not an hwp file')));
    });
});

describe('readHwpx', () => {
    it('reads sections in numeric order with tabs, line breaks and entities', () => {
        const doc = readHwpx(load('referral-form.hwpx'));
        assert.equal(doc.locked, false);
        assert.equal(doc.sections.length, 11);
        assert.equal(doc.sections[10], '구역10');
        const lines = doc.sections[0].split('\n');
        assert.deepEqual(lines, [
            '정신건강 의뢰서',
            '성명홍길동',
            '연락처\t010-1234-5678',
            '의뢰기관 이천 A&B 복지센터 <협력>',
            '의뢰사유',
            '수면 곤란',
        ]);
    });

    it('reports an encrypted HWPX as locked', () => {
        assert.deepEqual(readHwpx(load('locked.hwpx')), { sections: [], locked: true, reason: 'HWPX_ENCRYPTED' });
    });

    it('decrypts an encrypted HWPX with the first matching candidate', () => {
        const doc = readHwpx(load('referral-form-encrypted.hwpx'), {
            passwords: [{ value: '0000', source: 'subject' }, { value: '1234', source: 'filename' }],
        });
        assert.equal(doc.locked, false);
        assert.equal(doc.passwordSource, 'filename');
        assert.match(doc.sections[0], /홍길동/);
        assert.equal(JSON.stringify(doc).includes('1234'), false);
    });

    it('reports an encrypted HWPX as locked when no candidate matches', () => {
        const doc = readHwpx(load('referral-form-encrypted.hwpx'), {
            passwords: [{ value: '0000', source: 'subject' }],
        });
        assert.deepEqual(doc, { sections: [], locked: true, reason: 'HWPX_ENCRYPTED' });
    });
});
