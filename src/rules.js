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
  REJECTED: '거절',
  CANCELLED: '취소',
  // 아래 두 값은 DB에 저장하지 않고 현재 시각으로 계산하는 표시 상태입니다.
  COMPLETED: '이용 완료',
  EXPIRED: '기한 만료',
});

// 겹치는 예약을 승인할 때 자동 거절되는 신청자, 이미 승인된 시간에 신청한 사용자에게 보여 주는 안내문
export const SLOT_TAKEN_MESSAGE =
  '이미 예약된 내용이 있습니다. 공식 행사 등으로 이용이 필요한 경우 담당 부서에 문의해주세요.';

export const NIGHT_PLEDGE = Object.freeze({
  version: '2026-12-v1',
  title: '야간 이용 서약서',
  items: [
    '18시 이후 강의실 이용 시 건물 출입 규정과 담당 부서의 안내를 따릅니다.',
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
