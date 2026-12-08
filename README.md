# 강의실 예약 관리 시스템

학생·교직원이 강의실 사용 시간을 1시간(1교시) 단위로 신청하면, 담당자가 시간 중복과 수용 인원을 확인해 승인·거절하고, 누구나 로그인 없이 대시보드에서 날짜별 강의실 이용 현황을 확인하는 웹서비스입니다.

- 웹서비스설계 Term Project (개인)
- 설계 문서: [docs/design.md](docs/design.md) · 보고서: `docs/report.pdf` (작성 예정)
- 배포 주소: (JCloud 배포 후 기재)

## 주요 기능

| 사용자 | 기능 |
|---|---|
| 누구나 | 날짜별 강의실 × 교시 대시보드, 이 날의 알림 조회 |
| 학생 (회원가입) | 예약 신청(하루 합계 3시간), 대기 중 수정·취소, 승인 예약 취소 요청, 내 예약·변경 이력, 마이페이지(계정 정보·비밀번호 변경, 위반 이력·제재 여부) |
| 교직원 (가입 후 담당자 승인) | 학생과 같음, 이용 시간 제한 없음, 교직원 전용 강의실 |
| 담당자 | 예약 승인·거절(겹치는 대기 신청 자동 거절), 강의실 추가·수정·삭제·운영 중지, 교직원 가입 승인·거절, 신분 변경, 취소 요청 승인 취소·반려, No-Show 처리, 이용규칙 위반 기록·철회, 이 날의 알림 작성 |

업무 규칙: 운영 09~19시(1~10교시), 19~23시는 야간 이용 서약서 동의 필수, 강의실별 대여 가능 대상(학생·교직원), 오늘부터 30일 이내, 이미 승인된 시간과 겹치면 신청·승인 불가.

## 사용 기술

- Node.js 24 (내장 `node:sqlite`로 SQLite 파일 DB 사용, 별도 DB 서버 불필요)
- Express 5, jsonwebtoken (JWT), Node `crypto.scrypt` 비밀번호 해시
- Vue 3 (빌드 없이 Express가 `/vendor/vue.js`로 제공)
- 테스트: Node 내장 테스트 러너 `node --test`

## 설치와 실행

```sh
node --version        # v24.x 필요
npm ci
npm start             # http://127.0.0.1:3000
```

처음 실행하면 `data/app.sqlite`가 생성되고 시드 계정 4개와 강의실 11개가 들어갑니다.

### DB 초기화와 시연 데이터

```sh
npm run db:reset      # 서버를 끈 뒤 실행. RESET 입력 시 DB를 지우고 시드만 다시 생성 (--yes로 확인 생략)
npm run db:demo       # 오늘부터 3일간 시연용 예약(승인·대기)을 추가
```

### 환경변수

`.env.example`을 `.env`로 복사해 값을 채우면 `npm start`가 자동으로 읽습니다.

| 이름 | 설명 | 기본값 |
|---|---|---|
| `HOST` | 바인딩 주소. 외부 접속이 필요한 서버에서는 `0.0.0.0` | `127.0.0.1` |
| `PORT` | 포트 | `3000` |
| `JWT_SECRET` | JWT 서명 키(32자 이상) | 없으면 `data/jwt-secret.txt` 자동 생성 |
| `DB_PATH` | SQLite 파일 경로 | `data/app.sqlite` |
| `SEED_PASSWORD` | DB 최초 생성 시 시드 계정 비밀번호. **배포 시 반드시 지정** | 개발용 기본값 |

시드 계정 이메일: `manager@campus.test`(담당자), `staff@campus.test`(교직원), `student1@campus.test`, `student2@campus.test`(학생). 배포 환경의 비밀번호는 LMS 제출란에만 기재합니다.

## 테스트

```sh
npm test
```

| 파일 | 검증 내용 |
|---|---|
| `tests/auth.test.js` | 회원가입(학생 고정·해시 저장·중복), 로그인 실패, 토큰 없음·위조 401, 공개 대시보드 개인정보 미노출 |
| `tests/reservation.test.js` | 정상 흐름, 권한 위반 403, 입력 오류 400, 운영 시간·야간 서약·30일, 신분별 시간 한도, 겹침 자동 거절, 중복 요청, 상태 전이 위반 409, 시간 경과 |
| `tests/users.test.js` | 교직원 가입 승인 대기·승인·거절, 승인 전 로그인 차단, 거절된 이메일 재가입, 권한, 신분 변경과 충돌 |
| `tests/rooms.test.js` | 강의실 속성·구분·대여 대상, 예약 기록 없는 강의실만 삭제, 대여 대상 변경 충돌 |
| `tests/violations.test.js` | 취소 요청→승인 취소·반려, 당일 취소 위반(롤백), No-Show와 노쇼 위반(시작 전 거절·롤백), 위반 유형별 조건·중복·철회, 마이페이지 |
| `tests/consistency.test.js` | 저장 도중 오류 주입 → 전체 롤백, 강의실 운영 중지 트랜잭션, DB 트리거 최종 방어, 강의실·알림 관리 |
| `tests/concurrency.test.js` | 서버 프로세스 2개가 겹치는 예약을 동시에 승인 → 하나만 성공 (20회 반복) |

## 폴더 구조

```text
src/
  server.js               서버 시작(환경변수·비밀키·포트)
  app.js                  라우팅, 입력 형식 검사, 오류 응답
  auth.js / password.js   회원가입·로그인·JWT 검증, scrypt 해시
  reservation-service.js  예약 업무 규칙과 트랜잭션 (신청·수정·취소·승인·거절)
  room-service.js         강의실 관리, 대시보드 구성, 이 날의 알림
  user-service.js         교직원 가입 승인·거절, 신분 변경
  violation-service.js    이용규칙 위반 기록·철회, 제재 여부 요약
  repository.js           SQL
  db.js                   스키마·트리거·시드
  rules.js / time.js      정책 값, 교시·KST 시간 계산
  validate.js / errors.js 입력 검사, 오류 형식
public/                   Vue 화면 (index.html, app.js, style.css)
scripts/                  DB 초기화, 시연 데이터
tests/                    자동화 테스트
docs/                     설계 문서, 보고서
```
