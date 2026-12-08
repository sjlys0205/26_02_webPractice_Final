// 동시성 테스트용: 같은 SQLite 파일을 여는 별도 서버 프로세스 (과제 2 server-worker.js 재사용)
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const [path, secret, seedPassword] = process.argv.slice(2);
const db = openDb(path, { seedPassword });
// 테스트 데이터(2026-12-31)가 "미래"가 되도록 기준 시각을 고정합니다.
const server = createApp({ db, secret, now: () => new Date('2026-12-10T10:30:00+09:00') })
  .listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('message', message => {
  if (message === 'stop') server.close(() => { db.close(); process.exit(0); });
});
