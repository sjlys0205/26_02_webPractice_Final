# 강의실 예약 관리 시스템 — 설계 (v0.3, 2026-12-08)

> 보고서 02장(설계)의 초안입니다. ❓ 표시는 확정이 필요한 결정입니다.

## 1. 한 문장 정의

**학생·교직원이 강의실 사용 시간을 1시간 단위로 신청하면, 담당자가 시간 중복과 수용 인원을 확인해 승인·거절하고, 누구나 로그인 없이 대시보드에서 오늘 강의실별 이용 현황을 확인하는 서비스**

### 핵심 범위 (먼저 완성)
대시보드 조회(공개) → 회원가입·로그인 → 신청(야간 서약 포함) → 승인/거절 → (시작 전) 취소 → 이용 완료

### 하지 않는 것 (보고서 "구현하지 않은 기능")
- 정기(반복) 예약, 이메일·푸시 알림, 학교 계정 연동(SSO), 교직원 신분의 실제 인증(학교 인사 DB 연동)

## 2. 역할

| 역할 | 생성 방법 | 할 수 있는 일 |
|---|---|---|
| 비로그인 방문자 | — | 대시보드(날짜별 강의실 이용 현황) 조회 |
| STUDENT (학생) | 회원가입 | 예약 신청(**하루 합계 최대 3시간**), 본인 예약 수정(대기 중)·취소 |
| STAFF (교직원) | 회원가입에서 교직원 선택(소속 입력) → **담당자 승인 후 활성화** | 학생과 같음, **시간 제한 없음**(운영 시간 안에서) |
| MANAGER (담당자) | 시드 계정 | 강의실 추가·수정·삭제·운영 중지, 예약 승인·거절, 교직원 가입 승인·거절, 신분 변경 |

### 계정 상태전이 (교직원 가입)

```
  학생 가입 ─────────────────────────────▶ [ACTIVE]
  교직원 가입 ─▶ [PENDING] ──담당자 승인──▶ [ACTIVE]
                    └──담당자 거절(사유)──▶ [REJECTED]  (로그인 불가, 종료 상태)
```

- 교직원은 이용 시간 제한이 없으므로 스스로 선택만으로 활성화하지 않고 담당자가 확인합니다.
- PENDING·REJECTED 계정은 로그인 403(ACCOUNT_PENDING / ACCOUNT_REJECTED, 거절 사유 안내). 비밀번호가 틀리면 상태를 알려 주지 않습니다.
- 담당자는 활성 계정의 신분을 학생↔교직원으로 변경할 수 있습니다. 교직원 전용 강의실에 예정 예약이 있으면 학생으로 변경 불가(409).

## 3. 업무 정책 (src/rules.js 한 곳에서 관리)

| 정책 | 값 |
|---|---|
| 예약 단위 | 1시간 (정수 시각, 예: 10~12시) |
| 기본 운영 시간 | 09~19시 (1교시 09:00 ~ 10교시 18:00) |
| 야간 이용 | 19~23시. 19시 이후로 이어지는 예약은 **야간 이용 서약서 동의 필수** (동의한 서약서 버전·시각을 예약에 저장) |
| 대여 가능 대상 | 강의실마다 학생·교직원 허용 여부 지정 (예: 교수회의실 교직원 전용, 스터디룸 학생 전용) |
| 이용 시간 제한 | 학생: 같은 날 대기+승인 예약 합계 3시간 이하 / 교직원: 제한 없음 |
| 예약 가능 기간 | 오늘부터 30일 이내, 아직 시작하지 않은 시간만 |
| 인원 | 신청 인원 ≤ 강의실 수용 인원 |
| 자동 거절 안내문 | "이미 예약된 내용이 있습니다. 공식 행사 등으로 이용이 필요한 경우 담당 부서에 문의해주세요." |
| 시간 기준 | 한국 시간(KST). 서버 OS 시간대와 무관하게 코드에서 KST로 계산 |

## 4. 데이터 모델 (ERD)

```
users (id, email UNIQUE, name, role[STUDENT|STAFF|MANAGER], department, status[PENDING|ACTIVE|REJECTED],
       reviewed_by FK, reviewed_at, review_reason, salt, password_hash, created_at)
rooms (id, name UNIQUE, location, room_type[CLASSROOM|SEMINAR|MEETING|STUDY], capacity,
       allow_student, allow_staff, sort_order, is_active, created_at, updated_at)
reservations (id, room_id FK, user_id FK, date, start_hour, end_hour,
              title, category, headcount, status, reject_reason,
              night_pledge_version, night_pledge_at, created_at, updated_at)
reservation_history (id, reservation_id FK, actor_id FK, action,
                     from_status, to_status, reason, cause_history_id FK, created_at)
daily_notices (date PK, content, updated_by FK, updated_at)
```

- `title`(2~30자)은 대시보드에 **공개 표시**되는 이용 명칭 (예: "연구세미나2"). 신청자 이름은 공개하지 않음
- `category`: CLASS(수업)·SEMINAR(세미나)·STUDY(스터디)·MEETING(회의)·EVENT(행사)·ETC → 대시보드 블록 색상
- 강의실 속성: 강의실 명(`name`), 위치(`location`), 구분(`room_type`: 강의실·세미나실·회의실·스터디룸), 학생 수용 인원(`capacity`), 대여 가능 대상(`allow_student`·`allow_staff`, 최소 1개)
- 대시보드 상단 그룹 헤더는 `위치(구분)`

## 4-1. 대시보드 구성 (dashboard_example.jpg 기준)

- 상단 2단 헤더: `건물(유형)` 그룹 → 그 아래 강의실 이름
- 왼쪽 행: 1교시(09:00~09:50) … 10교시(18:00~18:50), 이후 야간 19:00~22:00 (1시간 = 1교시)
- 승인된 예약만 블록으로 표시, 여러 교시에 걸치면 세로로 합쳐서 표시, 블록에 이용 명칭 + 구분/인원 라벨, 구분별 색상
- 하단 "이 날의 알림": 담당자가 날짜별로 작성, 누구나 조회
- 상단 날짜 선택(이전/다음 날, 요일 표시), 로그인 없이 조회

- 겹침 조건: `a.start_hour < b.end_hour AND b.start_hour < a.end_hour` (10~12와 12~14는 겹치지 않음)
- 최종 방어선: DB 트리거가 같은 강의실·시간에 APPROVED가 두 건 생기는 UPDATE를 거부

## 5. 상태전이도

```
                 담당자 승인                     이용 종료 시각 경과(조회 시 판정)
  [PENDING] ─────────────────▶ [APPROVED] ───────────────────▶ (COMPLETED)
     │  │                          │
     │  │ 담당자 거절(사유)          │ 본인 취소(시작 전) / 강의실 운영 중지(담당자)
     │  │ 겹치는 예약 승인 시 자동 거절 ▼
     │  ▼                       [CANCELLED]
     │ [REJECTED]                   ▲
     └──── 본인 취소 ───────────────┘

  · REJECTED · CANCELLED · COMPLETED는 종료 상태 → 모든 변경 거절(409)
  · 시작 시각이 지난 PENDING은 승인·수정 불가 → 화면에 (EXPIRED)로 표시
  · COMPLETED·EXPIRED는 DB 값이 아니라 "현재 시각 기준 표시 상태" (배치 작업 없이 항상 정확)
```

## 6. 행동별 실행 주체와 조건 (서버 검사 순서: 인증 → 권한 → 상태·조건 → 저장)

| 행동 | 주체 | 허용 조건 | 대표 실패 응답 |
|---|---|---|---|
| 신청 | STUDENT·STAFF | 강의실 활성, **대여 가능 대상**, 운영 시간, 야간 서약, 미시작·30일 이내, 인원, 본인 시간 중복 없음, 학생 3시간, **같은 강의실·시간 APPROVED 없음** | 400 / 404 / 409 SLOT_TAKEN |
| 수정 | 신청자 본인 | PENDING, 신청 조건 재검사 | 403 / 409 |
| 취소 | 신청자 본인 | PENDING·APPROVED, 시작 전 | 403 / 409 TOO_LATE |
| 승인 | MANAGER | PENDING, 시작 전, 강의실 활성, 트랜잭션 안에서 APPROVED 겹침 재확인 → **겹치는 PENDING 자동 거절(안내문)** | 403 / 409 |
| 거절 | MANAGER | PENDING, 사유 2~200자 | 400 / 403 / 409 |
| 강의실 수정 | MANAGER | 예정 예약 인원보다 수용 인원을 줄이거나, 예정 예약이 있는 신분을 대여 대상에서 빼면 거절 | 409 |
| 강의실 삭제 | MANAGER | **예약 기록이 한 건도 없을 때만** 실제 삭제. 기록이 있으면 거절하고 운영 중지 안내 | 409 ROOM_HAS_RESERVATIONS |
| 강의실 운영 중지 | MANAGER | 행은 보존. 예정 PENDING→REJECTED, 예정 APPROVED→CANCELLED, 사유 기록 (한 트랜잭션) | 403 / 404 / 409 |
| 교직원 가입 승인·거절 | MANAGER | 대상 계정이 PENDING | 403 / 409 |
| 신분 변경 | MANAGER | 대상 계정 ACTIVE, 담당자 계정 제외 | 403 / 409 |

### 트랜잭션 경계 (`BEGIN IMMEDIATE` … `COMMIT` / 오류 시 `ROLLBACK`)
1. **승인**: 예약 APPROVED + 이력 + 겹치는 PENDING N건 REJECTED + AUTO_REJECT 이력 N건
2. **강의실 비활성화**: 강의실 상태 + 예정 예약 일괄 처리 + 이력
3. 그 밖의 모든 상태 변경: 상태 + 이력

## 7. API

| Method | URL | 권한 | 설명 |
|---|---|---|---|
| GET | /api/policies | 공개 | 운영 정책·야간 서약서 본문 |
| GET | /api/dashboard?date= | **공개** | 강의실 × 시간 이용 현황 (개인정보 없음) |
| GET | /api/rooms | 공개 | 운영 중인 강의실 |
| POST | /api/auth/signup | 공개 | 회원가입 (학생 즉시 활성, 교직원은 승인 대기) |
| POST | /api/auth/login | 공개 | JWT 발급 |
| GET | /api/me | 로그인 | 내 정보 |
| POST | /api/reservations | STUDENT·STAFF | 신청 |
| GET | /api/reservations/mine | 로그인 | 내 예약 |
| GET | /api/reservations?status=&date= | MANAGER | 전체·대기 목록 |
| GET | /api/reservations/:id | 본인·MANAGER | 상세 |
| PATCH | /api/reservations/:id | 본인 | 대기 중 수정 |
| POST | /api/reservations/:id/cancel | 본인 | 취소 |
| POST | /api/reservations/:id/approve | MANAGER | 승인 + 자동 거절 |
| POST | /api/reservations/:id/reject | MANAGER | 거절(사유) |
| GET | /api/reservations/:id/history | 본인·MANAGER | 변경 이력 |
| PUT | /api/notices/:date | MANAGER | 이 날의 알림 작성·수정 (빈 내용이면 삭제) |
| GET | /api/manage/rooms | MANAGER | 비활성 포함 강의실 목록 |
| POST / PATCH | /api/rooms, /api/rooms/:id | MANAGER | 강의실 등록·수정 |
| POST | /api/rooms/:id/deactivate, /activate | MANAGER | 운영 중지(사유)·재운영 |
| DELETE | /api/rooms/:id | MANAGER | 삭제 (예약 기록 없을 때만) |
| GET | /api/manage/users?status= | MANAGER | 회원 목록·승인 대기 목록 |
| POST | /api/users/:id/approve, /reject | MANAGER | 교직원 가입 승인·거절(사유) |
| PATCH | /api/users/:id/role | MANAGER | 신분 변경 (STUDENT↔STAFF) |

## 8. 자동화 테스트 계획 (안내문 5쪽 표와 대응)

| 검증 상황 | 테스트 예 |
|---|---|
| 정상 처리 | 신청 → 승인 → 공개 대시보드에 RESERVED 표시 |
| 인증·권한 위반 | 토큰 없이 신청 401, 남의 예약 취소 403, 학생이 승인 403 |
| 입력·상태 오류 | 필수값 누락 400, 18시 이후 서약 미동의 400, 30일 초과 400, 취소된 예약 승인 409 |
| 신분별 규칙 | 학생 하루 3시간 초과 409, 교직원 5시간 허용 |
| 중복 요청 | 같은 신청 두 번 → 레코드 1건, 같은 승인 두 번 → 두 번째 409 |
| 시간 겹침 | 겹치는 신청 중 하나 승인 → 나머지 자동 거절(안내문), 경계 시간 허용 |
| 처리 도중 오류 | 자동 거절 이력 저장 실패 주입 → 승인까지 전부 롤백 |
| 동시성 | 서버 2개가 겹치는 두 예약을 동시에 승인 → 하나만 성공 |

## 9. 재사용 계획 (보고서 03장 "재사용 범위")

| 가져온 곳 | 가져온 것 | 변경 내용 |
|---|---|---|
| 과제 2 (`26_02_homework_transaction`) | auth.js(JWT·scrypt), errors.js, `inTransaction`, 서버 시작·비밀키 처리, 테스트 fixture·server-worker 구조 | 회원가입 추가, email 로그인, 역할 3종, 도메인(강의실·예약·시간 규칙) 전부 새로 작성 |
| 과제 1 (`jwt-study-board`) | 프론트 API 호출·토큰 처리·오류 표시 패턴 | 예약 화면 새로 작성 |
| week03-express-vue-new | Express가 Vue를 빌드 없이 제공(`/vendor/vue.js`) | 배포 단순화 목적 |
