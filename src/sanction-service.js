// 이용규칙 위반 누적에 따른 제재.
//
//   누적 구분  예약부도(NO_SHOW)          1회 경고 · 2회 30일 · 3회 90일 · 4회 영구 이용정지
//              예약부도 외 통합(GENERAL)  1회 경고 · 2회 7일 · 3회 14일 · 4회 30일 · 5회 180일 · 6회 영구 이용정지
//
// - 위반이 기록되는 트랜잭션 안에서 해당 구분의 유효 위반 수를 세어 그 단계의 제재를 저장합니다.
// - 제재 기간은 제재가 적용된 시점(now)부터 계산합니다.
// - 예약 제한·영구 정지가 적용되면 제한 기간(시작일~종료일, 영구 정지는 전체) 안의 아직 시작하지 않은
//   승인 대기 예약은 거절, 승인·취소 요청 예약은 승인 취소하고 SANCTION 이력을 남깁니다.
// - 위반이 철회되면 줄어든 누적 횟수보다 높은 단계의 제재를 해제합니다. (이미 취소된 예약은 되살리지 않습니다.)
import { AppError } from './errors.js';
import { PERMANENT_MESSAGE, SANCTION_KINDS, SANCTION_TRACKS, sanctionStep, trackOf } from './rules.js';
import { addDaysToInstant, formatKst, kstParts } from './time.js';

/** 지금 효력이 있는 제재 목록 (경고 제외) */
function effective(repo, userId, now) {
  const at = now().toISOString();
  return repo.sanctions(userId).filter(s => s.status === 'ACTIVE'
    && (s.kind === 'PERMANENT' || (s.kind === 'RESTRICTION' && s.endAt > at)));
}

/** 효력 있는 제재 중 가장 무거운 것: 영구 정지 > 종료가 가장 늦은 예약 제한 */
function strongest(list) {
  return list.find(s => s.kind === 'PERMANENT')
    ?? [...list].sort((a, b) => (a.endAt < b.endAt ? 1 : -1))[0] ?? null;
}

const restrictionMessage = s => `이용규칙 위반 누적으로 ${formatKst(s.endAt)}까지 예약이 제한되었습니다.`;

/**
 * 위반 기록 직후(같은 트랜잭션) 호출: 누적 횟수에 맞는 제재 저장 + 제한 기간 안의 예약 취소
 * @returns {{ sanction, cancelled: reservation[] }}
 */
export function applySanction(repo, now, actor, violation) {
  const track = trackOf(violation.type);
  const level = repo.activeViolationCount(violation.userId, track);
  const step = sanctionStep(track, level);
  if (!step) return { sanction: null, cancelled: [] };

  const start = now();
  const end = step.kind === 'RESTRICTION' ? addDaysToInstant(start, step.days) : null;
  const sanction = repo.insertSanction({
    userId: violation.userId, track, level, kind: step.kind, days: step.days ?? null,
    startAt: start.toISOString(), endAt: end?.toISOString() ?? null, violationId: violation.id,
  });
  if (step.kind === 'WARNING') return { sanction, cancelled: [] };

  // 제한 기간 안(영구 정지는 전체)의 아직 시작하지 않은 대기·승인·취소 요청 예약
  const { date: today, hour } = kstParts(start);
  const lastDate = end ? kstParts(end).date : null;
  const reason = step.kind === 'PERMANENT' ? PERMANENT_MESSAGE
    : `이용규칙 위반 누적에 따른 예약 제한(${step.days}일)으로 취소되었습니다.`;
  const cancelled = [];
  for (const r of repo.upcomingForUser(violation.userId, today, hour)) {
    if (lastDate && r.date > lastDate) continue;
    const to = r.status === 'PENDING' ? 'REJECTED' : 'REVOKED';
    cancelled.push(repo.setStatus(r.id, to, reason));
    repo.addHistory({ reservationId: r.id, actorId: actor.id, action: 'SANCTION', fromStatus: r.status, toStatus: to, reason });
  }
  return { sanction, cancelled };
}

/** 위반 철회 직후(같은 트랜잭션) 호출: 줄어든 횟수보다 높은 단계의 제재 해제 */
export function liftAfterVoid(repo, violation) {
  const track = trackOf(violation.type);
  const count = repo.activeViolationCount(violation.userId, track);
  const lifted = [];
  for (const s of repo.sanctions(violation.userId)) {
    if (s.status === 'ACTIVE' && s.track === track && s.level > count) {
      repo.liftSanction(s.id, `위반 기록 #${violation.id} 철회`);
      lifted.push(s.id);
    }
  }
  return lifted;
}

/** 신청·수정 전에 호출: 영구 정지 또는 예약 제한 중이면 거부 */
export function assertCanReserve(repo, now, userId) {
  const current = strongest(effective(repo, userId, now));
  if (!current) return;
  if (current.kind === 'PERMANENT') throw new AppError(403, 'ACCOUNT_SUSPENDED', PERMANENT_MESSAGE);
  throw new AppError(403, 'RESERVATION_RESTRICTED', restrictionMessage(current));
}

/** 마이페이지·회원 관리용 제재 현황 */
export function sanctionStatus(repo, now, userId) {
  const history = repo.sanctions(userId).map(s => ({ ...s, kindLabel: SANCTION_KINDS[s.kind], trackLabel: SANCTION_TRACKS[s.track].label }));
  const current = strongest(effective(repo, userId, now));
  const counts = Object.fromEntries(Object.keys(SANCTION_TRACKS).map(track => {
    const count = repo.activeViolationCount(userId, track);
    const next = sanctionStep(track, count + 1);
    return [track, { label: SANCTION_TRACKS[track].label, count, next: next && { ...next, label: SANCTION_KINDS[next.kind] } }];
  }));
  const warned = history.some(s => s.status === 'ACTIVE' && s.kind === 'WARNING');
  return {
    applied: !!current,
    kind: current?.kind ?? (warned ? 'WARNING' : null),
    until: current?.endAt ?? null,
    message: !current ? (warned ? '이용규칙 위반 경고를 받았습니다. 위반이 누적되면 예약이 제한됩니다.' : null)
      : current.kind === 'PERMANENT' ? PERMANENT_MESSAGE : restrictionMessage(current),
    counts,
    history,
  };
}
