// 동시성: 같은 SQLite 파일을 쓰는 서버 프로세스 2개가 겹치는 두 예약을 "동시에" 승인해도 하나만 성공해야 합니다.
// (과제 2 concurrency.test.js 구조 재사용) 반복 성공이 정확성의 증명은 아니므로 보고서에 보호 방식과 한계를 함께 적습니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { PASSWORD } from './helpers.js';

test('K01 서버 두 개가 겹치는 예약 두 건을 동시에 승인 → 정확히 하나만 승인', { timeout: 60000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'classroom-race-'));
  const path = join(dir, 'shared.sqlite');
  const secret = randomBytes(48).toString('hex');
  const db = openDb(path, { seedPassword: PASSWORD });
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null) { child.send('stop'); await new Promise(resolve => child.once('exit', resolve)); }
    }
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const worker = () => new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./server-worker.js', import.meta.url)), [path, secret, PASSWORD], { silent: true });
    children.push(child);
    child.once('message', m => resolve(`http://127.0.0.1:${m.port}`));
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`서버 종료 ${code}`)));
  });
  const [a, b] = await Promise.all([worker(), worker()]);
  const post = async (base, path, token, body = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const token = (await post(a, '/api/auth/login', null, { email: 'manager@campus.test', password: PASSWORD })).data.accessToken;

  const insert = db.prepare(`INSERT INTO reservations (room_id, user_id, date, start_hour, end_hour, title, category, headcount)
    VALUES (3, ?, '2026-12-31', ?, ?, '동시성 테스트', 'ETC', 2)`);
  for (let i = 0; i < 20; i++) {
    db.exec('DELETE FROM reservation_history; DELETE FROM reservations');
    const x = Number(insert.run(3, 10, 12).lastInsertRowid);
    const y = Number(insert.run(4, 11, 13).lastInsertRowid);
    const results = await Promise.all([post(a, `/api/reservations/${x}/approve`, token), post(b, `/api/reservations/${y}/approve`, token)]);
    const statuses = results.map(r => r.status).sort();
    assert.equal(statuses[0], 200, JSON.stringify(results));
    assert.equal(statuses[1], 409, JSON.stringify(results));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE status = 'APPROVED'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE status = 'REJECTED'").get().n, 1);
  }
});
