// 서버 시작. 과제 2의 server.js(비밀키 자동 생성, 포트 검사, 종료 처리)를 가져와 HOST 설정을 추가했습니다.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, DEV_SEED_PASSWORD } from './db.js';
import { createApp } from './app.js';

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
mkdirSync(dataDir, { recursive: true });

// JWT_SECRET이 없으면 data/jwt-secret.txt를 만들어 재사용합니다(저장소에는 올라가지 않음).
let secret = process.env.JWT_SECRET;
if (!secret) {
  const keyPath = fileURLToPath(new URL('../data/jwt-secret.txt', import.meta.url));
  try { secret = readFileSync(keyPath, 'utf8').trim(); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    secret = randomBytes(48).toString('hex');
    writeFileSync(keyPath, secret, { mode: 0o600, flag: 'wx' });
  }
}
if (secret.length < 32) throw new Error('JWT_SECRET은 32자 이상이어야 합니다.');

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT는 1~65535 정수여야 합니다.');
const host = process.env.HOST || '127.0.0.1';

if (!process.env.SEED_PASSWORD) {
  console.warn(`[주의] SEED_PASSWORD가 없어 DB를 새로 만들면 개발용 비밀번호(${DEV_SEED_PASSWORD})를 사용합니다. 배포 환경에서는 반드시 지정하세요.`);
}

const db = openDb(process.env.DB_PATH || undefined);
const app = createApp({ db, secret });
const server = app.listen(port, host, () => console.log(`강의실 예약 관리 시스템: http://${host}:${port}`));
// 요청이 없어도 자동 이용 완료·자동 예약부도가 제때 처리되도록 1분마다 실행
setInterval(() => app.locals.settle(), 60 * 1000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
}
