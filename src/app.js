// HTTP 라우팅. 라우터는 [인증 → 입력 형식 검사]까지만 하고, 업무 규칙은 서비스가 판단합니다.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAuth, requireRole } from './auth.js';
import { createRepository } from './repository.js';
import { createReservationService } from './reservation-service.js';
import { createRoomService } from './room-service.js';
import { createUserService } from './user-service.js';
import { createViolationService } from './violation-service.js';
import { createUsageService } from './usage-service.js';
import { AppError, bad, missing } from './errors.js';
import { ACCOUNT_STATUSES, CATEGORIES, AGREEMENTS, POLICY, ROLES, ROOM_TYPES, STATUSES, VIOLATION_TYPES, periods, MEMBER_ROOM_TYPES, SANCTION_KINDS, SANCTION_TRACKS, OPERATOR_ROLES, CHECK_IN_ROOM_TYPES } from './rules.js';
import { kstParts } from './time.js';
import * as v from './validate.js';

/**
 * @param db         node:sqlite DatabaseSync
 * @param secret     JWT 서명 키
 * @param now        현재 시각 함수 (테스트에서 고정 시각 주입)
 * @param wrapRepo   테스트에서 저장 함수에 오류를 주입하기 위한 훅
 */
export function createApp({ db, secret, now = () => new Date(), wrapRepo = repo => repo }) {
  const app = express();
  const repo = wrapRepo(createRepository(db));
  const auth = createAuth(db, secret);
  const reservations = createReservationService(repo, now);
  const usage = createUsageService(repo, now, reservations.view);
  // 자동 이용 완료·자동 예약부도: 요청마다(그리고 server.js에서 1분마다) 기한이 지난 예약을 처리
  const settle = () => { try { return usage.settle(); } catch (error) { console.error('[자동 처리 실패]', error); return []; } };
  app.locals.settle = settle;
  const rooms = createRoomService(repo, now);
  const users = createUserService(repo, now);
  const violations = createViolationService(repo, now);
  // 담당자 목록: 취소 요청 건에는 "당일 취소 요청" 여부를 함께 표시
  // 담당자 목록: 당일 취소 요청 여부 + 같은 신청자가 같은 시간에 가진 다른 강의실 예약(동시간 예약)
  const managerView = r => ({
    ...reservations.view(r),
    sameDayCancel: r.status === 'CANCEL_REQUESTED' || r.status === 'REVOKED' ? reservations.sameDayCancel(r) : false,
    sameTimeOthers: reservations.sameTimeOthers(r),
  });
  const login = auth.middleware;
  const manager = [login, requireRole(...OPERATOR_ROLES)]; // 담당자·관리자
  const admin = [login, requireRole('ADMIN')];              // 관리자만

  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', (_req, _res, next) => { settle(); next(); });

  // ── 공개 API ───────────────────────────────────────────────
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/policies', (_req, res) => res.json({
    ...POLICY, today: kstParts(now()).date, periods: periods(), agreements: AGREEMENTS, categories: CATEGORIES, roles: ROLES, statuses: STATUSES,
    roomTypes: ROOM_TYPES, accountStatuses: ACCOUNT_STATUSES, violationTypes: VIOLATION_TYPES,
    memberRoomTypes: MEMBER_ROOM_TYPES, checkInRoomTypes: CHECK_IN_ROOM_TYPES, sanctionTracks: SANCTION_TRACKS, sanctionKinds: SANCTION_KINDS,
  }));
  app.get('/api/dashboard', (req, res) => {
    const date = req.query.date === undefined ? kstParts(now()).date : v.date(req.query.date);
    res.json(rooms.dashboard(date));
  });
  app.get('/api/rooms', (_req, res) => res.json(repo.rooms()));

  // ── 인증 ───────────────────────────────────────────────────
  app.post('/api/auth/signup', (req, res) => res.status(201).json(auth.signup(req.body)));
  app.post('/api/auth/login', (req, res) => res.json(auth.login(req.body)));
  app.get('/api/me', login, (req, res) => res.json(req.user));

  // ── 마이페이지: 계정 정보 변경, 위반 이력·제재 적용 여부 ─────────────
  app.patch('/api/me', login, (req, res) => res.json(auth.updateProfile(req.user, req.body)));
  app.post('/api/me/password', login, (req, res) => { auth.changePassword(req.user, req.body); res.status(204).end(); });
  app.get('/api/me/violations', login, (req, res) => res.json(violations.summary(req.user.id)));

  // ── 예약 ───────────────────────────────────────────────────
  app.post('/api/reservations', login, (req, res) => {
    const created = reservations.apply(req.user, v.reservationInput(req.body));
    res.status(201).location(`/api/reservations/${created.id}`).json(created);
  });
  app.get('/api/reservations/mine', login, (req, res) => res.json(repo.mine(req.user.id).map(reservations.view)));
  app.get('/api/reservations', ...manager, (req, res) => {
    const { status, date, source } = req.query;
    const stored = ['PENDING', 'APPROVED', 'CANCEL_REQUESTED', 'COMPLETED', 'REVOKED', 'NO_SHOW', 'REJECTED', 'CANCELLED'];
    if (status !== undefined && !stored.includes(status)) throw bad('status 값이 올바르지 않습니다.');
    if (source !== undefined && !['OFFICE', 'USER'].includes(source)) throw bad('source는 OFFICE(담당부서 입력) 또는 USER(이용자 신청)입니다.');
    res.json(repo.list({ status, date: date === undefined ? undefined : v.date(date), source }).map(managerView));
  });
  app.get('/api/reservations/:id', login, (req, res) => res.json(reservations.readable(req.user, v.positiveId(req.params.id))));
  app.get('/api/reservations/:id/history', login, (req, res) => {
    const reservation = reservations.readable(req.user, v.positiveId(req.params.id));
    res.json(repo.history(reservation.id));
  });
  app.patch('/api/reservations/:id', login, (req, res) => {
    res.json(reservations.update(req.user, v.positiveId(req.params.id), v.reservationInput(req.body, { partial: true })));
  });
  app.post('/api/reservations/:id/cancel', login, (req, res) => {
    v.emptyBody(req.body);
    res.json(reservations.cancel(req.user, v.positiveId(req.params.id)));
  });
  app.post('/api/reservations/:id/approve', login, (req, res) => {
    v.emptyBody(req.body);
    res.json(reservations.approve(req.user, v.positiveId(req.params.id)));
  });
  app.post('/api/reservations/:id/reject', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    res.json(reservations.reject(req.user, id, v.reasonInput(req.body, '거절 사유')));
  });

  // 취소 요청 처리·No-Show (담당자)
  app.post('/api/reservations/:id/cancel-approve', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['sameDayViolation'], ['sameDayViolation']);
    if (typeof req.body.sameDayViolation !== 'boolean') throw bad('sameDayViolation은 true/false여야 합니다.');
    res.json(reservations.approveCancel(req.user, id, req.body));
  });
  app.post('/api/reservations/:id/cancel-deny', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    res.json(reservations.denyCancel(req.user, id, v.reasonInput(req.body, '반려 사유')));
  });
  // 예약부도 처리(이전 경로 유지) = 이용 상태를 NO_SHOW로 변경
  app.post('/api/reservations/:id/no-show', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    const body = req.body ?? {};
    v.onlyKeys(body, ['description']);
    const description = body.description === undefined || body.description === '' ? null : v.text(body.description, '내용', 2, 200);
    res.json(usage.change(req.user, id, 'NO_SHOW', description));
  });
  // 담당자·관리자: 이용 완료 ↔ 예약부도 변경 {status, reason?}
  app.post('/api/reservations/:id/usage', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['status', 'reason'], ['status']);
    const reason = req.body.reason === undefined || req.body.reason === '' ? null : v.text(req.body.reason, '사유', 2, 200);
    res.json(usage.change(req.user, id, req.body.status, reason));
  });
  // 체크인 (학생의 스터디룸·세미나실 예약, 이용 시작 10분 전 ~ 20분 후)
  app.post('/api/reservations/:id/check-in', login, (req, res) => {
    v.emptyBody(req.body);
    res.json(usage.checkIn(req.user, v.positiveId(req.params.id)));
  });

  // ── 이용규칙 위반 (담당자 입력·철회, 이용자는 마이페이지에서 조회) ──────
  app.post('/api/reservations/:id/violations', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['type', 'description'], ['type']);
    if (!Object.hasOwn(VIOLATION_TYPES, req.body.type)) throw bad(`위반 유형은 ${Object.keys(VIOLATION_TYPES).join(', ')} 중 하나여야 합니다.`);
    const description = req.body.description === undefined || req.body.description === '' ? null : v.text(req.body.description, '위반 내용', 2, 200);
    res.status(201).json(violations.record(req.user, id, { type: req.body.type, description }));
  });
  app.get('/api/manage/violations', ...manager, (req, res) => {
    const { status, userId } = req.query;
    if (status !== undefined && !['ACTIVE', 'VOIDED'].includes(status)) throw bad('status 값이 올바르지 않습니다.');
    res.json(repo.violations({ status, userId: userId === undefined ? undefined : v.positiveId(userId) }));
  });
  app.get('/api/manage/users/:id/violations', ...manager, (req, res) => {
    const id = v.positiveId(req.params.id);
    if (!repo.user(id)) throw missing('회원');
    res.json(violations.summary(id));
  });
  app.post('/api/violations/:id/void', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    res.json(violations.void(req.user, id, v.reasonInput(req.body, '철회 사유')));
  });

  // ── 강의실·알림 관리 (담당자) ────────────────────────────────
  app.get('/api/manage/rooms', ...manager, (_req, res) => res.json(repo.rooms({ includeInactive: true })));
  app.post('/api/rooms', login, (req, res) => res.status(201).json(rooms.create(req.user, v.roomInput(req.body))));
  app.patch('/api/rooms/:id', login, (req, res) => {
    res.json(rooms.update(req.user, v.positiveId(req.params.id), v.roomInput(req.body, { partial: true })));
  });
  app.post('/api/rooms/:id/deactivate', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    res.json(rooms.deactivate(req.user, id, v.reasonInput(req.body, '운영 중지 사유')));
  });
  app.post('/api/rooms/:id/activate', login, (req, res) => {
    v.emptyBody(req.body);
    res.json(rooms.activate(req.user, v.positiveId(req.params.id)));
  });
  app.delete('/api/rooms/:id', login, (req, res) => {
    rooms.remove(req.user, v.positiveId(req.params.id));
    res.status(204).end();
  });

  // ── 회원 관리 (담당자): 교직원 가입 승인·거절, 신분 변경 ─────────────
  app.get('/api/manage/users', ...manager, (req, res) => {
    const { status } = req.query;
    if (status !== undefined && !Object.hasOwn(ACCOUNT_STATUSES, status)) throw bad('status 값이 올바르지 않습니다.');
    res.json(repo.users({ status }));
  });
  app.post('/api/users/:id/approve', login, (req, res) => {
    v.emptyBody(req.body);
    res.json(users.approve(req.user, v.positiveId(req.params.id)));
  });
  app.post('/api/users/:id/reject', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    res.json(users.reject(req.user, id, v.reasonInput(req.body, '거절 사유')));
  });
  // ── 관리자 전용: 담당자 계정 생성, 회원 정보 수정 ──────────────
  app.post('/api/admin/managers', ...admin, (req, res) => {
    v.onlyKeys(req.body, ['email', 'name', 'memberNo', 'department', 'password'], ['email', 'name', 'memberNo', 'password']);
    const input = {
      email: v.email(req.body.email),
      name: v.text(req.body.name, '이름', 1, 30),
      memberNo: v.memberNo(req.body.memberNo, 'MANAGER'),
      department: req.body.department === undefined || req.body.department === '' ? null : v.text(req.body.department, '소속', 2, 40),
      password: v.newPassword(req.body.password),
    };
    res.status(201).json(users.createManager(req.user, input));
  });
  app.patch('/api/admin/users/:id', ...admin, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['email', 'name', 'memberNo', 'department']);
    if (!Object.keys(req.body).length) throw bad('수정할 항목을 하나 이상 보내세요.');
    const patch = {};
    if (req.body.email !== undefined) patch.email = v.email(req.body.email);
    if (req.body.name !== undefined) patch.name = v.text(req.body.name, '이름', 1, 30);
    if (req.body.memberNo !== undefined) {
      if (typeof req.body.memberNo !== 'string') throw bad('학번·사번은 문자열로 보내세요.');
      patch.memberNo = req.body.memberNo.trim();
    }
    if (req.body.department !== undefined) patch.department = req.body.department === '' ? null : v.text(req.body.department, '소속', 2, 40);
    res.json(users.updateInfo(req.user, id, patch));
  });
  // 담당자·관리자: 신청자를 지정해 예약 등록 {userId, approve, ...신청 항목}
  app.post('/api/manage/reservations', ...manager, (req, res) => {
    const { userId, approve, ...rest } = v.objectBody(req.body);
    if (approve !== undefined && typeof approve !== 'boolean') throw bad('approve는 true/false여야 합니다.');
    const result = reservations.createFor(req.user, v.positiveId(userId), v.reservationInput(rest), { approve: approve ?? true });
    res.status(201).json(result);
  });
  // 담당자·관리자: 예약 내역 직접 수정(변경 사유 필수)
  app.patch('/api/manage/reservations/:id', ...manager, (req, res) => {
    const id = v.positiveId(req.params.id);
    const { reason, ...rest } = v.objectBody(req.body);
    const patch = v.reservationInput(rest, { partial: true });
    res.json(reservations.manageUpdate(req.user, id, patch, v.text(reason, '변경 사유', 2, 200)));
  });
  app.patch('/api/users/:id/role', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['role', 'memberNo'], ['role', 'memberNo']);
    if (!['STUDENT', 'STAFF'].includes(req.body.role)) throw bad('신분은 STUDENT 또는 STAFF만 지정할 수 있습니다.');
    // 학번(9자리)과 사번(5자리)은 형식이 달라 신분을 바꿀 때 새 번호를 함께 받습니다.
    res.json(users.changeRole(req.user, id, req.body.role, v.memberNo(req.body.memberNo, req.body.role)));
  });
  app.put('/api/notices/:date', login, (req, res) => {
    const date = v.date(req.params.date);
    v.onlyKeys(req.body, ['content'], ['content']);
    if (typeof req.body.content !== 'string' || [...req.body.content.trim()].length > 1000) throw bad('알림은 1000자 이하의 문자열이어야 합니다.');
    res.json({ date, notice: rooms.saveNotice(req.user, date, req.body.content.trim()) });
  });

  app.use('/api', (_req, _res, next) => next(missing('API')));

  // ── 화면 (빌드 없이 Vue 제공, week03-express-vue-new 방식) ──────
  app.get('/vendor/vue.js', (_req, res) => {
    res.type('text/javascript').sendFile(fileURLToPath(new URL('../node_modules/vue/dist/vue.esm-browser.prod.js', import.meta.url)));
  });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  // ── 오류 처리: 모든 실패를 {code, message} JSON으로 ─────────────
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') err = bad('JSON 형식이 올바르지 않습니다.');
    if (err.type === 'entity.too.large') err = bad('요청 본문이 너무 큽니다.');
    // DB 트리거(최종 방어선)가 막은 이중 승인도 409로 안내합니다.
    if (String(err.message).includes('DOUBLE_APPROVAL')) err = new AppError(409, 'SLOT_TAKEN', '같은 시간에 이미 승인된 예약이 있습니다.');
    const status = err instanceof AppError ? err.status : 500;
    if (status === 401) res.set('WWW-Authenticate', 'Bearer');
    if (status === 500) console.error(err);
    res.status(status).json({
      code: status === 500 ? 'INTERNAL_ERROR' : err.code,
      message: status === 500 ? '서버에서 처리하지 못했습니다. 변경 사항은 저장되지 않았습니다.' : err.message,
      ...(status !== 500 && err.details !== undefined ? { details: err.details } : {}),
    });
  });
  return app;
}
