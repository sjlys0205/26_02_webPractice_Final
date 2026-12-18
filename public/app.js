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
      policies: { categories: {}, statuses: {}, agreements: {}, openHour: 9, dayEndHour: 18, nightEndHour: 23, maxDaysAhead: 30, studentMaxHoursPerDay: 3, today: '' },
      rooms: [],
      dash: null,
      dashDate: '',
      noticeDraft: '',
      authMode: 'login',
      authForm: { email: '', name: '', memberNo: '', password: '', role: 'STUDENT', department: '' },
      form: this.blankForm(),
      editingId: null,
      clock: Date.now(),
      manageEdit: null,          // 담당자·관리자가 예약 관리에서 수정 중인 예약의 신청자 { name, role }
      manageReason: '',
      proxyCreate: null,         // 담당자·관리자가 신청자를 지정해 등록 중 { userId, approve }
      applicantSearch: '',
      editUserForm: null,        // 관리자: 회원 정보 수정 창
      managerForm: { email: '', name: '', memberNo: '', department: '', password: '' },
      agreeDialog: null,         // 이용 규정 동의 창 { agreement, body } — 신청·수정 저장 직전
      showDisagree: false,       // 미동의 안내
      overlapDialog: null,       // 동시간 예약 재확인 창 { details, resolve } — 같은 신청자에게 같은 시간의 다른 강의실 예약이 있을 때
      mine: [],
      histories: {},
      managed: [],
      manageFilter: { status: 'PENDING', date: '', source: '' },
      mineFilter: '',            // 내 예약: '' 전체 | OFFICE 담당부서 입력
      pendingCount: 0,
      manageRooms: [],
      roomForm: { id: null, name: '', location: '', roomType: 'CLASSROOM', capacity: 30, allowStudent: true, allowStaff: true, sortOrder: 0 },
      allUsers: [],
      pendingUserCount: 0,
      profileForm: { department: '' },
      mySanction: null,
      passwordForm: { currentPassword: '', newPassword: '', confirm: '' },
      myViolations: null,
      allViolations: [],
      violationFilter: 'ACTIVE',
      violationTarget: null,
      violationForm: { type: 'POOR_CLEANUP', description: '' },
    };
  },

  computed: {
    // 담당자·관리자 공통 운영 화면 / 관리자 전용 기능
    isManager() { return ['MANAGER', 'ADMIN'].includes(this.user?.role); },
    mineShown() { return this.mineFilter === 'OFFICE' ? this.mine.filter(r => r.enteredBy) : this.mine; },
    isAdmin() { return this.user?.role === 'ADMIN'; },
    /** 신청 폼의 규칙 안내·강의실 목록 기준 신분: 담당자 수정 중이면 신청자 신분 */
    formRole() {
      if (this.manageEdit) return this.manageEdit.role;
      if (this.proxyCreate) return this.allUsers.find(u => u.id === this.proxyCreate.userId)?.role ?? '';
      return this.user?.role;
    },
    /** 신청자로 지정할 수 있는 회원: 활성 학생·교직원 (이름·학번·사번 검색) */
    applicantOptions() {
      const q = this.applicantSearch.trim();
      return this.allUsers.filter(u => u.status === 'ACTIVE' && ['STUDENT', 'STAFF'].includes(u.role)
        && (!q || u.name.includes(q) || u.memberNo.includes(q)));
    },
    canReserve() { return ['STUDENT', 'STAFF'].includes(this.user?.role); },
    gridStyle() {
      const n = this.dash ? this.dash.rooms.length : 0;
      return { gridTemplateColumns: `96px repeat(${n}, minmax(120px, 1fr))`, gridTemplateRows: `40px 34px repeat(${this.dash?.periods.length || 0}, 64px)` };
    },
    /** 내 신분으로 예약할 수 있는 강의실만 (서버도 같은 규칙을 다시 검사) */
    reservableRooms() { return this.officeMode ? this.rooms : this.rooms.filter(r => this.allowedFor(r, this.formRole)); },
    pendingUsers() { return this.allUsers.filter(u => u.status === 'PENDING'); },
    selectedRoom() { return this.rooms.find(r => r.id === this.form.roomId); },
    /** 세미나실·스터디룸은 함께 이용하는 사람을 등록 (신청자 포함 수용 인원의 1/2 이상) */
    needsMembers() { return !this.officeMode && !!this.selectedRoom && this.policies.memberRoomTypes.includes(this.selectedRoom.roomType); },
    requiredMembers() { return this.selectedRoom ? Math.ceil(this.selectedRoom.capacity / 2) : 0; },
    startHours() { return range(this.policies.openHour, this.policies.nightEndHour); },
    endHours() { return range(this.form.startHour + 1, this.policies.nightEndHour + 1); },
    /** 담당부서 입력(신청자 지정 등록·그 예약의 수정): 중복 시간대만 검사 */
    officeMode() { return !!this.proxyCreate || !!this.manageEdit?.office; },
    isNight() { return this.form.endHour > this.policies.dayEndHour; },
    overStudentLimit() { return !this.officeMode && this.formRole === 'STUDENT' && this.form.endHour - this.form.startHour > this.policies.studentMaxHoursPerDay; },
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
  },

  async mounted() {
    setInterval(() => { this.clock = Date.now(); }, 15 * 1000); // 체크인 버튼 표시 시간 갱신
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
      return { roomId: '', date: this.policies?.today || '', startHour: 10, endHour: 11, title: '', category: 'STUDY', headcount: 1, companions: [] };
    },
    allowedFor(room, role = this.user?.role) {
      if (role === 'STUDENT') return room.allowStudent;
      if (role === 'STAFF') return room.allowStaff;
      return false;
    },
    targetLabel(room) { return [room.allowStudent && '학생', room.allowStaff && '교직원'].filter(Boolean).join('·'); },
    memberNoLabel(role) { return role === 'STUDENT' ? '학번' : '사번'; },
    memberNoDigits(role) { return role === 'STUDENT' ? 9 : 5; },
    memberNames(r) { return r.members.map(m => `${m.name}(${m.memberNo})`).join(', '); },
    sanctionText(step) { return step.kind === 'RESTRICTION' ? `${step.days}일 예약 제한` : this.policies.sanctionKinds[step.kind]; },
    kstTime(iso) { return new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' '); },
    async loadMySanction() {
      this.mySanction = null;
      if (this.canReserve) { try { this.mySanction = (await this.api('/api/me/violations')).sanction; } catch { /* 안내용이므로 무시 */ } }
    },
    roleLabel(role) { return { STUDENT: '학생', STAFF: '교직원', MANAGER: '담당자', ADMIN: '관리자' }[role] || role; },
    actionLabel(action) {
      return { APPLY: '신청', UPDATE: '수정', CANCEL: '취소', APPROVE: '승인', REJECT: '거절', AUTO_REJECT: '자동 거절', ROOM_CLOSED: '강의실 운영 중지',
        CHECK_IN: '체크인', AUTO_COMPLETE: '자동 이용 완료', AUTO_NO_SHOW: '자동 예약부도', USAGE_CHANGE: '이용 상태 변경',
        CANCEL_REQUEST: '취소 요청', CANCEL_APPROVE: '승인 취소', CANCEL_DENY: '취소 요청 반려', NO_SHOW: '예약부도(No-Show)', SANCTION: '제재로 취소',
        MANAGE_UPDATE: '담당자 수정' }[action] || action;
    },
    // ── 관리자: 담당자 계정 생성, 회원 정보 수정 ──
    async createManager() {
      await this.run(async () => {
        const body = { ...this.managerForm };
        if (!body.department) delete body.department;
        await this.api('/api/admin/managers', { method: 'POST', body });
        this.managerForm = { email: '', name: '', memberNo: '', department: '', password: '' };
        await this.loadUsers();
      }, '담당자 계정을 만들었습니다. 초기 비밀번호를 담당자에게 따로 전달하고, 로그인 후 마이페이지에서 바꾸도록 안내하세요.');
    },
    openEditUser(u) { this.editUserForm = { id: u.id, role: u.role, email: u.email, name: u.name, memberNo: u.memberNo, department: u.department || '' }; },
    async saveUserInfo() {
      const { id, role, ...body } = this.editUserForm;
      await this.run(async () => {
        await this.api(`/api/admin/users/${id}`, { method: 'PATCH', body });
        this.editUserForm = null;
        await this.loadUsers();
        if (id === this.user.id) this.user = await this.api('/api/me');
      }, '회원 정보를 수정했습니다.');
    },
    periodLabel(hour) { return this.policies.periods?.find(p => p.hour === hour)?.label || ''; },
    notify(text, kind = 'info') {
      this.flash = { text, kind }; clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => (this.flash.text = ''), text.length > 60 ? 12000 : 6000); // 제재 결과처럼 긴 안내는 더 오래 표시
    },
    /** 위반 기록 응답 → "이학생 님 · 예약부도 외 위반(통합) 2회 → 7일 예약 제한(~12-17 12:10) · 예약 2건 자동 취소" */
    sanctionResult(violation) {
      const s = violation?.sanction;
      if (!s) return '';
      const track = this.policies.sanctionTracks[s.track].label;
      const what = s.kind === 'WARNING' ? '경고'
        : s.kind === 'RESTRICTION' ? `${s.days}일 예약 제한(~${this.kstTime(s.endAt)}까지)` : '영구 이용정지';
      const cancelled = violation.cancelledReservations?.length;
      return ` ${violation.userName} 님 · ${track} 누적 ${s.level}회 → ${what}${cancelled ? ` · 예약 ${cancelled}건 자동 취소` : ''}`;
    },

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
      if (!response.ok) throw Object.assign(new Error(data?.message || '요청을 처리하지 못했습니다.'), { code: data?.code, status: response.status, details: data?.details });
      return data;
    },
    /** 버튼 중복 클릭 방지 + 오류 안내 공통 처리 */
    async run(work, success) {
      if (this.busy) return;
      this.busy = true;
      try {
        const result = await work();
        if (success) this.notify(typeof success === 'function' ? success(result) : success, 'ok');
      }
      catch (error) { if (!error.quiet) this.notify(error.message, 'error'); }
      finally { this.busy = false; }
    },
    /**
     * 저장 요청 공통: 서버가 "같은 시간의 다른 강의실 예약이 있음(OVERLAP_CONFIRM_REQUIRED)"으로 답하면
     * 재확인 창을 띄우고, [예약 진행]이면 confirmOverlap: true로 다시 보냅니다. [취소]면 저장하지 않습니다.
     */
    async sendWithOverlapCheck(send, body) {
      try { return await send(body); }
      catch (error) {
        if (error.code !== 'OVERLAP_CONFIRM_REQUIRED') throw error;
        const proceed = await new Promise(resolve => { this.overlapDialog = { details: error.details ?? [], resolve }; });
        this.overlapDialog = null;
        if (!proceed) throw Object.assign(new Error('예약을 진행하지 않았습니다.'), { quiet: true });
        return send({ ...body, confirmOverlap: true });
      }
    },
    overlapLabel(o) { return `${o.location} ${o.roomName} · ${o.date} ${o.startHour}~${o.endHour}시 · ${this.policies.statuses[o.status] ?? o.status}`; },

    go(tab) {
      if (tab !== 'apply' && (this.manageEdit || this.proxyCreate)) this.resetForm(); // 담당자 수정 화면을 벗어나면 수정 취소
      this.tab = tab;
      if (tab === 'dashboard') this.loadDashboard();
      if (tab === 'mine') this.loadMine();
      if (tab === 'manage') this.loadManage();
      if (tab === 'rooms') this.loadManageRooms();
      if (tab === 'users') this.loadUsers();
      if (tab === 'violations') this.loadViolations();
      if (tab === 'mypage') this.loadMyPage();
      if (tab === 'apply' && !this.editingId) this.loadRooms();
      if (tab === 'apply') this.loadMySanction();
    },

    // ── 인증 ──
    async login() {
      await this.run(async () => {
        const result = await this.api('/api/auth/login', { method: 'POST', body: { email: this.authForm.email, password: this.authForm.password } });
        this.token = result.accessToken;
        sessionStorage.setItem(TOKEN_KEY, this.token);
        this.user = result.user;
        this.authForm = { email: '', name: '', memberNo: '', password: '', role: 'STUDENT', department: '' };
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
      if (this.isPast(hour)) return;
      if (this.isManager) return this.startProxyCreate({ roomId: room.id, date: this.dash.date, startHour: hour, endHour: hour + 1 });
      if (!this.canReserve) return;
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
    resetForm() { this.form = this.blankForm(); this.editingId = null; this.manageEdit = null; this.manageReason = ''; this.proxyCreate = null; this.applicantSearch = ''; },
    async submitReservation() {
      const { companions, ...rest } = this.form;
      const body = { ...rest, title: this.form.title.trim() };
      if (this.needsMembers) { body.companions = companions; body.headcount = companions.length + 1; }
      if (this.manageEdit) return this.submitManageEdit(body);
      if (this.proxyCreate) return this.submitProxyCreate(body);
      // 이용자 본인의 신청·수정: 저장 직전에 신분·주간/야간에 맞는 이용 규정 동의를 받음
      const kind = `${this.isNight ? 'NIGHT' : 'DAY'}${this.checkInTarget({ userRole: this.user.role, roomType: this.selectedRoom?.roomType, enteredBy: null }) ? '_CHECKIN' : ''}`;
      this.agreeDialog = { agreement: this.policies.agreements[kind], body };
    },
    /** 동의 → 저장 실행 */
    async agreeAndSave() {
      const body = { ...this.agreeDialog.body, agreement: true };
      this.agreeDialog = null;
      await this.saveReservation(body);
    },
    /** 미동의 → 저장하지 않고 안내 */
    disagree() { this.agreeDialog = null; this.showDisagree = true; },
    async saveReservation(body) {
      await this.run(async () => {
        const id = this.editingId;
        await this.sendWithOverlapCheck(b => id ? this.api(`/api/reservations/${id}`, { method: 'PATCH', body: b })
          : this.api('/api/reservations', { method: 'POST', body: b }), body);
        const date = this.form.date;
        this.resetForm();
        this.dashDate = date;
        this.go('mine');
      }, this.editingId ? '예약을 수정했습니다.' : '예약을 신청했습니다. 담당자 승인 후 대시보드에 표시됩니다.');
    },
    /** 담당자·관리자: 신청자를 지정해 예약 등록 화면 열기 (대시보드 빈 칸에서 열면 강의실·시간 채움) */
    async startProxyCreate(prefill = {}) {
      await Promise.all([this.loadRooms(), this.loadUsers()]);
      this.resetForm();
      Object.assign(this.form, prefill);
      this.proxyCreate = { userId: '', approve: true };
      this.tab = 'apply';
    },
    async submitProxyCreate(body) {
      const { approve, userId } = this.proxyCreate;
      await this.run(async () => {
        const result = await this.sendWithOverlapCheck(b => this.api('/api/manage/reservations', { method: 'POST', body: b }), { ...body, userId, approve });
        this.resetForm();
        this.manageFilter = { status: result.reservation.status, date: '', source: 'OFFICE' };
        this.go('manage');
        return result;
      }, result => `${result.reservation.userName} 님 명의로 예약을 ${result.reservation.status === 'APPROVED' ? '등록·승인' : '등록(승인 대기)'}했습니다.`
        + (result.autoRejected.length ? ` 같은 시간의 대기 신청 ${result.autoRejected.length}건은 자동 거절되었습니다.` : ''));
    },
    cancelEdit() { const back = this.manageEdit || this.proxyCreate ? 'manage' : 'mine'; this.resetForm(); this.go(back); },
    /** 담당자·관리자: 예약 관리 목록에서 [수정] → 신청 폼을 신청자 기준으로 열기 */
    async startManageEdit(r) {
      await this.loadRooms();
      this.startEdit(r);
      this.manageEdit = { name: r.userName, role: r.userRole, office: !!r.enteredBy };
    },
    async submitManageEdit(body) {
      await this.run(async () => {
        const id = this.editingId;
        const result = await this.sendWithOverlapCheck(b => this.api(`/api/manage/reservations/${id}`, { method: 'PATCH', body: b }), { ...body, reason: this.manageReason.trim() });
        this.resetForm();
        this.go('manage');
        return result;
      }, result => '예약을 수정했습니다. 변경 사유는 신청자의 변경 이력에 표시됩니다.'
        + (result.autoRejected.length ? ` 옮긴 시간과 겹치는 대기 신청 ${result.autoRejected.length}건은 자동 거절되었습니다.` : ''));
    },
    startEdit(r) {
      this.editingId = r.id;
      this.form = { roomId: r.roomId, date: r.date, startHour: r.startHour, endHour: r.endHour, title: r.title, category: r.category, headcount: r.headcount,
        companions: (r.members || []).map(m => ({ name: m.name, memberNo: m.memberNo })) };
      this.tab = 'apply';
    },

    // ── 내 예약 ──
    async loadMine() {
      try { this.mine = await this.api('/api/reservations/mine'); this.histories = {}; }
      catch (error) { this.notify(error.message, 'error'); }
    },
    /** 승인 대기는 즉시 취소, 승인된 예약은 취소 요청(담당자 처리) */
    async cancel(r) {
      const approved = r.status === 'APPROVED';
      const sameDay = r.date === kstNow().date;
      const message = approved
        ? `${r.date} ${r.startHour}~${r.endHour}시 ${r.roomName} 예약의 취소를 요청할까요? 담당자 확인 후 취소됩니다.`
          + (sameDay ? '\n※ 이용 당일 취소는 이용규칙 위반(당일 취소)으로 기록될 수 있습니다.' : '')
        : `${r.date} ${r.startHour}~${r.endHour}시 ${r.roomName} 예약을 취소할까요?`;
      if (!confirm(message)) return;
      await this.run(async () => { await this.api(`/api/reservations/${r.id}/cancel`, { method: 'POST' }); await this.loadMine(); },
        approved ? '취소를 요청했습니다. 담당자 처리 후 결과가 표시됩니다.' : '예약을 취소했습니다.');
    },
    /** 이용 시작 시각이 지났는가 (화면 표시용, 서버가 다시 검사) */
    isStarted(r) {
      const k = kstNow();
      return r.date < k.date || (r.date === k.date && r.startHour <= k.hour);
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
      if (this.manageFilter.source) params.set('source', this.manageFilter.source);
      try { this.managed = await this.api(`/api/reservations?${params}`); this.refreshPendingCount(); }
      catch (error) { this.notify(error.message, 'error'); }
    },
    async refreshPendingCount() {
      try {
        const [pending, cancels] = await Promise.all([this.api('/api/reservations?status=PENDING'), this.api('/api/reservations?status=CANCEL_REQUESTED')]);
        this.pendingCount = pending.filter(r => r.displayStatus === 'PENDING').length + cancels.length;
      } catch { /* 무시 */ }
    },
    async approve(r) {
      const others = this.managed.filter(o => o.id !== r.id && this.conflictIds.has(o.id) && o.roomId === r.roomId && o.date === r.date && o.startHour < r.endHour && r.startHour < o.endHour);
      const notes = [];
      if (r.sameTimeOthers?.length) notes.push(`${r.userName} 님은 같은 시간에 다른 강의실 예약 ${r.sameTimeOthers.length}건이 있습니다.\n${r.sameTimeOthers.map(o => ' - ' + this.overlapLabel(o)).join('\n')}`);
      if (others.length) notes.push(`승인하면 겹치는 대기 신청 ${others.length}건이 자동 거절됩니다.`);
      if (notes.length && !confirm(`${notes.join('\n\n')}\n\n승인할까요?`)) return;
      await this.run(async () => {
        const result = await this.api(`/api/reservations/${r.id}/approve`, { method: 'POST' });
        await this.loadManage();
        if (result.autoRejected.length) this.notify(`승인했습니다. 겹치는 신청 ${result.autoRejected.length}건을 자동 거절했습니다.`, 'ok');
      }, '승인했습니다.');
    },
    async approveCancel(r) {
      let sameDayViolation = false;
      if (r.sameDayCancel) sameDayViolation = confirm(`${r.userName} 님의 이용 당일 취소 요청입니다.\n'당일 취소' 위반으로 함께 기록할까요?\n(확인: 기록 / 취소: 기록하지 않고 승인 취소만)`);
      else if (!confirm(`${r.userName} 님의 취소 요청을 승인할까요? 예약이 승인 취소되고 자리가 비워집니다.`)) return;
      await this.run(async () => {
        const result = await this.api(`/api/reservations/${r.id}/cancel-approve`, { method: 'POST', body: { sameDayViolation } });
        await this.loadManage();
        return result;
      }, result => result.violation ? '승인 취소하고 당일 취소 위반을 기록했습니다.' + this.sanctionResult(result.violation) : '승인 취소했습니다.');
    },
    async denyCancel(r) {
      const reason = prompt('취소 요청 반려 사유 (2~200자)');
      if (reason === null) return;
      await this.run(async () => {
        await this.api(`/api/reservations/${r.id}/cancel-deny`, { method: 'POST', body: { reason } });
        await this.loadManage();
      }, '취소 요청을 반려했습니다. 예약은 승인 상태로 유지됩니다.');
    },
    /** 담당자·관리자: 이용 완료 ↔ 예약부도 변경 */
    async changeUsage(r, status) {
      const toNoShow = status === 'NO_SHOW';
      const reason = prompt(toNoShow
        ? `${r.userName} 님 예약을 예약부도(No-Show)로 변경합니다. 예약부도 위반이 기록되고 누적 제재가 적용됩니다.\n사유(선택):`
        : `${r.userName} 님 예약을 이용 완료로 변경합니다. 이 예약의 예약부도 위반은 철회되고 해당 제재가 해제됩니다.\n사유(선택):`, '');
      if (reason === null) return;
      await this.run(async () => {
        const result = await this.api(`/api/reservations/${r.id}/usage`, { method: 'POST', body: reason.trim() ? { status, reason: reason.trim() } : { status } });
        await this.loadManage();
        return result;
      }, result => toNoShow
        ? '예약부도(No-Show)로 변경하고 위반을 기록했습니다.' + this.sanctionResult(result.violation)
        : '이용 완료로 변경했습니다.' + (result.voidedViolation ? ` 예약부도 위반을 철회했습니다${result.liftedSanctions.length ? `(제재 ${result.liftedSanctions.length}건 해제)` : ''}.` : ''));
    },
    /** 체크인 대상: 학생이 직접 신청한 스터디룸·세미나실 예약 (그 밖은 시작 5분 후 자동 이용 완료) */
    checkInTarget(r) { return r.userRole === 'STUDENT' && (this.policies.checkInRoomTypes || []).includes(r.roomType) && !r.enteredBy; },
    /** 체크인 가능 시간: 이용 시작 10분 전 ~ 20분 후 */
    checkInWindow(r) {
      const start = new Date(`${r.date}T${String(r.startHour).padStart(2, '0')}:00:00+09:00`).getTime();
      return { opens: start - this.policies.checkInOpensBefore * 60e3, closes: start + this.policies.checkInClosesAfter * 60e3 };
    },
    canCheckIn(r) {
      if (r.status !== 'APPROVED' || !this.checkInTarget({ ...r, userRole: this.user?.role })) return false;
      const { opens, closes } = this.checkInWindow(r);
      return this.clock >= opens && this.clock < closes;
    },
    needsCheckIn(r) { return r.status === 'APPROVED' && this.checkInTarget({ ...r, userRole: this.user?.role }) && this.clock < this.checkInWindow(r).closes; },
    async checkIn(r) {
      await this.run(async () => {
        await this.api(`/api/reservations/${r.id}/check-in`, { method: 'POST' });
        await this.loadMine();
      }, '체크인되었습니다. 이용 완료로 처리됩니다.');
    },
    openViolation(r) {
      this.violationTarget = r;
      this.violationForm = { type: r.status === 'NO_SHOW' ? 'NO_SHOW' : r.sameDayCancel ? 'SAME_DAY_CANCEL' : 'POOR_CLEANUP', description: '' };
    },
    async submitViolation() {
      const { type, description } = this.violationForm;
      const body = description.trim() ? { type, description: description.trim() } : { type };
      await this.run(async () => {
        const violation = await this.api(`/api/reservations/${this.violationTarget.id}/violations`, { method: 'POST', body });
        this.violationTarget = null;
        await this.loadManage(); // 예약 제한으로 자동 취소된 예약 상태 반영
        return violation;
      }, violation => '위반을 기록했습니다.' + this.sanctionResult(violation));
    },
    async loadViolations() {
      const query = this.violationFilter ? `?status=${this.violationFilter}` : '';
      try { this.allViolations = await this.api(`/api/manage/violations${query}`); } catch (error) { this.notify(error.message, 'error'); }
    },
    async voidViolation(v) {
      const reason = prompt(`${v.userName} 님의 '${this.policies.violationTypes[v.type]}' 위반을 철회합니다. 사유 (2~200자)`);
      if (reason === null) return;
      await this.run(async () => {
        const voided = await this.api(`/api/violations/${v.id}/void`, { method: 'POST', body: { reason } });
        await this.loadViolations();
        return voided;
      }, voided => '위반 기록을 철회했습니다.' + (voided.liftedSanctions.length ? ` ${v.userName} 님의 제재 ${voided.liftedSanctions.length}건이 해제되었습니다.` : ''));
    },

    // ── 마이페이지 ──
    async loadMyPage() {
      this.profileForm = { department: this.user.department || '' };
      this.passwordForm = { currentPassword: '', newPassword: '', confirm: '' };
      this.myViolations = null;
      if (this.canReserve) {
        try { this.myViolations = await this.api('/api/me/violations'); } catch (error) { this.notify(error.message, 'error'); }
      }
    },
    async saveProfile() {
      await this.run(async () => {
        this.user = await this.api('/api/me', { method: 'PATCH', body: { department: this.profileForm.department } });
      }, '계정 정보를 저장했습니다.');
    },
    async savePassword() {
      if (this.passwordForm.newPassword !== this.passwordForm.confirm) { this.notify('새 비밀번호 확인이 일치하지 않습니다.', 'error'); return; }
      await this.run(async () => {
        await this.api('/api/me/password', { method: 'POST', body: { currentPassword: this.passwordForm.currentPassword, newPassword: this.passwordForm.newPassword } });
        this.passwordForm = { currentPassword: '', newPassword: '', confirm: '' };
      }, '비밀번호를 변경했습니다.');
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
      const label = this.memberNoLabel(role), digits = this.memberNoDigits(role);
      const memberNo = prompt(`${u.name} 님의 신분을 ${this.roleLabel(role)}(으)로 변경합니다.
새 ${label}(${digits}자리)을 입력하세요.`);
      if (memberNo === null) return;
      await this.run(async () => {
        await this.api(`/api/users/${u.id}/role`, { method: 'PATCH', body: { role, memberNo: memberNo.trim() } });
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

/** 브라우저 시각 → KST 날짜·시 (서버와 같은 계산) */
function kstNow() {
  const k = new Date(Date.now() + 9 * 3600 * 1000);
  return { date: k.toISOString().slice(0, 10), hour: k.getUTCHours() };
}
function range(from, to) { const list = []; for (let i = from; i < to; i++) list.push(i); return list; }
function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
