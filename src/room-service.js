// 강의실 관리(담당자 전용)와 공개 대시보드 구성.
// 강의실 속성: 강의실 명, 위치, 구분(강의실·세미나실·회의실·스터디룸), 수용 인원, 대여 가능 대상(학생·교직원)
import { bad, conflict, forbidden, invalidState, missing } from './errors.js';
import { inTransaction } from './transaction.js';
import { ROOM_TYPES, periods, isOperator } from './rules.js';
import { kstParts, weekday } from './time.js';

export function createRoomService(repo, now = () => new Date()) {
  const tx = work => inTransaction(repo.db, work);
  const requireManager = actor => { if (!isOperator(actor)) throw forbidden(); };
  const nameTaken = () => conflict('ROOM_NAME_TAKEN', '같은 이름의 강의실이 이미 있습니다.');
  const needOneTarget = room => {
    if (!room.allowStudent && !room.allowStaff) throw bad('대여 가능 대상을 하나 이상 선택하세요.');
  };
  const upcoming = id => { const { date, hour } = kstParts(now()); return repo.upcomingForRoom(id, date, hour); };

  return {
    /** 추가 */
    create(actor, input) {
      requireManager(actor);
      needOneTarget(input);
      return tx(() => {
        if (repo.roomByName(input.name)) throw nameTaken();
        return repo.insertRoom(input);
      });
    },

    /**
     * 수정: 이미 받은 예정 예약과 어긋나게 바꿀 수는 없습니다.
     *  - 수용 인원을 예정 예약 인원보다 작게 줄이기 → 409 CAPACITY_CONFLICT
     *  - 예정 예약이 있는 신분을 대여 가능 대상에서 빼기 → 409 ROOM_ROLE_CONFLICT
     */
    update(actor, id, patch) {
      requireManager(actor);
      return tx(() => {
        const room = repo.room(id);
        if (!room) throw missing('강의실');
        const next = { ...room, ...patch };
        needOneTarget(next);
        if (patch.name !== undefined) {
          const same = repo.roomByName(patch.name);
          if (same && same.id !== id) throw nameTaken();
        }
        const future = upcoming(id);
        const largest = Math.max(0, ...future.map(r => r.headcount));
        if (next.capacity < largest) {
          throw conflict('CAPACITY_CONFLICT', `예정된 예약 중 ${largest}명 예약이 있어 수용 인원을 ${next.capacity}명으로 줄일 수 없습니다.`);
        }
        const removedRoles = [!next.allowStudent && 'STUDENT', !next.allowStaff && 'STAFF'].filter(Boolean);
        const blocked = future.filter(r => removedRoles.includes(r.userRole));
        if (blocked.length) {
          throw conflict('ROOM_ROLE_CONFLICT', `대여 대상에서 빼려는 신분의 예정 예약 ${blocked.length}건이 있습니다. 예약을 먼저 정리하거나 운영 중지를 사용하세요.`);
        }
        return repo.updateRoom(id, next);
      });
    },

    /**
     * 삭제: 예약 기록이 한 건도 없는 강의실(예: 잘못 등록한 강의실)만 실제로 삭제합니다.
     * 예약 기록이 있으면 과거 이용 내역·이력이 이 강의실을 가리키므로 삭제를 거절하고 운영 중지를 안내합니다.
     */
    remove(actor, id) {
      requireManager(actor);
      tx(() => {
        const room = repo.room(id);
        if (!room) throw missing('강의실');
        const count = repo.roomReservationCount(id);
        if (count) {
          throw conflict('ROOM_HAS_RESERVATIONS', `예약 기록 ${count}건이 있어 삭제할 수 없습니다. 기록 보존을 위해 '운영 중지'를 사용하세요.`);
        }
        repo.deleteRoom(id);
      });
    },

    /**
     * 운영 중지(비활성화): 행을 지우지 않고 예약을 막습니다.
     * 강의실 상태 변경 + 예정된 대기 예약 거절 + 예정된 승인 예약 승인 취소 + 이력 → 하나의 트랜잭션
     */
    deactivate(actor, id, reason) {
      requireManager(actor);
      return tx(() => {
        const room = repo.room(id);
        if (!room) throw missing('강의실');
        if (!room.isActive) throw invalidState('이미 운영 중지된 강의실입니다.');
        const updatedRoom = repo.setRoomActive(id, false);
        const affected = [];
        const message = `강의실 운영 중지: ${reason}`;
        for (const reservation of upcoming(id)) {
          const toStatus = reservation.status === 'PENDING' ? 'REJECTED' : 'REVOKED'; // 승인·취소 요청 → 승인 취소
          affected.push(repo.setStatus(reservation.id, toStatus, message));
          repo.addHistory({ reservationId: reservation.id, actorId: actor.id, action: 'ROOM_CLOSED', fromStatus: reservation.status, toStatus, reason: message });
        }
        return { room: updatedRoom, affected };
      });
    },

    activate(actor, id) {
      requireManager(actor);
      return tx(() => {
        const room = repo.room(id);
        if (!room) throw missing('강의실');
        if (room.isActive) throw invalidState('이미 운영 중인 강의실입니다.');
        return repo.setRoomActive(id, true);
      });
    },

    saveNotice(actor, date, content) {
      requireManager(actor);
      if (content === '') repo.deleteNotice(date);
      else repo.saveNotice(date, content, actor.id);
      return repo.notice(date);
    },

    /** 공개 대시보드: 개인정보(신청자 이름 등) 없이 승인된 예약 블록만 제공 */
    dashboard(date) {
      const current = kstParts(now());
      const rooms = repo.rooms();
      const groups = [];
      for (const room of rooms) {
        const name = `${room.location}(${ROOM_TYPES[room.roomType]})`;
        const last = groups.at(-1);
        // 정렬 순서상 연속한 같은 위치·구분끼리 묶습니다(예시 대시보드의 상단 그룹 헤더).
        if (last && last.name === name) last.roomIds.push(room.id);
        else groups.push({ name, roomIds: [room.id] });
      }
      const roomIds = new Set(rooms.map(room => room.id));
      const blocks = repo.approvedOnDate(date)
        .filter(r => roomIds.has(r.roomId))
        .map(r => ({ id: r.id, roomId: r.roomId, startHour: r.startHour, endHour: r.endHour, title: r.title, category: r.category, headcount: r.headcount,
          office: r.enteredBy !== null })); // 담당부서 입력 여부만 공개(등록자·신청자 정보는 비공개)
      return {
        date,
        weekday: weekday(date),
        today: current.date,
        currentHour: current.hour,
        periods: periods(),
        groups,
        rooms: rooms.map(({ id, name, location, roomType, capacity, allowStudent, allowStaff }) =>
          ({ id, name, location, roomType, capacity, allowStudent, allowStaff })),
        blocks,
        notice: repo.notice(date),
      };
    },
  };
}
