// 데이터 일관성: 여러 데이터를 함께 바꾸는 작업이 중간에 실패하면 전부 되돌아가는지 확인합니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TOMORROW } from './helpers.js';

/** 지정한 이력 action을 저장하는 순간 오류를 던지도록 저장소를 감쌉니다. */
const failOnHistory = action => repo => ({
  ...repo,
  addHistory(entry) {
    if (entry.action === action) throw new Error(`주입된 저장 오류(${action})`);
    return repo.addHistory(entry);
  },
});

test('C01 승인 도중 오류: 자동 거절 이력 저장에서 실패하면 승인·자동 거절 모두 롤백', async t => {
  const f = await fixture(t, { wrapRepo: failOnHistory('AUTO_REJECT') });
  const a = await f.apply('student1', { startHour: 10, endHour: 12 });
  const b = await f.apply('student2', { startHour: 11, endHour: 13 });
  const before = f.snapshot();
  const res = await f.act('manager', a.data.id, 'approve');
  assert.equal(res.status, 500);
  assert.equal(res.data.code, 'INTERNAL_ERROR');
  assert.equal(f.snapshot(), before, '예약 2건·이력 모두 그대로');
  assert.equal(f.row(a.data.id).status, 'PENDING');
  assert.equal(f.row(b.data.id).status, 'PENDING');
});

test('C02 신청 도중 오류: 이력 저장 실패 시 예약 행도 남지 않음', async t => {
  const f = await fixture(t, { wrapRepo: failOnHistory('APPLY') });
  const res = await f.apply('student1');
  assert.equal(res.status, 500);
  assert.equal(f.count(), 0);
  assert.equal(f.count('SELECT COUNT(*) AS n FROM reservation_history'), 0);
});

test('C03 강의실 비활성화: 삭제 대신 비활성화, 예정 대기→거절·승인→승인 취소를 한 번에 처리하고 과거 기록은 보존', async t => {
  const f = await fixture(t);
  const pending = await f.apply('student1', { startHour: 9, endHour: 10 });
  const approved = await f.apply('student2', { startHour: 13, endHour: 14 });
  await f.act('manager', approved.data.id, 'approve');
  const other = await f.apply('staff', { roomId: 4 });

  const res = await f.request('/api/rooms/3/deactivate', { token: f.tokens.manager, method: 'POST', body: { reason: '천장 누수 공사' } });
  assert.equal(res.status, 200);
  assert.equal(res.data.room.isActive, false);
  assert.equal(f.row(pending.data.id).status, 'REJECTED');
  assert.equal(f.row(approved.data.id).status, 'REVOKED');
  assert.match(f.row(approved.data.id).reject_reason, /천장 누수 공사/);
  assert.equal(f.row(other.data.id).status, 'PENDING', '다른 강의실은 영향 없음');
  assert.ok(f.db.prepare('SELECT 1 FROM rooms WHERE id = 3').get(), '행은 삭제되지 않음');
  assert.equal((await f.apply('staff', { startHour: 15, endHour: 16 })).data.code, 'ROOM_INACTIVE');
  const dash = await f.request(`/api/dashboard?date=${TOMORROW}`);
  assert.ok(!dash.data.rooms.some(r => r.id === 3), '대시보드에서 제외');
});

test('C04 강의실 비활성화 도중 오류: 강의실 상태와 예약 모두 롤백', async t => {
  const f = await fixture(t, { wrapRepo: failOnHistory('ROOM_CLOSED') });
  await f.apply('student1');
  const before = f.snapshot();
  const res = await f.request('/api/rooms/3/deactivate', { token: f.tokens.manager, method: 'POST', body: { reason: '천장 누수 공사' } });
  assert.equal(res.status, 500);
  assert.equal(f.snapshot(), before);
});

test('C05 DB 최종 방어선: 서비스 검사를 우회해 겹치는 두 번째 승인을 시도하면 트리거가 거부', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { startHour: 10, endHour: 12 });
  const b = await f.apply('staff', { roomId: 3, startHour: 11, endHour: 12 });
  await f.act('manager', a.data.id, 'approve'); // b는 자동 거절됨
  assert.throws(() => f.db.prepare("UPDATE reservations SET status = 'APPROVED' WHERE id = ?").run(b.data.id), /DOUBLE_APPROVAL/);
  assert.equal(f.row(b.data.id).status, 'REJECTED');
});

test('C06 강의실 관리: 담당자만 등록·수정, 이름 중복 409, 예정 예약보다 작은 수용 인원 409', async t => {
  const f = await fixture(t);
  const body = { name: '501호', location: '2호관', roomType: 'CLASSROOM', capacity: 30, allowStudent: true, allowStaff: true };
  assert.equal((await f.request('/api/rooms', { token: f.tokens.student1, method: 'POST', body })).status, 403);
  assert.equal((await f.request('/api/rooms', { token: f.tokens.manager, method: 'POST', body })).status, 201);
  assert.equal((await f.request('/api/rooms', { token: f.tokens.manager, method: 'POST', body })).data.code, 'ROOM_NAME_TAKEN');
  await f.apply('staff', { headcount: 20 });
  const shrink = await f.request('/api/rooms/3', { token: f.tokens.manager, method: 'PATCH', body: { capacity: 10 } });
  assert.equal(shrink.data.code, 'CAPACITY_CONFLICT');
  assert.equal((await f.request('/api/rooms/3', { token: f.tokens.manager, method: 'PATCH', body: { capacity: 25 } })).data.capacity, 25);
});

test('C07 이 날의 알림: 담당자만 작성, 누구나 대시보드에서 조회, 빈 내용이면 삭제', async t => {
  const f = await fixture(t);
  const put = (token, content) => f.request(`/api/notices/${TOMORROW}`, { token, method: 'PUT', body: { content } });
  assert.equal((await put(f.tokens.student1, '공지')).status, 403);
  assert.equal((await put(f.tokens.manager, '1호관 엘리베이터 점검')).status, 200);
  assert.equal((await f.request(`/api/dashboard?date=${TOMORROW}`)).data.notice.content, '1호관 엘리베이터 점검');
  await put(f.tokens.manager, '');
  assert.equal((await f.request(`/api/dashboard?date=${TOMORROW}`)).data.notice, null);
});
