// 업무 정책 값을 한 곳에서 관리합니다. 화면은 GET /api/policies로 같은 값을 받아 안내에 사용하고,
// 최종 판단은 항상 서버(reservation-service.js)가 이 값으로 합니다.
import { hasEnded, hasStarted } from './time.js';

export const POLICY = Object.freeze({
  openHour: 9,              // 1교시 시작
  dayEndHour: 19,           // 10교시(18:00~18:50)까지 일반 이용. 19시 이후로 이어지는 예약은 야간 이용
  nightEndHour: 23,         // 야간 이용 종료(마지막 예약 종료 시각)
  maxDaysAhead: 30,         // 오늘부터 30일 이내
  studentMaxHoursPerDay: 3, // 학생: 같은 날 대기+승인 예약 합계
});

export const ROLES = Object.freeze({ STUDENT: '학생', STAFF: '교직원', MANAGER: '담당자' });
export const RESERVER_ROLES = ['STUDENT', 'STAFF'];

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
  REVOKED: '승인 취소',            // 담당자가 취소 요청을 승인했거나 강의실 운영 중지로 승인이 취소됨
  NO_SHOW: 'No-Show',              // 승인된 예약을 별도 통보 없이 이용하지 않음(담당자 확인)
  REJECTED: '거절',
  CANCELLED: '취소',               // 승인 전(대기 중) 본인 취소
  // 아래 두 값은 DB에 저장하지 않고 현재 시각으로 계산하는 표시 상태입니다.
  COMPLETED: '이용 완료',          // 승인 예약의 종료 시각이 지남
  EXPIRED: '기한 만료',            // 대기 예약이 처리되지 않은 채 시작 시각이 지남
});

/** 강의실·시간을 점유하는 상태 (겹침 검사·대시보드 표시·학생 시간 합계 기준) */
export const OCCUPYING = ['APPROVED', 'CANCEL_REQUESTED', 'NO_SHOW'];
/** 이용자 본인의 시간 중복·시간 한도 계산에 포함하는 상태 */
export const ACTIVE_FOR_USER = ['PENDING', 'APPROVED', 'CANCEL_REQUESTED'];

// 이용규칙 위반 유형
export const VIOLATION_TYPES = Object.freeze({
  SAME_DAY_CANCEL: '당일 취소',
  NO_SHOW: '노쇼(당일 무통보 미이용)',
  POOR_CLEANUP: '사용 후 정리 미흡',
  OTHER: '기타',
});

/**
 * 누적 위반에 따른 제재 판단. 제재 기준은 추후 정하기로 해서 지금은 "적용 중인 제재 없음"만 반환합니다.
 * 기준이 정해지면 이 함수(와 예약 신청 시 검사)만 바꾸면 됩니다. 입력은 철회되지 않은(ACTIVE) 위반 목록입니다.
 */
export function sanctionFor(activeViolations) {
  const counts = Object.fromEntries(Object.keys(VIOLATION_TYPES).map(type => [type, 0]));
  for (const v of activeViolations) counts[v.type]++;
  return { applied: false, title: null, until: null, message: '현재 적용 중인 제재가 없습니다.', total: activeViolations.length, counts };
}

// 겹치는 예약을 승인할 때 자동 거절되는 신청자, 이미 승인된 시간에 신청한 사용자에게 보여 주는 안내문
export const SLOT_TAKEN_MESSAGE =
  '이미 예약된 내용이 있습니다. 공식 행사 등으로 이용이 필요한 경우 담당 부서에 문의해주세요.';

export const NIGHT_PLEDGE = Object.freeze({
  version: '2026-12-v1',
  title: '야간 이용 서약서',
  items: [
    '19시 이후 강의실 이용 시 건물 출입 규정과 담당 부서의 안내를 따릅니다.',
    '이용 인원은 신청한 인원을 넘지 않으며, 외부인을 동반하지 않습니다.',
    '이용 후 전등·냉난방기·빔프로젝터를 끄고 문단속을 확인합니다.',
    '시설 파손·분실이 발생하면 즉시 담당 부서에 알리고 책임을 집니다.',
    '23시 이전에 퇴실하며, 규정 위반 시 이후 예약이 제한될 수 있습니다.',
  ],
});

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
      // 19시 이후(야간) 이용은 야간 서약이 필요합니다.
      pledgeRequired: hour >= POLICY.dayEndHour,
    });
  }
  return list;
}

/** DB 상태 + 현재 시각 → 화면에 보여 줄 상태 */
export function displayStatus(reservation, now) {
  if (reservation.status === 'APPROVED' && hasEnded(reservation.date, reservation.endHour, now)) return 'COMPLETED';
  if (reservation.status === 'PENDING' && hasStarted(reservation.date, reservation.startHour, now)) return 'EXPIRED';
  return reservation.status;
}
