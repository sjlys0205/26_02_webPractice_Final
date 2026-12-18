// 관리자(ADMIN)와 담당자(MANAGER) 분리, 담당자·관리자의 예약 직접 수정
//   관리자: 담당자 업무 전체 + 회원 정보 수정 + 담당자 계정 생성
//   담당자·관리자: 예약 내역 수정(변경 사유 필수)
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TOMORROW } from './helpers.js';

const newManager = { email: 'facility2@campus.ac.kr', name: '박담당', memberNo: '90002', department: '시설관리팀', password: 'start1234' };
const createManager = (f, body, who = 'admin') => f.request('/api/admin/managers', { token: f.tokens[who], method: 'POST', body });
const editUser = (f, id, body, who = 'admin') => f.request(`/api/admin/users/${id}`, { token: f.tokens[who], method: 'PATCH', body });
const manageEdit = (f, id, body, who = 'manager') => f.request(`/api/manage/reservations/${id}`, { token: f.tokens[who], method: 'PATCH', body });

test('AD01 관리자만 담당자 계정 생성: 유효하지 않은 이메일 400, 이메일·사번 중복 409, 생성된 담당자는 바로 로그인·업무 가능', async t => {
  const f = await fixture(t);
  assert.equal((await createManager(f, newManager, 'manager')).status, 403, '담당자는 담당자 계정을 만들 수 없음');
  assert.equal((await createManager(f, newManager, 'student1')).status, 403);
  for (const email of ['no-at-sign', 'a@b', 'a..b@campus.ac.kr', '.a@campus.ac.kr', 'a@-campus.ac.kr', 'a@campus..kr', 'a b@campus.ac.kr', 'a@campus.k1']) {
    assert.equal((await createManager(f, { ...newManager, email })).status, 400, email);
  }
  assert.equal((await createManager(f, { ...newManager, memberNo: '202600099' })).status, 400, '담당자는 사번 5자리');
  assert.equal((await createManager(f, { ...newManager, password: 'short' })).status, 400);
  assert.equal((await createManager(f, { ...newManager, email: 'Student1@Campus.test' })).data.code, 'EMAIL_TAKEN', '대소문자 무관 중복');
  assert.equal((await createManager(f, { ...newManager, memberNo: '90001' })).data.code, 'MEMBER_NO_TAKEN');

  const created = await createManager(f, { ...newManager, email: 'Facility2@Campus.AC.KR' });
  assert.equal(created.status, 201);
  assert.deepEqual([created.data.email, created.data.role, created.data.status], ['facility2@campus.ac.kr', 'MANAGER', 'ACTIVE']);
  const login = await f.request('/api/auth/login', { method: 'POST', body: { email: newManager.email, password: newManager.password } });
  assert.equal(login.status, 200);
  const r = await f.apply('student1');
  assert.equal((await f.request(`/api/reservations/${r.data.id}/approve`, { token: login.data.accessToken, method: 'POST' })).status, 200, '새 담당자가 승인');
});

test('AD02 관리자만 회원 정보(이메일·이름·학번/사번·소속) 수정, 형식은 대상 신분 기준, 중복 409', async t => {
  const f = await fixture(t); // 3 = 이학생(student1), 2 = 김교수(staff)
  assert.equal((await editUser(f, 3, { name: '이학생A' }, 'manager')).status, 403, '담당자는 회원 정보 수정 불가');
  assert.equal((await editUser(f, 3, { name: '이학생A' }, 'student1')).status, 403);
  assert.equal((await editUser(f, 3, { memberNo: '12345' })).status, 400, '학생은 학번 9자리');
  assert.equal((await editUser(f, 2, { memberNo: '202600099' })).status, 400, '교직원은 사번 5자리');
  assert.equal((await editUser(f, 3, { email: 'bad@email' })).status, 400);
  assert.equal((await editUser(f, 3, { email: 'student2@campus.test' })).data.code, 'EMAIL_TAKEN');
  assert.equal((await editUser(f, 3, { memberNo: '202600002' })).data.code, 'MEMBER_NO_TAKEN');
  assert.equal((await editUser(f, 2, { department: '' })).status, 400, '교직원 소속 필수');
  assert.equal((await editUser(f, 3, { role: 'STAFF' })).status, 400, '신분은 신분 변경 기능으로만');

  const edited = await editUser(f, 3, { email: 'lee@campus.ac.kr', name: '이학생A', memberNo: '202600011', department: '컴퓨터공학과' });
  assert.equal(edited.status, 200);
  assert.deepEqual([edited.data.email, edited.data.name, edited.data.memberNo, edited.data.department],
    ['lee@campus.ac.kr', '이학생A', '202600011', '컴퓨터공학과']);
  const me = await f.request('/api/me', { token: f.tokens.student1 });
  assert.equal(me.data.name, '이학생A', '본인 화면에도 바로 반영');
  assert.equal((await f.request('/api/auth/login', { method: 'POST', body: { email: 'lee@campus.ac.kr', password: 'Test1234!' } })).status, 200);
  assert.equal((await editUser(f, 3, { memberNo: '202600011' })).status, 200, '자기 자신의 번호는 중복이 아님');
});

test('AD03 관리자는 담당자 업무 전체 가능, 담당자·관리자 계정은 승인·신분 변경 대상 아님', async t => {
  const f = await fixture(t);
  const r = await f.apply('student1');
  assert.equal((await f.act('admin', r.data.id, 'approve')).status, 200);
  assert.equal((await f.request('/api/manage/rooms', { token: f.tokens.admin })).status, 200);
  assert.equal((await f.request('/api/manage/users', { token: f.tokens.admin })).status, 200);
  assert.equal((await f.request('/api/users/1/role', { token: f.tokens.admin, method: 'PATCH', body: { role: 'STAFF', memberNo: '20003' } })).status, 403);
  const signup = await f.request('/api/auth/signup', { method: 'POST', body: { email: 'x@campus.test', name: 'x', memberNo: '202699999', password: 'abcd1234', role: 'MANAGER' } });
  assert.equal(signup.status, 400, '가입으로 담당자 신분 선택 불가');
});

test('E01 예약 수정(담당자·관리자): 사유 필수, 신청자 기준 규칙 재검사, MANAGE_UPDATE 이력, 이용자는 403', async t => {
  const f = await fixture(t);
  const r = (await f.apply('student1')).data; // 내일 302호 10~12
  assert.equal((await manageEdit(f, r.id, { startHour: 13, endHour: 15 }, 'student1')).status, 403);
  assert.equal((await manageEdit(f, r.id, { startHour: 13, endHour: 15 })).status, 400, '변경 사유 필수');
  assert.equal((await manageEdit(f, r.id, { roomId: 8, reason: '623호 회의실로 변경' })).data.code, 'ROOM_ROLE_RESTRICTED', '신청자(학생) 기준 대여 대상');
  assert.equal((await manageEdit(f, r.id, { startHour: 9, endHour: 13, reason: '시간 연장' })).data.code, 'HOURS_LIMIT_EXCEEDED', '학생 시간 한도');

  const moved = await manageEdit(f, r.id, { roomId: 4, startHour: 13, endHour: 15, title: '캡스톤 회의(변경)', reason: '302호 공사' });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual([moved.data.reservation.roomId, moved.data.reservation.startHour, moved.data.reservation.status], [4, 13, 'PENDING']);
  const history = (await f.request(`/api/reservations/${r.id}/history`, { token: f.tokens.student1 })).data.at(-1);
  assert.deepEqual([history.action, history.reason, history.actorRole], ['MANAGE_UPDATE', '302호 공사', 'MANAGER']);
  assert.equal((await manageEdit(f, r.id, { headcount: 10, reason: '인원 조정' }, 'admin')).status, 200, '관리자도 수정 가능');
});

test('E02 승인된 예약 이동: 승인 예약과 겹치면 409, 옮긴 자리의 대기 신청은 자동 거절, 시작된 예약·종료 상태는 수정 불가', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1')).data;            // 302호 10~12
  await f.act('manager', a.id, 'approve');
  const b = (await f.apply('staff', { roomId: 4 })).data;   // 330호 10~12
  await f.act('manager', b.id, 'approve');
  const waiting = (await f.apply('student2', { roomId: 5, startHour: 10, endHour: 11 })).data; // 534호 10~11 대기

  const clash = await manageEdit(f, a.id, { roomId: 4, reason: '강의실 변경' });
  assert.equal(clash.data.code, 'SLOT_TAKEN');
  const moved = await manageEdit(f, a.id, { roomId: 5, reason: '302호 공사' });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.reservation.status, 'APPROVED', '승인 상태 유지');
  assert.deepEqual(moved.data.autoRejected.map(r => r.id), [waiting.id]);
  assert.equal(f.row(waiting.id).status, 'REJECTED');

  const rejected = (await f.apply('student2', { date: '2026-12-12' })).data;
  await f.act('manager', rejected.id, 'reject', { reason: '불가' });
  assert.equal((await manageEdit(f, rejected.id, { startHour: 13, endHour: 14, reason: '재조정' })).status, 409, '거절된 예약은 수정 불가');
  f.setNow(`${TOMORROW}T10:03:00+09:00`);   // 시작 후(자동 이용 완료 전)
  assert.equal((await manageEdit(f, a.id, { startHour: 13, endHour: 15, reason: '늦은 변경' })).data.code, 'TOO_LATE');
});

test('E03 DB 트리거: 승인된 예약을 SQL로 직접 옮겨도 다른 승인 예약과 겹치면 거부', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1')).data;
  const b = (await f.apply('staff', { roomId: 4 })).data;
  await f.act('manager', a.id, 'approve');
  await f.act('manager', b.id, 'approve');
  assert.throws(() => f.db.prepare('UPDATE reservations SET room_id = 4 WHERE id = ?').run(a.id), /DOUBLE_APPROVAL/);
  assert.equal(f.row(a.id).room_id, 3);
});

const createFor = (f, body, who = 'manager') => f.request('/api/manage/reservations', { token: f.tokens[who], method: 'POST', body: f.reservation(body) });

test('E04 담당부서 입력: 최소 검사(중복 시간대)만 통과하면 등록, 바로 승인·겹치는 대기 자동 거절, 이용자는 403', async t => {
  const f = await fixture(t);
  const waiting = (await f.apply('student2')).data;                       // 내일 302호 10~12 대기
  assert.equal((await createFor(f, { userId: 3 }, 'student1')).status, 403);
  assert.equal((await createFor(f, { userId: 1 })).status, 400, '담당자 명의로는 등록 불가');
  assert.equal((await createFor(f, { userId: 999 })).status, 404);

  // 기존 규칙(대여 대상·학생 시간 한도·인원·야간 서약·30일·지난 시간)과 관계없이 등록
  const relaxed = await createFor(f, { userId: 3, roomId: 8, startHour: 15, endHour: 22, headcount: 500, date: '2027-02-01' });
  assert.equal(relaxed.status, 201, JSON.stringify(relaxed.data));
  assert.equal(relaxed.data.reservation.enteredBy, 1, '담당부서 입력 표시');
  assert.equal((await createFor(f, { userId: 3, roomId: 9, date: '2026-12-09', startHour: 9, endHour: 10 })).status, 201, '지난 시간·이용자 미등록 스터디룸도 가능');

  const created = await createFor(f, { userId: 3, title: '학과 행사 준비' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.deepEqual([created.data.reservation.userId, created.data.reservation.status, created.data.reservation.enteredByName], [3, 'APPROVED', '시설 담당자']);
  assert.deepEqual(created.data.autoRejected.map(r => r.id), [waiting.id], '겹치는 대기 신청 자동 거절');
  const history = (await f.request(`/api/reservations/${created.data.reservation.id}/history`, { token: f.tokens.student1 })).data;
  assert.deepEqual(history.map(h => [h.action, h.actorRole, h.reason]), [['APPLY', 'MANAGER', '담당부서 입력'], ['APPROVE', 'MANAGER', null]]);

  // 최소 검사: 중복 시간대
  assert.equal((await createFor(f, { userId: 2 }, 'admin')).data.code, 'SLOT_TAKEN', '승인 예약과 강의실 겹침');
  assert.equal((await createFor(f, { userId: 3 }, 'admin')).data.code, 'DUPLICATE_RESERVATION', '신청자 본인의 같은 강의실 이중 신청');
  const ask = await createFor(f, { userId: 3, roomId: 4 }, 'admin');
  assert.equal(ask.data.code, 'OVERLAP_CONFIRM_REQUIRED', '다른 강의실 동시간 예약은 재확인');
  assert.deepEqual(ask.data.details.map(o => o.id), [created.data.reservation.id]);
  const both = await createFor(f, { userId: 3, roomId: 5, confirmOverlap: true }, 'admin');
  assert.equal(both.status, 201, '확인하면 시험·행사처럼 여러 강의실을 같은 시간에 등록');
  assert.equal(both.data.reservation.status, 'APPROVED');
  assert.equal((await createFor(f, { userId: 3, roomId: 4, startHour: 14, endHour: 13 })).data.code, 'OUT_OF_HOURS');
  const pending = await createFor(f, { userId: 2, roomId: 4, approve: false }, 'admin');
  assert.equal(pending.data.reservation.status, 'PENDING', 'approve=false면 승인 대기로 등록');
  assert.equal((await createFor(f, { userId: 2, roomId: 5, approve: 'yes' })).status, 400);
});

test('E05 담당부서 입력: 신청자가 제재 중이어도 등록 가능, 목록 필터(source), 신청자 본인 화면에서 확인', async t => {
  const f = await fixture(t);
  const a = (await f.apply('student1', { date: '2026-12-10', startHour: 11, endHour: 12 })).data;
  await f.act('manager', a.id, 'approve');
  // 일반 강의실 학생 예약 → 시작 5분 후 자동 이용 완료 (다음 요청에서 처리)
  f.setNow('2026-12-10T12:10:00+09:00');
  const record = body => f.request(`/api/reservations/${a.id}/violations`, { token: f.tokens.manager, method: 'POST', body });
  await record({ type: 'POOR_CLEANUP' });
  await record({ type: 'OTHER', description: '소음' });
  assert.equal((await f.apply('student1')).data.code, 'RESERVATION_RESTRICTED', '본인 신청은 제한');
  const office = await createFor(f, { userId: 3 });
  assert.equal(office.status, 201, '담당부서 입력은 제재 중에도 가능');

  const list = source => f.request(`/api/reservations${source ? '?source=' + source : ''}`, { token: f.tokens.manager });
  assert.deepEqual((await list('OFFICE')).data.map(r => r.id), [office.data.reservation.id]);
  assert.ok(!(await list('USER')).data.some(r => r.id === office.data.reservation.id));
  assert.equal((await list('ETC')).status, 400);
  const mine = (await f.request('/api/reservations/mine', { token: f.tokens.student1 })).data;
  assert.deepEqual(mine.filter(r => r.enteredBy).map(r => r.id), [office.data.reservation.id], '신청자 내 예약에서 담당부서 입력 확인');
  const asked = await createFor(f, { userId: 4, roomId: 5, approve: false });
  const selfEdit = await f.request(`/api/reservations/${asked.data.reservation.id}`, { token: f.tokens.student2, method: 'PATCH', body: { startHour: 13, endHour: 14 } });
  assert.equal(selfEdit.status, 409, '담당부서 입력 예약은 신청자가 직접 수정 불가');
  assert.equal((await f.act('student2', asked.data.reservation.id, 'cancel')).status, 409, '승인 대기여도 신청자 취소 불가');
  assert.equal((await f.act('student1', office.data.reservation.id, 'cancel')).status, 409, '승인된 예약 취소 요청도 불가');
  assert.equal(f.row(asked.data.reservation.id).status, 'PENDING');
  const dash = (await f.request(`/api/dashboard?date=${office.data.reservation.date}`)).data;
  assert.deepEqual(dash.blocks.map(b => b.office), [true], '대시보드에 담당부서 입력 여부 표시');
  assert.equal(dash.blocks[0].enteredByName, undefined, '등록자 이름은 공개하지 않음');

  // 담당부서 입력 예약을 수정할 때도 최소 검사만 적용
  f.setNow('2026-12-10T12:20:00+09:00');
  const moved = await manageEdit(f, office.data.reservation.id, { roomId: 8, startHour: 9, endHour: 15, reason: '행사 장소 변경' });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
});
