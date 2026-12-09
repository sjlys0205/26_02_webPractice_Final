// 체크인·이용 완료·예약부도(No-Show) 처리 기준 (기준 시각: 2026-12-10(목) 10:30 KST)
//   체크인 대상(학생이 신청한 스터디룸·세미나실 예약): 시작 10분 전 ~ 20분 후 [체크인] → 이용 완료,
//     미체크인 시 시작 20분 후 자동 예약부도(+위반·제재)
//   그 밖의 예약(교직원, 학생의 일반 강의실, 담당부서 입력): 시작 5분 후 자동 이용 완료
//   담당자·관리자: 이용 완료 ↔ 예약부도 자유롭게 변경
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

const TODAY = '2026-12-10';
// 그룹스터디룸 A(id 11, 학생 전용, 6명 → 신청자 포함 3명 이상)
const STUDY_ROOM = { roomId: 11, companions: [{ name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600004' }] };
const SEMINAR = { roomId: 8, companions: ['최학생 202600003', '정학생 202600004', '강학생 202600005', '조학생 202600006', '윤학생 202600007'].map(p => ({ name: p.split(' ')[0], memberNo: p.split(' ')[1] })) };
async function approved(f, who, overrides = {}) {
  const created = await f.apply(who, { date: TODAY, startHour: 11, endHour: 12, ...overrides });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  await f.act('manager', created.data.id, 'approve');
  return created.data.id;
}
const at = time => `${TODAY}T${time}:00+09:00`;
const touch = f => f.request('/api/health');                 // 아무 API 요청 → 자동 처리 실행
const history = (f, id) => f.request(`/api/reservations/${id}/history`, { token: f.tokens.manager }).then(r => r.data);
const usage = (f, id, body, who = 'manager') => f.request(`/api/reservations/${id}/usage`, { token: f.tokens[who], method: 'POST', body });

test('N01 체크인(학생의 스터디룸): 시작 10분 전부터 가능, 체크인하면 이용 완료, 본인만', async t => {
  const f = await fixture(t);
  const a = await approved(f, 'student1', STUDY_ROOM);
  assert.equal((await f.checkIn('student1', a, at('10:49'))).data.code, 'CHECK_IN_NOT_OPEN');
  assert.equal((await f.checkIn('student2', a, at('10:50'))).status, 403, '다른 사람 예약');
  const ok = await f.checkIn('student1', a, at('10:50'));
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.data.status, ok.data.checkedInAt], ['COMPLETED', '2026-12-10T01:50:00.000Z']);
  assert.equal((await f.checkIn('student1', a, at('10:55'))).status, 409, '중복 확인');
  assert.deepEqual((await history(f, a)).map(h => h.action), ['APPLY', 'APPROVE', 'CHECK_IN']);
  const seminar = await approved(f, 'student2', SEMINAR);
  assert.equal((await f.checkIn('student2', seminar, at('10:55'))).data.status, 'COMPLETED', '세미나실도 체크인 대상');
  const staff = await approved(f, 'staff', { roomId: 4 });
  assert.equal((await f.checkIn('staff', staff, at('10:55'))).data.code, 'CHECK_IN_NOT_REQUIRED', '교직원은 자동 이용 완료');
});

test('N02 미체크인: 시작 20분 후 자동 예약부도 + 시스템 위반 기록 + 경고, 이후 이용 확인 불가', async t => {
  const f = await fixture(t);
  const a = await approved(f, 'student1', STUDY_ROOM);
  f.setNow(at('11:19')); await touch(f);
  assert.equal(f.row(a).status, 'APPROVED', '20분 전까지는 대기');
  f.setNow(at('11:20')); await touch(f);
  assert.equal(f.row(a).status, 'NO_SHOW');
  const last = (await history(f, a)).at(-1);
  assert.deepEqual([last.action, last.actorName], ['AUTO_NO_SHOW', '시스템']);
  const mine = (await f.request('/api/me/violations', { token: f.tokens.student1 })).data;
  assert.deepEqual([mine.violations[0].type, mine.violations[0].recordedBy], ['NO_SHOW', '시스템(자동)']);
  assert.equal(mine.sanction.kind, 'WARNING', '예약부도 1회 → 경고');
  assert.equal((await f.checkIn('student1', a, at('11:21'))).status, 409);
});

test('N03 체크인 대상이 아닌 예약(교직원·학생의 일반 강의실): 시작 5분 후 자동 이용 완료(위반 없음), 체크인 불가', async t => {
  const f = await fixture(t);
  const a = await approved(f, 'staff');
  const lecture = await approved(f, 'student1', { roomId: 4 });
  assert.equal((await f.checkIn('student1', lecture, at('10:55'))).data.code, 'CHECK_IN_NOT_REQUIRED', '학생도 일반 강의실은 체크인 없음');
  f.setNow(at('11:04')); await touch(f);
  assert.equal(f.row(a).status, 'APPROVED');
  f.setNow(at('11:05')); await touch(f);
  assert.deepEqual([f.row(a).status, f.row(lecture).status], ['COMPLETED', 'COMPLETED']);
  assert.equal((await history(f, a)).at(-1).action, 'AUTO_COMPLETE');
  f.setNow(at('11:30')); await touch(f);
  assert.equal(f.count('SELECT COUNT(*) AS n FROM violations'), 0, '예약부도 없음');
  assert.deepEqual((await f.request(`/api/dashboard?date=${TODAY}`)).data.blocks.map(b => b.id).sort(), [a, lecture].sort());
});

test('N04 담당자·관리자: 이용 완료 ↔ 예약부도 변경 (위반 기록·철회와 제재 연동), 시작 전·이용자 불가', async t => {
  const f = await fixture(t);
  const a = await approved(f, 'student1', STUDY_ROOM);
  assert.equal((await usage(f, a, { status: 'COMPLETED' })).data.code, 'NOT_STARTED');
  f.setNow(at('11:30')); await touch(f);                        // 자동 예약부도 + 경고
  assert.equal(f.row(a).status, 'NO_SHOW');
  assert.equal((await usage(f, a, { status: 'COMPLETED' }, 'student1')).status, 403);
  assert.equal((await usage(f, a, { status: 'NO_SHOW' })).status, 409, '같은 상태');
  assert.equal((await usage(f, a, { status: 'CANCELLED' })).status, 400);

  const done = await usage(f, a, { status: 'COMPLETED', reason: '출입 기록으로 이용 확인' });
  assert.equal(done.status, 200);
  assert.equal(done.data.reservation.status, 'COMPLETED');
  assert.equal(done.data.voidedViolation.status, 'VOIDED', '예약부도 위반 철회');
  assert.equal(done.data.liftedSanctions.length, 1, '경고 해제');
  assert.equal((await f.request('/api/me/violations', { token: f.tokens.student1 })).data.sanction.kind, null);
  assert.deepEqual((await f.request(`/api/dashboard?date=${TODAY}`)).data.blocks.map(b => b.id), [a], '이용 완료는 대시보드에 표시');

  const back = await usage(f, a, { status: 'NO_SHOW', reason: '재확인 결과 미입실' }, 'admin');
  assert.equal(back.data.reservation.status, 'NO_SHOW');
  assert.equal(back.data.violation.sanction.kind, 'WARNING', '다시 예약부도 → 위반·제재');
  assert.deepEqual((await f.request(`/api/dashboard?date=${TODAY}`)).data.blocks, [], '예약부도는 대시보드에서 제외');
  const pending = (await f.apply('student2', { roomId: 5 })).data;
  assert.equal((await usage(f, pending.id, { status: 'COMPLETED' })).status, 409, '승인 대기는 변경 불가');
});

test('N05 자동 예약부도 처리 중 오류 → 상태·위반 모두 되돌아가고 요청은 정상 응답', async t => {
  let fail = false;
  const f = await fixture(t, { wrapRepo: repo => ({ ...repo, insertViolation(v) { if (fail) throw new Error('주입된 저장 오류'); return repo.insertViolation(v); } }) });
  const a = await approved(f, 'student1', STUDY_ROOM);
  fail = true;
  f.setNow(at('11:25'));
  const original = console.error; console.error = () => {};
  try { assert.equal((await touch(f)).status, 200); } finally { console.error = original; }
  assert.equal(f.row(a).status, 'APPROVED');
  assert.equal(f.count('SELECT COUNT(*) AS n FROM violations'), 0);
  fail = false; await touch(f);
  assert.equal(f.row(a).status, 'NO_SHOW', '다음 요청에서 다시 처리');
});

test('N06 담당부서 입력은 학생의 스터디룸 예약이어도 체크인 없이 시작 5분 후 자동 이용 완료', async t => {
  const f = await fixture(t);
  const entered = await f.request('/api/manage/reservations', { token: f.tokens.manager, method: 'POST', body: f.reservation({ userId: 3, date: TODAY, startHour: 11, endHour: 12, roomId: 11 }) });
  assert.equal(entered.status, 201, JSON.stringify(entered.data));
  const id = entered.data.reservation.id;
  assert.equal((await f.checkIn('student1', id, at('10:55'))).data.code, 'CHECK_IN_NOT_REQUIRED');
  f.setNow(at('11:30')); await touch(f);
  assert.equal(f.row(id).status, 'COMPLETED');
});
