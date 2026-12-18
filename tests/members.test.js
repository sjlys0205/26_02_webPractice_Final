// 세미나실·스터디룸 이용자 등록: 신청자를 제외한 이용자(이름 + 학번·사번)를 등록하고,
// 신청자 포함 수용 인원의 1/2 이상이어야 신청됩니다.
// 6 = 102호(세미나실, 12명 → 6명 이상), 9 = 125호(무한상상실, 학생 전용 스터디룸, 6명 → 3명 이상)
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

const PEOPLE = [
  { name: '박학생', memberNo: '202600002' }, { name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600004' },
  { name: '강학생', memberNo: '202600005' }, { name: '조학생', memberNo: '202600006' }, { name: '김교수', memberNo: '10001' },
];

test('P01 세미나실: 신청자 포함 1/2 미만이면 400 MIN_MEMBERS, 이상이면 신청되고 인원은 등록 인원으로 저장', async t => {
  const f = await fixture(t);
  const short = await f.apply('student1', { roomId: 6, companions: PEOPLE.slice(0, 4) });
  assert.equal(short.status, 400);
  assert.equal(short.data.code, 'MIN_MEMBERS');
  assert.match(short.data.message, /6명 이상/);
  const ok = await f.apply('student1', { roomId: 6, headcount: 2, companions: PEOPLE.slice(0, 5) });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.headcount, 6, '신청자 + 이용자 5명');
  assert.deepEqual(ok.data.members.map(m => m.memberNo).sort(), PEOPLE.slice(0, 5).map(p => p.memberNo).sort());
  assert.equal(f.count('SELECT COUNT(*) AS n FROM reservation_members'), 5);
});

test('P02 이용자 검증: 이름·번호 불일치 400 COMPANION_MISMATCH, 본인·중복 400, 다른 구분 강의실 400', async t => {
  const f = await fixture(t);
  const wrongName = await f.apply('student1', { roomId: 9, companions: [{ name: '최학생', memberNo: '202600003' }, { name: '정학생', memberNo: '202600005' }] });
  assert.equal(wrongName.data.code, 'COMPANION_MISMATCH');
  assert.match(wrongName.data.message, /정학생\(202600005\)/);
  assert.equal((await f.apply('student1', { roomId: 9, companions: [{ name: '최학생', memberNo: '202600003' }, { name: '이학생', memberNo: '202600001' }] })).status, 400, '신청자 본인');
  assert.equal((await f.apply('student1', { roomId: 9, companions: [{ name: '최학생', memberNo: '202600003' }, { name: '최학생', memberNo: '202600003' }] })).status, 400, '중복');
  assert.equal((await f.apply('student1', { roomId: 9, companions: [{ name: '최학생', memberNo: '1234' }] })).status, 400, '번호 형식');
  assert.equal((await f.apply('student1', { roomId: 3, companions: [{ name: '최학생', memberNo: '202600003' }] })).status, 400, '일반 강의실에는 등록 안 함');
  assert.equal((await f.apply('student1', { roomId: 3 })).status, 201, '일반 강의실은 이용자 등록 없이 신청');
  assert.equal(f.count(), 1);
});

test('P03 수정: 이용자 목록을 보내지 않으면 유지, 줄이면 최소 인원 재검사', async t => {
  const f = await fixture(t);
  const created = await f.apply('student1', { roomId: 9, companions: PEOPLE.slice(1, 3) });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const patch = body => f.request(`/api/reservations/${created.data.id}`, { token: f.tokens.student1, method: 'PATCH', body: { ...body, agreement: true } });
  const moved = await patch({ startHour: 13, endHour: 15 });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.members.length, 2, '기존 이용자 유지');
  assert.equal((await patch({ companions: PEOPLE.slice(1, 2) })).data.code, 'MIN_MEMBERS');
  const toClassroom = await patch({ roomId: 3, headcount: 3 });
  assert.equal(toClassroom.status, 200, '일반 강의실로 옮기면 이용자 목록 해제');
  assert.equal(toClassroom.data.members.length, 0);
});
