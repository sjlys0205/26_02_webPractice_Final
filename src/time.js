// 한국 시간(KST, UTC+9) 계산을 한 곳에 모읍니다.
// 서버(JCloud)의 OS 시간대가 UTC여도 같은 결과가 나오도록 TZ 환경변수에 의존하지 않습니다.
// 한국은 서머타임이 없으므로 +9시간 고정 오프셋으로 충분합니다.
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Date → { date: 'YYYY-MM-DD', hour: 0~23 } (KST 기준) */
export function kstParts(instant) {
  const shifted = new Date(instant.getTime() + KST_OFFSET_MS);
  return { date: shifted.toISOString().slice(0, 10), hour: shifted.getUTCHours() };
}

/** 'YYYY-MM-DD' 형식이면서 실제 존재하는 날짜인지 (예: 2026-02-30 거부) */
export function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addDays(date, days) {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

export function weekday(date) {
  return ['일', '월', '화', '수', '목', '금', '토'][new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** date의 startHour 정각이 이미 지났거나 지금인가? (시작된 예약은 승인·수정·취소 불가) */
export function hasStarted(date, startHour, now) {
  const { date: today, hour } = kstParts(now);
  if (date !== today) return date < today;
  return startHour <= hour;
}

/** date의 endHour 정각이 지났는가? (승인 예약 → 이용 완료로 표시) */
export function hasEnded(date, endHour, now) {
  const { date: today, hour } = kstParts(now);
  if (date !== today) return date < today;
  return endHour <= hour;
}

/** ISO 시각 → 'YYYY-MM-DD HH:mm' (KST) — 안내 문구용 */
export function formatKst(iso) {
  const shifted = new Date(new Date(iso).getTime() + KST_OFFSET_MS);
  return shifted.toISOString().slice(0, 16).replace('T', ' ');
}

export function addDaysToInstant(instant, days) {
  return new Date(instant.getTime() + days * 24 * 60 * 60 * 1000);
}

/** 'YYYY-MM-DD'의 hour시 정각(KST) → Date */
export function kstInstant(date, hour, minute = 0) {
  return new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+09:00`);
}

export const addMinutes = (instant, minutes) => new Date(instant.getTime() + minutes * 60 * 1000);
