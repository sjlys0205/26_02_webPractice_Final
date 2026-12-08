// 회원 관리(담당자 전용): 교직원 가입 승인·거절, 신분(학생↔교직원) 변경.
//
// 계정 상태 전이
//   [PENDING] ──담당자 승인──▶ [ACTIVE]
//      └──────담당자 거절(사유)──▶ [REJECTED]   (종료 상태: 로그인 불가, 추가 변경 없음)
//   학생 가입은 처음부터 ACTIVE입니다.
import { forbidden, invalidState, missing, conflict } from './errors.js';
import { inTransaction } from './transaction.js';
import { kstParts } from './time.js';

export function createUserService(repo, now = () => new Date()) {
  const tx = work => inTransaction(repo.db, work);

  /** 담당자 → 대상 존재 → 담당자 계정은 변경 대상이 아님 */
  function target(actor, id) {
    if (actor.role !== 'MANAGER') throw forbidden();
    const user = repo.user(id);
    if (!user) throw missing('회원');
    if (user.role === 'MANAGER') throw forbidden();
    return user;
  }

  return {
    approve(actor, id) {
      return tx(() => {
        const user = target(actor, id);
        if (user.status !== 'PENDING') throw invalidState('승인 대기 중인 계정만 승인할 수 있습니다.');
        return repo.reviewUser(id, 'ACTIVE', actor.id);
      });
    },

    reject(actor, id, reason) {
      return tx(() => {
        const user = target(actor, id);
        if (user.status !== 'PENDING') throw invalidState('승인 대기 중인 계정만 거절할 수 있습니다.');
        return repo.reviewUser(id, 'REJECTED', actor.id, reason);
      });
    },

    /**
     * 신분 변경(학생 ↔ 교직원). 활성 계정만 바꿀 수 있습니다.
     * 교직원 → 학생으로 바꿀 때, 학생이 예약할 수 없는 강의실에 예정된 예약이 있으면 거절합니다.
     * (이미 받은 예약이 새 신분의 규칙과 어긋난 채 남지 않도록)
     */
    changeRole(actor, id, role, memberNo) {
      return tx(() => {
        const user = target(actor, id);
        if (user.status !== 'ACTIVE') throw invalidState('활성 계정만 신분을 변경할 수 있습니다.');
        if (user.role === role) throw invalidState('이미 같은 신분입니다.');
        if (role === 'STUDENT') {
          const { date, hour } = kstParts(now());
          const blocked = repo.upcomingForUser(id, date, hour).filter(r => !r.roomAllowStudent);
          if (blocked.length) {
            throw conflict('ROLE_CONFLICT', `학생이 예약할 수 없는 강의실에 예정된 예약 ${blocked.length}건이 있어 학생으로 변경할 수 없습니다.`);
          }
        }
        if (repo.userByMemberNo(memberNo, id)) throw conflict('MEMBER_NO_TAKEN', '이미 다른 회원이 사용 중인 학번·사번입니다.');
        return repo.setUserRole(id, role, memberNo);
      });
    },
  };
}
