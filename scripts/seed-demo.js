// 시연·채점용 예시 데이터: 컴퓨터인공지능학부 2학기 개설 교과목(수강신청 가이드 5. 학년별 개설 교과목)을
// 7호관 강의실에 주간 시간표로 배정해 오늘부터 N일간 넣습니다. (기본 3일, --days 14처럼 지정, 이미 넣은 날짜는 건너뜀)
//   - 수업: 월~금, 분반마다 주 3시간(2시간 + 1시간, 다른 요일 같은 시각), 09~19시 안에서 자동 배정
//     실습 과목은 전산실(204호·330호), 그 밖은 일반 강의실. 같은 강의실·같은 교수의 시간이 겹치지 않게 배정
//     수업은 교직원 명의(가상의 교수 계정) → 시작 5분 후 자동 이용 완료
//   - 그 밖: 회의실 회의, 세미나실 모임, 학생 신청 대기(겹치는 신청 2건 → 승인·자동 거절 시연)
//   - 체크인이 필요한 예약(학생의 스터디룸·세미나실)은 오늘만 장학생·임학생 명의 → 채점용 계정에 예약부도가 쌓이지 않음
// 시연 데이터이므로 "지난 시간 신청 불가" 규칙을 거치지 않고 저장하지만, 같은 시간 이중 승인은 DB 트리거가 막습니다.
// 위반은 서비스와 같은 recordViolation으로 기록해 누적 제재(경고·예약 제한)도 함께 적용됩니다.
import { defaultDbPath, openDb } from '../src/db.js';
import { kstParts, addDays, kstInstant } from '../src/time.js';
import { inTransaction } from '../src/transaction.js';
import { createRepository } from '../src/repository.js';
import { recordViolation } from '../src/violation-service.js';
import { agreementFor } from '../src/rules.js';

const daysArg = process.argv.indexOf('--days');
const DAYS = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 3;
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 30) throw new Error('--days는 1~30');

const db = openDb(process.env.DB_PATH || defaultDbPath);
const repo = createRepository(db);
const now = () => new Date();
const userId = email => db.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id;
const room = name => {
  const r = db.prepare('SELECT id, room_type AS roomType FROM rooms WHERE name = ?').get(name);
  if (!r) throw new Error(`강의실 없음: ${name} (npm run db:reset 후 실행하세요)`);
  return r;
};
const manager = userId('manager@campus.test');
const staffIds = Array.from({ length: 10 }, (_, i) => userId(`staff${i + 1}@campus.test`));
const [s1, s2, s3, s4, s5, s6, s8, s9] = [1, 2, 3, 4, 5, 6, 8, 9].map(n => userId(`student${n}@campus.test`));
const staffSet = new Set(staffIds);
const agreementVersion = (user, end, roomType) => {
  const a = agreementFor(staffSet.has(user) ? 'STAFF' : 'STUDENT', end, roomType);
  return `${a.kind}/${a.version}`;
};

// ── 2학기 개설 교과목 [과목명, 분반 수, 실습(전산실) 여부, 수강 인원] ──
const COURSES = [
  // 2학년
  ['알고리즘', 5, false, 55], ['컴퓨터구조', 4, false, 55], ['확률및통계', 3, false, 50], ['초급프로젝트', 2, false, 35],
  ['리눅스프로그래밍', 5, true, 38], ['객체지향프로그래밍', 2, true, 38], ['데이터통신', 4, false, 45],
  // 3학년
  ['컴퓨터그래픽스', 2, false, 40], ['웹서비스설계', 2, true, 38], ['소프트웨어공학', 2, false, 45], ['클라우드컴퓨팅', 1, true, 36],
  ['데이터마이닝', 1, false, 40], ['암호론', 1, false, 30], ['기계학습', 2, false, 55], ['산학실전캡스톤1', 1, false, 30],
  // 4학년
  ['산학실전캡스톤3', 1, false, 25], ['시스템보안', 1, false, 35], ['정보검색', 1, false, 35], ['게임및혼합현실', 1, false, 40],
];
const LAB_ROOMS = ['204호(전산실)', '330호(전산실)'];
const GENERAL_ROOMS = ['301호', '302호', '534호'];
const LAST_END = { '534호': 17 };            // 534호 17~19시는 학생 신청(승인 대기) 시연용으로 비워 둠
const DAY_PAIRS = [[0, 2], [1, 3], [2, 4], [0, 3], [1, 4]];   // 월=0 … 금=4 (2시간 요일, 1시간 요일)
const STARTS = [9, 10, 11, 12, 13, 14, 15, 16, 17];
const HOLIDAYS = ['2026-12-25'];                // 공휴일: 수업 없음
const capacity = name => db.prepare('SELECT capacity FROM rooms WHERE name = ?').get(name).capacity;

/** 결정적 배정: 같은 입력이면 항상 같은 시간표 → weekly[요일] = [{room, start, end, title, headcount, user}] */
function buildTimetable() {
  const busy = new Set();   // `${요일}|${강의실 또는 교수}|${시}`
  const free = (day, key, start, end) => { for (let h = start; h < end; h++) if (busy.has(`${day}|${key}|${h}`)) return false; return true; };
  const take = (day, key, start, end) => { for (let h = start; h < end; h++) busy.add(`${day}|${key}|${h}`); };
  const weekly = [[], [], [], [], []];
  let k = 0, prof = 0;
  for (const [name, sections, lab, size] of COURSES) {
    for (let sec = 1; sec <= sections; sec++, k++) {
      const title = sections > 1 ? `${name}(${sec})` : name;
      const rooms = lab ? LAB_ROOMS : [...GENERAL_ROOMS].sort((a, b) => ((GENERAL_ROOMS.indexOf(a) - k % 3 + 3) % 3) - ((GENERAL_ROOMS.indexOf(b) - k % 3 + 3) % 3));
      let placed = false;
      for (let p = 0; p < DAY_PAIRS.length && !placed; p++) {
        const [d2, d1] = DAY_PAIRS[(k + p) % DAY_PAIRS.length];
        for (let s = 0; s < STARTS.length && !placed; s++) {
          const start = STARTS[(k * 2 + s) % STARTS.length];
          for (const r of rooms) {
            const limit = LAST_END[r] ?? 19;
            if (start + 2 > limit) continue;
            if (!free(d2, r, start, start + 2) || !free(d1, r, start, start + 1)) continue;
            // 교수(가상의 교직원 계정): 두 시간대 모두 비어 있는 사람
            let user = null;
            for (let i = 0; i < staffIds.length; i++) {
              const cand = (prof + i) % staffIds.length;
              if (free(d2, `u${cand}`, start, start + 2) && free(d1, `u${cand}`, start, start + 1)) { user = cand; break; }
            }
            if (user === null) continue;
            take(d2, r, start, start + 2); take(d1, r, start, start + 1);
            take(d2, `u${user}`, start, start + 2); take(d1, `u${user}`, start, start + 1);
            const headcount = Math.min(size, capacity(r));
            weekly[d2].push({ room: r, start, end: start + 2, title, category: 'CLASS', headcount, user: staffIds[user] });
            weekly[d1].push({ room: r, start, end: start + 1, title, category: 'CLASS', headcount, user: staffIds[user] });
            prof = (user + 1) % staffIds.length;
            placed = true;
            break;
          }
        }
      }
      if (!placed) throw new Error(`시간표 배정 실패: ${title}`);
    }
  }
  return weekly;
}

/** 수업 외 예약 (d: 오늘부터의 날짜 순서, wd: 월=0 … 일=6) */
function extrasFor(d, wd) {
  const list = [];
  const add = (roomName, start, end, title, category, headcount, user, status = 'APPROVED', members = null) =>
    list.push({ room: roomName, start, end, title, category, headcount, user, status, members });
  if (wd <= 4) {
    if (wd === 0) add('623호', 15, 17, '학부 교수회의', 'MEETING', 15, 'STAFF');
    if (wd === 3) add('623호', 15, 17, '교육과정위원회', 'MEETING', 8, 'STAFF');
    if (wd === 1 || wd === 3) add('102호', 19, 22, '학술동아리 정기모임', 'EVENT', 6, 'STAFF', 'APPROVED', [s1, s2, s3, s4, s5]);
    // 세미나실 103호: 오늘은 학생(체크인 대상, 장학생), 다른 평일은 교수 연구실 세미나
    if (d === 0) add('103호', 14, 16, '캡스톤 스터디', 'STUDY', 6, s8, 'APPROVED', [s2, s3, s4, s5, s6]);
    else add('103호', 14, 16, '연구실 세미나', 'SEMINAR', 6, 'STAFF', 'APPROVED', [s1, s2, s3, s4, s5]);
    if (d === 0) add('125호(무한상상실)', 15, 17, '토익 스터디', 'STUDY', 3, s9, 'APPROVED', [s4, s5]);
    // 같은 강의실·시간에 겹치는 학생 신청 2건 → 담당자가 하나를 승인하면 나머지 자동 거절
    add('534호', 17, 19, '알고리즘 스터디', 'STUDY', 8, s1, 'PENDING');
    add('534호', 18, 19, '프로젝트 회의', 'MEETING', 5, s2, 'PENDING');
  } else if (wd === 5) {
    add('102호', 10, 12, '대학원 세미나', 'SEMINAR', 6, 'STAFF', 'APPROVED', [s1, s2, s3, s4, s5]);
  }
  return list;
}

const insert = db.prepare(`INSERT INTO reservations (room_id, user_id, date, start_hour, end_hour, title, category, headcount, status,
  agreement_version, agreed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const history = db.prepare(`INSERT INTO reservation_history (reservation_id, actor_id, action, from_status, to_status) VALUES (?, ?, ?, ?, ?)`);
const weekdayOf = date => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;   // 월=0 … 일=6

/** 그 시간에 수업·다른 예약이 없는 교수 계정 */
function freeStaff(date, start, end, seed) {
  for (let i = 0; i < staffIds.length; i++) {
    const id = staffIds[(seed + i) % staffIds.length];
    if (!repo.userOverlaps(id, date, start, end, 0).length) return id;
  }
  throw new Error(`비어 있는 교수 계정 없음: ${date} ${start}~${end}`);
}
function put(date, b) {
  if (b.user === 'STAFF') b = { ...b, user: freeStaff(date, b.start, b.end, b.start + b.title.length) };
  const r = room(b.room);
  const id = Number(insert.run(r.id, b.user, date, b.start, b.end, b.title, b.category, b.headcount, 'PENDING',
    agreementVersion(b.user, b.end, r.roomType), new Date().toISOString()).lastInsertRowid);
  history.run(id, b.user, 'APPLY', null, 'PENDING');
  if (b.members) repo.setMembers(id, b.members);
  if ((b.status ?? 'APPROVED') !== 'APPROVED') return id;
  db.prepare("UPDATE reservations SET status = 'APPROVED' WHERE id = ?").run(id);
  history.run(id, manager, 'APPROVE', 'PENDING', 'APPROVED');
  // 이미 시작된 시간: 정상 이용한 것으로 이용 완료(학생 체크인 대상은 체크인 시각 기록)
  const startAt = kstInstant(date, b.start);
  if (startAt <= new Date()) {
    const checkIn = !staffSet.has(b.user);
    db.prepare("UPDATE reservations SET status = 'COMPLETED', checked_in_at = ? WHERE id = ?").run(checkIn ? startAt.toISOString() : null, id);
    history.run(id, checkIn ? b.user : null, checkIn ? 'CHECK_IN' : 'AUTO_COMPLETE', 'APPROVED', 'COMPLETED');
  }
  return id;
}

const weekly = buildTimetable();
const today = kstParts(new Date()).date;
let added = 0;
for (let d = -1; d < DAYS; d++) {
  const date = addDays(today, d);
  if (db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE date = ?').get(date).n) { console.log(`${date}: 이미 예약이 있어 건너뜀`); continue; }
  const wd = weekdayOf(date);
  inTransaction(db, () => {
    for (const b of wd <= 4 && !HOLIDAYS.includes(date) ? weekly[wd] : []) { put(date, b); added++; }
    if (d >= 0) for (const b of extrasFor(d, wd)) { put(date, b); added++; }
  });
}

// 이용 내역·위반 시연(어제): 이학생 이용 완료 1건(정리 미흡 → 경고)·예약부도 1건(→ 경고),
// 최학생 이용 완료 1건(정리 미흡 + 기타 → 통합 2회, 7일 예약 제한)
const yesterday = addDays(today, -1), tomorrow = addDays(today, 1);
if (!db.prepare(`SELECT COUNT(*) AS n FROM reservations WHERE date = ? AND title = '전공 스터디'`).get(yesterday).n) {
  inTransaction(db, () => {
    const actor = { id: manager, role: 'MANAGER' };
    const violation = (id, type, description, by = actor) => recordViolation(repo, now, by, repo.reservation(id), type, description);
    const raw = (roomName, user, start, end, title, category, headcount, status, members) => {
      const id = Number(insert.run(room(roomName).id, user, yesterday, start, end, title, category, headcount, status, null, null).lastInsertRowid);
      repo.setMembers(id, members);
      history.run(id, user, 'APPLY', null, 'PENDING'); history.run(id, manager, 'APPROVE', 'PENDING', 'APPROVED');
      return id;
    };
    const used = raw('103호', s1, 14, 16, '캡스톤 스터디', 'STUDY', 6, 'COMPLETED', [s2, s3, s4, s5, s6]);
    history.run(used, s1, 'CHECK_IN', 'APPROVED', 'COMPLETED');
    violation(used, 'POOR_CLEANUP', '화이트보드·책상 정리 안 됨');
    const noShow = raw('102호', s1, 10, 12, '알고리즘 스터디', 'STUDY', 6, 'NO_SHOW', [s2, s3, s4, s5, s6]);
    history.run(noShow, null, 'AUTO_NO_SHOW', 'APPROVED', 'NO_SHOW');
    violation(noShow, 'NO_SHOW', '이용 시작 20분 후까지 체크인 없음', { id: null, role: 'SYSTEM' });   // 자동 예약부도와 같은 기록자
    const messy = raw('125호(무한상상실)', s3, 15, 17, '전공 스터디', 'STUDY', 3, 'COMPLETED', [s5, s6]);
    history.run(messy, s3, 'CHECK_IN', 'APPROVED', 'COMPLETED');
    violation(messy, 'POOR_CLEANUP', '쓰레기 방치');
    violation(messy, 'OTHER', '음식물 반입');
    added += 3;
  });
}
// 취소 요청 시연(내일): 박학생의 승인 예약 → 취소 요청
if (!db.prepare(`SELECT id FROM reservations WHERE date = ? AND title = '발표 리허설'`).get(tomorrow)) {
  inTransaction(db, () => {
    const id = Number(insert.run(room('103호').id, s2, tomorrow, 10, 12, '발표 리허설', 'MEETING', 6, 'APPROVED', null, null).lastInsertRowid);
    repo.setMembers(id, [s1, s3, s4, s5, s6]);
    history.run(id, s2, 'APPLY', null, 'PENDING'); history.run(id, manager, 'APPROVE', 'PENDING', 'APPROVED');
    db.prepare("UPDATE reservations SET status = 'CANCEL_REQUESTED', cancel_requested_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    history.run(id, s2, 'CANCEL_REQUEST', 'APPROVED', 'CANCEL_REQUESTED');
    added++;
  });
}
db.close();
console.log(`시연 예약 ${added}건을 추가했습니다. (수업 ${weekly.flat().length / 2 | 0}여 분반·주 ${weekly.flat().length}개 시간대)`);
