// 강의실 관리(담당자): 추가·수정·삭제, 대여 가능 대상, 삭제와 운영 중지의 구분
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

const newRoom = { name: '501호', location: '2호관', roomType: 'STUDY', capacity: 8, allowStudent: true, allowStaff: false };

test('M01 추가: 모든 속성 저장, 구분은 4종만, 대여 대상은 하나 이상', async t => {
  const f = await fixture(t);
  const post = body => f.request('/api/rooms', { token: f.tokens.manager, method: 'POST', body });
  const created = await post(newRoom);
  assert.equal(created.status, 201);
  assert.deepEqual(
    [created.data.name, created.data.location, created.data.roomType, created.data.capacity, created.data.allowStudent, created.data.allowStaff],
    ['501호', '2호관', 'STUDY', 8, true, false]);
  assert.equal((await post({ ...newRoom, name: '502호', roomType: 'LAB' })).status, 400);
  assert.equal((await post({ ...newRoom, name: '503호', allowStudent: false })).status, 400);
  const { capacity, ...missing } = { ...newRoom, name: '504호' };
  assert.equal((await post(missing)).status, 400);
  const dash = await f.request('/api/dashboard?date=2026-12-11');
  assert.ok(dash.data.groups.some(g => g.name === '2호관(스터디룸)'), '대시보드 그룹 헤더: 위치(구분)');
});

test('M02 삭제: 예약 기록이 없는 강의실은 삭제(204), 기록이 있으면 409로 거절하고 운영 중지 안내', async t => {
  const f = await fixture(t);
  const created = await f.request('/api/rooms', { token: f.tokens.manager, method: 'POST', body: newRoom });
  assert.equal((await f.request(`/api/rooms/${created.data.id}`, { token: f.tokens.student1, method: 'DELETE' })).status, 403);
  assert.equal((await f.request(`/api/rooms/${created.data.id}`, { token: f.tokens.manager, method: 'DELETE' })).status, 204);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE id = ?').get(created.data.id).n, 0);

  const a = await f.apply('student1');
  await f.act('student1', a.data.id, 'cancel'); // 취소된 기록도 이력이므로 보존 대상
  const refused = await f.request('/api/rooms/3', { token: f.tokens.manager, method: 'DELETE' });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'ROOM_HAS_RESERVATIONS');
  assert.match(refused.data.message, /운영 중지/);
  assert.ok(f.db.prepare('SELECT 1 FROM rooms WHERE id = 3').get());
  assert.equal((await f.request('/api/rooms/999', { token: f.tokens.manager, method: 'DELETE' })).status, 404);
});

test('M03 수정: 예정 예약이 있는 신분을 대여 대상에서 빼면 409, 없으면 허용', async t => {
  const f = await fixture(t);
  await f.apply('student1'); // 303호(id 3) 학생 예약
  const patch = body => f.request('/api/rooms/3', { token: f.tokens.manager, method: 'PATCH', body });
  const blocked = await patch({ allowStudent: false });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'ROOM_ROLE_CONFLICT');
  assert.equal((await patch({ allowStudent: false, allowStaff: false })).status, 400);
  const ok = await patch({ allowStaff: false, name: '303호(학생 전용)', roomType: 'SEMINAR', location: '1호관 3층' });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.data.allowStudent, ok.data.allowStaff, ok.data.roomType], [true, false, 'SEMINAR']);
});
