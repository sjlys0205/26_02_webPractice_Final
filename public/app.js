// 화면 상태와 API 호출. 화면 검사는 사용자를 돕기 위한 것이고, 최종 규칙 검사는 서버가 합니다.
import { createApp } from '/vendor/vue.js';

const TOKEN_KEY = 'classroom.token';

createApp({
  data() {
    return {
      tab: 'dashboard',
      busy: false,
      flash: { text: '', kind: 'info' },
      token: sessionStorage.getItem(TOKEN_KEY) || '',
      user: null,
      policies: { categories: {}, statuses: {}, nightPledge: { items: [] }, openHour: 9, dayEndHour: 18, nightEndHour: 23, maxDaysAhead: 30, studentMaxHoursPerDay: 3, today: '' },
      rooms: [],
      dash: null,
      dashDate: '',
      noticeDraft: '',
      authMode: 'login',
      authForm: { email: '', name: '', password: '', role: 'STUDENT', department: '' },
      form: this.blankForm(),
      editingId: null,
      showPledge: false,
      mine: [],
      histories: {},
      managed: [],
      manageFilter: { status: 'PENDING', date: '' },
      pendingCount: 0,
      manageRooms: [],
      roomForm: { id: null, name: '', location: '', roomType: 'CLASSROOM', capacity: 30, allowStudent: true, allowStaff: true, sortOrder: 0 },
      allUsers: [],
      pendingUserCount: 0,
    };
  },

  computed: {
    isManager() { return this.user?.role === 'MANAGER'; },
    canReserve() { return ['STUDENT', 'STAFF'].includes(this.user?.role); },
    gridStyle() {
      const n = this.dash ? this.dash.rooms.length : 0;
      return { gridTemplateColumns: `96px repeat(${n}, minmax(120px, 1fr))`, gridTemplateRows: `40px 34px repeat(${this.dash?.periods.length || 0}, 64px)` };
    },
    /** 내 신분으로 예약할 수 있는 강의실만 (서버도 같은 규칙을 다시 검사) */
    reservableRooms() { return this.rooms.filter(r => this.allowedFor(r)); },
    pendingUsers() { return this.allUsers.filter(u => u.status === 'PENDING'); },
    selectedRoom() { return this.rooms.find(r => r.id === this.form.roomId); },
    startHours() { return range(this.policies.openHour, this.policies.nightEndHour); },
    endHours() { return range(this.form.startHour + 1, this.policies.nightEndHour + 1); },
    needsPledge() { return this.form.endHour > this.policies.dayEndHour; },
    overStudentLimit() { return this.user?.role === 'STUDENT' && this.form.endHour - this.form.startHour > this.policies.studentMaxHoursPerDay; },
    maxDate() { return this.policies.today ? addDays(this.policies.today, this.policies.maxDaysAhead) : ''; },
    /** 담당자 목록에서 같은 강의실·날짜에 시간이 겹치는 대기 신청 표시 */
    conflictIds() {
      const pending = this.managed.filter(r => r.displayStatus === 'PENDING');
      const ids = new Set();
      for (const a of pending) for (const b of pending) {
        if (a.id !== b.id && a.roomId === b.roomId && a.date === b.date && a.startHour < b.endHour && b.startHour < a.endHour) ids.add(a.id);
      }
      return ids;
    },
  },

  watch: {
    'form.startHour'(start) { if (this.form.endHour <= start) this.form.endHour = start + 1; },
    needsPledge(required) { if (required && !this.form.nightPledge) this.showPledge = true; },
  },

  async mounted() {
    this.policies = await this.api('/api/policies');
    this.dashDate = this.policies.today;
    this.form = this.blankForm();
    if (this.token) {
      try { this.user = await this.api('/api/me'); } catch { this.clearAuth(); }
    }
    await Promise.all([this.loadDashboard(), this.loadRooms()]);
    if (this.isManager) { this.refreshPendingCount(); this.loadUsers(); }
  },

  methods: {
    blankForm() {
      return { roomId: '', date: this.policies?.today || '', startHour: 10, endHour: 11, title: '', category: 'STUDY', headcount: 1, nightPledge: false };
    },
    allowedFor(room) {
      if (this.user?.role === 'STUDENT') return room.allowStudent;
      if (this.user?.role === 'STAFF') return room.allowStaff;
      return false;
    },
    targetLabel(room) { return [room.allowStudent && '학생', room.allowStaff && '교직원'].filter(Boolean).join('·'); },
    roleLabel(role) { return { STUDENT: '학생', STAFF: '교직원', MANAGER: '담당자' }[role] || role; },
    periodLabel(hour) { return this.policies.periods?.find(p => p.hour === hour)?.label || ''; },
    notify(text, kind = 'info') { this.flash = { text, kind }; clearTimeout(this.flashTimer); this.flashTimer = setTimeout(() => (this.flash.text = ''), 6000); },

    /** 모든 API 호출: 토큰 첨부, 오류 응답을 {code, message} 예외로 변환 */
    async api(path, { method = 'GET', body } = {}) {
      let response;
      try {
        response = await fetch(path, {
          method,
          headers: { ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch {
        throw new Error('서버에 연결하지 못했습니다. 처리 여부를 목록에서 다시 확인하세요.');
      }
      const data = response.status === 204 ? null : await response.json();
      if (response.status === 401 && this.token) { this.clearAuth(); this.go('login'); }
      if (!response.ok) throw Object.assign(new Error(data?.message || '요청을 처리하지 못했습니다.'), { code: data?.code, status: response.status });
      return data;
    },
    /** 버튼 중복 클릭 방지 + 오류 안내 공통 처리 */
    async run(work, success) {
      if (this.busy) return;
      this.busy = true;
      try { await work(); if (success) this.notify(success, 'ok'); }
      catch (error) { this.notify(error.message, 'error'); }
      finally { this.busy = false; }
    },

    go(tab) {
      this.tab = tab;
      if (tab === 'dashboard') this.loadDashboard();
      if (tab === 'mine') this.loadMine();
      if (tab === 'manage') this.loadManage();
      if (tab === 'rooms') this.loadManageRooms();
      if (tab === 'users') this.loadUsers();
      if (tab === 'apply' && !this.editingId) this.loadRooms();
    },

    // ── 인증 ──
    async login() {
      await this.run(async () => {
        const result = await this.api('/api/auth/login', { method: 'POST', body: { email: this.authForm.email, password: this.authForm.password } });
        this.token = result.accessToken;
        sessionStorage.setItem(TOKEN_KEY, this.token);
        this.user = result.user;
        this.authForm = { email: '', name: '', password: '', role: 'STUDENT', department: '' };
        if (this.isManager) { this.refreshPendingCount(); this.loadUsers(); }
        this.go('dashboard');
      }, '로그인했습니다.');
    },
    async signup() {
      await this.run(async () => {
        const { role, department, ...rest } = this.authForm;
        const body = role === 'STAFF' ? { ...rest, role, department } : { ...rest, role };
        const created = await this.api('/api/auth/signup', { method: 'POST', body });
        this.authMode = 'login';
        this.authForm.password = '';
        this.notify(created.status === 'PENDING'
          ? '교직원 가입 신청이 접수되었습니다. 담당자 승인 후 로그인할 수 있습니다.'
          : '가입했습니다. 로그인하세요.', 'ok');
      });
    },
    clearAuth() { this.token = ''; this.user = null; sessionStorage.removeItem(TOKEN_KEY); },
    logout() { this.clearAuth(); this.go('dashboard'); this.notify('로그아웃했습니다.'); },

    // ── 대시보드 ──
    async loadDashboard() {
      try {
        this.dash = await this.api(`/api/dashboard?date=${this.dashDate}`);
        this.noticeDraft = this.dash.notice?.content || '';
      } catch (error) { this.notify(error.message, 'error'); }
    },
    shiftDate(days) { this.dashDate = addDays(this.dashDate, days); this.loadDashboard(); },
    colOf(roomId) { return this.dash.rooms.findIndex(r => r.id === roomId) + 2; },
    isPast(hour) {
      if (!this.dash) return false;
      if (this.dash.date !== this.dash.today) return this.dash.date < this.dash.today;
      return hour <= this.dash.currentHour; // 이미 시작된 교시는 신청 불가
    },
    pickSlot(room, hour) {
      if (!this.canReserve || this.isPast(hour)) return;
      if (!this.allowedFor(room)) { this.notify(`${room.name}은(는) ${this.targetLabel(room)}만 예약할 수 있습니다.`, 'error'); return; }
      this.resetForm();
      Object.assign(this.form, { roomId: room.id, date: this.dash.date, startHour: hour, endHour: hour + 1 });
      this.go('apply');
    },
    async saveNotice() {
      await this.run(async () => {
        await this.api(`/api/notices/${this.dashDate}`, { method: 'PUT', body: { content: this.noticeDraft } });
        await this.loadDashboard();
      }, '알림을 저장했습니다.');
    },

    // ── 신청·수정 ──
    async loadRooms() { this.rooms = await this.api('/api/rooms'); },
    resetForm() { this.form = this.blankForm(); this.editingId = null; },
    async submitReservation() {
      if (this.needsPledge && !this.form.nightPledge) { this.showPledge = true; return; }
      const body = { ...this.form, title: this.form.title.trim() };
      await this.run(async () => {
        if (this.editingId) await this.api(`/api/reservations/${this.editingId}`, { method: 'PATCH', body });
        else await this.api('/api/reservations', { method: 'POST', body });
        const date = this.form.date;
        this.resetForm();
        this.dashDate = date;
        this.go('mine');
      }, this.editingId ? '예약을 수정했습니다.' : '예약을 신청했습니다. 담당자 승인 후 대시보드에 표시됩니다.');
    },
    startEdit(r) {
      this.editingId = r.id;
      this.form = { roomId: r.roomId, date: r.date, startHour: r.startHour, endHour: r.endHour, title: r.title, category: r.category, headcount: r.headcount, nightPledge: !!r.nightPledgeVersion };
      this.tab = 'apply';
    },

    // ── 내 예약 ──
    async loadMine() {
      try { this.mine = await this.api('/api/reservations/mine'); this.histories = {}; }
      catch (error) { this.notify(error.message, 'error'); }
    },
    async cancel(r) {
      if (!confirm(`${r.date} ${r.startHour}~${r.endHour}시 ${r.roomName} 예약을 취소할까요?`)) return;
      await this.run(async () => { await this.api(`/api/reservations/${r.id}/cancel`, { method: 'POST' }); await this.loadMine(); }, '예약을 취소했습니다.');
    },
    async toggleHistory(id) {
      if (this.histories[id]) { delete this.histories[id]; return; }
      try { this.histories[id] = await this.api(`/api/reservations/${id}/history`); }
      catch (error) { this.notify(error.message, 'error'); }
    },

    // ── 담당자: 예약 관리 ──
    async loadManage() {
      const params = new URLSearchParams();
      if (this.manageFilter.status) params.set('status', this.manageFilter.status);
      if (this.manageFilter.date) params.set('date', this.manageFilter.date);
      try { this.managed = await this.api(`/api/reservations?${params}`); this.refreshPendingCount(); }
      catch (error) { this.notify(error.message, 'error'); }
    },
    async refreshPendingCount() {
      try { this.pendingCount = (await this.api('/api/reservations?status=PENDING')).filter(r => r.displayStatus === 'PENDING').length; } catch { /* 무시 */ }
    },
    async approve(r) {
      const others = this.managed.filter(o => o.id !== r.id && this.conflictIds.has(o.id) && o.roomId === r.roomId && o.date === r.date && o.startHour < r.endHour && r.startHour < o.endHour);
      if (others.length && !confirm(`승인하면 겹치는 대기 신청 ${others.length}건이 자동 거절됩니다. 계속할까요?`)) return;
      await this.run(async () => {
        const result = await this.api(`/api/reservations/${r.id}/approve`, { method: 'POST' });
        await this.loadManage();
        if (result.autoRejected.length) this.notify(`승인했습니다. 겹치는 신청 ${result.autoRejected.length}건을 자동 거절했습니다.`, 'ok');
      }, '승인했습니다.');
    },
    async reject(r) {
      const reason = prompt('거절 사유를 입력하세요 (2~200자)');
      if (reason === null) return;
      await this.run(async () => {
        await this.api(`/api/reservations/${r.id}/reject`, { method: 'POST', body: { reason } });
        await this.loadManage();
      }, '거절했습니다.');
    },

    // ── 담당자: 강의실 관리 ──
    async loadManageRooms() {
      try { this.manageRooms = await this.api('/api/manage/rooms'); } catch (error) { this.notify(error.message, 'error'); }
    },
    resetRoomForm() { this.roomForm = { id: null, name: '', location: '', roomType: 'CLASSROOM', capacity: 30, allowStudent: true, allowStaff: true, sortOrder: 0 }; },
    editRoom(r) {
      this.roomForm = { id: r.id, name: r.name, location: r.location, roomType: r.roomType, capacity: r.capacity, allowStudent: r.allowStudent, allowStaff: r.allowStaff, sortOrder: r.sortOrder };
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    async saveRoom() {
      const { id, ...body } = this.roomForm;
      await this.run(async () => {
        if (id) await this.api(`/api/rooms/${id}`, { method: 'PATCH', body });
        else await this.api('/api/rooms', { method: 'POST', body });
        this.resetRoomForm();
        await Promise.all([this.loadManageRooms(), this.loadRooms()]);
      }, id ? '강의실 정보를 수정했습니다.' : '강의실을 추가했습니다.');
    },
    async deactivateRoom(r) {
      const reason = prompt(`'${r.name}' 운영 중지 사유 (예정된 예약은 거절·취소됩니다)`);
      if (reason === null) return;
      await this.run(async () => {
        const result = await this.api(`/api/rooms/${r.id}/deactivate`, { method: 'POST', body: { reason } });
        await Promise.all([this.loadManageRooms(), this.loadRooms()]);
        this.notify(`운영 중지했습니다. 영향받은 예약 ${result.affected.length}건`, 'ok');
      });
    },
    async deleteRoom(r) {
      if (!confirm(`'${r.name}'을(를) 삭제할까요? 예약 기록이 있으면 삭제되지 않습니다.`)) return;
      await this.run(async () => {
        await this.api(`/api/rooms/${r.id}`, { method: 'DELETE' });
        await Promise.all([this.loadManageRooms(), this.loadRooms()]);
      }, '강의실을 삭제했습니다.');
    },

    // ── 담당자: 회원 관리 ──
    async loadUsers() {
      try {
        this.allUsers = await this.api('/api/manage/users');
        this.pendingUserCount = this.allUsers.filter(u => u.status === 'PENDING').length;
      } catch (error) { this.notify(error.message, 'error'); }
    },
    async approveUser(u) {
      await this.run(async () => { await this.api(`/api/users/${u.id}/approve`, { method: 'POST' }); await this.loadUsers(); }, `${u.name} 님의 교직원 가입을 승인했습니다.`);
    },
    async rejectUser(u) {
      const reason = prompt(`${u.name} 님의 가입 거절 사유 (2~200자)`);
      if (reason === null) return;
      await this.run(async () => {
        await this.api(`/api/users/${u.id}/reject`, { method: 'POST', body: { reason } });
        await this.loadUsers();
      }, '가입을 거절했습니다.');
    },
    async changeRole(u, role) {
      if (!confirm(`${u.name} 님의 신분을 ${this.roleLabel(role)}(으)로 변경할까요?`)) return;
      await this.run(async () => {
        await this.api(`/api/users/${u.id}/role`, { method: 'PATCH', body: { role } });
        await this.loadUsers();
      }, '신분을 변경했습니다.');
    },
    async activateRoom(r) {
      await this.run(async () => {
        await this.api(`/api/rooms/${r.id}/activate`, { method: 'POST' });
        await Promise.all([this.loadManageRooms(), this.loadRooms()]);
      }, '다시 운영합니다.');
    },
  },
}).mount('#app');

function range(from, to) { const list = []; for (let i = from; i < to; i++) list.push(i); return list; }
function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
