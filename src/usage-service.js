// 체크인·이용 완료·예약부도(No-Show) 처리
//
//   체크인 대상(학생이 신청한 스터디룸·세미나실 예약)
//          이용 시작 10분 전 ~ 시작 20분 후 사이에 [내 예약]에서 [체크인] → 이용 완료(COMPLETED)
//          시작 20분이 지나도록 체크인하지 않으면 → 자동 예약부도(NO_SHOW) + 예약부도 위반 기록 + 누적 제재
//          (차후 GPS·코드 인증으로 대체할 수 있도록 체크인 절차를 이 파일 한 곳에 모았습니다)
//   그 밖의 예약(교직원, 학생의 일반 강의실 등, 담당부서 입력) 이용 시작 5분 후 → 자동 이용 완료
//   담당자·관리자는 이용이 시작된 예약의 이용 완료 ↔ 예약부도를 자유롭게 변경
//     → 예약부도로 바꾸면 위반 기록(+제재), 이용 완료로 바꾸면 그 예약의 예약부도 위반을 철회(+제재 해제)
//
// 자동 처리(settle)는 API 요청마다, 그리고 서버에서 1분마다 실행합니다. 처리 대상이 없으면 조회만 합니다.
import { AppError, conflict, forbidden, invalidState, missing } from './errors.js';
import { inTransaction } from './transaction.js';
import { POLICY, isOperator, requiresCheckIn } from './rules.js';
import { addMinutes, hasStarted, kstInstant, kstParts } from './time.js';
import { recordViolation } from './violation-service.js';
import { liftAfterVoid } from './sanction-service.js';

/** 자동 처리 주체(이력·위반 기록의 actor가 NULL로 저장되어 '시스템'으로 표시) */
const SYSTEM = Object.freeze({ id: null, role: 'SYSTEM' });

export function createUsageService(repo, now = () => new Date(), view = r => r) {
  const tx = work => inTransaction(repo.db, work);
  const startOf = r => kstInstant(r.date, r.startHour);
  const checkInOpens = r => addMinutes(startOf(r), -POLICY.checkInOpensBefore);
  const checkInCloses = r => addMinutes(startOf(r), POLICY.checkInClosesAfter);
  const autoCompletes = r => addMinutes(startOf(r), POLICY.autoCompleteAfter);
  const checkInTarget = r => requiresCheckIn(r.userRole, r.roomType, r.enteredBy);
  /** 체크인 대상이면 미체크인 시 자동 예약부도, 아니면 자동 이용 완료 */
  const settlement = r => (checkInTarget(r)
    ? { at: checkInCloses(r), to: 'NO_SHOW', action: 'AUTO_NO_SHOW' }
    : { at: autoCompletes(r), to: 'COMPLETED', action: 'AUTO_COMPLETE' });

  return {
    /**
     * 자동 처리: 체크인 대상 미체크인 → 예약부도(+위반·제재), 그 밖 → 이용 완료. 처리한 예약 목록을 돌려줍니다.
     * 대상 조회는 트랜잭션 밖에서 가볍게 하고, 처리할 때 트랜잭션 안에서 상태를 다시 확인합니다.
     */
    settle() {
      const current = now();
      const due = repo.dueForSettlement(kstParts(current).date).filter(r => settlement(r).at <= current);
      if (!due.length) return [];
      return tx(() => due.flatMap(candidate => {
        const r = repo.reservation(candidate.id);
        if (!r || r.status !== 'APPROVED' || settlement(r).at > current) return [];
        const { to, action } = settlement(r);
        const reason = to === 'NO_SHOW'
          ? `이용 시작 ${POLICY.checkInClosesAfter}분 후까지 체크인 없음(자동 처리)`
          : `이용 시작 ${POLICY.autoCompleteAfter}분 후 자동 이용 완료`;
        const updated = repo.setStatus(r.id, to);
        repo.addHistory({ reservationId: r.id, actorId: null, action, fromStatus: 'APPROVED', toStatus: to, reason });
        if (to === 'NO_SHOW') recordViolation(repo, now, SYSTEM, updated, 'NO_SHOW', reason);
        return [updated];
      }));
    },

    /** 체크인: 본인 → 체크인 대상 → 승인 → 시작 10분 전 ~ 시작 20분 후 → 이용 완료 + CHECK_IN 이력 */
    checkIn(actor, id) {
      return view(tx(() => {
        const r = repo.reservation(id);
        if (!r) throw missing('예약');
        if (r.userId !== actor.id) throw forbidden();
        if (r.status === 'COMPLETED') throw invalidState('이미 체크인했거나 이용 완료된 예약입니다.');
        if (r.status !== 'APPROVED') throw invalidState('승인된 예약만 체크인할 수 있습니다.');
        if (!checkInTarget(r)) throw conflict('CHECK_IN_NOT_REQUIRED', `체크인이 필요 없는 예약입니다. 이용 시작 ${POLICY.autoCompleteAfter}분 후 자동으로 이용 완료 처리됩니다.`);
        const at = now();
        if (at < checkInOpens(r)) throw conflict('CHECK_IN_NOT_OPEN', `이용 시작 ${POLICY.checkInOpensBefore}분 전부터 체크인할 수 있습니다.`);
        if (at >= checkInCloses(r)) throw conflict('CHECK_IN_CLOSED', `체크인 가능 시간(시작 ${POLICY.checkInClosesAfter}분 후까지)이 지났습니다.`);
        const done = repo.checkIn(r.id, at.toISOString());
        repo.addHistory({ reservationId: r.id, actorId: actor.id, action: 'CHECK_IN', fromStatus: 'APPROVED', toStatus: 'COMPLETED' });
        return done;
      }));
    },

    /**
     * 담당자·관리자: 이용 완료 ↔ 예약부도 변경 (이용 시작 이후, 승인·이용 완료·예약부도 상태)
     *   → NO_SHOW: 예약부도 위반 기록 + 누적 제재
     *   → COMPLETED: 이 예약의 유효한 예약부도 위반 철회 + 제재 해제
     */
    change(actor, id, status, reason = null) {
      if (!isOperator(actor)) throw forbidden();
      if (!['COMPLETED', 'NO_SHOW'].includes(status)) throw new AppError(400, 'BAD_INPUT', 'status는 COMPLETED 또는 NO_SHOW입니다.');
      return tx(() => {
        const r = repo.reservation(id);
        if (!r) throw missing('예약');
        if (!['APPROVED', 'COMPLETED', 'NO_SHOW'].includes(r.status)) throw invalidState('승인·이용 완료·예약부도 상태의 예약만 변경할 수 있습니다.');
        if (r.status === status) throw invalidState('이미 같은 상태입니다.');
        if (!hasStarted(r.date, r.startHour, now())) throw conflict('NOT_STARTED', '이용 시작 시각 이후에만 이용 완료·예약부도로 변경할 수 있습니다.');
        const updated = repo.setStatus(r.id, status);
        repo.addHistory({ reservationId: r.id, actorId: actor.id, action: status === 'NO_SHOW' ? 'NO_SHOW' : 'USAGE_CHANGE', fromStatus: r.status, toStatus: status, reason });
        if (status === 'NO_SHOW') {
          const violation = recordViolation(repo, now, actor, updated, 'NO_SHOW', reason);
          return { reservation: view(updated), violation };
        }
        const active = repo.activeViolation(r.id, 'NO_SHOW');
        if (!active) return { reservation: view(updated), violation: null };
        const voided = repo.voidViolation(active.id, actor.id, `이용 완료로 변경${reason ? ': ' + reason : ''}`);
        return { reservation: view(updated), violation: null, voidedViolation: voided, liftedSanctions: liftAfterVoid(repo, voided) };
      });
    },
  };
}
