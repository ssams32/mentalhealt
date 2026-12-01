import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findPasswordCandidates, MAX_PASSWORD_CANDIDATES } from '../server/mail-intake/passwordCandidates.js';

const values = (list) => list.map(c => c.value);

describe('findPasswordCandidates', () => {
    it('reads a password written after a Korean keyword in the body', () => {
        const list = findPasswordCandidates({ subject: '의뢰서 송부', body: '첨부 확인 부탁드립니다.\n비밀번호 : 900101', fileNames: ['의뢰서.pdf'] });
        assert.deepEqual(list[0], { value: '900101', source: 'body' });
    });

    it('understands common ways of writing it', () => {
        assert.equal(findPasswordCandidates({ body: '암호는 1234입니다.' })[0].value, '1234');
        assert.equal(findPasswordCandidates({ body: '비번: a1b2c3.' })[0].value, 'a1b2c3');
        assert.equal(findPasswordCandidates({ body: 'Password: Abc!2345' })[0].value, 'Abc!2345');
        assert.equal(findPasswordCandidates({ body: '패스워드 "q1w2e3r4"' })[0].value, 'q1w2e3r4');
    });

    it('finds a password in the subject and marks where it came from', () => {
        assert.deepEqual(findPasswordCandidates({ subject: '[의뢰] 대상자 의뢰 (PW: ab12cd)', body: '' })[0], { value: 'ab12cd', source: 'subject' });
    });

    it('offers digits from an attachment name as a fallback', () => {
        const list = findPasswordCandidates({ subject: '', body: '', fileNames: ['홍길동_900101.pdf'] });
        assert.deepEqual(list, [{ value: '900101', source: 'filename' }]);
    });

    it('turns a written date into the forms people use as passwords', () => {
        assert.deepEqual(values(findPasswordCandidates({ body: '생년월일 1990-01-01' })), ['19900101', '900101', '1990']);
        assert.deepEqual(values(findPasswordCandidates({ body: '생일 90.01.01' })), ['19900101', '900101']);
    });

    it('does not mistake a hint for the password', () => {
        assert.deepEqual(findPasswordCandidates({ body: '비밀번호는 대상자 생년월일 6자리입니다.' }), []);
    });

    it('does not read a keyword inside an English word', () => {
        assert.deepEqual(values(findPasswordCandidates({ body: 'upward 5' })), []);
    });

    it('tries keyword matches before plain numbers and lists each value once', () => {
        const list = findPasswordCandidates({ subject: '접수 2026', body: '연락 2026\n비밀번호 7788', fileNames: ['7788.pdf'] });
        assert.deepEqual(values(list), ['7788', '2026']);
    });

    it('stops at the candidate limit', () => {
        const body = Array.from({ length: 80 }, (_, i) => String(10000 + i)).join(' ');
        assert.equal(findPasswordCandidates({ body }).length, MAX_PASSWORD_CANDIDATES);
    });
});
