// 과제 2의 errors.js를 확장했습니다.
// 서비스·라우터는 AppError를 던지기만 하고, 응답 형식({code, message})은 app.js의 오류 처리기가 만듭니다.
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details; // 화면이 추가 안내에 쓰는 정보(예: 동시간 예약 목록)
  }
}

export const bad = (message = '요청 형식이 올바르지 않습니다.') => new AppError(400, 'BAD_INPUT', message);
export const unauthorized = () => new AppError(401, 'TOKEN_REQUIRED', '로그인이 필요합니다.');
export const forbidden = () => new AppError(403, 'FORBIDDEN', '이 작업을 수행할 권한이 없습니다.');
export const missing = (what = '대상') => new AppError(404, 'NOT_FOUND', `${what}을(를) 찾을 수 없습니다.`);
export const invalidState = (message = '현재 상태에서는 이 작업을 수행할 수 없습니다.') =>
  new AppError(409, 'INVALID_STATE', message);
export const conflict = (code, message) => new AppError(409, code, message);
