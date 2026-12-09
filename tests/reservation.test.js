// 예약 업무 규칙: 정상 흐름, 권한, 입력·상태 오류, 신분별 시간 제한, 야간 서약, 겹침·중복
// 기준 시각: 2026-12-10(목) 10:30 KST, TOMORROW = 2026-12-11
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TOMORROW } from './helpers.js';
import { SLOT_TAKEN_MESSAGE } from '../src/rules.js';

// ── 정상 처리 ────────────────────────────────────────────────
test('R01 정상: 신청(PENDING) → 승인(APPROVED) → 대시보드 표시, 이력 2건', async t => {
  const f = await fixture(t);
  const created = await f.apply('student1');
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'PENDING');
  assert.equal(created.location, `/api/reservations/${created.data.id}`);
  const approved = await f.act('manager', created.data.id, 'approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.data.approved.status, 'APPROVED');
  const dash = await f.request(`/api/dashboard?date=${TOMORROW}`);
  assert.deepEqual(dash.data.blocks.map(b => [b.roomId, b.startHour, b.endHour]), [[3, 10, 12]]);
  const history = await f.request(`/api/reservations/${created.data.id}/history`, { token: f.tokens.student1 });
  assert.deepEqual(history.data.map(h => h.action), ['APPLY', 'APPROVE']);
});

test('R02 정상: 대기 중 수정, 대기 중 본인 취소(즉시), 승인 후에는 취소 요청', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1');
  const edited = await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { startHour: 13, endHour: 15 } });
  assert.equal(edited.status, 200);
  assert.deepEqual([edited.data.startHour, edited.data.endHour], [13, 15]);
  assert.equal((await f.act('student1', a.data.id, 'cancel')).data.status, 'CANCELLED');

  const b = await f.apply('student2');
  await f.act('manager', b.data.id, 'approve');
  assert.equal((await f.act('student2', b.data.id, 'cancel')).data.status, 'CANCEL_REQUESTED', '승인된 예약은 바로 취소되지 않고 취소 요청');
});

// ── 인증·권한 위반: 서버가 거절하고 데이터는 그대로 ─────────────────
test('R03 권한: 다른 사람의 예약 취소·수정·조회 403, 학생·교직원의 승인 403, 담당자의 신청 403', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1');
  const before = f.snapshot();
  assert.equal((await f.act('student2', a.data.id, 'cancel')).status, 403);
  assert.equal((await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student2, method: 'PATCH', body: { headcount: 2 } })).status, 403);
  assert.equal((await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student2 })).status, 403);
  assert.equal((await f.act('student1', a.data.id, 'approve')).status, 403);
  assert.equal((await f.act('staff', a.data.id, 'approve')).status, 403);
  assert.equal((await f.act('student2', a.data.id, 'reject', { reason: '그냥 거절' })).status, 403);
  assert.equal((await f.apply('manager', { startHour: 14, endHour: 15 })).status, 403);
  assert.equal((await f.request('/api/reservations', { token: f.tokens.student1 })).status, 403, '전체 목록은 담당자만');
  assert.equal(f.snapshot(), before, '거절된 요청은 아무것도 바꾸지 않음');
});

// ── 입력 오류 ──────────────────────────────────────────────────
test('R04 입력: 필수값 누락·잘못된 타입·없는 날짜·모르는 필드 → 400, 저장 안 됨', async t => {
  const f = await fixture(t);
  const { title, ...withoutTitle } = f.reservation();
  for (const body of [
    withoutTitle,
    f.reservation({ startHour: '10' }),
    f.reservation({ date: '2026-02-30' }),
    f.reservation({ category: 'PARTY' }),
    f.reservation({ title: ' ' }),
    { ...f.reservation(), status: 'APPROVED' },
  ]) {
    const res = await f.request('/api/reservations', { token: f.tokens.student1, method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(f.count(), 0);
});

test('R05 운영 시간: 9시 이전·23시 이후·시작≥종료 400, 인원 초과 400, 없는 강의실 404', async t => {
  const f = await fixture(t);
  assert.equal((await f.apply('staff', { startHour: 8, endHour: 10 })).data.code, 'OUT_OF_HOURS');
  assert.equal((await f.apply('staff', { startHour: 21, endHour: 24, nightPledge: true })).data.code, 'OUT_OF_HOURS');
  assert.equal((await f.apply('staff', { startHour: 12, endHour: 12 })).data.code, 'OUT_OF_HOURS');
  assert.equal((await f.apply('staff', { headcount: 41 })).data.code, 'CAPACITY_EXCEEDED');
  assert.equal((await f.apply('staff', { roomId: 999 })).status, 404);
  assert.equal(f.count(), 0);
});

// ── 야간 이용 서약 ────────────────────────────────────────────
test('R06 야간: 10교시(18~19시)까지는 일반 이용, 19시 이후로 이어지면 서약 동의 필수', async t => {
  const f = await fixture(t);
  const noPledge = await f.apply('staff', { startHour: 18, endHour: 20 });
  assert.equal(noPledge.status, 400);
  assert.equal(noPledge.data.code, 'NIGHT_PLEDGE_REQUIRED');
  assert.equal((await f.apply('staff', { startHour: 18, endHour: 20, nightPledge: false })).data.code, 'NIGHT_PLEDGE_REQUIRED');
  const ok = await f.apply('staff', { startHour: 19, endHour: 23, nightPledge: true });
  assert.equal(ok.status, 201);
  assert.ok(f.row(ok.data.id).night_pledge_version);
  assert.ok(f.row(ok.data.id).night_pledge_at);
  const period10 = await f.apply('student1', { startHour: 17, endHour: 19 });
  assert.equal(period10.status, 201, '10교시(18:00~18:50)에 끝나면 서약 불필요');
  assert.equal(f.row(period10.data.id).night_pledge_version, null);
});

test('R17 대여 가능 대상: 교직원 전용 강의실에 학생 신청 403, 학생 전용 스터디룸에 교직원 신청 403', async t => {
  const f = await fixture(t); // 10 = 301호(교수회의실, 교직원 전용), 11 = 그룹스터디룸 A(학생 전용, 6명)
  const studentToStaffRoom = await f.apply('student1', { roomId: 10 });
  assert.equal(studentToStaffRoom.status, 403);
  assert.equal(studentToStaffRoom.data.code, 'ROOM_ROLE_RESTRICTED');
  assert.equal((await f.apply('staff', { roomId: 10 })).status, 201);
  assert.equal((await f.apply('staff', { roomId: 11, startHour: 13, endHour: 14 })).data.code, 'ROOM_ROLE_RESTRICTED');
  const companions = [{ name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600004' }];
  assert.equal((await f.apply('student2', { roomId: 11, startHour: 13, endHour: 14, companions })).status, 201);
  const a = await f.apply('student1', { roomId: 3, startHour: 15, endHour: 16 });
  const moved = await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { roomId: 10 } });
  assert.equal(moved.data.code, 'ROOM_ROLE_RESTRICTED', '수정으로 전용 강의실에 옮길 수도 없음');
});

// ── 예약 가능 기간 ────────────────────────────────────────────
test('R07 기간: 지난 시간·이미 시작된 시간 400, 30일 초과 400, 30일째는 허용', async t => {
  const f = await fixture(t); // 지금 2026-12-10 10:30
  assert.equal((await f.apply('staff', { date: '2026-12-09' })).data.code, 'PAST_TIME');
  assert.equal((await f.apply('staff', { date: '2026-12-10', startHour: 10, endHour: 11 })).data.code, 'PAST_TIME');
  assert.equal((await f.apply('staff', { date: '2026-12-10', startHour: 11, endHour: 12 })).status, 201, '오늘 아직 시작 전');
  assert.equal((await f.apply('staff', { date: '2027-01-10' })).data.code, 'TOO_FAR');
  assert.equal((await f.apply('staff', { date: '2027-01-09' })).status, 201, '30일째');
});

// ── 신분별 이용 시간 ──────────────────────────────────────────
test('R08 신분: 학생은 하루 합계 3시간까지, 교직원은 제한 없음', async t => {
  const f = await fixture(t);
  assert.equal((await f.apply('student1', { startHour: 9, endHour: 13 })).data.code, 'HOURS_LIMIT_EXCEEDED');
  assert.equal((await f.apply('student1', { startHour: 9, endHour: 11 })).status, 201);
  const over = await f.apply('student1', { roomId: 4, startHour: 13, endHour: 15 });
  assert.equal(over.status, 409, '2시간 + 2시간 = 4시간');
  assert.equal(over.data.code, 'HOURS_LIMIT_EXCEEDED');
  assert.equal((await f.apply('student1', { roomId: 4, startHour: 13, endHour: 14 })).status, 201, '2 + 1 = 3시간');
  assert.equal((await f.apply('student1', { date: '2026-12-12', startHour: 9, endHour: 12 })).status, 201, '다른 날은 별도');
  assert.equal((await f.apply('staff', { roomId: 5, startHour: 9, endHour: 23, nightPledge: true })).status, 201, '교직원 14시간');
});

test('R09 신분: 취소·거절된 예약은 학생 시간 합계에서 빠진다', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { startHour: 9, endHour: 12 });
  assert.equal((await f.apply('student1', { roomId: 4, startHour: 13, endHour: 14 })).status, 409);
  await f.act('student1', a.data.id, 'cancel');
  assert.equal((await f.apply('student1', { roomId: 4, startHour: 13, endHour: 14 })).status, 201);
});

// ── 시간 겹침과 자동 거절 ──────────────────────────────────────
test('R10 겹침: 겹치는 대기 예약은 여러 건 가능, 하나를 승인하면 나머지는 안내문과 함께 자동 거절', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { startHour: 10, endHour: 12 });
  const b = await f.apply('student2', { startHour: 11, endHour: 13 });
  const c = await f.apply('staff', { startHour: 12, endHour: 14 }); // a와는 경계만 맞닿음
  const res = await f.act('manager', a.data.id, 'approve');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.autoRejected.map(r => r.id), [b.data.id]);
  assert.equal(f.row(b.data.id).status, 'REJECTED');
  assert.equal(f.row(b.data.id).reject_reason, SLOT_TAKEN_MESSAGE);
  assert.equal(f.row(c.data.id).status, 'PENDING', '10~12와 12~14는 겹치지 않음');
  const history = await f.request(`/api/reservations/${b.data.id}/history`, { token: f.tokens.student2 });
  const auto = history.data.at(-1);
  assert.equal(auto.action, 'AUTO_REJECT');
  assert.ok(auto.causeHistoryId, '어떤 승인 때문에 거절됐는지 연결');
});

test('R11 겹침: 이미 승인된 시간에 신청하면 409 SLOT_TAKEN과 안내문', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1');
  await f.act('manager', a.data.id, 'approve');
  const res = await f.apply('student2', { startHour: 11, endHour: 12 });
  assert.equal(res.status, 409);
  assert.equal(res.data.code, 'SLOT_TAKEN');
  assert.equal(res.data.message, SLOT_TAKEN_MESSAGE);
  assert.equal((await f.apply('student2', { roomId: 4, startHour: 11, endHour: 12 })).status, 201, '다른 강의실은 가능');
});

// ── 중복 요청 ─────────────────────────────────────────────────
test('R12 중복: 같은 신청을 연속 두 번 → 레코드 1건, 같은 승인 두 번 → 두 번째 409', async t => {
  const f = await fixture(t);
  const [first, second] = await Promise.all([f.apply('student1'), f.apply('student1')]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  assert.equal(f.count(), 1);
  const id = (first.status === 201 ? first : second).data.id;
  assert.equal((await f.act('manager', id, 'approve')).status, 200);
  const again = await f.act('manager', id, 'approve');
  assert.equal(again.status, 409);
  assert.equal(f.count("SELECT COUNT(*) AS n FROM reservation_history WHERE action = 'APPROVE'"), 1);
});

// ── 상태 전이 위반 ────────────────────────────────────────────
test('R13 상태: 취소된 예약 승인 409, 거절된 예약 취소 409, 승인된 예약 수정 409, 변화 없음', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { startHour: 9, endHour: 10 });
  await f.act('student1', a.data.id, 'cancel');
  const b = await f.apply('student1', { startHour: 13, endHour: 14 });
  await f.act('manager', b.data.id, 'reject', { reason: '시설 점검 예정' });
  const c = await f.apply('student1', { startHour: 15, endHour: 16 });
  await f.act('manager', c.data.id, 'approve');
  const before = f.snapshot();
  assert.equal((await f.act('manager', a.data.id, 'approve')).status, 409);
  assert.equal((await f.act('student1', b.data.id, 'cancel')).status, 409);
  assert.equal((await f.request(`/api/reservations/${c.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { headcount: 3 } })).status, 409);
  assert.equal((await f.act('manager', c.data.id, 'reject', { reason: '승인 후 거절 시도' })).status, 409);
  assert.equal(f.snapshot(), before);
});

test('R14 시간 경과: 시작된 예약은 취소·승인 불가, 이용 확인한 예약은 이용 완료, 처리되지 않은 대기 신청은 기한 만료', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { date: '2026-12-10', startHour: 11, endHour: 12 });
  const b = await f.apply('student2', { date: '2026-12-10', startHour: 13, endHour: 14 });
  await f.act('manager', a.data.id, 'approve');
  f.setNow('2026-12-10T11:10:00+09:00');
  assert.equal((await f.act('student1', a.data.id, 'cancel')).data.code, 'TOO_LATE');
  assert.equal((await f.checkIn('student1', a.data.id, '2026-12-10T11:10:00+09:00')).data.status, 'COMPLETED', '이용 확인 → 이용 완료');
  f.setNow('2026-12-10T13:00:00+09:00');
  assert.equal((await f.act('manager', b.data.id, 'approve')).data.code, 'TOO_LATE');
  const mine = await f.request('/api/reservations/mine', { token: f.tokens.student1 });
  assert.equal(mine.data[0].displayStatus, 'COMPLETED');
  const other = await f.request('/api/reservations/mine', { token: f.tokens.student2 });
  assert.equal(other.data[0].displayStatus, 'EXPIRED');
});

test('R15 거절: 사유가 없거나 너무 짧으면 400, 사유는 저장되어 신청자에게 보인다', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1');
  assert.equal((await f.act('manager', a.data.id, 'reject', {})).status, 400);
  assert.equal((await f.act('manager', a.data.id, 'reject', { reason: ' ' })).status, 400);
  const res = await f.act('manager', a.data.id, 'reject', { reason: '학과 행사로 사용 예정' });
  assert.equal(res.data.status, 'REJECTED');
  const mine = await f.request('/api/reservations/mine', { token: f.tokens.student1 });
  assert.equal(mine.data[0].rejectReason, '학과 행사로 사용 예정');
});

test('R16 수정: 수정도 신청과 같은 규칙을 다시 검사한다 (시간 한도·야간 서약·승인된 시간)', async t => {
  const f = await fixture(t);
  const approved = await f.apply('staff', { roomId: 3, startHour: 14, endHour: 16 });
  await f.act('manager', approved.data.id, 'approve');
  const a = await f.apply('student1', { startHour: 9, endHour: 10 });
  const patch = body => f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body });
  assert.equal((await patch({ endHour: 13 })).data.code, 'HOURS_LIMIT_EXCEEDED');
  assert.equal((await patch({ startHour: 18, endHour: 20 })).data.code, 'NIGHT_PLEDGE_REQUIRED');
  assert.equal((await patch({ startHour: 15, endHour: 16 })).data.code, 'SLOT_TAKEN');
  assert.equal((await patch({})).status, 400);
  assert.deepEqual([f.row(a.data.id).start_hour, f.row(a.data.id).end_hour], [9, 10]);
});
