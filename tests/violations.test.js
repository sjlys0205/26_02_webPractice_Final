// 이용 상태(취소 요청·승인 취소·No-Show)와 이용규칙 위반 이력, 마이페이지
// 기준 시각: 2026-12-10(목) 10:30 KST
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, PASSWORD } from './helpers.js';

const TODAY = '2026-12-10';

/** student1의 승인된 예약 하나 만들기 */
async function approved(f, overrides = {}, who = 'student1') {
  const created = await f.apply(who, overrides);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal((await f.act('manager', created.data.id, 'approve')).status, 200);
  return created.data.id;
}
const violationsOf = (f, who) => f.request('/api/me/violations', { token: f.tokens[who] });
const record = (f, id, body, who = 'manager') => f.request(`/api/reservations/${id}/violations`, { token: f.tokens[who], method: 'POST', body });

// ── 취소 요청 → 승인 취소 / 반려 ─────────────────────────────────
test('V01 취소 요청: 담당자가 승인 취소하면 REVOKED·자리 반환, 반려하면 다시 APPROVED', async t => {
  const f = await fixture(t);
  const a = await approved(f);
  assert.equal((await f.act('student1', a, 'cancel')).data.status, 'CANCEL_REQUESTED');
  const res = await f.act('manager', a, 'cancel-approve', { sameDayViolation: false });
  assert.equal(res.data.reservation.status, 'REVOKED');
  assert.equal(res.data.violation, null);
  assert.equal((await f.apply('student2')).status, 201, '승인 취소된 자리는 다시 신청 가능');

  const b = await approved(f, { roomId: 4 });
  await f.act('student1', b, 'cancel');
  const denied = await f.act('manager', b, 'cancel-deny', { reason: '행사 준비로 변경 불가' });
  assert.equal(denied.data.status, 'APPROVED');
  const history = await f.request(`/api/reservations/${b}/history`, { token: f.tokens.student1 });
  assert.deepEqual(history.data.map(h => h.action), ['APPLY', 'APPROVE', 'CANCEL_REQUEST', 'CANCEL_DENY']);
});

test('V02 취소 요청 중에는 자리가 유지되고, 중복 요청 409, 이용자는 승인 취소·반려 불가 403', async t => {
  const f = await fixture(t);
  const a = await approved(f);
  await f.act('student1', a, 'cancel');
  assert.equal((await f.apply('student2', { startHour: 11, endHour: 12 })).data.code, 'SLOT_TAKEN');
  assert.equal((await f.act('student1', a, 'cancel')).status, 409);
  assert.equal((await f.act('student1', a, 'cancel-approve', { sameDayViolation: false })).status, 403);
  assert.equal((await f.act('staff', a, 'cancel-deny', { reason: '반려 시도' })).status, 403);
  assert.equal((await f.act('manager', a, 'cancel-approve', {})).status, 400, 'sameDayViolation 필수');
  assert.equal(f.row(a).status, 'CANCEL_REQUESTED');
});

// ── 당일 취소 위반 ────────────────────────────────────────────
test('V03 당일 취소: 이용 당일 취소 요청을 승인하면서 위반 기록, 당일이 아니면 전체 거절(롤백)', async t => {
  const f = await fixture(t);
  const sameDay = await approved(f, { date: TODAY, startHour: 13, endHour: 14 });
  await f.act('student1', sameDay, 'cancel');
  const list = await f.request('/api/reservations?status=CANCEL_REQUESTED', { token: f.tokens.manager });
  assert.equal(list.data[0].sameDayCancel, true, '담당자 화면에 당일 취소 요청 표시');
  const res = await f.act('manager', sameDay, 'cancel-approve', { sameDayViolation: true });
  assert.equal(res.status, 200);
  assert.equal(res.data.violation.type, 'SAME_DAY_CANCEL');

  const notSameDay = await approved(f, { roomId: 4 }); // 내일 예약을 오늘 취소 요청
  await f.act('student1', notSameDay, 'cancel');
  const refused = await f.act('manager', notSameDay, 'cancel-approve', { sameDayViolation: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'VIOLATION_NOT_APPLICABLE');
  assert.equal(f.row(notSameDay).status, 'CANCEL_REQUESTED', '위반 기록이 실패하면 승인 취소도 되돌림');
  assert.equal(f.count('SELECT COUNT(*) AS n FROM violations'), 1);
});

// ── No-Show ─────────────────────────────────────────────────
test('V04 No-Show: 시작 전 409, 시작 후 NO_SHOW + 노쇼 위반 자동 기록, 두 번째 처리 409', async t => {
  const f = await fixture(t);
  const a = await approved(f, { date: TODAY, startHour: 11, endHour: 13 });
  assert.equal((await f.act('manager', a, 'no-show', {})).data.code, 'NOT_STARTED');
  f.setNow('2026-12-10T11:15:00+09:00'); // 자동 예약부도(11:20) 전
  assert.equal((await f.act('student1', a, 'no-show', {})).status, 403);
  const res = await f.act('manager', a, 'no-show', { description: '11:20까지 입실하지 않음' });
  assert.equal(res.status, 200);
  assert.equal(res.data.reservation.status, 'NO_SHOW');
  assert.equal(res.data.violation.type, 'NO_SHOW');
  assert.equal((await f.act('manager', a, 'no-show', {})).status, 409);
  assert.equal((await record(f, a, { type: 'NO_SHOW' })).data.code, 'DUPLICATE_VIOLATION');
  const mine = await violationsOf(f, 'student1');
  assert.equal(mine.data.violations.length, 1);
  assert.equal(mine.data.violations[0].description, '11:20까지 입실하지 않음');
});

test('V05 No-Show 처리 도중 오류: 위반 저장 실패 시 상태 변경도 롤백', async t => {
  const failOnViolation = repo => ({ ...repo, insertViolation() { throw new Error('주입된 저장 오류(위반)'); } });
  const f = await fixture(t, { wrapRepo: failOnViolation });
  const a = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  f.setNow('2026-12-10T11:15:00+09:00');
  await f.request('/api/health');                  // 자동 이용 완료를 먼저 반영
  const before = f.snapshot();
  assert.equal((await f.act('manager', a, 'no-show', {})).status, 500);
  assert.equal(f.snapshot(), before);
  assert.equal(f.row(a).status, 'COMPLETED', '이용 완료 상태 유지');
});

// ── 담당자의 위반 입력 ────────────────────────────────────────
test('V06 위반 입력: 정리 미흡은 이용 시작 후만, 기타는 내용 필수, 중복 409, 이용자는 입력 불가 403', async t => {
  const f = await fixture(t);
  const used = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  const future = await approved(f, { startHour: 15, endHour: 16 });
  assert.equal((await record(f, used, { type: 'POOR_CLEANUP' })).data.code, 'VIOLATION_NOT_APPLICABLE', '아직 시작 전');
  // 일반 강의실 학생 예약 → 시작 5분 후 자동 이용 완료 (다음 요청에서 처리)
  f.setNow('2026-12-10T12:10:00+09:00');
  assert.equal((await record(f, used, { type: 'POOR_CLEANUP' }, 'student2')).status, 403);
  const ok = await record(f, used, { type: 'POOR_CLEANUP', description: '책상 정리 안 됨, 쓰레기 방치' });
  assert.equal(ok.status, 201);
  assert.equal((await record(f, used, { type: 'POOR_CLEANUP' })).data.code, 'DUPLICATE_VIOLATION');
  assert.equal((await record(f, used, { type: 'OTHER' })).status, 400, '기타는 내용 필수');
  assert.equal((await record(f, used, { type: 'OTHER', description: '음식물 반입' })).status, 201);
  assert.equal((await record(f, future, { type: 'POOR_CLEANUP' })).status, 409);
  assert.equal((await record(f, used, { type: 'LATE' })).status, 400);
  const pending = await f.apply('student2', { roomId: 5 });
  assert.equal((await record(f, pending.data.id, { type: 'OTHER', description: '승인 전' })).status, 409);
});

// ── 마이페이지: 위반 이력·제재 여부 ─────────────────────────────
test('V07 마이페이지: 본인 위반 이력과 제재 적용 여부, 철회된 위반은 집계 제외, 다른 사람 이력 비공개', async t => {
  const f = await fixture(t);
  const a = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  // 일반 강의실 학생 예약 → 시작 5분 후 자동 이용 완료 (다음 요청에서 처리)
  f.setNow('2026-12-10T12:10:00+09:00');
  const v1 = (await record(f, a, { type: 'POOR_CLEANUP' })).data;
  await record(f, a, { type: 'OTHER', description: '빔프로젝터 미반납' });

  const mine = await violationsOf(f, 'student1');
  assert.equal(mine.data.violations.length, 2);
  assert.equal(mine.data.sanction.applied, true, '노쇼 외 통합 2회 → 7일 예약 제한');
  assert.equal(mine.data.sanction.counts.GENERAL.count, 2);
  assert.equal((await violationsOf(f, 'student2')).data.violations.length, 0, '다른 이용자의 위반은 보이지 않음');
  assert.equal((await f.request('/api/manage/violations', { token: f.tokens.student1 })).status, 403);

  assert.equal((await f.request(`/api/violations/${v1.id}/void`, { token: f.tokens.student1, method: 'POST', body: { reason: '철회 요청' } })).status, 403);
  const voided = await f.request(`/api/violations/${v1.id}/void`, { token: f.tokens.manager, method: 'POST', body: { reason: '확인 결과 다른 이용자 사용분' } });
  assert.equal(voided.data.status, 'VOIDED');
  assert.equal((await f.request(`/api/violations/${v1.id}/void`, { token: f.tokens.manager, method: 'POST', body: { reason: '다시 철회' } })).status, 409);
  const after = await violationsOf(f, 'student1');
  assert.equal(after.data.violations.length, 2, '철회해도 이력은 남음');
  assert.equal(after.data.sanction.counts.GENERAL.count, 1, '제재 집계에서는 제외');
  assert.equal(after.data.sanction.applied, false, '2회 단계 제재(7일 제한) 해제');
  assert.equal(after.data.sanction.kind, 'WARNING');
  assert.equal((await record(f, a, { type: 'POOR_CLEANUP' })).status, 201, '철회한 유형은 다시 기록 가능');
});

// ── 마이페이지: 계정 정보 변경 ─────────────────────────────────
test('V08 마이페이지: 소속·비밀번호만 변경(현재 비밀번호 확인), 이름·학번·신분·이메일은 변경 불가', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/me', { token: f.tokens.student1, method: 'PATCH', body: { name: '이학생2' } })).status, 400, '이름 변경 불가');
  assert.equal((await f.request('/api/me', { token: f.tokens.student1, method: 'PATCH', body: { memberNo: '202600099' } })).status, 400, '학번 변경 불가');
  assert.equal(f.db.prepare('SELECT name FROM users WHERE id = 3').get().name, '이학생');
  assert.equal((await f.request('/api/me', { token: f.tokens.staff, method: 'PATCH', body: { department: '컴퓨터공학과' } })).data.department, '컴퓨터공학과');
  assert.equal((await f.request('/api/me', { token: f.tokens.student1, method: 'PATCH', body: { role: 'STAFF' } })).status, 400);
  assert.equal((await f.request('/api/me', { token: f.tokens.student1, method: 'PATCH', body: { email: 'x@x.test' } })).status, 400);
  assert.equal((await f.request('/api/me', { token: f.tokens.staff, method: 'PATCH', body: { department: '' } })).status, 400, '교직원 소속 필수');

  const change = body => f.request('/api/me/password', { token: f.tokens.student1, method: 'POST', body });
  assert.equal((await change({ currentPassword: 'wrong-pass1', newPassword: 'newpass123' })).data.code, 'WRONG_PASSWORD');
  assert.equal((await change({ currentPassword: PASSWORD, newPassword: 'short1' })).status, 400);
  assert.equal((await change({ currentPassword: PASSWORD, newPassword: 'newpass123' })).status, 204);
  const login = pw => f.request('/api/auth/login', { method: 'POST', body: { email: 'student1@campus.test', password: pw } });
  assert.equal((await login(PASSWORD)).status, 401);
  assert.equal((await login('newpass123')).status, 200);
});
