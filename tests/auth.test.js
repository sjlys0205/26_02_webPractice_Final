// 회원가입·로그인·인증 검사
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

test('A01 회원가입: 학생 역할로 생성되고 비밀번호는 해시로 저장된다', async t => {
  const f = await fixture(t);
  const res = await f.request('/api/auth/signup', { method: 'POST', body: { email: 'New@Campus.test', name: '신입생', memberNo: '202612345', password: 'abcd1234' } });
  assert.equal(res.status, 201);
  assert.deepEqual({ email: res.data.email, role: res.data.role, memberNo: res.data.memberNo }, { email: 'new@campus.test', role: 'STUDENT', memberNo: '202612345' });
  assert.equal(res.data.password_hash, undefined, '응답에 해시를 노출하지 않음');
  const row = f.db.prepare('SELECT * FROM users WHERE email = ?').get('new@campus.test');
  assert.notEqual(row.password_hash, 'abcd1234');
  assert.match(row.password_hash, /^[0-9a-f]{128}$/);
  const login = await f.request('/api/auth/login', { method: 'POST', body: { email: 'new@campus.test', password: 'abcd1234' } });
  assert.equal(login.status, 200);
  assert.ok(login.data.accessToken);
});

test('A02 회원가입: 담당자 신분 400, 교직원 소속 필수, 학번 9자리·사번 5자리, 중복 이메일·학번 409, 약한 비밀번호 400', async t => {
  const f = await fixture(t);
  const signup = body => f.request('/api/auth/signup', { method: 'POST', body: { email: 'x@campus.test', name: 'x', memberNo: '202699999', password: 'abcd1234', ...body } });
  const before = f.count('SELECT COUNT(*) AS n FROM users');
  assert.equal((await signup({ role: 'MANAGER' })).status, 400);
  assert.equal((await signup({ role: 'STAFF', memberNo: '20001' })).status, 400, '교직원 소속 없음');
  assert.equal((await signup({ memberNo: '12345' })).status, 400, '학생인데 5자리');
  assert.equal((await signup({ role: 'STAFF', department: '학과', memberNo: '202699999' })).status, 400, '교직원인데 9자리');
  assert.equal((await signup({ memberNo: undefined })).status, 400, '학번 누락');
  const dup = await signup({ email: 'student1@campus.test' });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'EMAIL_TAKEN');
  assert.equal((await signup({ memberNo: '202600001' })).data.code, 'MEMBER_NO_TAKEN', '이미 가입된 학번');
  assert.equal((await signup({ password: 'abcdefgh' })).status, 400);
  assert.equal(f.count('SELECT COUNT(*) AS n FROM users'), before, '실패한 가입은 저장되지 않음');
});

test('A03 로그인 실패 401, 토큰 없음·위조 토큰 401', async t => {
  const f = await fixture(t);
  const wrong = await f.request('/api/auth/login', { method: 'POST', body: { email: 'student1@campus.test', password: 'wrong-pass1' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.code, 'INVALID_CREDENTIALS');
  const none = await f.request('/api/reservations', { method: 'POST', body: f.reservation() });
  assert.equal(none.status, 401);
  const forged = await f.request('/api/me', { token: f.tokens.student1.slice(0, -2) + 'xx' });
  assert.equal(forged.status, 401);
  assert.equal(f.count(), 0);
});

test('A04 대시보드·정책·강의실 목록은 로그인 없이 조회 가능하고 신청자 개인정보가 없다', async t => {
  const f = await fixture(t);
  const created = await f.apply('student1');
  await f.act('manager', created.data.id, 'approve');
  const dash = await f.request('/api/dashboard?date=2026-12-11');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.weekday, '금');
  assert.equal(dash.data.blocks.length, 1);
  assert.equal(dash.data.blocks[0].title, '캡스톤 회의');
  assert.equal(dash.data.blocks[0].userName, undefined);
  assert.equal(dash.data.blocks[0].userId, undefined);
  assert.equal((await f.request('/api/policies')).status, 200);
  assert.equal((await f.request('/api/rooms')).status, 200);
});
