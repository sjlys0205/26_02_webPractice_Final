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
const SCHEMA_VERSION = 3;

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('STUDENT','STAFF','MANAGER')),
  department    TEXT,                                   -- 소속(교직원 가입 심사용)
  status        TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING','ACTIVE','REJECTED')),
  reviewed_by   INTEGER REFERENCES users(id),
  reviewed_at   TEXT,
  review_reason TEXT,
  salt          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT ${NOW}
);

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
                       CHECK (status IN ('PENDING','APPROVED','CANCEL_REQUESTED','REVOKED','NO_SHOW','REJECTED','CANCELLED')),
  reject_reason        TEXT,
  night_pledge_version TEXT,
  night_pledge_at      TEXT,
  cancel_requested_at  TEXT,                     -- 승인 예약의 취소 요청 시각(당일 취소 판단 근거)
  created_at           TEXT NOT NULL DEFAULT ${NOW},
  updated_at           TEXT NOT NULL DEFAULT ${NOW},
  CHECK (start_hour >= 9 AND end_hour <= 23 AND start_hour < end_hour)
);
CREATE INDEX IF NOT EXISTS idx_reservations_room_date ON reservations(room_id, date, status);
CREATE INDEX IF NOT EXISTS idx_reservations_user_date ON reservations(user_id, date, status);

CREATE TABLE IF NOT EXISTS reservation_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_id   INTEGER NOT NULL REFERENCES reservations(id),
  actor_id         INTEGER NOT NULL REFERENCES users(id),
  action           TEXT NOT NULL CHECK (action IN ('APPLY','UPDATE','CANCEL','APPROVE','REJECT','AUTO_REJECT','ROOM_CLOSED',
                                                    'CANCEL_REQUEST','CANCEL_APPROVE','CANCEL_DENY','NO_SHOW')),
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
  recorded_by    INTEGER NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT ${NOW},
  voided_by      INTEGER REFERENCES users(id),
  voided_at      TEXT,
  void_reason    TEXT
);
CREATE INDEX IF NOT EXISTS idx_violations_user ON violations(user_id, status);
-- 최종 방어선: 같은 예약에 같은 유형의 유효한 위반은 한 건만
CREATE UNIQUE INDEX IF NOT EXISTS uq_violation_active ON violations(reservation_id, type) WHERE status = 'ACTIVE';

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
WHEN NEW.status IN ('APPROVED','CANCEL_REQUESTED','NO_SHOW') AND OLD.status NOT IN ('APPROVED','CANCEL_REQUESTED','NO_SHOW')
BEGIN
  SELECT RAISE(ABORT, 'DOUBLE_APPROVAL')
  WHERE EXISTS (
    SELECT 1 FROM reservations r
    WHERE r.room_id = NEW.room_id AND r.date = NEW.date AND r.status IN ('APPROVED','CANCEL_REQUESTED','NO_SHOW') AND r.id <> NEW.id
      AND r.start_hour < NEW.end_hour AND NEW.start_hour < r.end_hour
  );
END;
`;

const SEED_USERS = [
  ['manager@campus.test', '시설 담당자', 'MANAGER', '시설관리팀'],
  ['staff@campus.test', '김교수', 'STAFF', '간호학과'],
  ['student1@campus.test', '이학생', 'STUDENT', null],
  ['student2@campus.test', '박학생', 'STUDENT', null],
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
  if (hasTables && version !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`DB 스키마가 바뀌었습니다(파일 v${version}, 코드 v${SCHEMA_VERSION}). 서버를 끄고 npm run db:reset 후 다시 실행하세요.`);
  }
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) seed(db, seedPassword);
  return db;
}

function seed(db, password) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const insertUser = db.prepare('INSERT INTO users (email, name, role, department, salt, password_hash) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [email, name, role, department] of SEED_USERS) {
      const { salt, hash } = hashPassword(password);
      insertUser.run(email, name, role, department, salt, hash);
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
