// 과제 2에서 구현한 inTransaction을 그대로 가져왔습니다.
// BEGIN IMMEDIATE: 시작하는 순간 쓰기 잠금을 잡아, 검사(SELECT)부터 저장(INSERT/UPDATE)까지
// 다른 연결(다른 서버 프로세스 포함)이 끼어들어 쓰지 못하게 합니다.
// work()가 끝까지 성공하면 COMMIT, 어디서든 예외가 나면 ROLLBACK 후 예외를 다시 던집니다.
// → 규칙 위반(4xx)이든 저장 오류(500)든 "일부만 저장되는" 상태가 남지 않습니다.
export function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
