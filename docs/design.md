# 강의실 예약 관리 시스템 — 설계 (v0.8, 2026-12-18)

> 보고서 02장(설계)의 초안입니다. ❓ 표시는 확정이 필요한 결정입니다.

## 1. 한 문장 정의

**학생·교직원이 강의실 사용 시간을 1시간 단위로 신청하면, 담당자가 시간 중복과 수용 인원을 확인해 승인·거절하고, 누구나 로그인 없이 대시보드에서 오늘 강의실별 이용 현황을 확인하는 서비스**

### 핵심 범위 (먼저 완성)
대시보드 조회(공개) → 회원가입·로그인 → 신청(이용 규정 동의 포함) → 승인/거절 → (시작 전) 취소 → 이용 완료

### 하지 않는 것 (보고서 "구현하지 않은 기능")
- 정기(반복) 예약, 이메일·푸시 알림, 학교 계정 연동(SSO), 교직원 신분의 실제 인증(학교 인사 DB 연동)

## 2. 역할

| 역할 | 생성 방법 | 할 수 있는 일 |
|---|---|---|
| 비로그인 방문자 | — | 대시보드(날짜별 강의실 이용 현황) 조회 |
| STUDENT (학생) | 회원가입 | 예약 신청(**하루 합계 최대 3시간**), 본인 예약 수정(대기 중)·취소 |
| STAFF (교직원) | 회원가입에서 교직원 선택(소속 입력) → **담당자 승인 후 활성화** | 학생과 같음, **시간 제한 없음**(운영 시간 안에서) |
| MANAGER (담당자) | **관리자가 생성** (시드 1개) | 강의실 추가·수정·삭제·운영 중지, 예약 승인·거절·**직접 수정**·**신청자 지정 등록**, 교직원 가입 승인·거절, 신분 변경, 위반 기록·철회 |
| ADMIN (관리자) | 시드 계정 | 담당자 업무 전체 + **회원 정보 수정**(이메일·이름·학번/사번·소속) + **담당자 계정 생성**(이메일 유효성·중복 검사) |

- 서버는 `OPERATOR_ROLES = ['MANAGER','ADMIN']`로 운영 업무 권한을, `requireRole('ADMIN')`으로 관리자 전용 권한을 검사
- 담당자·관리자 계정은 가입으로 만들 수 없고(가입은 학생·교직원만), 승인·신분 변경 대상도 아님
- 이메일 유효성: 로컬 부분(영문·숫자·._%+-, 점으로 시작·끝·연속 불가, 64자 이하) + 도메인(영문·숫자·하이픈 이름, 2자 이상 영문 최상위 도메인), 소문자로 저장. 가입·로그인·담당자 생성·회원 정보 수정에 공통 적용

### 시드(시연) 계정 — 아이디(이메일 앞부분)와 이름

모든 이메일은 `아이디@campus.test`. 비밀번호는 배포 환경의 `SEED_PASSWORD`(LMS 제출란에만 기재).

| 신분 | 아이디(이름) · 번호 |
|---|---|
| 관리자 | admin(시스템 관리자) 90000 |
| 담당자 | manager(시설 담당자) 90001 |
| 교직원 | staff1(김교수) · staff2(이교수) · staff3(박교수) · staff4(정교수) · staff5(오교수) · staff6(김직원) · staff7(이직원) · staff8(박직원) · staff9(최직원) · staff10(정직원) — 사번 10001~10010 |
| 학생 | student1(이학생) · student2(박학생) · student3(최학생) · student4(정학생) · student5(강학생) · student6(조학생) · student7(윤학생) · student8(장학생) · student9(임학생) · student10(한학생) — 학번 202600001~202600010 |

### 계정 상태전이 (교직원 가입)

```
  학생 가입 ─────────────────────────────▶ [ACTIVE]
  교직원 가입 ─▶ [PENDING] ──담당자 승인──▶ [ACTIVE]
                    └──담당자 거절(사유)──▶ [REJECTED]  (로그인 불가, 종료 상태)
```

- 교직원은 이용 시간 제한이 없으므로 스스로 선택만으로 활성화하지 않고 담당자가 확인합니다.
- 거절된 이메일은 다시 가입할 수 있습니다(같은 행을 새 가입 정보로 덮어쓰고 심사 기록 초기화, 다시 승인 대기부터). 거절 계정은 로그인한 적이 없어 예약·위반 기록이 없으므로 안전합니다.
- PENDING·REJECTED 계정은 로그인 403(ACCOUNT_PENDING / ACCOUNT_REJECTED, 거절 사유 안내). 비밀번호가 틀리면 상태를 알려 주지 않습니다.
- 담당자는 활성 계정의 신분을 학생↔교직원으로 변경할 수 있습니다. 교직원 전용 강의실에 예정 예약이 있으면 학생으로 변경 불가(409).

## 3. 업무 정책 (src/rules.js 한 곳에서 관리)

| 정책 | 값 |
|---|---|
| 예약 단위 | 1시간 (정수 시각, 예: 10~12시) |
| 기본 운영 시간 | 09~19시 (1교시 09:00 ~ 10교시 18:00) |
| 야간 이용 | 19~23시. 19시 이후로 이어지는 예약은 야간예약 이용 규정(소음 유의 항목 추가)을 적용 |
| 이용 규정 동의 | 이용자 본인의 **신청·수정 저장 직전 팝업**으로 동의. 일반·야간 × 체크인 대상 여부 4종(`rules.js`의 `AGREEMENTS`: DAY·NIGHT·DAY_CHECKIN·NIGHT_CHECKIN. 체크인 안내 문구는 **학생의 스터디룸·세미나실 예약**에만 포함, 야간은 소음 유의 항목 추가, 제재 기준 문구는 `SANCTION_TRACKS`에서 생성). [동의] → 저장(`agreement: true`), [미동의] → "이용 규정에 동의하지 않으면 예약을 할 수 없습니다." 안내. 서버도 동의 없으면 400 `AGREEMENT_REQUIRED`. 동의한 "종류/버전"과 시각을 예약에 저장(`agreement_version`, `agreed_at`). 담당자 수정은 신청자의 기존 동의 기록 유지, 담당부서 입력은 동의 없음 |
| 대여 가능 대상 | 강의실마다 학생·교직원 허용 여부 지정 (예: 623호 회의실 교직원 전용, 125호(무한상상실) 스터디룸 학생 전용) |
| 이용 시간 제한 | 학생: 같은 날 대기+승인 예약 합계 3시간 이하(동시간 다른 강의실 예약도 합산) / 교직원: 제한 없음 |
| 동시간 예약 | **학생 본인 신청·수정**: 같은 시간에 다른 예약이 있으면 409 `OVERLAP_NOT_ALLOWED` "동일한 시간대로 신청(승인)된 예약이 있습니다. 해당 시간대에 추가적인 예약이 필요한 경우 담당 부서에 문의하세요."(하루 3시간 검사보다 먼저 안내). **교직원 본인 신청·수정, 담당부서 입력·담당자 수정(학생 예약 포함)**: 같은 신청자가 같은 시간에 **다른 강의실**을 추가로 잡는 것을 허용(시험·행사 등). 이미 대기·승인·취소 요청·이용 완료 예약이 있으면 저장 전에 "동일한 시간대로 신청(승인)된 예약이 있습니다. 예약을 진행하시겠습니까?" 팝업(겹치는 예약 목록 표시)으로 재확인 → [예약 진행] 시 저장. **같은 강의실·같은 시간**은 이중 신청이라 409 `DUPLICATE_RESERVATION`. 본인 신청·수정, 담당부서 입력·담당자 수정 모두 같은 규칙. 예약 관리 목록에 "동시간 예약 N건"(상대 예약 번호·강의실·시간·상태)을 표시하고, 승인 확인창에도 안내 |
| 예약 가능 기간 | 오늘부터 30일 이내, 아직 시작하지 않은 시간만 |
| 인원 | 신청 인원 ≤ 강의실 수용 인원 |
| 이용자 등록 | 세미나실·스터디룸은 신청자를 제외한 이용자(이름 + 학번·사번)를 등록. 등록된 회원과 일치해야 하며, **신청자 포함 수용 인원의 1/2 이상**(올림)이어야 신청 가능. 이용 인원 = 등록 인원 |
| 회원 번호 | 학생 학번 9자리, 교직원·담당자 사번 5자리. 이름·학번·사번·이메일은 가입 후 본인이 수정 불가(담당 부서 문의) |
| 자동 거절 안내문 | "이미 예약된 내용이 있습니다. 공식 행사 등으로 이용이 필요한 경우 담당 부서에 문의해주세요." |
| 시간 기준 | 한국 시간(KST). 서버 OS 시간대와 무관하게 코드에서 KST로 계산 |

## 4. 데이터 모델 (ERD)

```
users (id, email UNIQUE, name, member_no(학번·사번, 거절 계정 제외 UNIQUE), role[STUDENT|STAFF|MANAGER], department, status[PENDING|ACTIVE|REJECTED],
       reviewed_by FK, reviewed_at, review_reason, salt, password_hash, created_at)
rooms (id, name UNIQUE, location, room_type[CLASSROOM|SEMINAR|MEETING|STUDY], capacity,
       allow_student, allow_staff, sort_order, is_active, created_at, updated_at)
reservations (id, room_id FK, user_id FK, date, start_hour, end_hour,
              title, category, headcount, status, reject_reason,
              night_pledge_version, night_pledge_at, cancel_requested_at,
              entered_by FK(담당부서 입력: 등록한 담당자·관리자, 이용자 신청이면 NULL), created_at, updated_at)
reservation_history (id, reservation_id FK, actor_id FK, action,
                     from_status, to_status, reason, cause_history_id FK, created_at)
reservation_members (reservation_id FK, user_id FK, PK 둘 다)   -- 세미나실·스터디룸 이용자(신청자 제외)
daily_notices (date PK, content, updated_by FK, updated_at)
violations (id, user_id FK, reservation_id FK, type[SAME_DAY_CANCEL|NO_SHOW|POOR_CLEANUP|OTHER], description,
            status[ACTIVE|VOIDED], recorded_by FK, created_at, voided_by FK, voided_at, void_reason)
sanctions (id, user_id FK, track[NO_SHOW|GENERAL], level, kind[WARNING|RESTRICTION|PERMANENT], days,
           start_at, end_at, violation_id FK, status[ACTIVE|LIFTED], lifted_at, lift_reason, created_at)
```

- **위반 이력은 예약과 별도 테이블**(violations)로 관리: 한 예약에 여러 유형의 위반이 붙을 수 있고, 제재 판단(누적)의 근거가 되며, 잘못 입력한 위반은 삭제 대신 철회(VOIDED)해 기록을 남김
- 같은 예약·같은 유형의 유효 위반은 1건만 (부분 UNIQUE 인덱스가 최종 방어선)

- `title`(2~30자)은 대시보드에 **공개 표시**되는 이용 목적 (예: "연구세미나2"). 신청자 이름은 공개하지 않음
- `category`: CLASS(수업)·SEMINAR(세미나)·STUDY(스터디)·MEETING(회의)·EVENT(행사)·ETC → 대시보드 블록 색상
- 강의실 속성: 강의실 명(`name`), 위치(`location`), 구분(`room_type`: 강의실·세미나실·회의실·스터디룸), 수용 인원(`capacity`), 대여 가능 대상(`allow_student`·`allow_staff`, 최소 1개)
- 대시보드 상단 그룹 헤더는 `위치(구분)`

## 4-1. 대시보드 구성 (dashboard_example.jpg 기준)

- 상단 2단 헤더: `건물(유형)` 그룹 → 그 아래 강의실 이름
- 왼쪽 행: 1교시(09:00~09:50) … 10교시(18:00~18:50), 이후 야간 19:00~22:00 (1시간 = 1교시)
- 승인된 예약만 블록으로 표시, 여러 교시에 걸치면 세로로 합쳐서 표시, 블록에 목적 + 구분/인원 라벨, 구분별 색상
- 하단 "이 날의 알림": 담당자가 날짜별로 작성, 누구나 조회
- 상단 날짜 선택(이전/다음 날, 요일 표시), 로그인 없이 조회

- 겹침 조건: `a.start_hour < b.end_hour AND b.start_hour < a.end_hour` (10~12와 12~14는 겹치지 않음)
- 최종 방어선: DB 트리거가 같은 강의실·시간에 자리를 점유하는 예약(승인·취소 요청·이용 완료·예약부도)이 두 건 생기는 UPDATE를 거부

## 5. 상태전이도 (이용 내역 상태)

```
                 담당자 승인                 체크인 대상(학생의 스터디룸·세미나실): 체크인(시작 -10분 ~ +20분)
                                             그 밖의 예약: 시작 +5분 자동
  [승인 대기] ───────────────▶ [승인] ───────────────────────────▶ [이용 완료]
   PENDING                    APPROVED                              COMPLETED
                                                                      ▲ │ 담당자 변경
                                                                      │ ▼ (사유 선택)
     │  │                      │   │  ▲                     
     │  │ 담당자 거절(사유)     │   │  │ 담당자 반려(사유)
     │  │ 겹침 승인 시 자동 거절 │   ▼  │
     │  ▼                      │ [취소 요청] ──담당자 승인 취소──▶ [승인 취소]
     │ [거절]                  │  CANCEL_REQUESTED (+당일 취소 위반)  REVOKED
     │  REJECTED               │                                     ▲
     │                         │ 미체크인: 시작 +20분 자동               │ 강의실 운영 중지
     │                         │ 또는 시작 후 담당자 처리                │ (승인·취소 요청 → 승인 취소)
     │                         ▼                                     
     │                       [예약부도(No-Show)] (+예약부도 위반 자동 기록) ◀─▶ 이용 완료 (담당자 변경)
     │                         NO_SHOW
     └── 본인 취소(시작 전) ──▶ [취소] CANCELLED

  · 승인 대기 중 취소는 즉시(자리를 차지하지 않으므로), 승인된 예약의 취소는 "취소 요청 → 담당자 처리"
  · 취소 요청 중에도 자리는 유지(다른 사람이 신청 불가) → 승인 취소되면 비워짐
  · 거절·취소·승인 취소는 종료 상태 → 상태 변경 거절(409). 이용 완료·예약부도는 담당자만 서로 변경 가능
  · 이용 완료(COMPLETED)는 DB에 저장되는 상태. 자동 처리(settle)는 모든 API 요청 직전과 서버의 1분 주기 작업에서 실행되고,
    대상 예약을 트랜잭션 안에서 다시 확인한 뒤 처리 (이력 행위자 = 시스템)
  · 기한 만료(EXPIRED)는 DB 값이 아니라 현재 시각 기준 표시 상태 (승인 대기인 채 시작 시각이 지남)
```

## 5-1. 이용규칙 위반

| 위반 유형 | 기록 방법 | 기록 가능한 이용 내역 |
|---|---|---|
| 당일 취소 | 취소 요청을 승인 취소할 때 함께 기록(선택) 또는 별도 입력 | 취소 요청·승인 취소 상태이고, **취소 요청 시각이 이용 날짜와 같은 날(KST)** |
| 예약부도(No-Show) | 예약부도 처리 시 **자동 기록**(미체크인 자동 처리는 기록자 "시스템(자동)") | 예약부도 상태 |
| 사용 후 정리 미흡 | 담당자 입력 | 이용이 시작된 승인·이용 완료 예약 |
| 기타 | 담당자 입력, **내용 필수** | 승인된 적이 있는 예약 |

- 입력·철회: 담당자만. 철회는 사유 필수, 기록은 남고 제재 집계에서만 제외
- 이용자: 마이페이지에서 본인 위반 이력과 **제재 적용 여부** 확인 (다른 이용자 이력은 비공개)
### 제재 기준 (`rules.js`의 `SANCTION_TRACKS`, `sanction-service.js`)

| 누적 구분 | 1회 | 2회 | 3회 | 4회 | 5회 | 6회 |
|---|---|---|---|---|---|---|
| 예약부도 (별도 누적) | 경고 | 30일 예약 제한 | 90일 예약 제한 | 영구 이용정지 | | |
| 예약부도 외 (당일 취소·정리 미흡·기타 **통합** 누적) | 경고 | 7일 | 14일 | 30일 | 180일 | 영구 이용정지 |

- 위반이 기록되는 **같은 트랜잭션**에서 해당 구분의 유효(철회되지 않은) 위반 수를 세어 그 단계의 제재를 저장
- 제재 기간은 **제재가 적용된 시점부터** 계산 (예: 12-10 12:10 적용 7일 → 12-17 12:10까지)
- 예약 제한·영구 정지 적용 시 제한 기간(시작일~종료일, 영구 정지는 전체) 안의 아직 시작하지 않은 예약을 취소: 승인 대기 → 거절, 승인·취소 요청 → 승인 취소 (+ `SANCTION` 이력)
- 제한 중 신청·수정 → 403 `RESERVATION_RESTRICTED`(종료 일시 안내), 영구 정지 → 403 `ACCOUNT_SUSPENDED` "강의실 이용 규정에 따라 이용이 제한되었습니다. 담당 부서에 문의하시기 바랍니다."
- 위반을 철회하면 줄어든 누적 횟수보다 높은 단계의 제재를 해제(LIFTED). 이미 취소된 예약은 되살리지 않음

## 5-2. 마이페이지

- 계정 정보 확인(이메일·이름·학번/사번·신분·소속), 소속만 변경. 하단 안내: "(이메일, 이름, 학번, 사번 수정이 필요한 경우 담당 부서에 문의하시기 바랍니다.)"
- 신분 변경은 담당자만, 학번(9자리)↔사번(5자리) 형식이 달라 새 번호를 함께 입력
- 비밀번호 변경: 현재 비밀번호 확인 필수, 새 비밀번호 규칙(영문+숫자 8~64자)
- 위반 이력, 제재 적용 여부·구분별 누적 횟수·다음 단계, 제재 이력, 제재 기준

## 6. 행동별 실행 주체와 조건 (서버 검사 순서: 인증 → 권한 → 상태·조건 → 저장)

| 행동 | 주체 | 허용 조건 | 대표 실패 응답 |
|---|---|---|---|
| 신청 | STUDENT·STAFF | 강의실 활성, **대여 가능 대상**, **이용 규정 동의**, 운영 시간, 미시작·30일 이내, 인원, 본인의 같은 강의실·시간 이중 신청 없음, 학생 3시간, **같은 강의실·시간 APPROVED 없음**, **다른 강의실 동시간 예약은 재확인**(시험·행사처럼 여러 강의실을 함께 잡는 경우 허용: 확인 없이 보내면 409 OVERLAP_CONFIRM_REQUIRED + 겹치는 예약 목록 → 화면 팝업 "동일한 시간대로 신청(승인)된 예약이 있습니다. 예약을 진행하시겠습니까?" → [예약 진행] 시 `confirmOverlap: true`로 재전송) | 400 / 404 / 409 SLOT_TAKEN·DUPLICATE_RESERVATION·OVERLAP_CONFIRM_REQUIRED |
| 수정 | 신청자 본인 | PENDING, 신청 조건 재검사 | 403 / 409 |
| 담당부서 입력(신청자 지정 등록) | MANAGER·ADMIN | 신청자는 활성 학생·교직원. **최소 검사만**: 강의실 운영 중, 시간 범위(09~23시), **중복 시간대**(승인 예약과 강의실 겹침·신청자의 같은 강의실 이중 신청 / 다른 강의실 동시간 예약은 신청과 같이 재확인). 대여 대상·시간 한도·인원·이용 규정 동의·예약 기간·이용자 최소 인원·**제재는 적용하지 않음**. 신청자 명의 + `entered_by`(등록자) 저장, APPLY 이력 사유 '담당부서 입력'. 기본은 등록과 동시에 승인(겹치는 대기 신청 자동 거절). 이후 담당자 수정도 같은 최소 검사. 신청자는 **확인만 가능**(수정·취소·취소 요청 불가). 대시보드 블록에는 작은 점으로 표시(등록자 정보는 비공개) | 400 / 403 / 404 / 409 |
| 담당자 수정 | MANAGER·ADMIN | PENDING·APPROVED·CANCEL_REQUESTED, 시작 전, **변경 사유 필수**, **신청자 기준**으로 신청 조건 재검사, 승인 상태 유지. 승인 예약을 옮긴 자리의 대기 신청은 자동 거절 (`MANAGE_UPDATE` 이력) | 400 / 403 / 409 |
| 취소 / 취소 요청 | 신청자 본인 | 시작 전. PENDING → 즉시 취소, APPROVED → 취소 요청 | 403 / 409 TOO_LATE |
| 승인 취소 | MANAGER | CANCEL_REQUESTED. 당일 취소 위반을 함께 기록하려면 당일 요청이어야 함(아니면 전체 거절) | 403 / 409 |
| 취소 요청 반려 | MANAGER | CANCEL_REQUESTED, 사유 필수 → 다시 APPROVED | 400 / 403 / 409 |
| 체크인 | 신청자 본인 | **체크인 대상**(학생이 직접 신청한 스터디룸·세미나실 예약, `requiresCheckIn`), APPROVED, **시작 10분 전 ~ 시작 20분 전까지**(시작+20분 미만) → COMPLETED + `checked_in_at` + CHECK_IN 이력. 그 밖의 예약은 409 CHECK_IN_NOT_REQUIRED | 403 / 409 CHECK_IN_NOT_OPEN·CHECK_IN_CLOSED·CHECK_IN_NOT_REQUIRED |
| 자동 예약부도 | 시스템 | 체크인 대상 APPROVED 예약, 시작+20분 경과 → NO_SHOW + AUTO_NO_SHOW 이력 + 예약부도 위반·제재 | — |
| 자동 이용 완료 | 시스템 | 체크인 대상이 아닌 APPROVED 예약(교직원·학생의 일반 강의실·담당부서 입력), 시작+5분 경과 → COMPLETED + AUTO_COMPLETE 이력 | — |
| 이용 상태 변경 | MANAGER·ADMIN | APPROVED·COMPLETED·NO_SHOW, 시작 이후. → 예약부도: 위반 기록(제재). → 이용 완료: 유효한 예약부도 위반 철회 + 제재 해제 (USAGE_CHANGE 이력) | 400 / 403 / 409 NOT_STARTED |
| 위반 기록 | MANAGER | 유형별 조건(5-1), 같은 예약·유형 중복 불가 | 400 / 403 / 409 |
| 위반 철회 | MANAGER | 유효(ACTIVE) 위반, 사유 필수 | 403 / 409 |
| 승인 | MANAGER | PENDING, 시작 전, 강의실 활성, 트랜잭션 안에서 APPROVED 겹침 재확인 → **겹치는 PENDING 자동 거절(안내문)** | 403 / 409 |
| 거절 | MANAGER | PENDING, 사유 2~200자 | 400 / 403 / 409 |
| 강의실 수정 | MANAGER | 예정 예약 인원보다 수용 인원을 줄이거나, 예정 예약이 있는 신분을 대여 대상에서 빼면 거절 | 409 |
| 강의실 삭제 | MANAGER | **예약 기록이 한 건도 없을 때만** 실제 삭제. 기록이 있으면 거절하고 운영 중지 안내 | 409 ROOM_HAS_RESERVATIONS |
| 강의실 운영 중지 | MANAGER | 행은 보존. 예정 PENDING→REJECTED, 예정 APPROVED·취소 요청→REVOKED, 사유 기록 (한 트랜잭션) | 403 / 404 / 409 |
| 교직원 가입 승인·거절 | MANAGER | 대상 계정이 PENDING | 403 / 409 |
| 신분 변경 | MANAGER·ADMIN | 대상 계정 ACTIVE, 담당자·관리자 계정 제외 | 403 / 409 |
| 회원 정보 수정 | ADMIN | 학번·사번 형식은 대상 신분 기준, 이메일·번호 중복 불가, 교직원 소속 필수 | 400 / 403 / 409 |
| 담당자 계정 생성 | ADMIN | 유효한 이메일, 사번 5자리, 이메일·사번 중복 불가, 비밀번호 규칙 | 400 / 403 / 409 |

- DB 트리거 `trg_no_double_occupy_on_move`: 승인된 예약의 강의실·날짜·시간을 옮길 때도 다른 점유 예약과 겹치면 거부 (담당자 수정의 최종 방어선)

### 트랜잭션 경계 (`BEGIN IMMEDIATE` … `COMMIT` / 오류 시 `ROLLBACK`)
1. **승인**: 예약 APPROVED + 이력 + 겹치는 PENDING N건 REJECTED + AUTO_REJECT 이력 N건
2. **강의실 비활성화**: 강의실 상태 + 예정 예약 일괄 처리 + 이력
3. **승인 취소 + 당일 취소 위반**: 예약 REVOKED + 이력 + 위반 (위반 조건이 안 맞으면 전체 롤백)
4. **예약부도 처리(자동·담당자)**: 예약 NO_SHOW + 이력 + 예약부도 위반 + 제재 / **이용 완료로 변경**: 상태 + 이력 + 위반 철회 + 제재 해제
5. **거절된 이메일 재가입**: 기존 계정 상태 재확인 + 덮어쓰기
6. 그 밖의 모든 상태 변경: 상태 + 이력

## 7. API

| Method | URL | 권한 | 설명 |
|---|---|---|---|
| GET | /api/policies | 공개 | 운영 정책·이용 규정 동의서 4종 본문·체크인 대상 강의실 구분 |
| GET | /api/dashboard?date= | **공개** | 강의실 × 시간 이용 현황 (개인정보 없음) |
| GET | /api/rooms | 공개 | 운영 중인 강의실 |
| POST | /api/auth/signup | 공개 | 회원가입 {email, name, memberNo, password, role, department} (학생 즉시 활성, 교직원은 승인 대기) |
| POST | /api/auth/login | 공개 | JWT 발급 |
| GET | /api/me | 로그인 | 내 정보 |
| POST | /api/reservations | STUDENT·STAFF | 신청 {…, agreement: true, confirmOverlap?} (이용 규정 동의 필수, 세미나실·스터디룸은 companions [{name, memberNo}], 제재 중 403, 동시간 다른 강의실 예약이 있으면 `confirmOverlap: true` 없이는 409 `OVERLAP_CONFIRM_REQUIRED` + `details`(겹치는 예약 목록)) |
| GET | /api/reservations/mine | 로그인 | 내 예약 |
| GET | /api/reservations?status=&date= | MANAGER | 전체·대기 목록 (각 예약에 `sameTimeOthers`: 같은 신청자의 동시간 다른 예약) |
| GET | /api/reservations/:id | 본인·MANAGER | 상세 |
| PATCH | /api/reservations/:id | 본인 | 대기 중 수정 {…, agreement: true, confirmOverlap?} (재동의 필수) |
| POST | /api/reservations/:id/cancel | 본인 | 취소(대기) / 취소 요청(승인) |
| POST | /api/reservations/:id/cancel-approve | MANAGER | 승인 취소 {sameDayViolation} |
| POST | /api/reservations/:id/cancel-deny | MANAGER | 취소 요청 반려 {reason} |
| POST | /api/reservations/:id/check-in | 본인(체크인 대상) | 체크인 → 이용 완료 |
| POST | /api/reservations/:id/usage | MANAGER·ADMIN | 이용 상태 변경 {status: COMPLETED|NO_SHOW, reason?} |
| POST | /api/reservations/:id/no-show | MANAGER·ADMIN | 예약부도 처리 (usage의 NO_SHOW와 같음) |
| POST | /api/reservations/:id/violations | MANAGER | 위반 기록 {type, description} |
| GET | /api/manage/violations?status=&userId= | MANAGER | 위반 이력 목록 |
| GET | /api/manage/users/:id/violations | MANAGER | 회원별 위반·제재 |
| POST | /api/violations/:id/void | MANAGER | 위반 철회 {reason} |
| PATCH | /api/me | 로그인 | 마이페이지: 소속 변경 (이름·학번·사번·이메일 변경 불가) |
| POST | /api/me/password | 로그인 | 마이페이지: 비밀번호 변경 |
| GET | /api/me/violations | 로그인 | 마이페이지: 내 위반 이력·제재 현황(적용 여부·누적·이력) |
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
| POST | /api/manage/reservations | MANAGER·ADMIN | 담당부서 입력 {userId, approve?, confirmOverlap?, 신청 항목…} |
| GET | /api/reservations?source=OFFICE|USER | MANAGER·ADMIN | 예약 목록 입력 경로 필터(담당부서 입력 / 이용자 신청) |
| PATCH | /api/manage/reservations/:id | MANAGER·ADMIN | 예약 직접 수정 {변경할 값…, reason} |
| POST | /api/admin/managers | ADMIN | 담당자 계정 생성 {email, name, memberNo, department?, password} |
| PATCH | /api/admin/users/:id | ADMIN | 회원 정보 수정 {email?, name?, memberNo?, department?} |
| PATCH | /api/users/:id/role | MANAGER·ADMIN | 신분 변경 {role, memberNo} (STUDENT↔STAFF, 새 학번·사번) |

오류 응답 형식: `{code, message}` (재확인이 필요한 409 `OVERLAP_CONFIRM_REQUIRED`만 `details` 추가)

## 8. 자동화 테스트 계획 (안내문 5쪽 표와 대응)

| 검증 상황 | 테스트 예 |
|---|---|
| 정상 처리 | 신청 → 승인 → 공개 대시보드에 RESERVED 표시 |
| 인증·권한 위반 | 토큰 없이 신청 401, 남의 예약 취소 403, 학생이 승인 403 |
| 입력·상태 오류 | 필수값 누락 400, 이용 규정 미동의 400, 30일 초과 400, 취소된 예약 승인 409 |
| 신분별 규칙 | 학생 하루 3시간 초과 409, 교직원 5시간 허용 |
| 중복 요청 | 같은 신청 두 번 → 레코드 1건, 같은 승인 두 번 → 두 번째 409 |
| 동시간 다른 강의실 | 학생 본인은 409 OVERLAP_NOT_ALLOWED(확인해도 불가, 담당자 수정은 가능) / 교직원·담당자는 확인 없이 409 OVERLAP_CONFIRM_REQUIRED(저장 안 됨) → confirmOverlap이면 저장, 예약 관리 목록에 '동시간 예약 N건' 표시·승인 확인창에 안내 |
| 시간 겹침 | 겹치는 신청 중 하나 승인 → 나머지 자동 거절(안내문), 경계 시간 허용 |
| 처리 도중 오류 | 자동 거절 이력 저장 실패 주입 → 승인까지 전부 롤백 |
| 동시성 | 서버 2개가 겹치는 두 예약을 동시에 승인 → 하나만 성공 |
| 이용 상태·위반 | 취소 요청→승인 취소/반려, 당일 취소 위반(당일 아니면 롤백), 예약부도 시작 전 거절·위반 자동 기록·저장 실패 롤백, 체크인 대상·시간 창, 자동 예약부도·자동 이용 완료, 이용 완료↔예약부도 변경, 유형별 입력 조건, 철회, 마이페이지 비공개 |

## 9. 재사용 계획 (보고서 03장 "재사용 범위")

| 가져온 곳 | 가져온 것 | 변경 내용 |
|---|---|---|
| 과제 2 (`26_02_homework_transaction`) | auth.js(JWT·scrypt), errors.js, `inTransaction`, 서버 시작·비밀키 처리, 테스트 fixture·server-worker 구조 | 회원가입 추가, email 로그인, 역할 3종, 도메인(강의실·예약·시간 규칙) 전부 새로 작성 |
| 과제 1 (`jwt-study-board`) | 프론트 API 호출·토큰 처리·오류 표시 패턴 | 예약 화면 새로 작성 |
| week03-express-vue-new | Express가 Vue를 빌드 없이 제공(`/vendor/vue.js`) | 배포 단순화 목적 |
