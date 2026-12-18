# 강의실 예약 관리 시스템

학생·교직원이 강의실 사용 시간을 1시간(1교시) 단위로 신청하면, 담당자가 시간 중복과 수용 인원을 확인해 승인·거절하고, 누구나 로그인 없이 대시보드에서 날짜별 강의실 이용 현황을 확인하는 웹서비스입니다.

- 웹서비스설계 Term Project (개인)
- 설계 문서: [docs/design.md](docs/design.md) · 보고서: [docs/report.pdf](docs/report.pdf)
- 배포 주소: http://s.jedutools.io:43241 (JCloud, 테스트 계정은 LMS 제출란 참고)

## 주요 기능

| 사용자 | 기능 |
|---|---|
| 누구나 | 날짜별 강의실 × 교시 대시보드, 이 날의 알림 조회 |
| 학생 (회원가입: 이름·학번) | 예약 신청(하루 합계 3시간, 세미나실·스터디룸은 이용자 등록), 대기 중 수정·취소, 승인 예약 취소 요청, 스터디룸·세미나실 예약 **체크인**(시작 10분 전~시작 20분), 내 예약·변경 이력, 마이페이지(계정 정보 확인·소속·비밀번호 변경, 위반 이력·제재 현황) |
| 교직원 (가입: 이름·사번, 담당자 승인 후 활성) | 학생과 같음(체크인 없이 시작 5분 후 자동 이용 완료), 이용 시간 제한 없음, 교직원 전용 강의실 |
| 담당자 (관리자가 생성) | 예약 승인·거절(겹치는 대기 신청 자동 거절), 예약 직접 수정(변경 사유), 신청자를 지정한 예약 관리 목록에서 같은 신청자의 **동시간 다른 강의실 예약** 확인, 담당부서 입력(중복 시간대만 검사, 제재 중에도 가능, 입력 경로 필터), 강의실 추가·수정·삭제·운영 중지, 교직원 가입 승인·거절, 신분 변경, 취소 요청 승인 취소·반려, 이용 완료 ↔ 예약부도(No-Show) 상태 변경, 이용규칙 위반 기록·철회, 이 날의 알림 작성 |
| 관리자 | 담당자 기능 전체 + 회원 정보(이메일·이름·학번/사번·소속) 수정 + 담당자 계정 생성 |

업무 규칙: 운영 09~19시(1~10교시), 19~23시 야간 이용, 모든 신청·수정은 저장 직전 **이용 규정 동의** 필수(일반·야간 × 체크인 대상 여부 4종, 미동의 시 예약 불가), 강의실별 대여 가능 대상(학생·교직원), 오늘부터 30일 이내, 이미 승인된 시간과 겹치면 신청·승인 불가. 세미나실·스터디룸은 신청자 포함 수용 인원의 1/2 이상 등록 필요. 위반 누적 시 경고 → 예약 제한(기간 안 예약 자동 취소) → 영구 이용정지(예약부도는 별도 누적).

체크인: 학생이 신청한 **스터디룸·세미나실** 예약은 이용 시작 10분 전부터 시작 20분까지 내 예약에서 [체크인]을 눌러야 이용 완료가 되며, 누르지 않으면 시작 20분이 지나는 순간 자동으로 예약부도(No-Show) 처리되고 예약부도 위반·제재가 기록됩니다. 그 밖의 예약(교직원 예약, 학생의 일반 강의실 예약, 담당부서 입력)은 시작 5분 후 자동 이용 완료. 자동 처리는 API 요청마다, 그리고 서버에서 1분마다 실행됩니다. 담당자·관리자는 이용 완료와 예약부도를 자유롭게 바꿀 수 있습니다(이용 완료로 바꾸면 예약부도 위반 철회·제재 해제). (향후 GPS·코드 인증으로 대체 예정)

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

처음 실행하면 `data/app.sqlite`가 생성되고 시드 계정 4개와 7호관 강의실 9개가 들어갑니다.

### DB 초기화와 시연 데이터

```sh
npm run db:reset      # 서버를 끈 뒤 실행. RESET 입력 시 DB를 지우고 시드만 다시 생성 (--yes로 확인 생략)
npm run db:demo       # 컴퓨터인공지능학부 2학기 개설 교과목 시간표(7호관, 평일) + 학생 신청·회의 예시 + 어제의 위반·제재 예시 (기본 3일, `-- --days 14`로 기간 지정)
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

시드 계정 이메일: `admin@campus.test`(관리자, 90000), `manager@campus.test`(담당자, 90001), `staff1@campus.test` ~ `staff10@campus.test`(교직원, 10001 ~ 10010), `student1@campus.test` ~ `student10@campus.test`(학생, 202600001 ~ 202600010). 배포 환경의 비밀번호는 LMS 제출란에만 기재합니다.

## JCloud 배포

| 항목 | 값 |
|---|---|
| 인스턴스 | Ubuntu 24.04, 내부 IP `10.0.3.241`, Node.js 24 |
| 접속 주소 | `http://s.jedutools.io:43241` → 인스턴스 3000번 포트 (JCloud 포트포워딩) |
| 실행 방식 | systemd 서비스 `classroom` (재부팅·오류 시 자동 재시작) |

```bash
# 서버에서 처음 설치
git clone https://github.com/sjlys0205/26_02_webPractice_Final.git classroom && cd classroom
npm ci && npm test
cp .env.example .env            # HOST=0.0.0.0, PORT=3000, SEED_PASSWORD=<임의 값> 으로 수정, chmod 600 .env
node --env-file=.env scripts/reset-db.js --yes
node --env-file=.env scripts/seed-demo.js --days 14   # (선택) 시연 데이터 2주

# systemd 등록: /etc/systemd/system/classroom.service
#   ExecStart=/usr/bin/node --env-file=/home/ubuntu/classroom/.env src/server.js
#   User=ubuntu, WorkingDirectory=/home/ubuntu/classroom, Restart=always
sudo systemctl daemon-reload && sudo systemctl enable --now classroom

# 코드 갱신
git pull && npm ci && sudo systemctl restart classroom
# 상태·로그
systemctl status classroom
journalctl -u classroom -f
```

## 테스트

```sh
npm test
```

| 파일 | 검증 내용 |
|---|---|
| `tests/auth.test.js` | 회원가입(학번 9자리·사번 5자리, 해시 저장, 이메일·학번 중복), 로그인 실패, 토큰 없음·위조 401, 공개 대시보드 개인정보 미노출 |
| `tests/reservation.test.js` | 정상 흐름, 권한 위반 403, 입력 오류 400, 운영 시간·이용 규정 동의(4종·수정 시 재동의)·30일, 신분별 시간 한도, 겹침 자동 거절, 동시간 다른 강의실 재확인, 중복 요청, 상태 전이 위반 409, 시간 경과 |
| `tests/users.test.js` | 교직원 가입 승인 대기·승인·거절, 승인 전 로그인 차단, 거절된 이메일 재가입, 권한, 신분 변경과 충돌 |
| `tests/rooms.test.js` | 강의실 속성·구분·대여 대상, 예약 기록 없는 강의실만 삭제, 대여 대상 변경 충돌 |
| `tests/usage.test.js` | 체크인 대상(학생의 스터디룸·세미나실)·가능 시간(10분 전~20분)·본인만, 미체크인 시 자동 예약부도+위반, 그 밖의 예약(교직원·일반 강의실·담당부서 입력) 5분 후 자동 이용 완료, 담당자의 이용 완료↔예약부도 변경(위반 철회·제재 해제) |
| `tests/violations.test.js` | 취소 요청→승인 취소·반려, 당일 취소 위반(롤백), 예약부도 처리와 위반(시작 전 거절·롤백), 위반 유형별 조건·중복·철회, 마이페이지 |
| `tests/sanctions.test.js` | 제재 단계(예약부도 별도·예약부도 외 통합), 제한 기간 안 예약 취소·기간 밖 유지, 제한 중 신청·수정 403, 기간 경과 후 해제, 영구 정지 안내, 철회 시 해제, 저장 오류 롤백 |
| `tests/admin.test.js` | 관리자 전용 담당자 계정 생성(이메일 유효성·중복)·회원 정보 수정, 관리자의 담당자 업무, 예약 직접 수정(사유·신청자 기준 재검사·자동 거절·이력), 담당부서 입력(최소 검사·제재 무관·입력 경로 필터·신청자 화면 표시), 이동 시 DB 트리거 |
| `tests/members.test.js` | 세미나실·스터디룸 이용자 등록: 최소 인원(1/2), 회원 정보 불일치, 본인·중복, 다른 구분 강의실, 수정 시 유지·재검사 |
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
  usage-service.js        체크인, 자동 이용 완료·자동 예약부도, 담당자 이용 상태 변경
  violation-service.js    이용규칙 위반 기록·철회
  sanction-service.js     위반 누적 제재 적용·해제, 예약 제한 검사, 제재 현황
  repository.js           SQL
  db.js                   스키마·트리거·시드
  rules.js / time.js      정책 값, 교시·KST 시간 계산
  validate.js / errors.js 입력 검사, 오류 형식
public/                   Vue 화면 (index.html, app.js, style.css)
scripts/                  DB 초기화, 시연 데이터
tests/                    자동화 테스트
docs/                     설계 문서, 보고서
```
