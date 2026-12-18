// 예약 업무 규칙. 모든 변경은 [인증(라우터) → 권한 → 상태·조건 → 저장] 순서로 검사하고
// 상태 변경과 이력 저장을 하나의 트랜잭션으로 묶습니다.
import { AppError, conflict, forbidden, invalidState, missing } from './errors.js';
import { inTransaction } from './transaction.js';
import { ACTIVE_FOR_USER, AGREEMENT_REQUIRED_MESSAGE, MEMBER_ROOM_TYPES, OVERLAP_CONFIRM_MESSAGE, OCCUPYING, STUDENT_OVERLAP_MESSAGE, agreementFor, POLICY, RESERVER_ROLES, ROOM_TYPES, SLOT_TAKEN_MESSAGE, displayStatus, minMembers, isOperator } from './rules.js';
import { addDays, hasStarted, kstParts } from './time.js';
import { cancelledOnSameDay, recordViolation } from './violation-service.js';
import { assertCanReserve } from './sanction-service.js';

const slotTaken = () => conflict('SLOT_TAKEN', SLOT_TAKEN_MESSAGE);
// 담당부서 입력 예약은 신청자가 조회만 할 수 있습니다(수정·취소는 담당 부서에서).
const officeOnly = () => invalidState('담당부서에서 입력한 예약은 확인만 가능합니다. 변경·취소가 필요하면 담당 부서에 문의하세요.');
const tooLate = () => conflict('TOO_LATE', '이미 시작되었거나 지난 예약은 변경할 수 없습니다.');

export function createReservationService(repo, now = () => new Date()) {
  const tx = work => inTransaction(repo.db, work);
  const view = reservation => reservation && { ...reservation, displayStatus: displayStatus(reservation, now()), members: repo.members(reservation.id) };

  /**
   * 신청·수정 공통 규칙. 트랜잭션 안에서 호출해 DB의 최신 상태를 기준으로 판단합니다.
   * @param actor 예약 주인(신청자)
   * @param input 완성된 예약 값 {roomId, date, startHour, endHour, title, category, headcount}
   * @param exceptId 수정 중인 예약 자신은 중복 검사에서 제외
   * @param byOperator 담당자·관리자가 대신 수정하는 경우(학생 예약도 동시간 다른 강의실을 재확인 후 허용)
   */
  /** 같은 신청자가 같은 시간에 가진 다른 예약(강의실 무관)을 화면 안내용으로 요약 */
  const overlapSummary = list => list.map(o => ({ id: o.id, roomId: o.roomId, roomName: o.roomName, location: o.location,
    date: o.date, startHour: o.startHour, endHour: o.endHour, status: o.status }));

  /**
   * 본인 시간 겹침(강의실 무관). 시험·행사처럼 여러 강의실을 한 번에 잡는 경우가 있어 막지 않고 한 번 더 확인합니다.
   *   - 같은 강의실·같은 시간에 이미 예약이 있으면 이중 신청(같은 요청 두 번 전송 포함)이므로 409 DUPLICATE_RESERVATION
   *   - 다른 강의실이면 confirmOverlap: true가 있어야 저장 → 없으면 409 OVERLAP_CONFIRM_REQUIRED + 겹치는 예약 목록
   */
  function sameRoomDuplicate(owner, input, exceptId, message) {
    const overlaps = repo.userOverlaps(owner.id, input.date, input.startHour, input.endHour, exceptId);
    if (overlaps.some(o => o.roomId === input.roomId)) throw conflict('DUPLICATE_RESERVATION', message);
    return overlaps;
  }
  function confirmOverlap(overlaps, input) {
    if (overlaps.length && input.confirmOverlap !== true) {
      throw new AppError(409, 'OVERLAP_CONFIRM_REQUIRED', OVERLAP_CONFIRM_MESSAGE, overlapSummary(overlaps));
    }
  }

  function checkReservationRules(actor, input, exceptId = 0, { byOperator = false } = {}) {
    const room = repo.room(input.roomId);
    if (!room) throw missing('강의실');
    if (!room.isActive) throw conflict('ROOM_INACTIVE', '현재 운영하지 않는 강의실입니다.');
    // ⓪ 대여 가능 대상: 강의실마다 학생·교직원 예약 허용 여부가 다름 (예: 623호 회의실은 교직원 전용)
    const allowed = actor.role === 'STUDENT' ? room.allowStudent : actor.role === 'STAFF' ? room.allowStaff : false;
    if (!allowed) {
      const who = room.allowStudent ? '학생' : '교직원';
      throw new AppError(403, 'ROOM_ROLE_RESTRICTED', `이 강의실은 ${who}만 예약할 수 있습니다.`);
    }

    // ① 운영 시간: 09~23시, 1시간 단위
    if (input.startHour < POLICY.openHour || input.endHour > POLICY.nightEndHour || input.startHour >= input.endHour) {
      throw new AppError(400, 'OUT_OF_HOURS', `이용 시간은 ${POLICY.openHour}시~${POLICY.nightEndHour}시 사이이며, 시작이 종료보다 빨라야 합니다.`);
    }
    // ③ 예약 가능 기간: 아직 시작하지 않은 시간 ~ 오늘부터 30일 이내
    const current = now();
    if (hasStarted(input.date, input.startHour, current)) throw new AppError(400, 'PAST_TIME', '이미 지났거나 시작된 시간은 예약할 수 없습니다.');
    const lastDate = addDays(kstParts(current).date, POLICY.maxDaysAhead);
    if (input.date > lastDate) throw new AppError(400, 'TOO_FAR', `예약은 오늘부터 ${POLICY.maxDaysAhead}일 이내(${lastDate}까지)만 가능합니다.`);
    // ④ 인원 (세미나실·스터디룸은 함께 이용할 사람을 등록하고, 신청자 포함 등록 인원이 이용 인원이 됩니다)
    const members = resolveMembers(actor, room, input);
    if (members) input.headcount = members.length + 1;
    if (input.headcount > room.capacity) throw new AppError(400, 'CAPACITY_EXCEEDED', `이 강의실의 수용 인원은 ${room.capacity}명입니다.`);
    // ⑤ 본인 중복: 같은 강의실·같은 시간 예약이 이미 있음 → 같은 요청 두 번 전송도 여기서 막힘
    //    (다른 강의실의 동시간 예약은 마지막에 한 번 더 확인 — 다른 규칙을 모두 통과한 뒤에만 묻습니다)
    const overlaps = sameRoomDuplicate(actor, input, exceptId, '같은 강의실·같은 시간에 이미 신청한 예약이 있습니다.');
    //    학생 본인은 동시간 다른 강의실 예약 불가 → 담당 부서 안내 (교직원은 마지막 ⑧에서 재확인)
    if (overlaps.length && actor.role === 'STUDENT' && !byOperator) throw conflict('OVERLAP_NOT_ALLOWED', STUDENT_OVERLAP_MESSAGE);
    // ⑥ 신분별 이용 시간: 학생은 하루 합계 3시간, 교직원은 제한 없음
    if (actor.role === 'STUDENT') {
      const used = repo.userHoursOnDate(actor.id, input.date, exceptId);
      const requested = input.endHour - input.startHour;
      if (used + requested > POLICY.studentMaxHoursPerDay) {
        throw conflict('HOURS_LIMIT_EXCEEDED',
          `학생은 하루 최대 ${POLICY.studentMaxHoursPerDay}시간까지 예약할 수 있습니다. (이 날 이미 ${used}시간 신청, 이번 ${requested}시간)`);
      }
    }
    // ⑦ 이미 승인된(자리를 점유한) 예약과 겹치면 신청 단계에서 바로 안내
    if (repo.roomOverlaps(input.roomId, input.date, input.startHour, input.endHour, OCCUPYING, exceptId).length) throw slotTaken();
    // ⑧ 다른 강의실의 동시간 예약: 진행 여부 재확인
    confirmOverlap(overlaps, input);
    return members;
  }

  /**
   * 세미나실·스터디룸: 신청자를 제외한 이용자(이름 + 학번·사번)가 등록된 회원과 일치하는지 확인하고
   * 신청자 포함 인원이 수용 인원의 1/2 이상인지 검사합니다. 다른 구분의 강의실이면 null.
   */
  function resolveMembers(actor, room, input, { minimum = true } = {}) {
    const list = input.companions ?? [];
    if (!MEMBER_ROOM_TYPES.includes(room.roomType)) {
      if (list.length) throw new AppError(400, 'BAD_INPUT', '함께 이용하는 사람은 세미나실·스터디룸 예약에서만 등록합니다.');
      return null;
    }
    const mismatched = [], ids = new Set();
    for (const { name, memberNo } of list) {
      const found = repo.userByMember(name, memberNo);
      if (!found) { mismatched.push(`${name}(${memberNo})`); continue; }
      if (found.id === actor.id) throw new AppError(400, 'BAD_INPUT', '신청자 본인은 이용자 목록에 적지 않습니다.');
      if (ids.has(found.id)) throw new AppError(400, 'BAD_INPUT', `${name}(${memberNo})이(가) 두 번 등록되었습니다.`);
      ids.add(found.id);
    }
    if (mismatched.length) {
      throw new AppError(400, 'COMPANION_MISMATCH', `등록된 회원 정보와 일치하지 않습니다: ${mismatched.join(', ')} (이름과 학번·사번을 확인하세요)`);
    }
    const required = minMembers(room.capacity);
    if (minimum && ids.size + 1 < required) {
      throw new AppError(400, 'MIN_MEMBERS',
        `${ROOM_TYPES[room.roomType]}은(는) 수용 인원(${room.capacity}명)의 1/2 이상인 ${required}명 이상(신청자 포함)이 등록되어야 신청할 수 있습니다. (현재 ${ids.size + 1}명)`);
    }
    return [...ids];
  }

  /**
   * 담당부서 입력(담당자·관리자가 신청자를 지정해 등록) 규칙: 최소 검사만 합니다.
   *   강의실 존재·운영 중, 시간 범위(09~23시, 시작 < 종료), 중복 시간대(승인 예약과 강의실 겹침, 신청자의 같은 강의실 이중 신청 / 다른 강의실 동시간 예약은 재확인)
   *   → 대여 대상·야간 서약·예약 가능 기간·인원·학생 시간 한도·이용자 최소 인원·제재는 적용하지 않습니다.
   *   이용자를 적은 경우에는 등록된 회원과 일치하는지만 확인합니다.
   */
  function checkOfficeRules(owner, input, exceptId = 0) {
    const room = repo.room(input.roomId);
    if (!room) throw missing('강의실');
    if (!room.isActive) throw conflict('ROOM_INACTIVE', '현재 운영하지 않는 강의실입니다.');
    if (input.startHour < POLICY.openHour || input.endHour > POLICY.nightEndHour || input.startHour >= input.endHour) {
      throw new AppError(400, 'OUT_OF_HOURS', `이용 시간은 ${POLICY.openHour}시~${POLICY.nightEndHour}시 사이이며, 시작이 종료보다 빨라야 합니다.`);
    }
    const members = input.companions?.length ? resolveMembers(owner, room, input, { minimum: false }) : (MEMBER_ROOM_TYPES.includes(room.roomType) ? [] : null);
    const overlaps = sameRoomDuplicate(owner, input, exceptId, '신청자에게 같은 강의실·같은 시간의 예약이 이미 있습니다.');
    if (repo.roomOverlaps(input.roomId, input.date, input.startHour, input.endHour, OCCUPYING, exceptId).length) throw slotTaken();
    confirmOverlap(overlaps, input);
    return members;
  }
  const noAgreement = { agreementVersion: null, agreedAt: null };

  /** 기존 예약 값 + 바꿀 값. 이용자 목록을 따로 보내지 않았으면 기존 목록 유지(세미나실·스터디룸을 유지하는 경우에만) */
  function mergePatch(current, patch) {
    const merged = {
      roomId: current.roomId, date: current.date, startHour: current.startHour, endHour: current.endHour,
      title: current.title, category: current.category, headcount: current.headcount,
      ...patch,
    };
    if (patch.companions === undefined) {
      const room = repo.room(merged.roomId);
      if (room && MEMBER_ROOM_TYPES.includes(room.roomType)) {
        merged.companions = repo.members(current.id).map(({ name, memberNo }) => ({ name, memberNo }));
      }
    }
    return merged;
  }

  /**
   * 이용 규정 동의: 이용자 본인의 신청·수정은 매번 동의(agreement: true)가 있어야 저장합니다.
   * 동의서는 일반·야간 × 체크인 대상(학생의 스터디룸·세미나실 예약) 여부로 나뉘며, 동의한 종류/버전과 시각을 예약에 남깁니다.
   */
  function agreementFields(actor, input) {
    if (input.agreement !== true) throw new AppError(400, 'AGREEMENT_REQUIRED', AGREEMENT_REQUIRED_MESSAGE);
    const { kind, version } = agreementFor(actor.role, input.endHour, repo.room(input.roomId)?.roomType);
    return { agreementVersion: `${kind}/${version}`, agreedAt: now().toISOString() };
  }

  /** 승인(또는 승인 예약 이동) 직후: 같은 강의실·시간의 대기 신청을 안내문과 함께 자동 거절 */
  function autoRejectOverlaps(actor, reservation, causeHistoryId) {
    const rejected = [];
    for (const other of repo.roomOverlaps(reservation.roomId, reservation.date, reservation.startHour, reservation.endHour, ['PENDING'], reservation.id)) {
      rejected.push(view(repo.setStatus(other.id, 'REJECTED', SLOT_TAKEN_MESSAGE)));
      repo.addHistory({ reservationId: other.id, actorId: actor.id, action: 'AUTO_REJECT', fromStatus: 'PENDING', toStatus: 'REJECTED',
        reason: SLOT_TAKEN_MESSAGE, causeHistoryId });
    }
    return rejected;
  }

  /** 승인·거절 공통: 담당자 → 존재 → PENDING → 시작 전 */
  function pendingForManager(actor, id) {
    if (!isOperator(actor)) throw forbidden();
    const reservation = repo.reservation(id);
    if (!reservation) throw missing('예약');
    if (reservation.status !== 'PENDING') throw invalidState(`'${reservation.status}' 상태의 예약은 처리할 수 없습니다. 승인 대기 상태만 승인·거절할 수 있습니다.`);
    if (hasStarted(reservation.date, reservation.startHour, now())) throw tooLate();
    return reservation;
  }

  /** 담당자 처리 공통: 담당자 → 존재 → 기대 상태 */
  function forManager(actor, id, expected, message) {
    if (!isOperator(actor)) throw forbidden();
    const reservation = repo.reservation(id);
    if (!reservation) throw missing('예약');
    if (reservation.status !== expected) throw invalidState(message);
    return reservation;
  }

  return {
    view,

    /** 예약 관리 목록용: 같은 신청자가 같은 시간에 가진 다른 진행 중 예약(대기·승인·취소 요청·이용 완료) */
    sameTimeOthers(reservation) {
      if (!ACTIVE_FOR_USER.includes(reservation.status)) return [];
      return overlapSummary(repo.userOverlaps(reservation.userId, reservation.date, reservation.startHour, reservation.endHour, reservation.id));
    },

    /** 신청: STUDENT·STAFF → 규칙 검사 → PENDING 저장 + APPLY 이력 */
    apply(actor, input) {
      if (!RESERVER_ROLES.includes(actor.role)) throw forbidden();
      return view(tx(() => {
        const agreed = agreementFields(actor, input);
        assertCanReserve(repo, now, actor.id);
        const members = checkReservationRules(actor, input);
        const created = repo.insertReservation({ ...input, userId: actor.id, ...agreed });
        if (members) repo.setMembers(created.id, members);
        repo.addHistory({ reservationId: created.id, actorId: actor.id, action: 'APPLY', toStatus: 'PENDING' });
        return created;
      }));
    },

    /** 수정: 본인 → PENDING·시작 전 → 기존 값과 합쳐 규칙 재검사 → 저장 + UPDATE 이력 */
    update(actor, id, patch) {
      return view(tx(() => {
        const current = repo.reservation(id);
        if (!current) throw missing('예약');
        if (current.userId !== actor.id) throw forbidden();
        if (current.status !== 'PENDING') throw invalidState('승인 대기 중인 예약만 수정할 수 있습니다.');
        if (current.enteredBy !== null) throw officeOnly();
        if (hasStarted(current.date, current.startHour, now())) throw tooLate();
        assertCanReserve(repo, now, actor.id);
        // 수정 시점의 신분 기준으로 다시 검사합니다(신분 변경 이후 수정하는 경우 포함).
        const merged = mergePatch(current, patch);
        const agreed = agreementFields(actor, merged);
        const members = checkReservationRules(actor, merged, current.id);
        const updated = repo.updateReservation(current.id, { ...merged, ...agreed });
        repo.setMembers(current.id, members ?? []);
        repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'UPDATE', fromStatus: 'PENDING', toStatus: 'PENDING' });
        return updated;
      }));
    },

    /**
     * 담당부서 입력(신청자 지정 등록): 담당자 → 신청자는 활성 학생·교직원 → 최소 검사(checkOfficeRules)
     *   → 신청자 명의 + entered_by(등록한 담당자)로 저장 + APPLY 이력(사유 '담당부서 입력')
     *   신청자가 제재 중이어도 등록할 수 있습니다.
     *   → approve=true면 같은 트랜잭션에서 APPROVED + APPROVE 이력 + 겹치는 대기 신청 자동 거절
     * 전화·방문 신청이나 공식 행사처럼 담당자가 대신 등록하는 경우입니다.
     */
    createFor(actor, ownerId, input, { approve = true } = {}) {
      if (!isOperator(actor)) throw forbidden();
      return tx(() => {
        const owner = repo.user(ownerId);
        if (!owner) throw missing('신청자');
        if (owner.status !== 'ACTIVE' || !RESERVER_ROLES.includes(owner.role)) {
          throw new AppError(400, 'BAD_INPUT', '신청자는 활성 상태의 학생·교직원 계정이어야 합니다.');
        }
        const members = checkOfficeRules(owner, input);
        const created = repo.insertReservation({ ...input, userId: owner.id, ...noAgreement, enteredBy: actor.id });
        if (members) repo.setMembers(created.id, members);
        repo.addHistory({ reservationId: created.id, actorId: actor.id, action: 'APPLY', toStatus: 'PENDING', reason: '담당부서 입력' });
        if (!approve) return { reservation: view(created), autoRejected: [] };
        const approved = repo.setStatus(created.id, 'APPROVED');
        const historyId = repo.addHistory({ reservationId: created.id, actorId: actor.id, action: 'APPROVE', fromStatus: 'PENDING', toStatus: 'APPROVED' });
        return { reservation: view(approved), autoRejected: autoRejectOverlaps(actor, approved, historyId) };
      });
    },

    /**
     * 담당자·관리자 수정: 담당자 → 승인 대기·승인·취소 요청 → 시작 전 → 변경 사유 필수
     *   → 신청자 기준으로 규칙 재검사(대여 대상·학생 시간 한도·본인 중복·이용자 등록·승인 예약과 겹침)
     *   → 저장 + MANAGE_UPDATE 이력(사유) → 승인된 예약을 옮긴 자리와 겹치는 대기 신청은 자동 거절
     * 강의실 사정(공사·행사) 등으로 담당자가 직접 일정을 조정하는 경우입니다.
     */
    manageUpdate(actor, id, patch, reason) {
      if (!isOperator(actor)) throw forbidden();
      return tx(() => {
        const current = repo.reservation(id);
        if (!current) throw missing('예약');
        if (!['PENDING', 'APPROVED', 'CANCEL_REQUESTED'].includes(current.status)) {
          throw invalidState('승인 대기·승인·취소 요청 상태의 예약만 수정할 수 있습니다.');
        }
        if (hasStarted(current.date, current.startHour, now())) throw tooLate();
        const owner = repo.user(current.userId);
        const merged = mergePatch(current, patch);
        // 담당부서 입력 예약은 등록 때와 같은 최소 검사, 이용자 신청 예약은 신청자 기준 전체 규칙
        const office = current.enteredBy !== null;
        const members = office ? checkOfficeRules(owner, merged, current.id) : checkReservationRules(owner, merged, current.id, { byOperator: true });
        // 담당자 수정은 신청자가 신청 때 동의한 기록을 그대로 둡니다(담당부서 입력은 동의 기록 없음).
        const agreement = { agreementVersion: current.agreementVersion, agreedAt: current.agreedAt };
        const updated = repo.updateReservation(current.id, { ...merged, ...agreement });
        repo.setMembers(current.id, members ?? []);
        const historyId = repo.addHistory({
          reservationId: current.id, actorId: actor.id, action: 'MANAGE_UPDATE', fromStatus: current.status, toStatus: current.status, reason,
        });
        const autoRejected = OCCUPYING.includes(current.status) ? autoRejectOverlaps(actor, updated, historyId) : [];
        return { reservation: view(updated), autoRejected };
      });
    },

    /**
     * 취소: 본인 → 시작 전
     *   - 승인 대기(PENDING): 바로 CANCELLED (아직 자리를 차지하지 않았으므로)
     *   - 승인(APPROVED): CANCEL_REQUESTED(취소 요청) → 담당자가 승인 취소/반려
     *     승인된 자리를 비우는 일이라 당일 취소 여부 확인 등 담당자 확인을 거칩니다.
     */
    cancel(actor, id) {
      return view(tx(() => {
        const current = repo.reservation(id);
        if (!current) throw missing('예약');
        if (current.userId !== actor.id) throw forbidden();
        if (current.enteredBy !== null) throw officeOnly();
        if (current.status === 'CANCEL_REQUESTED') throw invalidState('이미 취소 요청한 예약입니다. 담당자 처리를 기다려 주세요.');
        if (!['PENDING', 'APPROVED'].includes(current.status)) throw invalidState('이미 종료된 예약입니다.');
        if (hasStarted(current.date, current.startHour, now())) throw tooLate();
        if (current.status === 'PENDING') {
          const cancelled = repo.setStatus(current.id, 'CANCELLED');
          repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'CANCEL', fromStatus: 'PENDING', toStatus: 'CANCELLED' });
          return cancelled;
        }
        const requested = repo.requestCancel(current.id, now().toISOString());
        repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'CANCEL_REQUEST', fromStatus: 'APPROVED', toStatus: 'CANCEL_REQUESTED' });
        return requested;
      }));
    },

    /**
     * 취소 요청 승인(승인 취소): 담당자 → CANCEL_REQUESTED → REVOKED + 이력
     * sameDayViolation=true면 당일 취소 위반을 같은 트랜잭션에서 기록합니다(당일 요청이 아니면 전체 거절).
     */
    approveCancel(actor, id, { sameDayViolation }) {
      return tx(() => {
        const current = forManager(actor, id, 'CANCEL_REQUESTED', '취소 요청 상태의 예약만 승인 취소할 수 있습니다.');
        const revoked = repo.setStatus(current.id, 'REVOKED');
        repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'CANCEL_APPROVE', fromStatus: 'CANCEL_REQUESTED', toStatus: 'REVOKED' });
        const violation = sameDayViolation ? recordViolation(repo, now, actor, revoked, 'SAME_DAY_CANCEL') : null;
        return { reservation: view(revoked), violation };
      });
    },

    /** 취소 요청 반려: 담당자 → CANCEL_REQUESTED → APPROVED(사유) + 이력 */
    denyCancel(actor, id, reason) {
      return view(tx(() => {
        const current = forManager(actor, id, 'CANCEL_REQUESTED', '취소 요청 상태의 예약만 반려할 수 있습니다.');
        const restored = repo.setStatus(current.id, 'APPROVED', null);
        repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'CANCEL_DENY', fromStatus: 'CANCEL_REQUESTED', toStatus: 'APPROVED', reason });
        return restored;
      }));
    },

    /** 화면 안내용: 취소 요청이 이용 당일에 이루어졌는가 */
    sameDayCancel(reservation) {
      return reservation.status !== 'PENDING' && cancelledOnSameDay(reservation);
    },

    /**
     * 승인: 담당자 → PENDING·시작 전 → 강의실 운영 중 → (트랜잭션 안에서) 승인 예약과 겹침 재확인
     *   → ① APPROVED + APPROVE 이력 ② 겹치는 PENDING 전부 REJECTED(안내문) + AUTO_REJECT 이력
     * ①②는 하나의 트랜잭션입니다. 어느 단계에서 실패해도 전체가 되돌아갑니다.
     */
    approve(actor, id) {
      return tx(() => {
        const current = pendingForManager(actor, id);
        if (!repo.room(current.roomId).isActive) throw conflict('ROOM_INACTIVE', '운영하지 않는 강의실의 예약은 승인할 수 없습니다.');
        if (repo.roomOverlaps(current.roomId, current.date, current.startHour, current.endHour, OCCUPYING, current.id).length) throw slotTaken();

        const approved = repo.setStatus(current.id, 'APPROVED');
        const approveHistoryId = repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'APPROVE', fromStatus: 'PENDING', toStatus: 'APPROVED' });

        return { approved: view(approved), autoRejected: autoRejectOverlaps(actor, approved, approveHistoryId) };
      });
    },

    /** 거절: 담당자 → PENDING·시작 전 → REJECTED(사유) + REJECT 이력 */
    reject(actor, id, reason) {
      return view(tx(() => {
        const current = pendingForManager(actor, id);
        const rejected = repo.setStatus(current.id, 'REJECTED', reason);
        repo.addHistory({ reservationId: current.id, actorId: actor.id, action: 'REJECT', fromStatus: 'PENDING', toStatus: 'REJECTED', reason });
        return rejected;
      }));
    },

    /** 상세·이력 조회 권한: 본인 또는 담당자 */
    readable(actor, id) {
      const reservation = repo.reservation(id);
      if (!reservation) throw missing('예약');
      if (reservation.userId !== actor.id && !isOperator(actor)) throw forbidden();
      return view(reservation);
    },
  };
}
