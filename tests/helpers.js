// 테스트마다 임시 폴더에 새 SQLite 파일과 서버를 띄웁니다. (과제 2 helpers.js 구조 재사용)
// 현재 시각을 고정해(기본: 2026-12-10(목) 10:30 KST) 시간 규칙을 결정적으로 검증합니다.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

export const PASSWORD = 'Test1234!';
export const DEFAULT_NOW = '2026-12-10T10:30:00+09:00';
export const TOMORROW = '2026-12-11';

export async function fixture(t, { now = DEFAULT_NOW, wrapRepo } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'classroom-test-'));
  const path = join(dir, 'test.sqlite');
  const db = openDb(path, { seedPassword: PASSWORD });
  let clock = new Date(now);
  const server = createApp({ db, secret: randomBytes(48).toString('hex'), now: () => clock, wrapRepo }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function request(path, { token, method = 'GET', body } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null, location: response.headers.get('location') };
  }

  const login = async email => (await request('/api/auth/login', { method: 'POST', body: { email, password: PASSWORD } })).data.accessToken;
  const tokens = {
    admin: await login('admin@campus.test'),
    manager: await login('manager@campus.test'),
    staff: await login('staff1@campus.test'),
    student1: await login('student1@campus.test'),
    student2: await login('student2@campus.test'),
  };

  /** 기본값: 내일 303호(id 3, 40명) 10~12시 */
  const reservation = (overrides = {}) => ({
    roomId: 3, date: TOMORROW, startHour: 10, endHour: 12, title: '캡스톤 회의', category: 'MEETING', headcount: 5, agreement: true, ...overrides,
  });

  return {
    db, path, base, request, tokens, reservation,
    setNow: value => { clock = new Date(value); },
    apply: (who, overrides) => request('/api/reservations', { token: tokens[who], method: 'POST', body: reservation(overrides) }),
    /** 학생 이용 확인(기본: 2026-12-10 11:05, 11시 시작 예약의 확인 가능 시간) */
    checkIn: (who, id, at = '2026-12-10T11:05:00+09:00') => { clock = new Date(at); return request(`/api/reservations/${id}/check-in`, { token: tokens[who], method: 'POST' }); },
    act: (who, id, action, body) => request(`/api/reservations/${id}/${action}`, { token: tokens[who], method: 'POST', body }),
    row: id => db.prepare('SELECT * FROM reservations WHERE id = ?').get(id),
    count: (sql = 'SELECT COUNT(*) AS n FROM reservations') => db.prepare(sql).get().n,
    snapshot: () => JSON.stringify({
      reservations: db.prepare('SELECT * FROM reservations ORDER BY id').all(),
      history: db.prepare('SELECT * FROM reservation_history ORDER BY id').all(),
      rooms: db.prepare('SELECT * FROM rooms ORDER BY id').all(),
    }),
  };
}
