// 업무 정책 값을 한 곳에서 관리합니다. 화면은 GET /api/policies로 같은 값을 받아 안내에 사용하고,
// 최종 판단은 항상 서버(reservation-service.js)가 이 값으로 합니다.
import { hasStarted } from './time.js';

export const POLICY = Object.freeze({
  openHour: 9,              // 1교시 시작
  dayEndHour: 19,           // 10교시(18:00~18:50)까지 일반 이용. 19시 이후로 이어지는 예약은 야간 이용
  nightEndHour: 23,         // 야간 이용 종료(마지막 예약 종료 시각)
  maxDaysAhead: 30,         // 오늘부터 30일 이내
  studentMaxHoursPerDay: 3, // 학생: 같은 날 대기+승인 예약 합계
  // 체크인·예약부도 처리 기준 (분) — 체크인 대상: 학생이 신청한 스터디룸·세미나실 예약
  checkInOpensBefore: 10,   // 체크인 대상: 이용 시작 10분 전부터 [체크인] 가능
  checkInClosesAfter: 20,   // 체크인 대상: 이용 시작 20분 후까지 체크인하지 않으면 자동 예약부도
  autoCompleteAfter: 5,     // 그 밖의 예약: 이용 시작 5분 후 자동 이용 완료
});

export const ROLES = Object.freeze({ STUDENT: '학생', STAFF: '교직원', MANAGER: '담당자', ADMIN: '관리자' });
export const RESERVER_ROLES = ['STUDENT', 'STAFF'];
// 운영 업무(예약 승인·수정, 강의실, 위반, 가입 승인)는 담당자와 관리자가 함께 수행합니다.
// 관리자는 여기에 더해 회원 정보 수정과 담당자 계정 생성을 할 수 있습니다.
export const OPERATOR_ROLES = ['MANAGER', 'ADMIN'];
export const isOperator = user => OPERATOR_ROLES.includes(user?.role);

export const CATEGORIES = Object.freeze({
  CLASS: '수업',
  SEMINAR: '세미나',
  STUDY: '스터디',
  MEETING: '회의',
  EVENT: '행사',
  ETC: '기타',
});

export const ROOM_TYPES = Object.freeze({ CLASSROOM: '강의실', SEMINAR: '세미나실', MEETING: '회의실', STUDY: '스터디룸' });

// 계정 상태: 교직원으로 가입하면 PENDING, 담당자 승인 시 ACTIVE, 거절 시 REJECTED
export const ACCOUNT_STATUSES = Object.freeze({ PENDING: '승인 대기', ACTIVE: '활성', REJECTED: '가입 거절' });

export const STATUSES = Object.freeze({
  PENDING: '승인 대기',
  APPROVED: '승인',
  CANCEL_REQUESTED: '취소 요청',   // 승인된 예약을 이용자가 취소 요청 → 담당자 처리 대기 (자리는 계속 점유)
  COMPLETED: '이용 완료',          // 체크인 대상: 체크인 / 그 밖: 시작 5분 후 자동 / 담당자 변경
  REVOKED: '승인 취소',            // 담당자가 취소 요청을 승인했거나 강의실 운영 중지로 승인이 취소됨
  NO_SHOW: '예약부도(No-Show)',            // 승인된 예약을 별도 통보 없이 이용하지 않음(담당자 확인)
  REJECTED: '거절',
  CANCELLED: '취소',               // 승인 전(대기 중) 본인 취소
  // 아래 값은 DB에 저장하지 않고 현재 시각으로 계산하는 표시 상태입니다.
  EXPIRED: '기한 만료',            // 대기 예약이 처리되지 않은 채 시작 시각이 지남
});

/** 강의실·시간을 점유하는 상태 (겹침 검사·대시보드 표시·학생 시간 합계 기준) */
export const OCCUPYING = ['APPROVED', 'CANCEL_REQUESTED', 'COMPLETED', 'NO_SHOW'];
/** 이용자 본인의 시간 중복·시간 한도 계산에 포함하는 상태 */
export const ACTIVE_FOR_USER = ['PENDING', 'APPROVED', 'CANCEL_REQUESTED', 'COMPLETED'];

// 이용규칙 위반 유형
export const VIOLATION_TYPES = Object.freeze({
  SAME_DAY_CANCEL: '당일 취소',
  NO_SHOW: '예약부도(No-Show)',     // 승인된 예약을 당일 별도 통보 없이 이용하지 않음
  POOR_CLEANUP: '사용 후 정리 미흡',
  OTHER: '기타',
});

// ── 제재 기준 ────────────────────────────────────────────────
// 예약부도는 다른 유형과 별도로 누적하고, 예약부도 이외의 유형(당일 취소·정리 미흡·기타)은 유형과 관계없이 통합해 누적합니다.
// 누적 횟수(철회되지 않은 위반 수)에 해당하는 단계의 제재를 위반이 기록된 시점부터 적용합니다.
// 마지막 단계를 넘는 횟수는 마지막 단계(영구 이용정지)를 적용합니다.
const WARNING = { kind: 'WARNING' };
const restrict = days => ({ kind: 'RESTRICTION', days });
const PERMANENT = { kind: 'PERMANENT' };

export const SANCTION_TRACKS = Object.freeze({
  NO_SHOW: { label: '예약부도(No-Show)', ladder: [WARNING, restrict(30), restrict(90), PERMANENT] },
  GENERAL: { label: '예약부도 외 위반(통합)', ladder: [WARNING, restrict(7), restrict(14), restrict(30), restrict(180), PERMANENT] },
});
export const SANCTION_KINDS = Object.freeze({ WARNING: '경고', RESTRICTION: '예약 제한', PERMANENT: '영구 이용정지' });
export const PERMANENT_MESSAGE = '강의실 이용 규정에 따라 이용이 제한되었습니다. 담당 부서에 문의하시기 바랍니다.';

/** 위반 유형 → 제재 누적 구분 */
export const trackOf = type => (type === 'NO_SHOW' ? 'NO_SHOW' : 'GENERAL');

/** 누적 구분과 횟수 → 적용할 제재 단계 { kind, days? } (횟수 0이면 null) */
export function sanctionStep(track, count) {
  if (count < 1) return null;
  const { ladder } = SANCTION_TRACKS[track];
  return ladder[Math.min(count, ladder.length) - 1];
}

// 학번(학생) 9자리, 사번(교직원·담당자) 5자리
const STAFF_NO = { label: '사번', pattern: /^\d{5}$/, digits: 5 };
export const MEMBER_NO = Object.freeze({ STUDENT: { label: '학번', pattern: /^\d{9}$/, digits: 9 }, STAFF: STAFF_NO, MANAGER: STAFF_NO, ADMIN: STAFF_NO });

// 함께 이용할 사람을 등록해야 하는 강의실 구분과 최소 등록 비율(신청자 포함)
export const MEMBER_ROOM_TYPES = ['SEMINAR', 'STUDY'];
export const minMembers = capacity => Math.ceil(capacity / 2);

// 체크인 대상: 학생이 직접 신청한 스터디룸·세미나실 예약 (담당부서 입력 제외). 그 밖의 예약은 시작 5분 후 자동 이용 완료
export const CHECK_IN_ROOM_TYPES = ['SEMINAR', 'STUDY'];
export const requiresCheckIn = (role, roomType, enteredBy = null) =>
  role === 'STUDENT' && CHECK_IN_ROOM_TYPES.includes(roomType) && enteredBy === null;

// 겹치는 예약을 승인할 때 자동 거절되는 신청자, 이미 승인된 시간에 신청한 사용자에게 보여 주는 안내문
export const SLOT_TAKEN_MESSAGE =
  '이미 예약된 내용이 있습니다. 공식 행사 등으로 이용이 필요한 경우 담당 부서에 문의해주세요.';

// 같은 신청자가 같은 시간에 다른 강의실 예약(대기·승인)을 이미 가진 상태에서 추가로 신청할 때 진행 여부를 묻는 안내문
// (시험·행사처럼 여러 강의실을 한 번에 잡는 경우가 있어 막지 않고 한 번 더 확인합니다)
export const OVERLAP_CONFIRM_MESSAGE = '동일한 시간대로 신청(승인)된 예약이 있습니다. 예약을 진행하시겠습니까?';
// 학생 본인의 신청·수정은 동시간 다른 강의실 예약을 허용하지 않고 담당 부서로 안내합니다(담당부서 입력·담당자 수정은 재확인 후 가능).
export const STUDENT_OVERLAP_MESSAGE = '동일한 시간대로 신청(승인)된 예약이 있습니다. 해당 시간대에 추가적인 예약이 필요한 경우 담당 부서에 문의하세요.';

// 이용 규정 동의서: 모든 이용자 신청·수정 직전에 동의를 받습니다. 신분(학생·교직원) × 주간·야간(19시 이후로 이어지는 예약) 4종
const AGREEMENT_VERSION = '2026-12-v2';
const ladderText = track => SANCTION_TRACKS[track].ladder
  .map((step, i) => `${i + 1}회 ${step.kind === 'RESTRICTION' ? `${step.days}일 예약 제한` : step.kind === 'WARNING' ? '경고' : '영구 이용정지'}`)
  .join(' · ');
function buildAgreement(checkIn, night) {
  return Object.freeze({
    kind: `${night ? 'NIGHT' : 'DAY'}${checkIn ? '_CHECKIN' : ''}`,
    version: AGREEMENT_VERSION,
    title: `${night ? '야간예약' : '일반예약'} 이용 규정${checkIn ? ' (스터디룸·세미나실 학생 예약)' : ''}`,
    intro: '신청자는 아래 사항을 준수하여야 합니다.',
    rules: [
      { text: '대여가 승인된 내용에 대하여 변동이 생긴 경우 즉시 담당부서에 통보하거나 신청 내용을 변경하여 대여 현황이 현행화 되도록 하여야 합니다.' },
      { text: '대여가 승인된 경우 해당 공간을 승인된 내용에 맞춰 실제 이용을 하여야 합니다.',
        note: checkIn ? '(이용시작시간-10분~이용시작시간+20분 이내 예약 페이지에서 체크인 버튼을 눌러 체크인 필수)' : null },
      { text: '대여 공간의 기자재 및 비품을 사용하는 경우 파손되지 않도록 주의를 기울여야 합니다.' },
      ...(night ? [{ text: '야간에 공간 이용 시 큰 소음이 발생하지 않도록 유의하여야 합니다.' }] : []),
      { text: '공간을 모두 이용 한 뒤 다음 사항을 이행하고 이행여부를 확인하여야 합니다.',
        sub: ['사용한 공간의 창문 닫기', '사용한 공간에 켜져있는 모든 기자재 전원 끄기', '사용한 공간에 켜져있는 모든 냉·난방기 전원 끄기', '사용한 공간에 켜져있는 모든 전등 끄기'] },
    ],
    sanctionIntro: '위 규정을 준수하지 않은 경우 아래와 같은 제재가 적용됩니다.',
    sanctions: Object.keys(SANCTION_TRACKS).map(track => `${SANCTION_TRACKS[track].label}: ${ladderText(track)}`),
    closing: '신청자 본인은 위 내용을 준수할 것을 확인하였으며, 준수하지 않은 경우 그에 따른 어떤 불이익도 감수하겠습니다.',
  });
}
export const AGREEMENTS = Object.freeze(Object.fromEntries(
  [false, true].flatMap(checkIn => [false, true].map(night => buildAgreement(checkIn, night))).map(a => [a.kind, a])));
/** 신청자 신분과 종료 시각으로 받을 동의서 */
export const agreementFor = (role, endHour, roomType) =>
  AGREEMENTS[`${endHour > POLICY.dayEndHour ? 'NIGHT' : 'DAY'}${requiresCheckIn(role, roomType) ? '_CHECKIN' : ''}`];
export const AGREEMENT_REQUIRED_MESSAGE = '이용 규정에 동의하지 않으면 예약을 할 수 없습니다.';

/** 1시간 = 1교시. 9시 → 1교시(09:00~09:50) … 18시 → 10교시, 19시 이후는 야간 */
export function periods() {
  const list = [];
  for (let hour = POLICY.openHour; hour < POLICY.nightEndHour; hour++) {
    const hh = String(hour).padStart(2, '0');
    const period = hour - POLICY.openHour + 1;
    list.push({
      hour,
      // 예시 대시보드처럼 10교시(18:00)까지는 교시, 19시부터는 야간으로 표기합니다.
      label: period <= 10 ? `${period}교시` : `야간`,
      time: `${hh}:00-${hh}:50`,
      // 19시 이후는 야간 시간대(야간예약 이용 규정 적용)
      night: hour >= POLICY.dayEndHour,
    });
  }
  return list;
}

/** DB 상태 + 현재 시각 → 화면에 보여 줄 상태 */
export function displayStatus(reservation, now) {
  if (reservation.status === 'PENDING' && hasStarted(reservation.date, reservation.startHour, now)) return 'EXPIRED';
  return reservation.status;
}
