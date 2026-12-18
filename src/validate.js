// 요청 본문의 "형식" 검사(타입·길이·허용 필드)를 담당합니다.
// 업무 규칙(운영 시간·중복·권한 등)은 서비스 계층에서 DB 상태와 함께 검사합니다.
import { bad } from './errors.js';
import { isValidDate } from './time.js';
import { CATEGORIES, MEMBER_NO, ROOM_TYPES } from './rules.js';

const length = value => [...value].length; // 이모지 등도 1자로 계산

export function objectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('JSON 객체 본문이 필요합니다.');
  return body;
}

export function onlyKeys(body, allowed, required = []) {
  objectBody(body);
  const unknown = Object.keys(body).filter(key => !allowed.includes(key));
  if (unknown.length) throw bad(`허용하지 않는 항목입니다: ${unknown.join(', ')}`);
  const absent = required.filter(key => body[key] === undefined);
  if (absent.length) throw bad(`필수 항목이 없습니다: ${absent.join(', ')}`);
}

export function emptyBody(body) {
  if (body !== undefined && (objectBody(body), Object.keys(body).length)) throw bad('본문 없이 요청하세요.');
}

export function text(value, label, min, max) {
  if (typeof value !== 'string') throw bad(`${label}은(는) 문자열이어야 합니다.`);
  const trimmed = value.trim();
  if (length(trimmed) < min || length(trimmed) > max) throw bad(`${label}은(는) ${min}~${max}자로 입력하세요.`);
  return trimmed;
}

export function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${label}은(는) ${min}~${max} 사이의 정수여야 합니다.`);
  return value;
}

export function positiveId(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value))) throw bad('ID 형식이 올바르지 않습니다.');
  return Number(value);
}

export function date(value, label = '날짜') {
  if (!isValidDate(value)) throw bad(`${label}는 YYYY-MM-DD 형식의 실제 날짜여야 합니다.`);
  return value;
}

const RESERVATION_KEYS = ['roomId', 'date', 'startHour', 'endHour', 'title', 'category', 'headcount', 'agreement', 'confirmOverlap', 'companions'];

/**
 * 이메일 형식 검사(소문자로 정규화). 가입·로그인·관리자의 담당자 계정 생성·회원 정보 수정에 공통 사용.
 *   로컬 부분: 영문·숫자·._%+- (점으로 시작·끝나거나 연속된 점 불가, 64자 이하)
 *   도메인: 점으로 구분된 영문·숫자·하이픈 이름(하이픈으로 시작·끝 불가) + 2자 이상의 영문 최상위 도메인
 */
const EMAIL_LOCAL = /^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*$/;
const EMAIL_DOMAIN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
export function email(value) {
  const normalized = text(value, '이메일', 5, 100).toLowerCase();
  const at = normalized.lastIndexOf('@');
  const local = normalized.slice(0, at), domain = normalized.slice(at + 1);
  if (at < 1 || local.length > 64 || !EMAIL_LOCAL.test(local) || !EMAIL_DOMAIN.test(domain)) {
    throw bad('유효한 이메일 주소가 아닙니다. (예: name@campus.ac.kr)');
  }
  return normalized;
}

/** 새 비밀번호 규칙: 영문과 숫자를 포함해 8~64자 */
export function newPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 64 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw bad('비밀번호는 영문과 숫자를 포함해 8~64자로 입력하세요.');
  }
  return value;
}

/** 학번(학생 9자리)·사번(교직원 5자리) 형식 */
export function memberNo(value, role) {
  const rule = MEMBER_NO[role];
  if (typeof value !== 'string' || !rule.pattern.test(value.trim())) throw bad(`${rule.label}은(는) 숫자 ${rule.digits}자리로 입력하세요.`);
  return value.trim();
}

/** 함께 이용하는 사람 [{ name, memberNo }] — 학번(9자리) 또는 사번(5자리) */
function companions(value) {
  if (!Array.isArray(value)) throw bad('이용자 목록은 배열이어야 합니다.');
  if (value.length > 100) throw bad('이용자는 100명까지 등록할 수 있습니다.');
  return value.map((item, i) => {
    onlyKeys(item, ['name', 'memberNo'], ['name', 'memberNo']);
    const no = typeof item.memberNo === 'string' ? item.memberNo.trim() : '';
    if (!/^(\d{9}|\d{5})$/.test(no)) throw bad(`${i + 1}번째 이용자의 학번(9자리) 또는 사번(5자리)을 확인하세요.`);
    return { name: text(item.name, `${i + 1}번째 이용자 이름`, 1, 30), memberNo: no };
  });
}
const RESERVATION_REQUIRED = ['roomId', 'date', 'startHour', 'endHour', 'title', 'category', 'headcount'];

/** 예약 신청(partial=false)·수정(partial=true) 본문 → 정규화된 객체 */
export function reservationInput(body, { partial = false } = {}) {
  onlyKeys(body, RESERVATION_KEYS, partial ? [] : RESERVATION_REQUIRED);
  if (partial && Object.keys(body).length === 0) throw bad('수정할 항목을 하나 이상 보내세요.');
  const out = {};
  if (body.roomId !== undefined) out.roomId = integer(body.roomId, '강의실 ID', 1, 1e9);
  if (body.date !== undefined) out.date = date(body.date);
  if (body.startHour !== undefined) out.startHour = integer(body.startHour, '시작 시각', 0, 23);
  if (body.endHour !== undefined) out.endHour = integer(body.endHour, '종료 시각', 1, 24);
  if (body.title !== undefined) out.title = text(body.title, '목적', 2, 30);
  if (body.category !== undefined) {
    if (!Object.hasOwn(CATEGORIES, body.category)) throw bad(`구분은 ${Object.keys(CATEGORIES).join(', ')} 중 하나여야 합니다.`);
    out.category = body.category;
  }
  if (body.headcount !== undefined) out.headcount = integer(body.headcount, '인원', 1, 1000);
  if (body.agreement !== undefined) {
    if (typeof body.agreement !== 'boolean') throw bad('이용 규정 동의 여부는 true/false여야 합니다.');
    out.agreement = body.agreement;
  }
  if (body.confirmOverlap !== undefined) {
    if (typeof body.confirmOverlap !== 'boolean') throw bad('동시간 예약 진행 여부는 true/false여야 합니다.');
    out.confirmOverlap = body.confirmOverlap;
  }
  if (body.companions !== undefined) out.companions = companions(body.companions);
  return out;
}

const ROOM_KEYS = ['name', 'location', 'roomType', 'capacity', 'allowStudent', 'allowStaff', 'sortOrder'];

/** 강의실 속성: 강의실 명, 위치, 구분, 수용 인원, 대여 가능 대상(학생·교직원) */
export function roomInput(body, { partial = false } = {}) {
  onlyKeys(body, ROOM_KEYS, partial ? [] : ['name', 'location', 'roomType', 'capacity', 'allowStudent', 'allowStaff']);
  if (partial && Object.keys(body).length === 0) throw bad('수정할 항목을 하나 이상 보내세요.');
  const out = {};
  if (body.name !== undefined) out.name = text(body.name, '강의실 명', 1, 40);
  if (body.location !== undefined) out.location = text(body.location, '위치', 1, 30);
  if (body.roomType !== undefined) {
    if (!Object.hasOwn(ROOM_TYPES, body.roomType)) throw bad(`강의실 구분은 ${Object.keys(ROOM_TYPES).join(', ')} 중 하나여야 합니다.`);
    out.roomType = body.roomType;
  }
  if (body.capacity !== undefined) out.capacity = integer(body.capacity, '수용 인원', 1, 1000);
  for (const key of ['allowStudent', 'allowStaff']) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'boolean') throw bad('대여 가능 대상은 true/false로 보내세요.');
      out[key] = body[key];
    }
  }
  if (body.sortOrder !== undefined) out.sortOrder = integer(body.sortOrder, '정렬 순서', 0, 9999);
  return out;
}

export function reasonInput(body, label = '사유') {
  onlyKeys(body, ['reason'], ['reason']);
  return text(body.reason, label, 2, 200);
}
