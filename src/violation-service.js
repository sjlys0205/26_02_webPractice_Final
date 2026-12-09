// 이용규칙 위반 이력. 예약 상태와 별도로 관리하며 제재 판단의 근거가 됩니다.
//
// 위반 유형별로 "어떤 이용 내역에 입력할 수 있는지"를 서버가 검사합니다.
//   SAME_DAY_CANCEL  승인된 예약을 이용 당일에 취소 요청한 경우 (취소 요청·승인 취소 상태)
//   NO_SHOW          No-Show 처리된 예약 (No-Show 처리 시 자동 기록)
//   POOR_CLEANUP     실제 이용이 시작된 승인 예약 (사용 후 정리 미흡)
//   OTHER            승인된 적이 있는 예약, 내용 필수
// 잘못 입력한 위반은 삭제하지 않고 철회(VOIDED)합니다. 제재 계산에서는 철회된 위반을 제외합니다.
// 위반을 기록하면 같은 트랜잭션에서 누적 횟수에 따른 제재(sanction-service.js)를 적용합니다.
import { AppError, conflict, forbidden, invalidState, missing } from './errors.js';
import { inTransaction } from './transaction.js';
import { VIOLATION_TYPES, isOperator } from './rules.js';
import { applySanction, liftAfterVoid, sanctionStatus } from './sanction-service.js';
import { hasStarted, kstParts } from './time.js';

const notApplicable = message => conflict('VIOLATION_NOT_APPLICABLE', message);

/** 취소 요청이 이용 당일(KST)에 이루어졌는가 */
export function cancelledOnSameDay(reservation) {
  return !!reservation.cancelRequestedAt && kstParts(new Date(reservation.cancelRequestedAt)).date === reservation.date;
}

/**
 * 위반 기록(트랜잭션 안에서 호출). 예약 서비스의 No-Show 처리·취소 승인에서도 같은 함수를 사용합니다.
 */
export function recordViolation(repo, now, actor, reservation, type, description = null) {
  const started = hasStarted(reservation.date, reservation.startHour, now());
  const status = reservation.status;
  if (type === 'SAME_DAY_CANCEL') {
    if (!['CANCEL_REQUESTED', 'REVOKED'].includes(status)) throw notApplicable('당일 취소는 취소 요청·승인 취소된 예약에만 기록할 수 있습니다.');
    if (!cancelledOnSameDay(reservation)) throw notApplicable('이용 당일에 취소 요청한 예약이 아닙니다.');
  } else if (type === 'NO_SHOW') {
    if (status !== 'NO_SHOW') throw notApplicable("예약부도는 '예약부도(No-Show) 처리'된 예약에만 기록할 수 있습니다.");
  } else if (type === 'POOR_CLEANUP') {
    if (!['APPROVED', 'COMPLETED'].includes(status) || !started) throw notApplicable('정리 미흡은 이용이 시작된 승인·이용 완료 예약에만 기록할 수 있습니다.');
  } else if (type === 'OTHER') {
    if (!['APPROVED', 'CANCEL_REQUESTED', 'COMPLETED', 'REVOKED', 'NO_SHOW'].includes(status)) throw notApplicable('승인된 적이 있는 예약에만 기록할 수 있습니다.');
    if (!description) throw new AppError(400, 'BAD_INPUT', '기타 위반은 내용을 입력해야 합니다.');
  }
  if (repo.activeViolation(reservation.id, type)) {
    throw conflict('DUPLICATE_VIOLATION', `이 예약에는 이미 '${VIOLATION_TYPES[type]}' 위반이 기록되어 있습니다.`);
  }
  const violation = repo.insertViolation({ userId: reservation.userId, reservationId: reservation.id, type, description, recordedBy: actor.id });
  const { sanction, cancelled } = applySanction(repo, now, actor, violation);
  return { ...violation, sanction, cancelledReservations: cancelled };
}

export function createViolationService(repo, now = () => new Date()) {
  const tx = work => inTransaction(repo.db, work);
  const requireManager = actor => { if (!isOperator(actor)) throw forbidden(); };

  return {
    record(actor, reservationId, { type, description }) {
      requireManager(actor);
      return tx(() => {
        const reservation = repo.reservation(reservationId);
        if (!reservation) throw missing('예약');
        return recordViolation(repo, now, actor, reservation, type, description);
      });
    },

    void(actor, id, reason) {
      requireManager(actor);
      return tx(() => {
        const violation = repo.violation(id);
        if (!violation) throw missing('위반 기록');
        if (violation.status !== 'ACTIVE') throw invalidState('이미 철회된 위반 기록입니다.');
        const voided = repo.voidViolation(id, actor.id, reason);
        return { ...voided, liftedSanctions: liftAfterVoid(repo, voided) };
      });
    },

    /** 마이페이지·회원 관리: 위반 이력 + 제재 적용 여부 */
    summary(userId) {
      const violations = repo.violations({ userId });
      return { violations, sanction: sanctionStatus(repo, now, userId) };
    },
  };
}
