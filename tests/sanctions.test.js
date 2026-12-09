// 이용규칙 위반 누적에 따른 제재 (기준 시각: 2026-12-10(목) 10:30 KST)
//   노쇼: 1회 경고 · 2회 30일 · 3회 90일 · 4회 영구 이용정지
//   노쇼 외 통합: 1회 경고 · 2회 7일 · 3회 14일 · 4회 30일 · 5회 180일 · 6회 영구 이용정지
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';
import { PERMANENT_MESSAGE } from '../src/rules.js';

const TODAY = '2026-12-10';

async function approved(f, overrides, who = 'student1') {
  const created = await f.apply(who, overrides);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal((await f.act('manager', created.data.id, 'approve')).status, 200);
  return created.data.id;
}
const record = (f, id, body) => f.request(`/api/reservations/${id}/violations`, { token: f.tokens.manager, method: 'POST', body });
const statusOf = (f, id) => f.row(id).status;

test('S01 노쇼 외 통합 2회 → 7일 예약 제한: 기간 안의 대기·승인 예약 취소, 기간 밖 예약 유지, 신청·수정 403', async t => {
  const f = await fixture(t);
  const used = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  const inApproved = await approved(f, { date: '2026-12-12', startHour: 10, endHour: 11 });
  const inPending = (await f.apply('student1', { date: '2026-12-13', startHour: 10, endHour: 11 })).data.id;
  const after = (await f.apply('student1', { date: '2026-12-18', startHour: 10, endHour: 11 })).data.id;
  const other = (await f.apply('student2', { date: '2026-12-13', roomId: 4, startHour: 10, endHour: 11 })).data.id;
  assert.equal((await f.checkIn('student1', used)).data.status, 'COMPLETED', '이용 확인');
  f.setNow('2026-12-10T12:10:00+09:00');

  const first = await record(f, used, { type: 'POOR_CLEANUP' });
  assert.equal(first.status, 201);
  assert.equal(first.data.sanction.kind, 'WARNING', '1회: 경고');
  assert.deepEqual(first.data.cancelledReservations, []);
  assert.equal(statusOf(f, inApproved), 'APPROVED');

  const second = await record(f, used, { type: 'OTHER', description: '음식물 반입' });
  assert.deepEqual([second.data.sanction.kind, second.data.sanction.days], ['RESTRICTION', 7], '유형이 달라도 통합 2회 → 7일');
  assert.equal(second.data.sanction.startAt, '2026-12-10T03:10:00.000Z', '제재 적용 시점부터 계산');
  assert.equal(second.data.sanction.endAt, '2026-12-17T03:10:00.000Z');
  assert.equal(statusOf(f, inApproved), 'REVOKED', '기간 안 승인 예약 → 승인 취소');
  assert.equal(statusOf(f, inPending), 'REJECTED', '기간 안 대기 예약 → 거절');
  assert.equal(statusOf(f, after), 'PENDING', '종료일(12-17) 이후 예약은 유지');
  assert.equal(statusOf(f, other), 'PENDING', '다른 이용자 예약은 영향 없음');
  const history = await f.request(`/api/reservations/${inApproved}/history`, { token: f.tokens.student1 });
  assert.equal(history.data.at(-1).action, 'SANCTION');

  const blocked = await f.apply('student1', { date: '2026-12-19', startHour: 10, endHour: 11 });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'RESERVATION_RESTRICTED');
  assert.match(blocked.data.message, /2026-12-17 12:10까지/);
  const edit = await f.request(`/api/reservations/${after}`, { token: f.tokens.student1, method: 'PATCH', body: { startHour: 11, endHour: 12, agreement: true } });
  assert.equal(edit.data.code, 'RESERVATION_RESTRICTED', '제한 중에는 수정도 불가');

  const mine = (await f.request('/api/me/violations', { token: f.tokens.student1 })).data.sanction;
  assert.deepEqual([mine.applied, mine.kind, mine.until], [true, 'RESTRICTION', '2026-12-17T03:10:00.000Z']);
  assert.equal(mine.counts.GENERAL.next.days, 14, '다음 위반 시 14일');

  f.setNow('2026-12-17T12:11:00+09:00');
  assert.equal((await f.apply('student1', { date: '2026-12-19', startHour: 10, endHour: 11 })).status, 201, '기간이 지나면 다시 신청 가능');
});

test('S02 노쇼는 별도 누적: 1회 경고 → 2회 30일 → 3회 90일 → 4회 영구 이용정지(안내 문구)', async t => {
  const f = await fixture(t);
  const ids = [];
  for (const start of [11, 12, 13, 14]) ids.push(await approved(f, { date: TODAY, startHour: start, endHour: start + 1 }, 'staff'));
  const future = (await f.apply('staff', { date: '2027-01-05', startHour: 10, endHour: 11 })).data.id;
  // 노쇼 외 위반 1회는 노쇼 누적에 들어가지 않음
  f.setNow('2026-12-10T15:10:00+09:00');
  assert.equal((await record(f, ids[0], { type: 'OTHER', description: '기자재 무단 이동' })).data.sanction.kind, 'WARNING');

  const results = [];
  for (const id of ids) {
    const res = await f.act('manager', id, 'no-show', { description: '미입실' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    results.push(res.data.violation.sanction);
  }
  assert.deepEqual(results.map(s => [s.track, s.level, s.kind, s.days]),
    [['NO_SHOW', 1, 'WARNING', null], ['NO_SHOW', 2, 'RESTRICTION', 30], ['NO_SHOW', 3, 'RESTRICTION', 90], ['NO_SHOW', 4, 'PERMANENT', null]]);
  assert.equal(statusOf(f, future), 'REJECTED', '30일 제한 기간(~2027-01-09) 안의 예약 취소');

  const suspended = await f.apply('staff', { date: '2026-12-20', startHour: 10, endHour: 11 });
  assert.equal(suspended.status, 403);
  assert.deepEqual([suspended.data.code, suspended.data.message], ['ACCOUNT_SUSPENDED', PERMANENT_MESSAGE]);
  const mine = (await f.request('/api/me/violations', { token: f.tokens.staff })).data.sanction;
  assert.deepEqual([mine.kind, mine.message], ['PERMANENT', PERMANENT_MESSAGE]);
  assert.deepEqual([mine.counts.NO_SHOW.count, mine.counts.GENERAL.count], [4, 1]);

  f.setNow('2027-12-31T12:00:00+09:00');
  assert.equal((await f.apply('staff', { date: '2028-01-05', startHour: 10, endHour: 11 })).data.code, 'ACCOUNT_SUSPENDED', '기간 없이 계속 정지');
});

test('S03 위반 철회 시 줄어든 횟수보다 높은 단계의 제재 해제 → 다시 신청 가능', async t => {
  const f = await fixture(t);
  const a = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  assert.equal((await f.checkIn('student1', a)).data.status, 'COMPLETED', '이용 확인');
  f.setNow('2026-12-10T12:10:00+09:00');
  await record(f, a, { type: 'POOR_CLEANUP' });
  const second = (await record(f, a, { type: 'OTHER', description: '소음' })).data;
  assert.equal((await f.apply('student1')).data.code, 'RESERVATION_RESTRICTED');
  const voided = await f.request(`/api/violations/${second.id}/void`, { token: f.tokens.manager, method: 'POST', body: { reason: '오입력' } });
  assert.deepEqual(voided.data.liftedSanctions, [second.sanction.id]);
  assert.equal((await f.apply('student1')).status, 201);
});

test('S04 제재 저장 중 오류 → No-Show 처리·위반 기록·예약 취소가 모두 되돌아감', async t => {
  let fail = false;
  const f = await fixture(t, {
    wrapRepo: repo => ({ ...repo, insertSanction(entry) { if (fail) throw new Error('주입된 저장 오류(sanction)'); return repo.insertSanction(entry); } }),
  });
  const a = await approved(f, { date: TODAY, startHour: 11, endHour: 12 });
  f.setNow('2026-12-10T11:15:00+09:00');
  fail = true;
  const before = f.snapshot();
  const res = await f.act('manager', a, 'no-show', {});
  assert.equal(res.status, 500);
  assert.equal(f.snapshot(), before);
  assert.equal(f.count('SELECT COUNT(*) AS n FROM violations'), 0);
  assert.equal(f.count('SELECT COUNT(*) AS n FROM sanctions'), 0);
});
