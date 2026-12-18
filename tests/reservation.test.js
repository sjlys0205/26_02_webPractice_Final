// 예약 업무 규칙: 정상 흐름, 권한, 입력·상태 오류, 신분별 시간 제한, 야간 서약, 겹침·중복
// 기준 시각: 2026-12-10(목) 10:30 KST, TOMORROW = 2026-12-11
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TOMORROW } from './helpers.js';
import { OVERLAP_CONFIRM_MESSAGE, SLOT_TAKEN_MESSAGE, STUDENT_OVERLAP_MESSAGE } from '../src/rules.js';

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
  const edited = await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { startHour: 13, endHour: 15, agreement: true } });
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
  assert.equal((await f.apply('staff', { startHour: 21, endHour: 24 })).data.code, 'OUT_OF_HOURS');
  assert.equal((await f.apply('staff', { startHour: 12, endHour: 12 })).data.code, 'OUT_OF_HOURS');
  assert.equal((await f.apply('staff', { headcount: 41 })).data.code, 'CAPACITY_EXCEEDED');
  assert.equal((await f.apply('staff', { roomId: 999 })).status, 404);
  assert.equal(f.count(), 0);
});

// ── 이용 규정 동의 ────────────────────────────────────────────
test('R06 이용 규정 동의: 모든 신청에 필수, 신분 × 주간·야간(19시 이후로 이어짐) 동의서 종류를 기록', async t => {
  const f = await fixture(t);
  for (const agreement of [undefined, false]) {
    const refused = await f.apply('staff', { agreement });
    assert.equal(refused.status, 400);
    assert.equal(refused.data.code, 'AGREEMENT_REQUIRED');
    assert.equal(refused.data.message, '이용 규정에 동의하지 않으면 예약을 할 수 없습니다.');
  }
  assert.equal((await f.apply('staff', { agreement: 'yes' })).status, 400, '동의 여부는 true/false');
  assert.equal(f.count(), 0);

  const study = { roomId: 9, companions: [{ name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600004' }] };
  const kinds = [
    ['staff', 9, 11, {}, 'DAY'],
    ['staff', 18, 20, {}, 'NIGHT'],
    ['student1', 17, 19, {}, 'DAY'],              // 학생의 일반 강의실, 10교시(18:00~18:50)에 끝나면 일반
    ['student1', 9, 10, study, 'DAY_CHECKIN'],    // 학생의 스터디룸·세미나실 → 체크인 안내 포함
    ['student2', 19, 21, study, 'NIGHT_CHECKIN'],
  ];
  for (const [who, startHour, endHour, extra, kind] of kinds) {
    const ok = await f.apply(who, { roomId: 4, startHour, endHour, headcount: 2, ...extra });
    assert.equal(ok.status, 201, kind);
    assert.match(f.row(ok.data.id).agreement_version, new RegExp(`^${kind}/`));
    assert.ok(f.row(ok.data.id).agreed_at);
  }
  const policies = (await f.request('/api/policies')).data;
  assert.deepEqual(Object.keys(policies.agreements).sort(), ['DAY', 'DAY_CHECKIN', 'NIGHT', 'NIGHT_CHECKIN']);
  assert.ok(policies.agreements.DAY_CHECKIN.rules.some(r => r.note?.includes('체크인')), '체크인 대상 동의서에만 체크인 안내');
  assert.ok(!policies.agreements.DAY.rules.some(r => r.note) && !policies.agreements.NIGHT.rules.some(r => r.note));
  assert.ok(policies.agreements.NIGHT.rules.some(r => r.text.includes('소음')) && !policies.agreements.DAY.rules.some(r => r.text.includes('소음')));
});

test('R17 대여 가능 대상: 교직원 전용 강의실에 학생 신청 403, 학생 전용 스터디룸에 교직원 신청 403', async t => {
  const f = await fixture(t); // 8 = 623호(회의실, 교직원 전용), 9 = 125호(무한상상실, 학생 전용, 6명)
  const studentToStaffRoom = await f.apply('student1', { roomId: 8 });
  assert.equal(studentToStaffRoom.status, 403);
  assert.equal(studentToStaffRoom.data.code, 'ROOM_ROLE_RESTRICTED');
  assert.equal((await f.apply('staff', { roomId: 8 })).status, 201);
  assert.equal((await f.apply('staff', { roomId: 9, startHour: 13, endHour: 14 })).data.code, 'ROOM_ROLE_RESTRICTED');
  const companions = [{ name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600004' }];
  assert.equal((await f.apply('student2', { roomId: 9, startHour: 13, endHour: 14, companions })).status, 201);
  const a = await f.apply('student1', { roomId: 3, startHour: 15, endHour: 16 });
  const moved = await f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { roomId: 8, agreement: true } });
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
  assert.equal((await f.apply('staff', { roomId: 5, startHour: 9, endHour: 23 })).status, 201, '교직원 14시간');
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

test('R18 동시간 다른 강의실: 진행 여부를 재확인(409 OVERLAP_CONFIRM_REQUIRED) → confirmOverlap이면 저장, 담당자 목록에 동시간 예약 표시', async t => {
  const f = await fixture(t);
  const first = await f.apply('staff');                                     // 내일 302호 10~12
  assert.equal(first.status, 201);

  // 다른 강의실·겹치는 시간: 확인 없이 보내면 저장하지 않고 겹치는 예약 목록과 함께 재확인 요청
  const ask = await f.apply('staff', { roomId: 4, startHour: 11, endHour: 13 });
  assert.equal(ask.status, 409);
  assert.deepEqual([ask.data.code, ask.data.message], ['OVERLAP_CONFIRM_REQUIRED', OVERLAP_CONFIRM_MESSAGE]);
  assert.deepEqual(ask.data.details.map(o => [o.id, o.roomName, o.status]), [[first.data.id, '302호', 'PENDING']]);
  assert.equal(f.count(), 1, '확인 전에는 저장 안 됨');
  // 재확인은 다른 규칙을 모두 통과한 뒤에만: 인원 초과면 인원 오류가 먼저
  assert.equal((await f.apply('staff', { roomId: 4, headcount: 999 })).data.code, 'CAPACITY_EXCEEDED');
  assert.equal((await f.apply('staff', { roomId: 4, confirmOverlap: 'yes' })).status, 400);

  const second = await f.apply('staff', { roomId: 4, startHour: 11, endHour: 13, confirmOverlap: true });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  // 같은 강의실·같은 시간은 확인해도 이중 신청이라 거부
  assert.equal((await f.apply('staff', { confirmOverlap: true })).data.code, 'DUPLICATE_RESERVATION');
  assert.equal(f.count(), 2);

  // 담당자 예약 관리 목록: 같은 신청자의 동시간 예약을 서로 표시
  const list = (await f.request(`/api/reservations?date=${TOMORROW}`, { token: f.tokens.manager })).data;
  const others = id => list.find(r => r.id === id).sameTimeOthers.map(o => o.roomName);
  assert.deepEqual([others(first.data.id), others(second.data.id)], [['330호(전산실)'], ['302호']]);
  // 하나를 승인해도 다른 예약은 그대로 승인 가능(서로 다른 강의실)
  assert.equal((await f.act('manager', first.data.id, 'approve')).status, 200);
  assert.equal((await f.act('manager', second.data.id, 'approve')).status, 200);
  // 한쪽을 취소(취소 요청 → 승인 취소)하면 표시에서 빠짐
  await f.act('staff', first.data.id, 'cancel');
  await f.act('manager', first.data.id, 'cancel-approve', { sameDayViolation: false });
  const after = (await f.request(`/api/reservations?date=${TOMORROW}`, { token: f.tokens.manager })).data;
  assert.deepEqual(after.find(r => r.id === second.data.id).sameTimeOthers, []);
});

test('R19 동시간 다른 강의실(학생): 본인 신청·수정은 409 담당 부서 안내(확인해도 불가), 담당자 수정은 재확인 후 가능', async t => {
  const f = await fixture(t);
  const first = (await f.apply('student1', { startHour: 10, endHour: 11 })).data;          // 내일 302호 10~11
  for (const confirmOverlap of [undefined, true]) {
    const r = await f.apply('student1', { roomId: 4, startHour: 10, endHour: 11, ...(confirmOverlap ? { confirmOverlap } : {}) });
    assert.deepEqual([r.status, r.data.code, r.data.message], [409, 'OVERLAP_NOT_ALLOWED', STUDENT_OVERLAP_MESSAGE]);
  }
  // 하루 3시간 한도보다 먼저 안내(합계가 한도를 넘어도 동시간이면 이 안내)
  assert.equal((await f.apply('student1', { roomId: 4, startHour: 9, endHour: 12 })).data.code, 'OVERLAP_NOT_ALLOWED');
  // 본인 수정으로 겹치게 옮겨도 불가
  const other = (await f.apply('student1', { roomId: 4, startHour: 13, endHour: 14 })).data;
  const moved = await f.request(`/api/reservations/${other.id}`, { token: f.tokens.student1, method: 'PATCH', body: { startHour: 10, endHour: 11, agreement: true } });
  assert.equal(moved.data.code, 'OVERLAP_NOT_ALLOWED');
  // 담당자 수정은 재확인 후 가능
  const manage = body => f.request(`/api/manage/reservations/${other.id}`, { token: f.tokens.manager, method: 'PATCH', body: { startHour: 10, endHour: 11, reason: '시험 감독 배정', ...body } });
  assert.equal((await manage({})).data.code, 'OVERLAP_CONFIRM_REQUIRED');
  assert.equal((await manage({ confirmOverlap: true })).status, 200);
  assert.equal(f.row(other.id).start_hour, 10);
  assert.equal(f.row(first.id).status, 'PENDING');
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

test('R14 시간 경과: 시작된 예약은 취소·승인 불가, 시작 5분 후 자동 이용 완료, 처리되지 않은 대기 신청은 기한 만료', async t => {
  const f = await fixture(t);
  const a = await f.apply('student1', { date: '2026-12-10', startHour: 11, endHour: 12 });
  const b = await f.apply('student2', { date: '2026-12-10', startHour: 13, endHour: 14 });
  await f.act('manager', a.data.id, 'approve');
  f.setNow('2026-12-10T11:03:00+09:00');
  assert.equal((await f.act('student1', a.data.id, 'cancel')).data.code, 'TOO_LATE');
  f.setNow('2026-12-10T11:05:00+09:00');
  await f.request('/api/health');
  assert.equal(f.row(a.data.id).status, 'COMPLETED', '일반 강의실 학생 예약 → 시작 5분 후 자동 이용 완료');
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

test('R16 수정: 수정도 신청과 같은 규칙을 다시 검사하고, 이용 규정 동의를 다시 받는다', async t => {
  const f = await fixture(t);
  const approved = await f.apply('staff', { roomId: 3, startHour: 14, endHour: 16 });
  await f.act('manager', approved.data.id, 'approve');
  const a = await f.apply('student1', { startHour: 9, endHour: 10 });
  const raw = body => f.request(`/api/reservations/${a.data.id}`, { token: f.tokens.student1, method: 'PATCH', body });
  const patch = body => raw({ ...body, agreement: true });
  assert.equal((await raw({ startHour: 18, endHour: 20 })).data.code, 'AGREEMENT_REQUIRED', '수정도 동의 필요');
  assert.equal((await patch({ endHour: 13 })).data.code, 'HOURS_LIMIT_EXCEEDED');
  assert.equal((await patch({ startHour: 15, endHour: 16 })).data.code, 'SLOT_TAKEN');
  assert.equal((await raw({})).status, 400);
  assert.deepEqual([f.row(a.data.id).start_hour, f.row(a.data.id).end_hour], [9, 10]);
  assert.equal((await patch({ startHour: 19, endHour: 21 })).status, 200);
  assert.match(f.row(a.data.id).agreement_version, /^NIGHT\//, '야간으로 옮기면 야간 동의서로 기록');
});
