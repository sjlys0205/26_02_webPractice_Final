// 회원가입·로그인·JWT 검증. 과제 2의 auth.js(JWT 발급·검증, DB에서 역할 재확인)를 가져와
// 회원가입과 이메일 로그인, 역할 검사 미들웨어(requireRole)를 추가했습니다.
import jwt from 'jsonwebtoken';
import { AppError, conflict, forbidden, unauthorized } from './errors.js';
import { hashPassword, verifyPassword } from './password.js';
import { memberNo as memberNoInput, onlyKeys, text } from './validate.js';
import { bad } from './errors.js';
import { inTransaction } from './transaction.js';

const ISSUER = 'classroom-reservation';
const AUDIENCE = 'classroom-reservation-web';
const TOKEN_TTL = '2h';

export const publicUser = user => ({
  id: user.id, email: user.email, name: user.name, memberNo: user.member_no ?? user.memberNo,
  role: user.role, department: user.department, status: user.status,
});

const memberNoTaken = () => conflict('MEMBER_NO_TAKEN', '이미 가입된 학번·사번입니다. 본인 정보가 맞다면 담당 부서에 문의하세요.');

export function createAuth(db, secret) {
  const findByEmail = email => db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const findById = id => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

  function parseCredentials(body, withName) {
    onlyKeys(body, withName ? ['email', 'name', 'memberNo', 'password', 'role', 'department'] : ['email', 'password'], withName ? ['email', 'name', 'memberNo', 'password'] : ['email', 'password']);
    const email = text(body.email, '이메일', 5, 100).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('이메일 형식이 올바르지 않습니다.');
    if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 64) throw bad('비밀번호는 8~64자로 입력하세요.');
    return { email, password: body.password, name: withName ? text(body.name, '이름', 1, 30) : undefined };
  }

  return {
    /**
     * 회원가입: 신분은 학생(STUDENT) 또는 교직원(STAFF)만 선택할 수 있습니다(담당자는 불가).
     * 이름과 학번(학생 9자리)·사번(교직원 5자리)은 가입 때만 입력하며 이후 본인이 바꿀 수 없습니다.
     * 학생은 바로 ACTIVE. 교직원은 이용 시간 제한이 없으므로 PENDING으로 만들고 담당자 승인 후 활성화합니다.
     */
    signup(body) {
      const { email, name, password } = parseCredentials(body, true);
      if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) throw bad('비밀번호에는 영문과 숫자가 모두 포함되어야 합니다.');
      const role = body.role ?? 'STUDENT';
      if (!['STUDENT', 'STAFF'].includes(role)) throw bad('가입 신분은 STUDENT(학생) 또는 STAFF(교직원)만 선택할 수 있습니다.');
      const department = body.department === undefined || body.department === '' ? null : text(body.department, '소속', 2, 40);
      if (role === 'STAFF' && !department) throw bad('교직원 가입은 소속(학과·부서)을 입력해야 합니다.');
      const memberNo = memberNoInput(body.memberNo, role);
      const { salt, hash } = hashPassword(password);
      const status = role === 'STAFF' ? 'PENDING' : 'ACTIVE';
      try {
        return inTransaction(db, () => {
          const existing = findByEmail(email);
          if (existing && existing.status !== 'REJECTED') throw conflict('EMAIL_TAKEN', '이미 가입된 이메일입니다.');
          const sameNo = db.prepare("SELECT id FROM users WHERE member_no = ? AND status <> 'REJECTED'").get(memberNo);
          if (sameNo) throw memberNoTaken();
          if (existing) {
            // 가입이 거절된 이메일은 다시 가입할 수 있습니다. 거절된 계정은 로그인한 적이 없어
            // 예약·위반 기록이 없으므로 같은 행을 새 가입 정보로 덮어쓰고 심사 기록을 비웁니다.
            db.prepare(`UPDATE users SET name = ?, member_no = ?, role = ?, department = ?, status = ?, salt = ?, password_hash = ?,
              reviewed_by = NULL, reviewed_at = NULL, review_reason = NULL, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE id = ? AND status = 'REJECTED'`).run(name, memberNo, role, department, status, salt, hash, existing.id);
            return publicUser(findById(existing.id));
          }
          const result = db.prepare('INSERT INTO users (email, name, member_no, role, department, status, salt, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(email, name, memberNo, role, department, status, salt, hash);
          return publicUser(findById(Number(result.lastInsertRowid)));
        });
      } catch (error) {
        // 같은 이메일로 거의 동시에 가입하면 위 검사를 둘 다 통과할 수 있으므로 UNIQUE 제약 오류도 409로 바꿉니다.
        if (String(error.message).includes('member_no')) throw memberNoTaken();
        if (String(error.message).includes('UNIQUE')) throw conflict('EMAIL_TAKEN', '이미 가입된 이메일입니다.');
        throw error;
      }
    },

    login(body) {
      const { email, password } = parseCredentials(body, false);
      const user = findByEmail(email);
      if (!user || !verifyPassword(password, user.salt, user.password_hash)) {
        throw new AppError(401, 'INVALID_CREDENTIALS', '이메일 또는 비밀번호가 올바르지 않습니다.');
      }
      // 비밀번호가 맞은 경우에만 계정 상태를 알려 줍니다(다른 사람의 가입 여부 노출 방지).
      if (user.status === 'PENDING') throw new AppError(403, 'ACCOUNT_PENDING', '교직원 가입 승인 대기 중입니다. 담당자 승인 후 로그인할 수 있습니다.');
      if (user.status === 'REJECTED') {
        throw new AppError(403, 'ACCOUNT_REJECTED', `가입이 거절된 계정입니다.${user.review_reason ? ' 사유: ' + user.review_reason : ''}`);
      }
      const accessToken = jwt.sign({}, secret, {
        algorithm: 'HS256', subject: String(user.id), issuer: ISSUER, audience: AUDIENCE, expiresIn: TOKEN_TTL,
      });
      return { accessToken, user: publicUser(user) };
    },

    /** 마이페이지: 소속만 변경 (이메일·이름·학번·사번·신분은 본인이 변경 불가 → 담당 부서 문의) */
    updateProfile(actor, body) {
      onlyKeys(body, ['department'], ['department']);
      const current = findById(actor.id);
      const department = body.department === '' ? null : text(body.department, '소속', 2, 40);
      if (current.role === 'STAFF' && !department) throw bad('교직원은 소속을 비울 수 없습니다.');
      db.prepare('UPDATE users SET department = ? WHERE id = ?').run(department, actor.id);
      return publicUser(findById(actor.id));
    },

    /** 마이페이지: 비밀번호 변경 (현재 비밀번호 확인 필수) */
    changePassword(actor, body) {
      onlyKeys(body, ['currentPassword', 'newPassword'], ['currentPassword', 'newPassword']);
      const { currentPassword, newPassword } = body;
      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') throw bad();
      const user = findById(actor.id);
      if (!verifyPassword(currentPassword, user.salt, user.password_hash)) {
        throw new AppError(400, 'WRONG_PASSWORD', '현재 비밀번호가 올바르지 않습니다.');
      }
      if (newPassword.length < 8 || newPassword.length > 64 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
        throw bad('새 비밀번호는 영문과 숫자를 포함해 8~64자로 입력하세요.');
      }
      if (newPassword === currentPassword) throw bad('새 비밀번호가 현재 비밀번호와 같습니다.');
      const { salt, hash } = hashPassword(newPassword);
      db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?').run(salt, hash, actor.id);
    },

    /** Authorization: Bearer <JWT> 검증 → req.user. 역할은 토큰이 아니라 DB에서 다시 읽습니다. */
    middleware(req, _res, next) {
      const header = req.get('Authorization') || '';
      if (!header.startsWith('Bearer ')) return next(unauthorized());
      try {
        const payload = jwt.verify(header.slice(7), secret, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE });
        if (typeof payload !== 'object' || !/^\d+$/.test(payload.sub)) throw new Error('bad subject');
        const user = findById(Number(payload.sub));
        if (!user || user.status !== 'ACTIVE') throw new Error('inactive user');
        req.user = publicUser(user);
        next();
      } catch (error) {
        const code = error.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
        next(new AppError(401, code, '로그인이 만료되었거나 토큰이 유효하지 않습니다. 다시 로그인하세요.'));
      }
    },
  };
}

/** 인증 미들웨어 뒤에 붙여 역할을 제한합니다. 화면에서 버튼을 숨겨도 서버가 다시 검사합니다. */
export const requireRole = (...roles) => (req, _res, next) => next(roles.includes(req.user?.role) ? undefined : forbidden());
