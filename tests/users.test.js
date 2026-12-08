// 교직원 가입 승인 흐름과 신분 변경
// 계정 상태: 교직원 가입 PENDING → 담당자 승인 ACTIVE / 거절 REJECTED
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

const staffSignup = { email: 'prof@campus.test', name: '최교수', memberNo: '20001', password: 'abcd1234', role: 'STAFF', department: '컴퓨터공학과' };

async function signupStaff(f) {
  const res = await f.request('/api/auth/signup', { method: 'POST', body: staffSignup });
  assert.equal(res.status, 201);
  return res.data;
}
const loginAs = (f, password = staffSignup.password) =>
  f.request('/api/auth/login', { method: 'POST', body: { email: staffSignup.email, password } });

test('U01 교직원 가입: 승인 대기(PENDING) 상태로 생성되고 승인 전에는 로그인 403', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  assert.deepEqual([user.role, user.status], ['STAFF', 'PENDING']);
  const res = await loginAs(f);
  assert.equal(res.status, 403);
  assert.equal(res.data.code, 'ACCOUNT_PENDING');
  assert.equal((await loginAs(f, 'wrong-pass1')).data.code, 'INVALID_CREDENTIALS', '비밀번호가 틀리면 계정 상태를 알려 주지 않음');
});

test('U02 담당자 승인 → ACTIVE, 로그인 후 교직원 규칙(시간 제한 없음·교직원 전용 강의실) 적용', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  const pending = await f.request('/api/manage/users?status=PENDING', { token: f.tokens.manager });
  assert.deepEqual(pending.data.map(u => u.email), [staffSignup.email]);
  const approved = await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.manager, method: 'POST' });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.status, 'ACTIVE');
  assert.equal(approved.data.reviewedBy, '시설 담당자');
  const login = await loginAs(f);
  assert.equal(login.status, 200);
  const res = await f.request('/api/reservations', { token: login.data.accessToken, method: 'POST',
    body: f.reservation({ roomId: 10, startHour: 9, endHour: 15 }) });
  assert.equal(res.status, 201, '교직원 전용 강의실, 6시간');
});

test('U03 담당자 거절 → REJECTED, 로그인 시 거절 사유 안내, 이후 승인 불가(종료 상태)', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  const rejected = await f.request(`/api/users/${user.id}/reject`, { token: f.tokens.manager, method: 'POST', body: { reason: '교직원 명단에서 확인되지 않음' } });
  assert.equal(rejected.data.status, 'REJECTED');
  const login = await loginAs(f);
  assert.equal(login.data.code, 'ACCOUNT_REJECTED');
  assert.match(login.data.message, /교직원 명단에서 확인되지 않음/);
  assert.equal((await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.manager, method: 'POST' })).status, 409);
});

test('U07 거절된 교직원 이메일은 다시 가입할 수 있고, 새 정보로 승인 대기부터 다시 시작', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  await f.request(`/api/users/${user.id}/reject`, { token: f.tokens.manager, method: 'POST', body: { reason: '소속 확인 불가' } });
  const again = await f.request('/api/auth/signup', { method: 'POST', body: { ...staffSignup, password: 'retry1234', department: '컴퓨터공학부' } });
  assert.equal(again.status, 201);
  assert.deepEqual([again.data.id, again.data.status, again.data.department], [user.id, 'PENDING', '컴퓨터공학부']);
  const row = f.db.prepare('SELECT review_reason, reviewed_by FROM users WHERE id = ?').get(user.id);
  assert.deepEqual([row.review_reason, row.reviewed_by], [null, null], '이전 심사 기록 초기화');
  assert.equal((await loginAs(f, 'retry1234')).data.code, 'ACCOUNT_PENDING');
  await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.manager, method: 'POST' });
  assert.equal((await loginAs(f, 'retry1234')).status, 200);
  assert.equal((await loginAs(f)).status, 401, '예전 비밀번호는 무효');
  assert.equal((await f.request('/api/auth/signup', { method: 'POST', body: staffSignup })).data.code, 'EMAIL_TAKEN', '활성 계정 이메일은 여전히 409');
});

test('U08 거절된 이메일로 학생 재가입도 가능', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  await f.request(`/api/users/${user.id}/reject`, { token: f.tokens.manager, method: 'POST', body: { reason: '교직원 아님' } });
  const again = await f.request('/api/auth/signup', { method: 'POST', body: { email: staffSignup.email, name: '최학생', memberNo: '202611111', password: 'retry1234' } });
  assert.deepEqual([again.data.role, again.data.status], ['STUDENT', 'ACTIVE']);
  assert.equal((await loginAs(f, 'retry1234')).status, 200);
});

test('U04 권한: 학생·교직원은 회원 승인·신분 변경 403, 중복 승인 409, 담당자 계정은 변경 불가', async t => {
  const f = await fixture(t);
  const user = await signupStaff(f);
  assert.equal((await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.student1, method: 'POST' })).status, 403);
  assert.equal((await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.staff, method: 'POST' })).status, 403);
  assert.equal((await f.request('/api/manage/users', { token: f.tokens.student1 })).status, 403);
  assert.equal((await f.request('/api/users/3/role', { token: f.tokens.student1, method: 'PATCH', body: { role: 'STAFF', memberNo: '20002' } })).status, 403, '학생이 스스로 교직원으로 변경 불가');
  assert.equal((await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.manager, method: 'POST' })).status, 200);
  assert.equal((await f.request(`/api/users/${user.id}/approve`, { token: f.tokens.manager, method: 'POST' })).status, 409);
  assert.equal((await f.request('/api/users/1/role', { token: f.tokens.manager, method: 'PATCH', body: { role: 'STUDENT', memberNo: '202611112' } })).status, 403);
  assert.equal(f.db.prepare("SELECT role FROM users WHERE id = 3").get().role, 'STUDENT');
});

test('U05 신분 변경: 담당자가 학생→교직원으로 바꾸면 즉시 교직원 규칙 적용', async t => {
  const f = await fixture(t);
  assert.equal((await f.apply('student1', { startHour: 9, endHour: 14 })).data.code, 'HOURS_LIMIT_EXCEEDED');
  const role = body => f.request('/api/users/3/role', { token: f.tokens.manager, method: 'PATCH', body });
  assert.equal((await role({ role: 'STAFF' })).status, 400, '새 사번 필수');
  assert.equal((await role({ role: 'STAFF', memberNo: '202600001' })).status, 400, '교직원은 사번 5자리');
  assert.equal((await role({ role: 'STAFF', memberNo: '10001' })).data.code, 'MEMBER_NO_TAKEN', '다른 회원의 사번');
  const res = await role({ role: 'STAFF', memberNo: '20002' });
  assert.deepEqual([res.data.role, res.data.memberNo], ['STAFF', '20002']);
  assert.equal((await f.apply('student1', { startHour: 9, endHour: 14 })).status, 201, '같은 토큰이라도 역할은 DB에서 다시 읽음');
});

test('U06 신분 변경: 교직원 전용 강의실에 예정 예약이 있으면 학생으로 변경 불가 409', async t => {
  const f = await fixture(t);
  await f.apply('staff', { roomId: 10 });
  const res = await f.request('/api/users/2/role', { token: f.tokens.manager, method: 'PATCH', body: { role: 'STUDENT', memberNo: '202611113' } });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'ROLE_CONFLICT');
  assert.equal(f.db.prepare('SELECT role FROM users WHERE id = 2').get().role, 'STAFF');
});
