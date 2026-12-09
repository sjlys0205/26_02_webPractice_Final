// SQLite(node:sqlite 내장 모듈) 연결, 스키마 생성, 최초 시드 데이터.
// 과제 2의 db.js 구조(openDb + 최초 1회 시드)를 가져와 스키마를 새로 설계했습니다.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './password.js';

export const defaultDbPath = fileURLToPath(new URL('../data/app.sqlite', import.meta.url));
export const DEV_SEED_PASSWORD = 'Campus123!';
// 스키마가 바뀌면 올립니다. 예전 DB 파일이면 초기화를 안내합니다.
const SCHEMA_VERSION = 8;

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,                          -- 가입 시 입력, 이후 본인 수정 불가
  member_no     TEXT NOT NULL,                          -- 학번(학생 9자리)·사번(교직원·담당자 5자리), 수정 불가
  role          TEXT NOT NULL CHECK (role IN ('STUDENT','STAFF','MANAGER','ADMIN')),
  department    TEXT,                                   -- 소속(교직원 가입 심사용)
  status        TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING','ACTIVE','REJECTED')),
  reviewed_by   INTEGER REFERENCES users(id),
  reviewed_at   TEXT,
  review_reason TEXT,
  salt          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT ${NOW}
);

-- 학번·사번은 한 사람만. 가입 거절된 계정이 가진 번호는 다른 가입을 막지 않습니다.
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_member_no ON users(member_no) WHERE status <> 'REJECTED';

CREATE TABLE IF NOT EXISTS rooms (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL UNIQUE,                   -- 강의실 명
  location      TEXT NOT NULL,                          -- 위치(건물)
  room_type     TEXT NOT NULL CHECK (room_type IN ('CLASSROOM','SEMINAR','MEETING','STUDY')),
  capacity      INTEGER NOT NULL CHECK (capacity > 0),  -- 수용 인원
  allow_student INTEGER NOT NULL DEFAULT 1 CHECK (allow_student IN (0,1)),  -- 대여 가능 대상: 학생
  allow_staff   INTEGER NOT NULL DEFAULT 1 CHECK (allow_staff IN (0,1)),    -- 대여 가능 대상: 교직원
  sort_order    INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT ${NOW},
  updated_at    TEXT NOT NULL DEFAULT ${NOW},
  CHECK (allow_student + allow_staff >= 1)
);

CREATE TABLE IF NOT EXISTS reservations (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id              INTEGER NOT NULL REFERENCES rooms(id),
  user_id              INTEGER NOT NULL REFERENCES users(id),
  date                 TEXT NOT NULL,
  start_hour           INTEGER NOT NULL,
  end_hour             INTEGER NOT NULL,
  title                TEXT NOT NULL,
  category             TEXT NOT NULL CHECK (category IN ('CLASS','SEMINAR','STUDY','MEETING','EVENT','ETC')),
  headcount            INTEGER NOT NULL CHECK (headcount > 0),
  status               TEXT NOT NULL DEFAULT 'PENDING'
                       CHECK (status IN ('PENDING','APPROVED','CANCEL_REQUESTED','COMPLETED','REVOKED','NO_SHOW','REJECTED','CANCELLED')),
  reject_reason        TEXT,
  agreement_version    TEXT,   -- 동의한 이용 규정 "종류/버전" (예: NIGHT_STUDENT/2026-12-v1), 담당부서 입력은 NULL
  agreed_at            TEXT,
  cancel_requested_at  TEXT,                     -- 승인 예약의 취소 요청 시각(당일 취소 판단 근거)
  checked_in_at        TEXT,                     -- 체크인 시각(학생의 스터디룸·세미나실 예약, 시작 10분 전~20분 후)
  entered_by           INTEGER REFERENCES users(id), -- 담당부서 입력: 신청자 대신 등록한 담당자·관리자 (이용자 신청이면 NULL)
  created_at           TEXT NOT NULL DEFAULT ${NOW},
  updated_at           TEXT NOT NULL DEFAULT ${NOW},
  CHECK (start_hour >= 9 AND end_hour <= 23 AND start_hour < end_hour)
);
CREATE INDEX IF NOT EXISTS idx_reservations_room_date ON reservations(room_id, date, status);
CREATE INDEX IF NOT EXISTS idx_reservations_user_date ON reservations(user_id, date, status);

-- 세미나실·스터디룸 예약의 함께 이용하는 사람(신청자 제외)
CREATE TABLE IF NOT EXISTS reservation_members (
  reservation_id INTEGER NOT NULL REFERENCES reservations(id),
  user_id        INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (reservation_id, user_id)
);

CREATE TABLE IF NOT EXISTS reservation_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_id   INTEGER NOT NULL REFERENCES reservations(id),
  actor_id         INTEGER REFERENCES users(id),   -- NULL = 시스템 자동 처리(자동 이용 완료·자동 예약부도)
  action           TEXT NOT NULL CHECK (action IN ('APPLY','UPDATE','CANCEL','APPROVE','REJECT','AUTO_REJECT','ROOM_CLOSED',
                                                    'CANCEL_REQUEST','CANCEL_APPROVE','CANCEL_DENY','NO_SHOW','SANCTION','MANAGE_UPDATE',
                                                    'CHECK_IN','AUTO_COMPLETE','AUTO_NO_SHOW','USAGE_CHANGE')),
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  reason           TEXT,
  cause_history_id INTEGER REFERENCES reservation_history(id),
  created_at       TEXT NOT NULL DEFAULT ${NOW}
);

-- 이용규칙 위반 이력: 예약 상태와 별도로 관리합니다(제재 판단의 근거).
-- 잘못 입력한 위반은 지우지 않고 철회(VOIDED)해 기록을 남깁니다.
CREATE TABLE IF NOT EXISTS violations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  reservation_id INTEGER NOT NULL REFERENCES reservations(id),
  type           TEXT NOT NULL CHECK (type IN ('SAME_DAY_CANCEL','NO_SHOW','POOR_CLEANUP','OTHER')),
  description    TEXT,
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','VOIDED')),
  recorded_by    INTEGER REFERENCES users(id),     -- NULL = 시스템 자동 기록(자동 예약부도)
  created_at     TEXT NOT NULL DEFAULT ${NOW},
  voided_by      INTEGER REFERENCES users(id),
  voided_at      TEXT,
  void_reason    TEXT
);
CREATE INDEX IF NOT EXISTS idx_violations_user ON violations(user_id, status);
-- 최종 방어선: 같은 예약에 같은 유형의 유효한 위반은 한 건만
CREATE UNIQUE INDEX IF NOT EXISTS uq_violation_active ON violations(reservation_id, type) WHERE status = 'ACTIVE';

-- 제재: 위반이 기록될 때 누적 횟수에 따라 생성. 기간은 생성(적용) 시점부터 계산합니다.
-- 근거가 된 위반이 철회되어 누적 횟수가 단계보다 작아지면 해제(LIFTED)합니다.
CREATE TABLE IF NOT EXISTS sanctions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  track        TEXT NOT NULL CHECK (track IN ('NO_SHOW','GENERAL')),
  level        INTEGER NOT NULL CHECK (level > 0),      -- 이 제재를 만든 시점의 누적 횟수
  kind         TEXT NOT NULL CHECK (kind IN ('WARNING','RESTRICTION','PERMANENT')),
  days         INTEGER,                                  -- 예약 제한 일수
  start_at     TEXT NOT NULL,
  end_at       TEXT,                                     -- 예약 제한 종료 시각(영구·경고는 NULL)
  violation_id INTEGER NOT NULL REFERENCES violations(id),
  status       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','LIFTED')),
  lifted_at    TEXT,
  lift_reason  TEXT,
  created_at   TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS idx_sanctions_user ON sanctions(user_id, status);

CREATE TABLE IF NOT EXISTS daily_notices (
  date       TEXT PRIMARY KEY,
  content    TEXT NOT NULL,
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);

-- 최종 방어선: 서비스 코드에 버그가 있어도 같은 강의실·같은 시간을 점유하는 예약(승인·취소 요청·No-Show)이
-- 두 건 생기지 않게 합니다.
CREATE TRIGGER IF NOT EXISTS trg_no_double_approval
BEFORE UPDATE OF status ON reservations
WHEN NEW.status IN ('APPROVED','CANCEL_REQUESTED','COMPLETED','NO_SHOW') AND OLD.status NOT IN ('APPROVED','CANCEL_REQUESTED','COMPLETED','NO_SHOW')
BEGIN
  SELECT RAISE(ABORT, 'DOUBLE_APPROVAL')
  WHERE EXISTS (
    SELECT 1 FROM reservations r
    WHERE r.room_id = NEW.room_id AND r.date = NEW.date AND r.status IN ('APPROVED','CANCEL_REQUESTED','COMPLETED','NO_SHOW') AND r.id <> NEW.id
      AND r.start_hour < NEW.end_hour AND NEW.start_hour < r.end_hour
  );
END;

-- 담당자가 승인된 예약의 강의실·날짜·시간을 옮길 때도 같은 자리를 이중으로 점유하지 못하게 막습니다.
CREATE TRIGGER IF NOT EXISTS trg_no_double_occupy_on_move
BEFORE UPDATE OF room_id, date, start_hour, end_hour ON reservations
WHEN NEW.status IN ('APPROVED','CANCEL_REQUESTED','COMPLETED','NO_SHOW')
BEGIN
  SELECT RAISE(ABORT, 'DOUBLE_APPROVAL')
  WHERE EXISTS (
    SELECT 1 FROM reservations r
    WHERE r.room_id = NEW.room_id AND r.date = NEW.date AND r.status IN ('APPROVED','CANCEL_REQUESTED','COMPLETED','NO_SHOW') AND r.id <> NEW.id
      AND r.start_hour < NEW.end_hour AND NEW.start_hour < r.end_hour
  );
END;
`;

// [이메일, 이름, 학번·사번, 신분, 소속]
const SEED_USERS = [
  ['manager@campus.test', '시설 담당자', '90001', 'MANAGER', '시설관리팀'],
  ['staff1@campus.test', '김교수', '10001', 'STAFF', '간호학과'],
  ['student1@campus.test', '이학생', '202600001', 'STUDENT', null],
  ['student2@campus.test', '박학생', '202600002', 'STUDENT', null],
  // 세미나실·스터디룸 이용자 등록 시연용
  ['student3@campus.test', '최학생', '202600003', 'STUDENT', null],
  ['student4@campus.test', '정학생', '202600004', 'STUDENT', null],
  ['student5@campus.test', '강학생', '202600005', 'STUDENT', null],
  ['student6@campus.test', '조학생', '202600006', 'STUDENT', null],
  ['student7@campus.test', '윤학생', '202600007', 'STUDENT', null],
  // 관리자: 담당자 업무 전체 + 회원 정보 수정 + 담당자 계정 생성
  ['admin@campus.test', '시스템 관리자', '90000', 'ADMIN', '시설관리팀'],
  // 기능 점검용 추가 계정 (학생 10명·교직원 10명이 되도록)
  ['student8@campus.test', '장학생', '202600008', 'STUDENT', null],
  ['student9@campus.test', '임학생', '202600009', 'STUDENT', null],
  ['student10@campus.test', '한학생', '202600010', 'STUDENT', null],
  ['staff2@campus.test', '이교수', '10002', 'STAFF', '컴퓨터공학과'],
  ['staff3@campus.test', '박교수', '10003', 'STAFF', '경영학과'],
  ['staff4@campus.test', '정교수', '10004', 'STAFF', '물리치료학과'],
  ['staff5@campus.test', '오교수', '10005', 'STAFF', '유아교육과'],
  ['staff6@campus.test', '김직원', '10006', 'STAFF', '학사지원팀'],
  ['staff7@campus.test', '이직원', '10007', 'STAFF', '학생지원팀'],
  ['staff8@campus.test', '박직원', '10008', 'STAFF', '입학팀'],
  ['staff9@campus.test', '최직원', '10009', 'STAFF', '국제교류팀'],
  ['staff10@campus.test', '정직원', '10010', 'STAFF', '도서관'],
];

// [강의실 명, 위치, 구분, 수용 인원, 학생 가능, 교직원 가능, 정렬 순서]
const SEED_ROOMS = [
  ['107호(자명홀)', '1호관', 'CLASSROOM', 120, 1, 1, 10],
  ['110호(금당홀)', '1호관', 'CLASSROOM', 80, 1, 1, 20],
  ['303호', '1호관', 'CLASSROOM', 40, 1, 1, 30],
  ['306호', '1호관', 'CLASSROOM', 40, 1, 1, 40],
  ['409호(멀티미디어실)', '1호관', 'CLASSROOM', 30, 1, 1, 50],
  ['A141', '구강의동', 'CLASSROOM', 60, 1, 1, 60],
  ['A241', '구강의동', 'CLASSROOM', 60, 1, 1, 70],
  ['302호(세미나실2)', '1호관', 'SEMINAR', 12, 1, 1, 80],
  ['304호(세미나실3)', '1호관', 'SEMINAR', 12, 1, 1, 90],
  ['301호(교수회의실)', '1호관', 'MEETING', 20, 0, 1, 100],   // 교직원 전용
  ['그룹스터디룸 A', '중앙도서관', 'STUDY', 6, 1, 0, 110],      // 학생 전용
];

export function openDb(path = defaultDbPath, { seedPassword = process.env.SEED_PASSWORD || DEV_SEED_PASSWORD } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const hasTables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().n > 0;
  let current = version;
  // v7 → v8: 야간 서약서 → 이용 규정 동의서 (열 이름만 바뀌어 데이터를 보존하며 변환)
  if (hasTables && current === 7) {
    db.exec(`BEGIN;
      ALTER TABLE reservations RENAME COLUMN night_pledge_version TO agreement_version;
      ALTER TABLE reservations RENAME COLUMN night_pledge_at TO agreed_at;
      UPDATE reservations SET agreement_version = 'NIGHT_PLEDGE/' || agreement_version WHERE agreement_version IS NOT NULL;
      PRAGMA user_version = 8;
      COMMIT;`);
    current = 8;
  }
  if (hasTables && current !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`DB 스키마가 바뀌었습니다(파일 v${current}, 코드 v${SCHEMA_VERSION}). 서버를 끄고 npm run db:reset 후 다시 실행하세요.`);
  }
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) seed(db, seedPassword);
  return db;
}

function seed(db, password) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const insertUser = db.prepare('INSERT INTO users (email, name, member_no, role, department, salt, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [email, name, memberNo, role, department] of SEED_USERS) {
      const { salt, hash } = hashPassword(password);
      insertUser.run(email, name, memberNo, role, department, salt, hash);
    }
    const insertRoom = db.prepare(`INSERT INTO rooms (name, location, room_type, capacity, allow_student, allow_staff, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const room of SEED_ROOMS) insertRoom.run(...room);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
