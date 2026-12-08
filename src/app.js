// HTTP 라우팅. 라우터는 [인증 → 입력 형식 검사]까지만 하고, 업무 규칙은 서비스가 판단합니다.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAuth, requireRole } from './auth.js';
import { createRepository } from './repository.js';
import { createReservationService } from './reservation-service.js';
import { createRoomService } from './room-service.js';
import { createUserService } from './user-service.js';
import { AppError, bad, missing } from './errors.js';
import { ACCOUNT_STATUSES, CATEGORIES, NIGHT_PLEDGE, POLICY, ROLES, ROOM_TYPES, STATUSES, periods } from './rules.js';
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
  const rooms = createRoomService(repo, now);
  const users = createUserService(repo, now);
  const login = auth.middleware;
  const manager = [login, requireRole('MANAGER')];

  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  // ── 공개 API ───────────────────────────────────────────────
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/policies', (_req, res) => res.json({
    ...POLICY, today: kstParts(now()).date, periods: periods(), nightPledge: NIGHT_PLEDGE, categories: CATEGORIES, roles: ROLES, statuses: STATUSES,
    roomTypes: ROOM_TYPES, accountStatuses: ACCOUNT_STATUSES,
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

  // ── 예약 ───────────────────────────────────────────────────
  app.post('/api/reservations', login, (req, res) => {
    const created = reservations.apply(req.user, v.reservationInput(req.body));
    res.status(201).location(`/api/reservations/${created.id}`).json(created);
  });
  app.get('/api/reservations/mine', login, (req, res) => res.json(repo.mine(req.user.id).map(reservations.view)));
  app.get('/api/reservations', ...manager, (req, res) => {
    const { status, date } = req.query;
    if (status !== undefined && !['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(status)) throw bad('status 값이 올바르지 않습니다.');
    res.json(repo.list({ status, date: date === undefined ? undefined : v.date(date) }).map(reservations.view));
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
  app.patch('/api/users/:id/role', login, (req, res) => {
    const id = v.positiveId(req.params.id);
    v.onlyKeys(req.body, ['role'], ['role']);
    if (!['STUDENT', 'STAFF'].includes(req.body.role)) throw bad('신분은 STUDENT 또는 STAFF만 지정할 수 있습니다.');
    res.json(users.changeRole(req.user, id, req.body.role));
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
    });
  });
  return app;
}
