// SQL만 담당합니다. 이 파일의 함수는 권한·업무 규칙을 검사하지 않습니다.
// 무엇을 언제 저장할지(규칙과 트랜잭션 경계)는 서비스 계층이 결정합니다. (과제 2의 분리 방식 유지)
import { ACTIVE_FOR_USER } from './rules.js';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

const ROOM_SELECT = `SELECT id, name, location, room_type AS roomType, capacity, allow_student AS allowStudent, allow_staff AS allowStaff,
  sort_order AS sortOrder, is_active AS isActive, created_at AS createdAt, updated_at AS updatedAt FROM rooms`;

const USER_SELECT = `SELECT u.id, u.email, u.name, u.member_no AS memberNo, u.role, u.department, u.status, u.review_reason AS reviewReason,
  u.reviewed_at AS reviewedAt, r.name AS reviewedBy, u.created_at AS createdAt FROM users u LEFT JOIN users r ON r.id = u.reviewed_by`;

const RESERVATION_SELECT = `SELECT r.id, r.room_id AS roomId, rm.name AS roomName, rm.location, rm.room_type AS roomType, rm.allow_student AS roomAllowStudent, rm.allow_staff AS roomAllowStaff,
  r.user_id AS userId, u.name AS userName, u.member_no AS userMemberNo, u.role AS userRole,
  r.date, r.start_hour AS startHour, r.end_hour AS endHour, r.title, r.category, r.headcount,
  r.status, r.reject_reason AS rejectReason, r.night_pledge_version AS nightPledgeVersion, r.night_pledge_at AS nightPledgeAt, r.cancel_requested_at AS cancelRequestedAt, r.checked_in_at AS checkedInAt,
  r.entered_by AS enteredBy, eb.name AS enteredByName,
  r.created_at AS createdAt, r.updated_at AS updatedAt
  FROM reservations r JOIN rooms rm ON rm.id = r.room_id JOIN users u ON u.id = r.user_id LEFT JOIN users eb ON eb.id = r.entered_by`;

// 두 시간 구간 [a.start, a.end)와 [b.start, b.end)가 겹치는 조건. 10~12와 12~14는 겹치지 않습니다.
const OVERLAP = 'r.start_hour < ? AND ? < r.end_hour';

// 상태 목록을 SQL IN 절로. 값은 코드에 고정된 상수만 사용합니다(사용자 입력 아님).
const sqlIn = statuses => statuses.map(st => `'${st}'`).join(',');
const USER_ACTIVE = sqlIn(ACTIVE_FOR_USER);
const UPCOMING = sqlIn(['PENDING', 'APPROVED', 'CANCEL_REQUESTED']);

const VIOLATION_SELECT = `SELECT v.id, v.user_id AS userId, u.name AS userName, u.email AS userEmail, u.member_no AS userMemberNo, v.reservation_id AS reservationId,
  r.date, r.start_hour AS startHour, r.end_hour AS endHour, r.title, rm.name AS roomName, r.status AS reservationStatus,
  v.type, v.description, v.status, v.created_at AS createdAt, COALESCE(rb.name, '시스템(자동)') AS recordedBy,
  v.voided_at AS voidedAt, vb.name AS voidedBy, v.void_reason AS voidReason
  FROM violations v JOIN users u ON u.id = v.user_id JOIN reservations r ON r.id = v.reservation_id JOIN rooms rm ON rm.id = r.room_id
  LEFT JOIN users rb ON rb.id = v.recorded_by LEFT JOIN users vb ON vb.id = v.voided_by`;

const SANCTION_SELECT = `SELECT s.id, s.user_id AS userId, s.track, s.level, s.kind, s.days, s.start_at AS startAt, s.end_at AS endAt,
  s.violation_id AS violationId, s.status, s.lifted_at AS liftedAt, s.lift_reason AS liftReason, s.created_at AS createdAt FROM sanctions s`;

const toRoom = row => row && { ...row, isActive: row.isActive === 1, allowStudent: row.allowStudent === 1, allowStaff: row.allowStaff === 1 };

export function createRepository(db) {
  const room = id => toRoom(db.prepare(`${ROOM_SELECT} WHERE id = ?`).get(id));
  const reservation = id => db.prepare(`${RESERVATION_SELECT} WHERE r.id = ?`).get(id);

  return {
    db,

    // ── 강의실 ─────────────────────────────────────────────
    room,
    rooms({ includeInactive = false } = {}) {
      const where = includeInactive ? '' : ' WHERE is_active = 1';
      return db.prepare(`${ROOM_SELECT}${where} ORDER BY sort_order, id`).all().map(toRoom);
    },
    roomByName(name) {
      return toRoom(db.prepare(`${ROOM_SELECT} WHERE name = ?`).get(name));
    },
    insertRoom({ name, location, roomType, capacity, allowStudent, allowStaff, sortOrder = 0 }) {
      const result = db.prepare(`INSERT INTO rooms (name, location, room_type, capacity, allow_student, allow_staff, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(name, location, roomType, capacity, allowStudent ? 1 : 0, allowStaff ? 1 : 0, sortOrder);
      return room(Number(result.lastInsertRowid));
    },
    updateRoom(id, { name, location, roomType, capacity, allowStudent, allowStaff, sortOrder }) {
      db.prepare(`UPDATE rooms SET name = ?, location = ?, room_type = ?, capacity = ?, allow_student = ?, allow_staff = ?, sort_order = ?,
        updated_at = ${NOW} WHERE id = ?`).run(name, location, roomType, capacity, allowStudent ? 1 : 0, allowStaff ? 1 : 0, sortOrder, id);
      return room(id);
    },
    /** 이 강의실을 가리키는 예약 기록 수(상태 무관). 1건이라도 있으면 삭제하지 않습니다. */
    roomReservationCount(id) {
      return db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE room_id = ?').get(id).n;
    },
    deleteRoom(id) {
      db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
    },
    setRoomActive(id, active) {
      db.prepare(`UPDATE rooms SET is_active = ?, updated_at = ${NOW} WHERE id = ?`).run(active ? 1 : 0, id);
      return room(id);
    },

    // ── 예약 조회 ───────────────────────────────────────────
    reservation,
    mine(userId) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.user_id = ? ORDER BY r.date DESC, r.start_hour DESC, r.id DESC`).all(userId);
    },
    /** source: OFFICE(담당부서 입력) | USER(이용자 신청) */
    list({ status, date, source } = {}) {
      const where = [], params = [];
      if (source === 'OFFICE') where.push('r.entered_by IS NOT NULL');
      if (source === 'USER') where.push('r.entered_by IS NULL');
      if (status) { where.push('r.status = ?'); params.push(status); }
      if (date) { where.push('r.date = ?'); params.push(date); }
      const sql = `${RESERVATION_SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY r.date, r.start_hour, r.created_at, r.id`;
      return db.prepare(sql).all(...params);
    },
    /** 같은 강의실·날짜에서 시간이 겹치는 예약 (statuses: 상태 목록, 먼저 신청한 순) */
    roomOverlaps(roomId, date, startHour, endHour, statuses, exceptId = 0) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.room_id = ? AND r.date = ? AND r.status IN (${sqlIn(statuses)}) AND r.id <> ? AND ${OVERLAP}
        ORDER BY r.created_at, r.id`).all(roomId, date, exceptId, endHour, startHour);
    },
    /** 같은 사용자가 같은 시간에 이미 가진 대기·승인 예약 (다른 강의실 포함) */
    userOverlaps(userId, date, startHour, endHour, exceptId = 0) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.user_id = ? AND r.date = ? AND r.status IN (${USER_ACTIVE}) AND r.id <> ? AND ${OVERLAP}`)
        .all(userId, date, exceptId, endHour, startHour);
    },
    /** 같은 날 사용자의 대기·승인 예약 시간 합계 */
    userHoursOnDate(userId, date, exceptId = 0) {
      return db.prepare(`SELECT COALESCE(SUM(end_hour - start_hour), 0) AS hours FROM reservations
        WHERE user_id = ? AND date = ? AND status IN (${USER_ACTIVE}) AND id <> ?`).get(userId, date, exceptId).hours;
    },
    /** 아직 시작하지 않은 대기·승인·취소 요청 예약 (today의 hour 시 이후) */
    upcomingForRoom(roomId, today, hour) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.room_id = ? AND r.status IN (${UPCOMING})
        AND (r.date > ? OR (r.date = ? AND r.start_hour > ?)) ORDER BY r.date, r.start_hour, r.id`).all(roomId, today, today, hour);
    },
    upcomingForUser(userId, today, hour) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.user_id = ? AND r.status IN (${UPCOMING})
        AND (r.date > ? OR (r.date = ? AND r.start_hour > ?)) ORDER BY r.date, r.start_hour, r.id`).all(userId, today, today, hour);
    },
    /** 대시보드: 승인되어 자리를 차지한 예약(취소 요청 중 포함) */
    approvedOnDate(date) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.date = ? AND r.status IN ('APPROVED','CANCEL_REQUESTED','COMPLETED') ORDER BY r.room_id, r.start_hour`).all(date);
    },

    // ── 세미나실·스터디룸 함께 이용하는 사람 ─────────────────────
    members(reservationId) {
      return db.prepare(`SELECT u.id AS userId, u.name, u.member_no AS memberNo FROM reservation_members m
        JOIN users u ON u.id = m.user_id WHERE m.reservation_id = ? ORDER BY u.name`).all(reservationId);
    },
    setMembers(reservationId, userIds) {
      db.prepare('DELETE FROM reservation_members WHERE reservation_id = ?').run(reservationId);
      const insert = db.prepare('INSERT INTO reservation_members (reservation_id, user_id) VALUES (?, ?)');
      for (const userId of userIds) insert.run(reservationId, userId);
    },
    /** 이름 + 학번·사번이 모두 일치하는 활성 회원 */
    userByMember(name, memberNo) {
      return db.prepare("SELECT id, name, member_no AS memberNo, role FROM users WHERE name = ? AND member_no = ? AND status = 'ACTIVE'").get(name, memberNo);
    },

    // ── 예약 변경 ───────────────────────────────────────────
    insertReservation({ roomId, userId, date, startHour, endHour, title, category, headcount, nightPledgeVersion, nightPledgeAt, enteredBy = null }) {
      const result = db.prepare(`INSERT INTO reservations
        (room_id, user_id, date, start_hour, end_hour, title, category, headcount, night_pledge_version, night_pledge_at, entered_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(roomId, userId, date, startHour, endHour, title, category, headcount, nightPledgeVersion, nightPledgeAt, enteredBy);
      return reservation(Number(result.lastInsertRowid));
    },
    updateReservation(id, { roomId, date, startHour, endHour, title, category, headcount, nightPledgeVersion, nightPledgeAt }) {
      db.prepare(`UPDATE reservations SET room_id = ?, date = ?, start_hour = ?, end_hour = ?, title = ?, category = ?, headcount = ?,
        night_pledge_version = ?, night_pledge_at = ?, updated_at = ${NOW} WHERE id = ?`)
        .run(roomId, date, startHour, endHour, title, category, headcount, nightPledgeVersion, nightPledgeAt, id);
      return reservation(id);
    },
    /** 자동 처리 대상: 오늘(KST)까지의 승인 예약과 신청자 신분 */
    dueForSettlement(today) {
      return db.prepare(`${RESERVATION_SELECT} WHERE r.status = 'APPROVED' AND r.date <= ? ORDER BY r.date, r.start_hour, r.id`).all(today);
    },
    checkIn(id, at) {
      db.prepare(`UPDATE reservations SET status = 'COMPLETED', checked_in_at = ?, updated_at = ${NOW} WHERE id = ?`).run(at, id);
      return reservation(id);
    },
    requestCancel(id, at) {
      db.prepare(`UPDATE reservations SET status = 'CANCEL_REQUESTED', cancel_requested_at = ?, updated_at = ${NOW} WHERE id = ?`).run(at, id);
      return reservation(id);
    },
    setStatus(id, status, rejectReason = null) {
      db.prepare(`UPDATE reservations SET status = ?, reject_reason = ?, updated_at = ${NOW} WHERE id = ?`).run(status, rejectReason, id);
      return reservation(id);
    },

    // ── 변경 이력 ───────────────────────────────────────────
    addHistory({ reservationId, actorId, action, fromStatus = null, toStatus, reason = null, causeHistoryId = null }) {
      const result = db.prepare(`INSERT INTO reservation_history
        (reservation_id, actor_id, action, from_status, to_status, reason, cause_history_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(reservationId, actorId, action, fromStatus, toStatus, reason, causeHistoryId);
      return Number(result.lastInsertRowid);
    },
    history(reservationId) {
      return db.prepare(`SELECT h.id, h.action, h.from_status AS fromStatus, h.to_status AS toStatus, h.reason,
        h.cause_history_id AS causeHistoryId, h.created_at AS createdAt, h.actor_id AS actorId, COALESCE(u.name, '시스템') AS actorName, COALESCE(u.role, 'SYSTEM') AS actorRole
        FROM reservation_history h LEFT JOIN users u ON u.id = h.actor_id WHERE h.reservation_id = ? ORDER BY h.id`).all(reservationId);
    },

    // ── 회원 ───────────────────────────────────────────────
    user(id) { return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id); },
    users({ status } = {}) {
      return status
        ? db.prepare(`${USER_SELECT} WHERE u.status = ? ORDER BY u.created_at, u.id`).all(status)
        : db.prepare(`${USER_SELECT} ORDER BY u.role DESC, u.id`).all();
    },
    userByEmail(email, exceptId = 0) {
      return db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, exceptId);
    },
    insertUser({ email, name, memberNo, role, department, status, salt, hash, reviewedBy = null }) {
      const result = db.prepare(`INSERT INTO users (email, name, member_no, role, department, status, salt, password_hash, reviewed_by, reviewed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW})`).run(email, name, memberNo, role, department, status, salt, hash, reviewedBy);
      return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(Number(result.lastInsertRowid));
    },
    updateUserInfo(id, { email, name, memberNo, department }) {
      db.prepare('UPDATE users SET email = ?, name = ?, member_no = ?, department = ? WHERE id = ?').run(email, name, memberNo, department, id);
      return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
    },
    /** 다른 회원(거절 계정 제외)이 쓰는 학번·사번인가 */
    userByMemberNo(memberNo, exceptId = 0) {
      return db.prepare("SELECT id FROM users WHERE member_no = ? AND status <> 'REJECTED' AND id <> ?").get(memberNo, exceptId);
    },
    reviewUser(id, status, reviewerId, reason = null) {
      db.prepare(`UPDATE users SET status = ?, reviewed_by = ?, reviewed_at = ${NOW}, review_reason = ? WHERE id = ?`).run(status, reviewerId, reason, id);
      return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
    },
    setUserRole(id, role, memberNo) {
      db.prepare('UPDATE users SET role = ?, member_no = ? WHERE id = ?').run(role, memberNo, id);
      return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
    },

    // ── 이용규칙 위반 ───────────────────────────────────────
    violation(id) { return db.prepare(`${VIOLATION_SELECT} WHERE v.id = ?`).get(id); },
    violations({ userId, status } = {}) {
      const where = [], params = [];
      if (userId) { where.push('v.user_id = ?'); params.push(userId); }
      if (status) { where.push('v.status = ?'); params.push(status); }
      return db.prepare(`${VIOLATION_SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY v.created_at DESC, v.id DESC`).all(...params);
    },
    activeViolation(reservationId, type) {
      return db.prepare("SELECT id FROM violations WHERE reservation_id = ? AND type = ? AND status = 'ACTIVE'").get(reservationId, type);
    },
    insertViolation({ userId, reservationId, type, description = null, recordedBy }) {
      const result = db.prepare('INSERT INTO violations (user_id, reservation_id, type, description, recorded_by) VALUES (?, ?, ?, ?, ?)')
        .run(userId, reservationId, type, description, recordedBy);
      return db.prepare(`${VIOLATION_SELECT} WHERE v.id = ?`).get(Number(result.lastInsertRowid));
    },
    voidViolation(id, actorId, reason) {
      db.prepare(`UPDATE violations SET status = 'VOIDED', voided_by = ?, voided_at = ${NOW}, void_reason = ? WHERE id = ?`).run(actorId, reason, id);
      return db.prepare(`${VIOLATION_SELECT} WHERE v.id = ?`).get(id);
    },

    /** 누적 구분별 유효 위반 수 (NO_SHOW: 예약부도, GENERAL: 예약부도 외 통합) */
    activeViolationCount(userId, track) {
      const condition = track === 'NO_SHOW' ? "type = 'NO_SHOW'" : "type <> 'NO_SHOW'";
      return db.prepare(`SELECT COUNT(*) AS n FROM violations WHERE user_id = ? AND status = 'ACTIVE' AND ${condition}`).get(userId).n;
    },

    // ── 제재 ───────────────────────────────────────────────
    insertSanction({ userId, track, level, kind, days = null, startAt, endAt = null, violationId }) {
      const result = db.prepare(`INSERT INTO sanctions (user_id, track, level, kind, days, start_at, end_at, violation_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, track, level, kind, days, startAt, endAt, violationId);
      return db.prepare(`${SANCTION_SELECT} WHERE s.id = ?`).get(Number(result.lastInsertRowid));
    },
    sanctions(userId) {
      return db.prepare(`${SANCTION_SELECT} WHERE s.user_id = ? ORDER BY s.id DESC`).all(userId);
    },
    liftSanction(id, reason) {
      db.prepare(`UPDATE sanctions SET status = 'LIFTED', lifted_at = ${NOW}, lift_reason = ? WHERE id = ?`).run(reason, id);
    },

    // ── 이 날의 알림 ────────────────────────────────────────
    notice(date) {
      return db.prepare(`SELECT n.date, n.content, n.updated_at AS updatedAt, u.name AS updatedBy
        FROM daily_notices n JOIN users u ON u.id = n.updated_by WHERE n.date = ?`).get(date) ?? null;
    },
    saveNotice(date, content, userId) {
      db.prepare(`INSERT INTO daily_notices (date, content, updated_by) VALUES (?, ?, ?)
        ON CONFLICT(date) DO UPDATE SET content = excluded.content, updated_by = excluded.updated_by, updated_at = ${NOW}`)
        .run(date, content, userId);
    },
    deleteNotice(date) {
      db.prepare('DELETE FROM daily_notices WHERE date = ?').run(date);
    },
  };
}
