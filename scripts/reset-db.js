// 로컬/배포 DB를 지우고 시드 데이터(계정·강의실)로 다시 만듭니다. 서버를 먼저 종료하세요.
// 사용: npm run db:reset            (확인 문구 RESET 입력)
//       npm run db:reset -- --yes   (배포 스크립트 등 비대화식)
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { rmSync, existsSync, statSync } from 'node:fs';
import { defaultDbPath, openDb } from '../src/db.js';

const dbPath = process.env.DB_PATH || defaultDbPath;
console.log(`초기화 대상: ${dbPath}`);
if (!process.argv.includes('--yes')) {
  const prompt = createInterface({ input: stdin, output: stdout });
  const answer = await prompt.question('모든 예약 기록을 지웁니다. 계속하려면 RESET 입력: ');
  prompt.close();
  if (answer !== 'RESET') { console.log('취소했습니다.'); process.exit(0); }
}
if (existsSync(dbPath) && !statSync(dbPath).isFile()) throw new Error('DB_PATH는 파일이어야 합니다.');
for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
openDb(dbPath).close();
console.log('초기화 완료: 시드 계정 22개(관리자 1·담당자 1·교직원 10·학생 10), 강의실 9개(7호관). npm run db:demo로 시연 데이터를 넣을 수 있습니다.');
