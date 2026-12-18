// 시연·채점용 예시 예약을 오늘부터 N일간 넣습니다. (기본 3일, --days 14처럼 지정, 이미 넣은 날짜는 건너뜀)
// 체크인이 필요한 예약(학생의 스터디룸·세미나실)은 오늘만 넣고 신청자를 장학생·임학생으로 둡니다.
//   → 아무도 체크인하지 않아도 채점용 계정(student1 등)에 예약부도가 쌓이지 않고, 오늘 자동 예약부도 시연도 가능
//   → 내일 이후의 세미나실 예약은 교직원 명의(시작 5분 후 자동 이용 완료)
// 시연 데이터이므로 "지난 시간 신청 불가" 규칙을 거치지 않고 저장하지만,
// 같은 시간 이중 승인은 DB 트리거가 그대로 막습니다.
// 위반은 서비스와 같은 recordViolation으로 기록해 누적 제재(경고·예약 제한)도 함께 적용됩니다.
import { defaultDbPath, openDb } from '../src/db.js';
import { kstParts, addDays, kstInstant } from '../src/time.js';
import { inTransaction } from '../src/transaction.js';
import { createRepository } from '../src/repository.js';
import { recordViolation } from '../src/violation-service.js';
import { agreementFor } from '../src/rules.js';

const db = openDb(process.env.DB_PATH || defaultDbPath);
const userId = email => db.prepare('SELECT id FROM users WHERE email = ?').get(email)?.id;
const roomId = name => db.prepare('SELECT id FROM rooms WHERE name = ?').get(name)?.id;
const staff = userId('staff1@campus.test'), s1 = userId('student1@campus.test'), s2 = userId('student2@campus.test'), manager = userId('manager@campus.test');
// 시연 예약도 신청자가 이용 규정에 동의한 것으로 기록
const agreementVersion = (user, end, roomType) => { const a = agreementFor(user === staff ? 'STAFF' : 'STUDENT', end, roomType); return `${a.kind}/${a.version}`; };
const [s3, s4, s5, s6, s8, s9] = [3, 4, 5, 6, 8, 9].map(n => userId(`student${n}@campus.test`));
const daysArg = process.argv.indexOf('--days');
const DAYS = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 3;
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 30) throw new Error('--days는 1~30');
const repo = createRepository(db);
const now = () => new Date();
// 세미나실·스터디룸 예약의 함께 이용하는 사람(신청자 제외, 신청자 포함 수용 인원의 1/2 이상)
const membersOf = { [s1]: [s2, s3, s4, s5, s6], [s2]: [s3, s4], [s8]: [s2, s3, s4, s5, s6], [s9]: [s4, s5], [staff]: [s1, s2, s3, s4, s5] };

// [강의실, 시작, 종료, 명칭, 구분, 인원, 신청자, 상태]
const plan = [
  ['110호(금당홀)', 9, 11, '관리1(2)', 'CLASS', 60, staff, 'APPROVED'],
  ['303호', 9, 12, '연구세미나2', 'SEMINAR', 25, staff, 'APPROVED'],
  ['306호', 9, 12, '간호정보', 'CLASS', 35, staff, 'APPROVED'],
  ['A141', 9, 11, '중환자(1)', 'CLASS', 50, staff, 'APPROVED'],
  ['A141', 11, 13, '중환자(2)', 'CLASS', 50, staff, 'APPROVED'],
  ['A241', 9, 12, '근거기반(1)', 'SEMINAR', 40, staff, 'APPROVED'],
  ['303호', 13, 16, '양적연구', 'SEMINAR', 25, staff, 'APPROVED'],
  ['409호(멀티미디어실)', 13, 16, '질적연구', 'MEETING', 20, staff, 'APPROVED'],
  ['302호(세미나실2)', 14, 16, '캡스톤 스터디', 'STUDY', 6, 'CHECKIN_A', 'APPROVED'],
  ['304호(세미나실3)', 19, 22, '동아리 정기모임', 'EVENT', 6, staff, 'APPROVED'],
  ['301호(교수회의실)', 15, 17, '학과 교수회의', 'MEETING', 12, staff, 'APPROVED'],
  ['그룹스터디룸 A', 15, 17, '토익 스터디', 'STUDY', 3, 'CHECKIN_B', 'APPROVED'],
  ['306호', 16, 18, '알고리즘 스터디', 'STUDY', 8, s1, 'PENDING'],
  ['306호', 17, 18, '프로젝트 회의', 'MEETING', 5, s2, 'PENDING'],
];

const today = kstParts(new Date()).date;
const insert = db.prepare(`INSERT INTO reservations (room_id, user_id, date, start_hour, end_hour, title, category, headcount, status,
  agreement_version, agreed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const history = db.prepare(`INSERT INTO reservation_history (reservation_id, actor_id, action, from_status, to_status) VALUES (?, ?, ?, ?, ?)`);
let added = 0;
for (let d = 0; d < DAYS; d++) {
  const date = addDays(today, d);
  if (db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE date = ?').get(date).n) { console.log(`${date}: 이미 예약이 있어 건너뜀`); continue; }
  inTransaction(db, () => {
    for (const [room, start, end, title, category, headcount, owner, status] of plan) {
      // 체크인 대상 예약: 오늘은 장학생·임학생, 내일부터 세미나실은 교직원 명의, 학생 전용 스터디룸은 생략
      let user = owner;
      if (owner === 'CHECKIN_A') user = d === 0 ? s8 : staff;
      if (owner === 'CHECKIN_B') { if (d !== 0) continue; user = s9; }
      const id = Number(insert.run(roomId(room), user, date, start, end, title, category, headcount, 'PENDING',
        agreementVersion(user, end, db.prepare('SELECT room_type FROM rooms WHERE id = ?').get(roomId(room)).room_type), new Date().toISOString()).lastInsertRowid);
      history.run(id, user, 'APPLY', null, 'PENDING');
      if (['302호(세미나실2)', '304호(세미나실3)', '그룹스터디룸 A'].includes(room)) repo.setMembers(id, membersOf[user]);
      if (status === 'APPROVED') {
        db.prepare("UPDATE reservations SET status = 'APPROVED' WHERE id = ?").run(id);
        history.run(id, manager, 'APPROVE', 'PENDING', 'APPROVED');
        // 이미 시작된 시간: 정상 이용한 것으로 이용 완료 처리(학생은 이용 확인 시각 기록) → 자동 예약부도 대상에서 제외
        const startAt = kstInstant(date, start);
        if (startAt <= new Date()) {
          const checkIn = ['CHECKIN_A', 'CHECKIN_B'].includes(owner) && user !== staff;
          db.prepare("UPDATE reservations SET status = 'COMPLETED', checked_in_at = ? WHERE id = ?").run(checkIn ? startAt.toISOString() : null, id);
          history.run(id, checkIn ? user : null, checkIn ? 'CHECK_IN' : 'AUTO_COMPLETE', 'APPROVED', 'COMPLETED');
        }
      }
      added++;
    }
  });
}
// 이용 내역·위반 시연: 어제 이학생의 이용 완료 1건(정리 미흡 → 경고)·No-Show 1건(예약부도 → 경고),
// 최학생의 이용 완료 1건(정리 미흡 + 기타 → 통합 2회, 7일 예약 제한), 내일 박학생의 취소 요청 1건
const yesterday = addDays(today, -1), tomorrow = addDays(today, 1);
if (!db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE date = ?').get(yesterday).n) {
  inTransaction(db, () => {
    const actor = { id: manager, role: 'MANAGER' };
    const violation = (id, type, description) => recordViolation(repo, now, actor, repo.reservation(id), type, description);
    const used = Number(insert.run(roomId('302호(세미나실2)'), s1, yesterday, 14, 16, '캡스톤 스터디', 'STUDY', 6, 'COMPLETED', null, null).lastInsertRowid);
    repo.setMembers(used, membersOf[s1]);
    history.run(used, s1, 'APPLY', null, 'PENDING'); history.run(used, manager, 'APPROVE', 'PENDING', 'APPROVED');
    violation(used, 'POOR_CLEANUP', '화이트보드·책상 정리 안 됨');
    const noShow = Number(insert.run(roomId('303호'), s1, yesterday, 10, 12, '알고리즘 스터디', 'STUDY', 8, 'NO_SHOW', null, null).lastInsertRowid);
    history.run(noShow, s1, 'APPLY', null, 'PENDING'); history.run(noShow, manager, 'APPROVE', 'PENDING', 'APPROVED');
    history.run(noShow, manager, 'NO_SHOW', 'APPROVED', 'NO_SHOW');
    violation(noShow, 'NO_SHOW', '10:20까지 입실하지 않음');
    const messy = Number(insert.run(roomId('그룹스터디룸 A'), s3, yesterday, 15, 17, '전공 스터디', 'STUDY', 3, 'COMPLETED', null, null).lastInsertRowid);
    repo.setMembers(messy, [s5, s6]);
    history.run(messy, s3, 'APPLY', null, 'PENDING'); history.run(messy, manager, 'APPROVE', 'PENDING', 'APPROVED');
    violation(messy, 'POOR_CLEANUP', '쓰레기 방치');
    violation(messy, 'OTHER', '음식물 반입');
    added += 3;
  });
}
const cancelReq = db.prepare(`SELECT id FROM reservations WHERE date = ? AND title = '발표 리허설'`).get(tomorrow);
if (!cancelReq) {
  inTransaction(db, () => {
    const id = Number(insert.run(roomId('A141'), s2, tomorrow, 15, 17, '발표 리허설', 'MEETING', 4, 'APPROVED', null, null).lastInsertRowid);
    history.run(id, s2, 'APPLY', null, 'PENDING'); history.run(id, manager, 'APPROVE', 'PENDING', 'APPROVED');
    db.prepare("UPDATE reservations SET status = 'CANCEL_REQUESTED', cancel_requested_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    history.run(id, s2, 'CANCEL_REQUEST', 'APPROVED', 'CANCEL_REQUESTED');
    added++;
  });
}
db.close();
console.log(`시연 예약 ${added}건을 추가했습니다.`);
