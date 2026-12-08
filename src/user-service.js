// 회원 관리
//   담당자·관리자: 교직원 가입 승인·거절, 신분(학생↔교직원) 변경
//   관리자만: 회원 정보(이메일·이름·학번/사번·소속) 수정, 담당자 계정 생성
//
// 계정 상태 전이
//   [PENDING] ──담당자 승인──▶ [ACTIVE]
//      └──────담당자 거절(사유)──▶ [REJECTED]   (종료 상태: 로그인 불가, 추가 변경 없음)
//   학생 가입은 처음부터 ACTIVE입니다.
import { forbidden, invalidState, missing, conflict, bad } from './errors.js';
import { hashPassword } from './password.js';
import { isOperator, MEMBER_NO } from './rules.js';
import { inTransaction } from './transaction.js';
import { kstParts } from './time.js';

export function createUserService(repo, now = () => new Date()) {
  const tx = work => inTransaction(repo.db, work);

  /** 담당자·관리자 → 대상 존재 → 담당자·관리자 계정은 승인·신분 변경 대상이 아님 */
  function target(actor, id) {
    if (!isOperator(actor)) throw forbidden();
    const user = repo.user(id);
    if (!user) throw missing('회원');
    if (isOperator(user)) throw forbidden();
    return user;
  }
  const requireAdmin = actor => { if (actor.role !== 'ADMIN') throw forbidden(); };
  const emailTaken = () => conflict('EMAIL_TAKEN', '이미 등록된 이메일입니다.');
  const memberNoTaken = () => conflict('MEMBER_NO_TAKEN', '이미 다른 회원이 사용 중인 학번·사번입니다.');
  /** 이메일·번호 중복 검사(트랜잭션 안). exceptId: 수정 중인 회원 자신 */
  function assertUnique({ email, memberNo }, exceptId = 0) {
    if (email !== undefined && repo.userByEmail(email, exceptId)) throw emailTaken();
    if (memberNo !== undefined && repo.userByMemberNo(memberNo, exceptId)) throw memberNoTaken();
  }
  /** 동시 요청으로 중복 검사를 함께 통과한 경우 UNIQUE 제약 오류를 409로 변환 */
  function uniqueGuard(work) {
    try { return work(); } catch (error) {
      const message = String(error.message);
      if (message.includes('member_no')) throw memberNoTaken();
      if (message.includes('UNIQUE') && message.includes('email')) throw emailTaken();
      throw error;
    }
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
        if (repo.userByMemberNo(memberNo, id)) throw memberNoTaken();
        return repo.setUserRole(id, role, memberNo);
      });
    },

    /**
     * 관리자: 담당자 계정 생성 (가입 신청 없이 바로 ACTIVE). input은 라우터에서 형식 검사를 마친 값
     * {email(유효성 검사·소문자), name, memberNo(사번 5자리), department, password}
     */
    createManager(actor, { email, name, memberNo, department, password }) {
      requireAdmin(actor);
      const { salt, hash } = hashPassword(password);
      return uniqueGuard(() => tx(() => {
        assertUnique({ email, memberNo });
        return repo.insertUser({ email, name, memberNo, role: 'MANAGER', department, status: 'ACTIVE', salt, hash, reviewedBy: actor.id });
      }));
    },

    /**
     * 관리자: 회원 정보 수정 {email?, name?, memberNo?, department?}
     * 학번·사번 형식은 대상 회원의 신분(학생 9자리, 그 외 5자리)으로 검사합니다.
     */
    updateInfo(actor, id, patch) {
      requireAdmin(actor);
      return uniqueGuard(() => tx(() => {
        const user = repo.user(id);
        if (!user) throw missing('회원');
        const rule = MEMBER_NO[user.role];
        if (patch.memberNo !== undefined && !rule.pattern.test(patch.memberNo)) {
          throw bad(`${user.name} 님은 ${rule.label}(숫자 ${rule.digits}자리)을 입력해야 합니다.`);
        }
        const department = patch.department === undefined ? user.department : patch.department;
        if (user.role === 'STAFF' && !department) throw bad('교직원은 소속을 비울 수 없습니다.');
        assertUnique(patch, id);
        return repo.updateUserInfo(id, {
          email: patch.email ?? user.email, name: patch.name ?? user.name, memberNo: patch.memberNo ?? user.memberNo, department,
        });
      }));
    },
  };
}
