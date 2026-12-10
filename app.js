/**
 * 研究生项目管理 - 甘特图应用
 * 核心逻辑模块
 */

// ==========================================
// 日期工具
// ==========================================

const DateUtils = {
    // 任务日期按 datetime-local 本地墙钟字符串保存。仅含日期的旧值按本地午夜解析
    // （new Date 会将其视为 UTC）；带时区的 ISO 值按其表示的时刻解析。
    parse(value) {
        const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        if (!match) return new Date(value);
        const [year, month, day] = match.slice(1).map(Number);
        const date = new Date(year, month - 1, day);
        // 与 new Date 一致，不存在的日期（如 2 月 30 日）无效，而不是顺延到下个月
        return date.getMonth() === month - 1 && date.getDate() === day ? date : new Date(NaN);
    },

    startOfDay(value) {
        const date = value instanceof Date ? new Date(value) : this.parse(value);
        date.setHours(0, 0, 0, 0);
        return date;
    },

    // 两个日期之间相差的日历天数（按本地日期计算，不受夏令时影响）
    daysBetween(from, to) {
        return Math.round((this.startOfDay(to) - this.startOfDay(from)) / 86400000);
    },

    daysInMonth(date) {
        return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    },

    // 格式化为 datetime-local 输入框的值：YYYY-MM-DDTHH:mm（本地时间）
    toInputValue(value) {
        const date = value instanceof Date ? value : this.parse(value);
        if (!Number.isFinite(date.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }
};

// ==========================================
// 用户管理
// ==========================================

const UserManager = {
    CURRENT_USER_KEY: 'gantt_current_user',

    // 获取当前用户
    getCurrentUser() {
        return localStorage.getItem(this.CURRENT_USER_KEY);
    },

    // 设置当前用户
    setCurrentUser(username) {
        if (username) {
            localStorage.setItem(this.CURRENT_USER_KEY, username);
        } else {
            localStorage.removeItem(this.CURRENT_USER_KEY);
        }
    },

    // 登出
    logout() {
        this.setCurrentUser(null);
    },

    // 检查是否已登录
    isLoggedIn() {
        return !!this.getCurrentUser();
    }
};

// ==========================================
// 数据管理
// ==========================================

const DataStore = {
    // 获取档案的存储 key（默认为当前档案）
    getStorageKey(profile = UserManager.getCurrentUser()) {
        return profile ? `gantt_data_${profile}` : 'gantt_project_data';
    },

    // 默认数据结构
    getDefaultData() {
        return {
            projects: [],
            lastModified: Date.now(),
            version: 1
        };
    },

    // 从本地存储加载数据
    load(profile = UserManager.getCurrentUser()) {
        try {
            const saved = localStorage.getItem(this.getStorageKey(profile));
            if (saved) {
                return JSON.parse(saved);
            }
        } catch (e) {
            console.error('加载数据失败:', e);
        }
        return this.getDefaultData();
    },

    // 保存到本地存储；profile 应为数据所属的档案
    save(data, profile = UserManager.getCurrentUser()) {
        try {
            const key = this.getStorageKey(profile);
            data.lastModified = Date.now();
            localStorage.setItem(key, JSON.stringify(data));
            return true;
        } catch (e) {
            console.error('保存数据失败:', e);
            return false;
        }
    },

    // 生成唯一 ID
    generateId() {
        return 'id_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    }
};

// ==========================================
// 应用状态
// ==========================================

const AppState = {
    data: null,
    // 内存中数据所属的档案。当前档案记录在 localStorage 中、由所有标签页共享；
    // 其他标签页切换档案后，本页的数据仍只能写回这里记录的档案。
    profile: null,
    currentProjectId: null,
    viewMode: 'day', // 'day', 'week', 'month'
    zoomLevel: 1, // 日视图的缩放倍数

    // 汇总视图状态
    isSummaryView: false,

    init() {
        this.loadProfile(UserManager.getCurrentUser());
    },

    // 载入档案数据（未登录时为空数据），默认进入汇总视图
    loadProfile(profile) {
        this.profile = profile || null;
        this.data = this.profile ? DataStore.load(this.profile) : DataStore.getDefaultData();
        this.isSummaryView = true;
        this.currentProjectId = null;
    },

    getCurrentProject() {
        if (!this.currentProjectId) return null;
        return this.data.projects.find(p => p.id === this.currentProjectId);
    },

    save() {
        const saved = DataStore.save(this.data, this.profile);
        if (!saved) {
            UI.showToast('本地保存失败，浏览器存储空间可能已满', 'error');
        }
        // 触发自动同步（防抖）
        this.scheduleAutoSync();
        return saved;
    },

    // 自动同步定时器
    autoSyncTimer: null,
    autoSyncDelay: 5000, // 5秒后自动同步

    // 云端操作排队执行：自动同步、手动上传和下载不会同时读写同一个 Bin，
    // 首次同步时也不会因两次并发上传而创建两个 Bin。
    syncChain: Promise.resolve(),
    activeSyncs: 0,

    runSync(operation) {
        this.activeSyncs++;
        const run = this.syncChain.then(operation);
        this.syncChain = run.catch(() => {});
        return run.finally(() => { this.activeSyncs--; });
    },

    cancelAutoSync() {
        clearTimeout(this.autoSyncTimer);
        this.autoSyncTimer = null;
    },

    setSyncStatus(text, { disabled = false, syncing = false } = {}) {
        const statusEl = document.getElementById('autoSyncStatus');
        const textEl = statusEl?.querySelector('.sync-text');
        if (!statusEl || !textEl) return;
        statusEl.classList.toggle('disabled', disabled);
        statusEl.classList.toggle('syncing', syncing);
        textEl.textContent = text;
    },

    // 上传本页数据（含通知邮箱，供提醒服务读取）。档案在等待期间被切换时放弃，返回 false。
    async upload(profile) {
        if (UserManager.getCurrentUser() !== profile || this.profile !== profile) return false;
        CloudAPI.init();
        await CloudAPI.updateData(this.uploadPayload());
        if (UserManager.getCurrentUser() !== profile) return false;
        // 注册到主控 Bin（用于邮件提醒服务发现用户）
        await CloudAPI.registerToMasterBin();
        return true;
    },

    uploadPayload() {
        return {
            ...this.data,
            notificationEmail: CloudAPI.getProfileSetting('notification_email') || null
        };
    },

    scheduleAutoSync() {
        // 清除之前的定时器
        this.cancelAutoSync();
        // 只为本页数据所属的档案上传；其他标签页已切换档案时，云端配置属于另一个档案
        if (this.profile !== UserManager.getCurrentUser()) return;

        // 如果已配置云端同步，5秒后自动上传
        if (CloudAPI.isConfigured()) {
            this.setSyncStatus('等待同步...');
            this.autoSyncTimer = setTimeout(() => this.runAutoSync(), this.autoSyncDelay);
        } else {
            this.setSyncStatus('未配置云端', { disabled: true });
        }
    },

    runAutoSync() {
        this.cancelAutoSync();
        const profile = this.profile;
        return this.runSync(async () => {
            if (UserManager.getCurrentUser() !== profile || this.profile !== profile) return;
            try {
                this.setSyncStatus('正在同步...', { syncing: true });
                if (await this.upload(profile)) this.setSyncStatus('已同步 ✓');
            } catch (error) {
                console.error('自动同步失败:', error);
                this.setSyncStatus('同步失败');
            }
        });
    },

    // 页面即将关闭或转入后台：立即发出等待中的自动同步，而不是让它随页面一起消失。
    // 返回 true 表示仍有修改可能来不及送达（数据过大无法使用 keepalive，或排在另一个请求之后）。
    flushPendingSync() {
        if (this.autoSyncTimer === null) return false;
        if (!CloudAPI.isConfigured() || this.profile !== UserManager.getCurrentUser()) {
            this.cancelAutoSync();
            return false;
        }
        const queuedBehindAnother = this.activeSyncs > 0;
        const outlivesPage = CloudAPI.canOutlivePage(JSON.stringify(this.uploadPayload()));
        this.runAutoSync();
        return queuedBehindAnother || !outlivesPage;
    }
};

// ==========================================
// 浏览器到期提醒
// ==========================================

// 页面打开期间检查到期任务并提醒。页面关闭后浏览器不会运行本页脚本，
// 那时的提醒只能由邮件服务承担。
const Reminders = {
    CHECK_INTERVAL_MS: 30 * 60 * 1000,
    MAX_NOTIFICATIONS: 5,

    logKey(profile) {
        return `gantt_reminder_log_${profile}`;
    },

    dueText(days) {
        return days === 0 ? '今天到期' : days === 1 ? '明天到期' : `${days} 天后到期`;
    },

    // 今天应提醒的任务：未完成、启用提醒并勾选浏览器通知、距截止日的天数是所选的提前天数之一
    collectDue(data, now = new Date()) {
        const due = [];
        for (const project of data?.projects || []) {
            for (const task of project.tasks || []) {
                const reminder = task.reminder;
                if (UI.isTaskCompleted(task) || !reminder?.enabled || reminder.methods?.browser === false) continue;
                const end = DateUtils.parse(task.endDate);
                if (!Number.isFinite(end.getTime())) continue;
                const daysUntilDue = DateUtils.daysBetween(now, end);
                const timing = Array.isArray(reminder.timing) ? reminder.timing : [1];
                if (timing.includes(daysUntilDue)) {
                    due.push({ key: `${task.id}:${daysUntilDue}`, task, projectName: project.name, daysUntilDue });
                }
            }
        }
        return due.sort((a, b) => a.daysUntilDue - b.daysUntilDue);
    },

    // 当天已提醒过的任务，按档案记录；多个标签页共用，避免重复提醒
    readLog(profile, today) {
        try {
            const log = JSON.parse(localStorage.getItem(this.logKey(profile)));
            if (log && log.date === today && Array.isArray(log.keys)) return log;
        } catch (error) {
            // 记录损坏时按当天尚未提醒处理
        }
        return { date: today, keys: [] };
    },

    check(now = new Date()) {
        const profile = AppState.profile;
        if (!profile || !AppState.data || profile !== UserManager.getCurrentUser()) return [];
        const today = DateUtils.toInputValue(now).slice(0, 10);
        const log = this.readLog(profile, today);
        const fresh = this.collectDue(AppState.data, now).filter(item => !log.keys.includes(item.key));
        if (fresh.length === 0) return fresh;

        this.show(fresh);
        log.keys.push(...fresh.map(item => item.key));
        try {
            localStorage.setItem(this.logKey(profile), JSON.stringify(log));
        } catch (error) {
            console.error('保存提醒记录失败:', error);
        }
        return fresh;
    },

    isSupported() {
        return typeof Notification !== 'undefined';
    },

    show(items) {
        const describe = item => `${item.task.name}（${this.dueText(item.daysUntilDue)}）`;
        if (this.isSupported() && Notification.permission === 'granted') {
            try {
                items.slice(0, this.MAX_NOTIFICATIONS).forEach(item => new Notification(`任务提醒：${item.task.name}`, {
                    body: `${item.projectName} · ${this.dueText(item.daysUntilDue)}`,
                    tag: `gantt-${item.key}`
                }));
                if (items.length > this.MAX_NOTIFICATIONS) {
                    new Notification(`另有 ${items.length - this.MAX_NOTIFICATIONS} 个任务即将到期`, { tag: 'gantt-more' });
                }
                return;
            } catch (error) {
                // 部分移动浏览器不允许页面直接创建通知，改用页内提示
            }
        }
        const names = items.slice(0, 3).map(describe).join('、');
        UI.showToast(items.length > 3 ? `${names} 等 ${items.length} 个任务即将到期` : `任务提醒：${names}`, 'info', 10000);
    },

    // 须在用户操作（如点击保存）中调用
    requestPermission() {
        if (!this.isSupported() || Notification.permission !== 'default') return;
        try {
            const request = Notification.requestPermission();
            if (request && typeof request.then === 'function') request.then(() => this.check()).catch(() => {});
        } catch (error) {
            // 不支持请求权限时保持页内提示
        }
    },

    permissionHint() {
        const scope = '仅在本页面打开时提醒；页面关闭后请使用邮件通知。';
        if (!this.isSupported()) return `此浏览器不支持系统通知，到期时改为页内提示。${scope}`;
        if (Notification.permission === 'denied') return `系统通知已被浏览器拦截，到期时改为页内提示；可在地址栏的网站设置中重新允许。${scope}`;
        if (Notification.permission === 'default') return `保存任务时会请求通知权限。${scope}`;
        return scope;
    },

    start() {
        setInterval(() => this.check(), this.CHECK_INTERVAL_MS);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) this.check();
        });
        this.check();
    }
};

// ==========================================
// UI 控制器
// ==========================================

const UI = {
    // DOM 元素缓存
    elements: {},

    // 时间轴的当前状态：时间范围、单元格宽度、左列宽度和各行的位置缓存
    timeline: { range: null, cellWidth: 40, infoWidth: 0, rows: [] },
    timelineContext: null, // 上次渲染的视图（汇总或某个项目）
    timelineAnchor: null,  // 可见区域左边缘对应的日期

    init() {
        this.cacheElements();
        this.bindEvents();
        this.render();
    },

    cacheElements() {
        const byId = id => document.getElementById(id);
        this.elements = {
            // 项目相关
            projectList: byId('projectList'),
            addProjectBtn: byId('addProjectBtn'),
            currentProjectName: byId('currentProjectName'),

            // 侧边栏（移动端为抽屉）
            sidebar: byId('sidebar'),
            sidebarToggle: byId('sidebarToggle'),
            sidebarBackdrop: byId('sidebarBackdrop'),

            // 甘特图
            addTaskBtn: byId('addTaskBtn'),
            ganttContainer: byId('ganttContainer'),
            ganttCard: byId('ganttCard'),
            ganttViewport: byId('ganttViewport'),
            ganttCanvas: byId('ganttCanvas'),
            ganttHeader: byId('ganttHeader'),
            ganttBody: byId('ganttBody'),
            timelineHeader: byId('timelineHeader'),
            ganttTasks: byId('ganttTasks'),
            emptyState: byId('emptyState'),
            emptyTitle: byId('emptyTitle'),
            emptyText: byId('emptyText'),
            emptyAddProject: byId('emptyAddProject'),
            tooltip: byId('globalTooltip'),

            // 视图控制
            viewControls: document.querySelectorAll('.btn-view'),
            todayBtn: byId('todayBtn'),
            themeToggle: byId('themeToggle'),
            themeMenu: byId('themeMenu'),

            // 任务模态框
            taskModal: byId('taskModal'),
            taskForm: byId('taskForm'),
            modalTitle: byId('modalTitle'),
            taskName: byId('taskName'),
            startDate: byId('startDate'),
            endDate: byId('endDate'),

            taskNotes: byId('taskNotes'),
            taskId: byId('taskId'),
            taskColorValue: byId('taskColorValue'),
            colorPicker: byId('colorPicker'),
            customColorBtn: byId('customColorBtn'),
            customColorPicker: byId('customColorPicker'),
            closeModal: byId('closeModal'),
            cancelTask: byId('cancelTask'),
            saveTask: byId('saveTask'),
            deleteTask: byId('deleteTask'),

            // 提醒设置
            reminderEnabled: byId('reminderEnabled'),
            reminderSettings: byId('reminderSettings'),
            reminderBrowser: byId('reminderBrowser'),
            reminderBrowserHint: byId('reminderBrowserHint'),
            reminderEmail: byId('reminderEmail'),
            remind0: byId('remind0'),
            remind1: byId('remind1'),
            remind3: byId('remind3'),
            remind7: byId('remind7'),
            remindCustom: byId('remindCustom'),
            remindCustomDays: byId('remindCustomDays'),

            // 任务重复
            taskRecurrence: byId('taskRecurrence'),
            recurrenceCustomRow: byId('recurrenceCustomRow'),
            recurrenceCustomDays: byId('recurrenceCustomDays'),

            // 项目模态框
            projectModal: byId('projectModal'),
            projectForm: byId('projectForm'),
            projectModalTitle: byId('projectModalTitle'),
            projectName: byId('projectName'),
            projectId: byId('projectId'),
            closeProjectModal: byId('closeProjectModal'),
            cancelProject: byId('cancelProject'),
            saveProject: byId('saveProject'),
            deleteProject: byId('deleteProject'),

            // 设置模态框
            settingsModal: byId('settingsModal'),
            settingsBtn: byId('settingsBtn'),
            jsonbinApiKey: byId('jsonbinApiKey'),
            jsonbinBinId: byId('jsonbinBinId'),
            closeSettingsModal: byId('closeSettingsModal'),
            cancelSettings: byId('cancelSettings'),
            saveSettings: byId('saveSettings'),
            syncStatus: byId('syncStatus'),
            notificationEmail: byId('notificationEmail'),

            // 同步按钮
            uploadBtn: byId('uploadBtn'),
            downloadBtn: byId('downloadBtn'),

            // 本地备份
            exportBackupBtn: byId('exportBackupBtn'),
            importBackupBtn: byId('importBackupBtn'),
            importBackupFile: byId('importBackupFile'),

            // Toast
            toastContainer: byId('toastContainer'),

            // 用户登录
            loginModal: byId('loginModal'),
            loginUsername: byId('loginUsername'),
            loginBtn: byId('loginBtn'),
            userInfo: byId('userInfo'),
            userAvatar: byId('userAvatar'),
            userName: byId('userName'),
            logoutBtn: byId('logoutBtn'),

            // 导出功能
            exportBtn: byId('exportBtn'),
            exportModal: byId('exportModal'),
            closeExportModal: byId('closeExportModal'),
            cancelExport: byId('cancelExport'),
            doExport: byId('doExport'),
            exportPreview: byId('exportPreview'),

            // 主控 Bin（邮件提醒用户注册）
            masterBinId: byId('masterBinId'),
            createMasterBin: byId('createMasterBin'),

            // 汇总视图
            summaryViewEntry: byId('summaryViewEntry'),

            // 过期任务弹窗
            overdueModal: byId('overdueModal'),
            overdueTaskList: byId('overdueTaskList'),
            confirmOverdue: byId('confirmOverdue'),

            // 确认与输入对话框
            dialogModal: byId('dialogModal'),
            dialogTitle: byId('dialogTitle'),
            dialogMessage: byId('dialogMessage'),
            dialogDetails: byId('dialogDetails'),
            dialogInputRow: byId('dialogInputRow'),
            dialogInput: byId('dialogInput'),
            dialogInputSuffix: byId('dialogInputSuffix'),
            dialogError: byId('dialogError'),
            dialogCancel: byId('dialogCancel'),
            dialogConfirm: byId('dialogConfirm')
        };
    },

    // 引用 index.html 中的图标
    icon(name, className = '') {
        return `<svg class="icon${className ? ` ${className}` : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
    },

    bindEvents() {
        // 添加项目
        this.elements.addProjectBtn.addEventListener('click', () => this.openProjectModal());
        this.elements.emptyAddProject.addEventListener('click', () => this.openProjectModal());

        // 项目列表：一个监听器处理选择与编辑
        this.elements.projectList.addEventListener('click', (e) => {
            const item = e.target.closest('.project-item');
            if (!item) return;
            if (e.target.closest('.project-menu')) {
                this.openProjectModal(item.dataset.projectId);
            } else {
                this.selectProject(item.dataset.projectId);
            }
        });

        // 项目模态框
        this.elements.closeProjectModal.addEventListener('click', () => this.closeProjectModal());
        this.elements.cancelProject.addEventListener('click', () => this.closeProjectModal());
        this.elements.saveProject.addEventListener('click', (e) => {
            e.preventDefault();
            this.saveProject();
        });
        this.elements.deleteProject.addEventListener('click', () => this.deleteProject());

        // 阻止项目表单默认提交（按 Enter 时）
        this.elements.projectForm.addEventListener('submit', (e) => {
            e.preventDefault();
            this.saveProject();
        });

        // 添加任务
        this.elements.addTaskBtn.addEventListener('click', () => this.openTaskModal());

        // 任务模态框
        this.elements.closeModal.addEventListener('click', () => this.closeTaskModal());
        this.elements.cancelTask.addEventListener('click', () => this.closeTaskModal());
        this.elements.saveTask.addEventListener('click', (e) => {
            e.preventDefault();
            this.saveTask();
        });
        this.elements.deleteTask.addEventListener('click', () => this.deleteTask());

        // 阻止任务表单默认提交（按 Enter 时）
        this.elements.taskForm.addEventListener('submit', (e) => {
            e.preventDefault();
            this.saveTask();
        });

        // 颜色选择
        this.elements.colorPicker.addEventListener('click', (e) => {
            const option = e.target.closest('.color-option');
            if (option) this.setTaskColor(option.dataset.color);
        });

        // 自定义颜色选择器
        this.elements.customColorBtn.addEventListener('click', () => {
            this.elements.customColorPicker.click();
        });
        this.elements.customColorPicker.addEventListener('input', (e) => this.setTaskColor(e.target.value));

        // 日期输入框点击任意位置都能唤出选择器
        [this.elements.startDate, this.elements.endDate].forEach(input => {
            input.parentElement?.addEventListener('click', (e) => {
                if (e.target !== input && !input.contains(e.target)) {
                    input.showPicker?.(); // 使用 showPicker API（现代浏览器支持）
                }
            });
        });

        // 开始日期变化时，更新结束日期的最小值
        this.elements.startDate.addEventListener('change', () => {
            const startValue = this.elements.startDate.value;
            if (startValue) {
                // 设置结束日期的最小值为开始日期
                this.elements.endDate.min = startValue;

                // 如果当前结束日期早于开始日期，自动调整
                if (this.elements.endDate.value && this.elements.endDate.value < startValue) {
                    // 将结束日期设置为开始日期后1小时
                    const startDate = new Date(startValue);
                    startDate.setHours(startDate.getHours() + 1);
                    this.elements.endDate.value = DateUtils.toInputValue(startDate);
                }
            }
        });

        // 结束日期变化时，验证不能早于开始日期
        this.elements.endDate.addEventListener('change', () => {
            const startValue = this.elements.startDate.value;
            const endValue = this.elements.endDate.value;

            if (startValue && endValue && endValue < startValue) {
                this.showToast('结束时间不能早于开始时间', 'warning');
                // 重置为开始日期后1小时
                const startDate = new Date(startValue);
                startDate.setHours(startDate.getHours() + 1);
                this.elements.endDate.value = DateUtils.toInputValue(startDate);
            }
        });

        // 视图切换（汇总视图与项目视图共用）
        this.elements.viewControls.forEach(btn => {
            btn.addEventListener('click', () => {
                this.elements.viewControls.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                AppState.viewMode = btn.dataset.view;
                this.renderMainView();
            });
        });

        // 回到今天
        this.elements.todayBtn.addEventListener('click', () => {
            this.timelineAnchor = null;
            this.renderMainView();
        });

        // 界面主题
        this.elements.themeToggle.addEventListener('click', () => this.toggleThemeMenu());
        this.elements.themeMenu.addEventListener('click', (e) => {
            const option = e.target.closest('[data-theme-choice]');
            if (!option) return;
            this.setTheme(option.dataset.themeChoice);
            this.closeThemeMenu(true);
        });
        this.elements.themeMenu.addEventListener('keydown', (e) => this.handleThemeMenuKeydown(e));
        document.addEventListener('pointerdown', (e) => {
            if (this.elements.themeMenu.hidden) return;
            if (!this.elements.themeMenu.contains(e.target) && !this.elements.themeToggle.contains(e.target)) this.closeThemeMenu();
        });
        window.addEventListener('resize', () => this.closeThemeMenu());
        window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
            // 用户没有手动选择过主题时，跟随系统设置
            if (!this.storedTheme()) this.applyTheme(GanttTheme.system());
        });
        this.updateThemeMenu();

        // 提醒设置开关
        this.elements.reminderEnabled.addEventListener('change', () => {
            this.elements.reminderSettings.hidden = !this.elements.reminderEnabled.checked;
        });

        // 任务重复自定义显示
        this.elements.taskRecurrence.addEventListener('change', () => {
            this.elements.recurrenceCustomRow.hidden = this.elements.taskRecurrence.value !== 'custom';
        });

        // 设置模态框
        this.elements.settingsBtn.addEventListener('click', () => this.openSettingsModal());
        this.elements.closeSettingsModal.addEventListener('click', () => this.closeSettingsModal());
        this.elements.cancelSettings.addEventListener('click', () => this.closeSettingsModal());
        this.elements.saveSettings.addEventListener('click', () => this.saveSettings());

        // 同步按钮
        this.elements.uploadBtn.addEventListener('click', () => this.uploadToCloud());
        this.elements.downloadBtn.addEventListener('click', () => this.downloadFromCloud());

        // 本地备份
        this.elements.exportBackupBtn.addEventListener('click', () => this.exportBackup());
        this.elements.importBackupBtn.addEventListener('click', () => this.elements.importBackupFile.click());
        this.elements.importBackupFile.addEventListener('change', () => {
            const file = this.elements.importBackupFile.files[0];
            // 清空选择，之后才能再次选择同一个文件
            this.elements.importBackupFile.value = '';
            if (file) this.importBackup(file);
        });

        // 导出功能
        this.elements.exportBtn.addEventListener('click', () => this.openExportModal());
        this.elements.closeExportModal.addEventListener('click', () => this.closeExportModal());
        this.elements.cancelExport.addEventListener('click', () => this.closeExportModal());
        this.elements.doExport.addEventListener('click', () => this.doExport());

        // 导出选项变化时更新预览
        document.querySelectorAll('input[name="exportSize"], input[name="exportVersion"], input[name="exportStyle"]').forEach(radio => {
            radio.addEventListener('change', () => {
                if (radio.name === 'exportStyle') this.exportStyleChosen = true;
                this.updateExportPreview();
            });
        });
        this.elements.exportPreview.addEventListener('click', (e) => {
            if (e.target.closest('canvas')) this.showFullscreenPreview();
        });

        // 创建主控 Bin
        this.elements.createMasterBin.addEventListener('click', async (e) => {
            e.preventDefault();
            await this.handleCreateMasterBin();
        });

        // 点击模态框外部关闭
        this.dismissibleModals = [this.elements.taskModal, this.elements.projectModal, this.elements.settingsModal, this.elements.exportModal];
        this.dismissibleModals.forEach(modal => {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    modal.classList.remove('active');
                }
            });
        });

        // 确认与输入对话框
        this.elements.dialogCancel.addEventListener('click', () => this.closeDialog(false));
        this.elements.dialogConfirm.addEventListener('click', () => this.closeDialog(true));
        this.elements.dialogModal.addEventListener('click', (e) => {
            if (e.target === this.elements.dialogModal) this.closeDialog(false);
        });

        document.addEventListener('keydown', (e) => this.handleKeydown(e));

        // 移动端侧边栏抽屉
        this.elements.sidebarToggle.addEventListener('click', () => this.elements.sidebar.classList.toggle('open'));
        this.elements.sidebarBackdrop.addEventListener('click', () => this.closeSidebar());

        // 用户登录
        this.elements.loginBtn.addEventListener('click', () => this.handleLogin());
        this.elements.loginUsername.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.handleLogin();
        });
        this.elements.logoutBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.handleLogout();
        });

        // 甘特图：滚动、缩放、拖动、点击与提示都委托在常驻元素上，渲染任务行时不再逐个绑定
        this.elements.ganttViewport.addEventListener('scroll', () => this.handleTimelineScroll(), { passive: true });
        this.elements.ganttViewport.addEventListener('wheel', (e) => this.handleZoomWheel(e), { passive: false });
        this.initTimelineDragScroll();
        this.elements.ganttTasks.addEventListener('click', (e) => this.handleTaskAreaClick(e));
        this.elements.ganttTasks.addEventListener('pointerover', (e) => this.handleBarPointerOver(e));
        this.elements.ganttTasks.addEventListener('pointerout', (e) => this.handleBarPointerOut(e));
        window.addEventListener('resize', () => {
            this.measureTimeline();
            this.updateTimelineChrome();
        });

        // 汇总视图点击
        this.elements.summaryViewEntry.addEventListener('click', () => {
            this.enterSummaryView();
            this.closeSidebar();
        });

        // 过期任务弹窗
        this.elements.overdueTaskList.addEventListener('click', (e) => this.handleOverdueAction(e));
        this.elements.confirmOverdue.addEventListener('click', () => {
            this.confirmOverdueActions();
        });
    },

    // 键盘：Esc 关闭最上层的弹窗；Tab 留在弹窗内；Enter / 空格激活带 role 的非按钮元素
    handleKeydown(e) {
        if (e.isComposing) return;

        if (e.key === 'Escape') {
            if (!this.elements.themeMenu.hidden) {
                this.closeThemeMenu(true);
            } else if (this.dialog) {
                this.closeDialog(false);
            } else if (document.querySelector('.preview-fullscreen-overlay')) {
                this.closeFullscreenPreview();
            } else if (this.dismissibleModals.some(modal => modal.classList.contains('active'))) {
                // 登录与过期任务弹窗需明确操作，不随 Esc 关闭
                this.dismissibleModals.forEach(modal => modal.classList.remove('active'));
            } else {
                this.closeSidebar();
            }
            return;
        }

        if (e.key === 'Tab') {
            this.trapFocus(e);
            return;
        }

        if (e.key === 'Enter' && this.dialog && e.target !== this.elements.dialogCancel) {
            e.preventDefault();
            this.closeDialog(true);
            return;
        }

        if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof HTMLElement
            && e.target.matches('[role="button"][tabindex], [role="checkbox"][tabindex]')) {
            e.preventDefault();
            e.target.click();
        }
    },

    // 弹窗打开时，Tab 只在最上层弹窗内循环
    trapFocus(e) {
        const modals = [...document.querySelectorAll('.modal-overlay.active')];
        const top = modals.includes(this.elements.dialogModal) ? this.elements.dialogModal : modals[modals.length - 1];
        if (!top) return;
        // a[href]，而不是 [href]：图标里的 <use href> 不是可聚焦元素
        const focusable = [...top.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
            .filter(el => !el.disabled && el.type !== 'hidden' && el.getClientRects().length > 0);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!top.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    },

    closeSidebar() {
        this.elements.sidebar.classList.remove('open');
    },

    // ==========================================
    // 主题
    // ==========================================

    // 用户选过的主题；没有选过（跟随系统）时为 null
    storedTheme() {
        return GanttTheme.stored();
    },

    applyTheme(theme) {
        document.documentElement.dataset.theme = GanttTheme.ids.includes(theme) ? theme : GanttTheme.system();
        this.updateThemeMenu();
    },

    // choice 为主题名，或 'system' 表示跟随系统设置
    setTheme(choice) {
        const theme = GanttTheme.ids.includes(choice) ? choice : null;
        try {
            if (theme) localStorage.setItem('gantt_theme', theme);
            else localStorage.removeItem('gantt_theme');
        } catch (error) {
            // 无法保存时仅在本次访问中生效
        }
        this.applyTheme(theme || GanttTheme.system());
    },

    updateThemeMenu() {
        const choice = this.storedTheme() || 'system';
        this.elements.themeMenu.querySelectorAll('[data-theme-choice]').forEach(option => {
            option.setAttribute('aria-checked', String(option.dataset.themeChoice === choice));
        });
    },

    toggleThemeMenu() {
        if (this.elements.themeMenu.hidden) this.openThemeMenu();
        else this.closeThemeMenu(true);
    },

    // 菜单在工具栏之外（不继承工具栏的配色），打开时对齐到按钮下方并保持在视口内
    openThemeMenu() {
        const { themeMenu, themeToggle } = this.elements;
        this.updateThemeMenu();
        themeMenu.hidden = false;
        const anchor = themeToggle.getBoundingClientRect();
        const width = themeMenu.offsetWidth;
        const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8));
        themeMenu.style.left = `${Math.round(left)}px`;
        themeMenu.style.top = `${Math.round(anchor.bottom + 6)}px`;
        themeToggle.setAttribute('aria-expanded', 'true');
        (themeMenu.querySelector('[aria-checked="true"]') || themeMenu.querySelector('[data-theme-choice]')).focus();
    },

    closeThemeMenu(restoreFocus = false) {
        const { themeMenu, themeToggle } = this.elements;
        if (themeMenu.hidden) return;
        themeMenu.hidden = true;
        themeToggle.setAttribute('aria-expanded', 'false');
        if (restoreFocus) themeToggle.focus();
    },

    handleThemeMenuKeydown(e) {
        const options = [...this.elements.themeMenu.querySelectorAll('[data-theme-choice]')];
        const index = options.indexOf(document.activeElement);
        const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1 }[e.key];
        if (move !== undefined) {
            e.preventDefault();
            options[(move + options.length) % options.length].focus();
        } else if (e.key === 'Tab') {
            this.closeThemeMenu();
        }
    },

    // ==========================================
    // 确认与输入对话框
    // ==========================================

    // 取代 window.confirm：返回 Promise<boolean>
    confirmDialog({ title, message = '', details = [], confirmText = '确定', cancelText = '取消', danger = false }) {
        return this.openDialog({ title, message, details, confirmText, cancelText, danger });
    },

    // 取代 window.prompt：输入 min 到 max 之间的整数，返回 Promise<number | null>
    promptNumber({ title, message = '', value, min, max, suffix = '', confirmText = '确定' }) {
        return this.openDialog({ title, message, confirmText, input: { value, min, max, suffix } });
    },

    openDialog({ title, message = '', details = [], confirmText = '确定', cancelText = '取消', danger = false, input = null }) {
        // 同一时间只有一个对话框：新的请求取消上一个
        if (this.dialog) this.closeDialog(false);

        const el = this.elements;
        el.dialogTitle.textContent = title;
        el.dialogMessage.textContent = message;
        el.dialogDetails.replaceChildren(...details.filter(Boolean).map(detail => {
            const item = document.createElement('li');
            item.textContent = typeof detail === 'string' ? detail : detail.text;
            if (detail.warning) item.className = 'dialog-warning';
            return item;
        }));
        el.dialogError.textContent = '';
        el.dialogConfirm.textContent = confirmText;
        el.dialogCancel.textContent = cancelText;
        el.dialogConfirm.className = danger ? 'btn-danger btn-solid' : 'btn-primary';
        el.dialogModal.querySelector('.modal-dialog').classList.toggle('danger', danger);
        el.dialogModal.querySelector('.dialog-icon').innerHTML = this.icon(danger ? 'warning' : 'question');
        el.dialogInputRow.hidden = !input;
        if (input) {
            el.dialogInput.value = input.value ?? '';
            el.dialogInput.min = input.min;
            el.dialogInput.max = input.max;
            el.dialogInputSuffix.textContent = input.suffix;
        }

        return new Promise(resolve => {
            this.dialog = { resolve, input, restoreFocus: document.activeElement };
            el.dialogModal.classList.add('active');
            // 破坏性操作默认聚焦“取消”，避免误按 Enter
            const target = input ? el.dialogInput : danger ? el.dialogCancel : el.dialogConfirm;
            target.focus();
            if (input) el.dialogInput.select();
        });
    },

    closeDialog(confirmed) {
        const dialog = this.dialog;
        if (!dialog) return;

        let result = confirmed;
        if (dialog.input) {
            result = null;
            if (confirmed) {
                const { min, max } = dialog.input;
                const value = Number(this.elements.dialogInput.value.trim());
                if (!Number.isInteger(value) || value < min || value > max) {
                    this.elements.dialogError.textContent = `请输入 ${min} 到 ${max} 之间的整数`;
                    this.elements.dialogInput.focus();
                    return;
                }
                result = value;
            }
        }

        this.dialog = null;
        this.elements.dialogModal.classList.remove('active');
        if (dialog.restoreFocus instanceof HTMLElement && document.contains(dialog.restoreFocus)) {
            dialog.restoreFocus.focus();
        }
        dialog.resolve(result);
    },

    // ==========================================
    // 时间轴：滚动、定位、缩放
    // ==========================================

    // 拖动表头横向平移
    initTimelineDragScroll() {
        const header = this.elements.timelineHeader;
        const viewport = this.elements.ganttViewport;
        let dragging = false;
        let startX = 0;
        let scrollStart = 0;

        header.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            dragging = true;
            startX = e.clientX;
            scrollStart = viewport.scrollLeft;
            header.setPointerCapture(e.pointerId);
            header.classList.add('dragging');
        });
        header.addEventListener('pointermove', (e) => {
            if (dragging) viewport.scrollLeft = scrollStart + startX - e.clientX;
        });
        const stop = () => {
            dragging = false;
            header.classList.remove('dragging');
        };
        header.addEventListener('pointerup', stop);
        header.addEventListener('pointercancel', stop);
    },

    // 滚动事件合并到每帧处理一次
    handleTimelineScroll() {
        if (this.scrollFrame) return;
        this.scrollFrame = requestAnimationFrame(() => {
            this.scrollFrame = null;
            const scrollLeft = this.elements.ganttViewport.scrollLeft;
            // 用户滚动后记住左边缘对应的日期，之后重新渲染或切换日/周/月时保持在该日期。
            // 渲染时由程序设置的位置不记录：内容比窗口窄时位置会被截断，不代表用户想看的日期。
            if (scrollLeft !== this.positionedScrollLeft && this.timeline.range) {
                this.timelineAnchor = this.cellsToDate(scrollLeft / this.timeline.cellWidth, this.timeline.range);
            }
            this.hideTooltip();
            this.updateTimelineChrome();
        });
    },

    // 左侧任务列的宽度随屏幕宽度变化（见样式表中的 --info-w）
    measureTimeline() {
        const corner = this.elements.ganttHeader.firstElementChild;
        this.timeline.infoWidth = corner ? corner.offsetWidth : 0;
    },

    // 滚动或缩放后更新随位置变化的部分：视野外提示、条内标签、左列阴影。
    // 只比较渲染时缓存的数值，状态变化时才写入 DOM。
    updateTimelineChrome() {
        const viewport = this.elements.ganttViewport;
        const { cellWidth, infoWidth, rows } = this.timeline;
        const scrollLeft = viewport.scrollLeft;
        const viewStart = scrollLeft / cellWidth;
        const viewEnd = (scrollLeft + viewport.clientWidth - infoWidth) / cellWidth;

        viewport.classList.toggle('scrolled-x', scrollLeft > 0);
        for (const row of rows) {
            const leftVisible = row.end <= viewStart;
            const rightVisible = row.start >= viewEnd;
            // 任务条的起点在视野左侧之外时，标签移到可见部分的开头
            const shift = Math.round(Math.max(0, Math.min(viewStart, row.end) - row.start) * cellWidth);
            const labeled = row.span * cellWidth - shift >= 68;
            if (shift !== row.shift) {
                row.shift = shift;
                row.bar.style.setProperty('--label-shift', `${shift}px`);
            }
            if (leftVisible !== row.leftVisible) {
                row.leftVisible = leftVisible;
                row.hintLeft.classList.toggle('visible', leftVisible);
            }
            if (rightVisible !== row.rightVisible) {
                row.rightVisible = rightVisible;
                row.hintRight.classList.toggle('visible', rightVisible);
            }
            if (labeled !== row.labeled) {
                row.labeled = labeled;
                row.bar.classList.toggle('has-label', labeled);
            }
        }
    },

    // 把时间范围写入画布的 CSS 变量；表头、网格、今日线和任务条的尺寸都由它们决定
    applyTimelineMetrics(timeRange) {
        const canvas = this.elements.ganttCanvas;
        const cellWidth = this.getCellWidth(timeRange.viewMode);
        const first = timeRange.dates[0]?.date;
        // 日视图的今日线按当前时刻落在当天之内；周、月视图按日期
        const now = timeRange.viewMode === 'day' ? new Date() : timeRange.today;

        canvas.dataset.scale = timeRange.viewMode;
        canvas.classList.toggle('compact', cellWidth < 30);
        canvas.style.setProperty('--cell-w', `${cellWidth}px`);
        canvas.style.setProperty('--cells', String(timeRange.dates.length));
        canvas.style.setProperty('--today-pos', String(this.dateToCells(now, timeRange)));
        // 周末底纹每 7 格重复一次，从第一个周六开始
        canvas.style.setProperty('--weekend-offset', String(first ? (6 - first.getDay() + 7) % 7 : 0));

        this.timeline.range = timeRange;
        this.timeline.cellWidth = cellWidth;
        this.measureTimeline();
    },

    // 渲染后设置时间轴的水平位置。首次显示或切换到另一个项目/汇总视图时定位到今天
    // （时间轴从最早的任务开始，可能早于今天数月）；其余情况保持用户正在查看的日期。
    positionTimeline(timeRange) {
        const viewport = this.elements.ganttViewport;
        const cellWidth = this.timeline.cellWidth;
        const context = AppState.isSummaryView ? 'summary' : `project:${AppState.currentProjectId}`;
        let cells;
        if (this.timelineContext !== context || !this.timelineAnchor) {
            // 今天之前留出少量空间：日视图 3 天，周、月视图 1 格
            const lead = timeRange.viewMode === 'day' ? 3 : 1;
            cells = Math.max(0, Math.floor(this.dateToCells(timeRange.today, timeRange)) - lead);
            this.timelineAnchor = this.cellsToDate(cells, timeRange);
            if (this.timelineContext !== context) viewport.scrollTop = 0;
            this.timelineContext = context;
        } else {
            cells = this.dateToCells(this.timelineAnchor, timeRange);
        }
        this.cancelScrollAnimation();
        viewport.scrollLeft = Math.max(0, Math.round(cells * cellWidth));
        this.positionedScrollLeft = viewport.scrollLeft;
        this.updateTimelineChrome();
    },

    // 把某一行的任务条滚动到可见区域内（起点前留一格）
    scrollToBar(row, smooth = true) {
        const metrics = this.timeline.rows.find(item => item.element === row);
        if (!metrics) return;
        const viewport = this.elements.ganttViewport;
        const target = Math.max(0, Math.round((metrics.start - 1) * this.timeline.cellWidth));
        const from = viewport.scrollLeft;
        this.cancelScrollAnimation();
        if (!smooth || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            viewport.scrollLeft = target;
            return;
        }
        // 自行控制动画而不用浏览器的平滑滚动：之后的定位（如点击“今天”）可以立即取消它
        const duration = 260;
        const startedAt = performance.now();
        const step = (now) => {
            const progress = Math.min(1, (now - startedAt) / duration);
            viewport.scrollLeft = from + (target - from) * (1 - (1 - progress) ** 3);
            this.scrollAnimation = progress < 1 ? requestAnimationFrame(step) : null;
        };
        this.scrollAnimation = requestAnimationFrame(step);
    },

    cancelScrollAnimation() {
        if (this.scrollAnimation) cancelAnimationFrame(this.scrollAnimation);
        this.scrollAnimation = null;
    },

    // 缩放（仅日视图）：在表头上滚动滚轮，或在图上按住 Ctrl / ⌘ 滚动（触控板双指捏合）
    handleZoomWheel(e) {
        if (AppState.viewMode !== 'day') return;
        const pinch = e.ctrlKey || e.metaKey;
        const overHeader = Boolean(e.target.closest?.('.gantt-header'));
        // 表头上以横向为主的滚动（触控板左右滑动）交给浏览器正常滚动
        if (!pinch && !(overHeader && Math.abs(e.deltaY) > Math.abs(e.deltaX))) return;

        e.preventDefault();
        this.pendingZoomSteps = (this.pendingZoomSteps || 0) + (e.deltaY > 0 ? -1 : 1);
        this.zoomPointerX = e.clientX;
        // 同一帧内的多次滚轮事件合并为一次缩放
        if (!this.zoomFrame) this.zoomFrame = requestAnimationFrame(() => this.applyZoom());
    },

    // 缩放只修改 --cell-w：所有元素的尺寸由 CSS 计算，不重建任何节点。
    // 以鼠标所在的日期为中心，缩放后该日期仍在鼠标下方。
    applyZoom() {
        this.zoomFrame = null;
        const steps = Math.max(-3, Math.min(3, this.pendingZoomSteps || 0));
        this.pendingZoomSteps = 0;
        const zoom = AppState.zoomLevel || 1;
        const next = Math.max(0.5, Math.min(3, Math.round((zoom + steps * 0.1) * 10) / 10));
        if (next === zoom || !this.timeline.range || AppState.viewMode !== 'day') return;

        const viewport = this.elements.ganttViewport;
        const canvas = this.elements.ganttCanvas;
        const oldWidth = this.timeline.cellWidth;
        const pointerOffset = Math.max(0, this.zoomPointerX - viewport.getBoundingClientRect().left - this.timeline.infoWidth);
        const cellsAtPointer = (viewport.scrollLeft + pointerOffset) / oldWidth;

        AppState.zoomLevel = next;
        const cellWidth = this.getCellWidth('day');
        this.timeline.cellWidth = cellWidth;
        canvas.style.setProperty('--cell-w', `${cellWidth}px`);
        canvas.classList.toggle('compact', cellWidth < 30);

        this.cancelScrollAnimation();
        viewport.scrollLeft = Math.max(0, Math.round(cellsAtPointer * cellWidth - pointerOffset));
        this.positionedScrollLeft = viewport.scrollLeft;
        this.timelineAnchor = this.cellsToDate(viewport.scrollLeft / cellWidth, this.timeline.range);
        this.hideTooltip();
        this.updateTimelineChrome();
    },

    // ==========================================
    // 渲染方法
    // ==========================================

    render() {
        this.renderProjectList();
        this.elements.summaryViewEntry.classList.toggle('active', AppState.isSummaryView);
        this.renderMainView();
    },

    // 根据是否为汇总视图渲染主区域
    renderMainView() {
        this.hideTooltip();
        if (AppState.isSummaryView) {
            this.renderSummaryView();
        } else {
            this.renderGantt();
        }
    },

    renderProjectList() {
        const { projects } = AppState.data;

        if (projects.length === 0) {
            this.elements.projectList.innerHTML = '<li class="no-projects">暂无项目</li>';
            return;
        }

        this.elements.projectList.innerHTML = projects.map(project => {
            const tasks = project.tasks || [];
            const open = tasks.filter(task => !this.isTaskCompleted(task)).length;
            return `
            <li class="project-item ${project.id === AppState.currentProjectId ? 'active' : ''}"
                role="button" tabindex="0"
                data-project-id="${this.escapeHtml(project.id)}">
                ${this.icon('project', 'project-icon')}
                <span class="project-name">${this.escapeHtml(project.name)}</span>
                <span class="project-count" title="未完成 ${open} 个，共 ${tasks.length} 个任务">${open}</span>
                <button class="btn-icon project-menu" title="编辑项目" aria-label="${this.escapeHtml(`编辑项目：${project.name}`)}">${this.icon('edit')}</button>
            </li>`;
        }).join('');
    },

    // 显示甘特图或空状态
    showEmptyState(title, text, canCreateProject) {
        this.elements.emptyTitle.textContent = title;
        this.elements.emptyText.textContent = text;
        this.elements.emptyAddProject.hidden = !canCreateProject;
        this.elements.emptyState.hidden = false;
        this.elements.ganttCard.hidden = true;
        this.timeline.rows = [];
    },

    showChart() {
        this.elements.emptyState.hidden = true;
        this.elements.ganttCard.hidden = false;
    },

    renderGantt() {
        const project = AppState.getCurrentProject();

        if (!project) {
            this.showEmptyState('开始管理你的项目', '创建一个新项目或选择现有项目来查看甘特图', true);
            this.elements.addTaskBtn.disabled = true;
            this.elements.currentProjectName.textContent = '选择一个项目';
            return;
        }

        this.showChart();
        this.elements.addTaskBtn.disabled = false;
        this.elements.currentProjectName.textContent = project.name;

        // 排序任务：未完成任务按截止时间排序在前，已完成任务在后
        const sortedTasks = [...(project.tasks || [])].sort((a, b) => {
            const aCompleted = this.isTaskCompleted(a);
            const bCompleted = this.isTaskCompleted(b);

            // 已完成的排在后面
            if (aCompleted !== bCompleted) {
                return aCompleted ? 1 : -1;
            }

            // 同类任务按截止时间排序（早的在前）
            return DateUtils.parse(a.endDate) - DateUtils.parse(b.endDate);
        });

        this.renderChart(sortedTasks, { summary: false });
    },

    // 表头与任务行。项目视图和汇总视图共用，区别只在每行左侧显示的内容和点击后的行为。
    renderChart(tasks, { summary }) {
        const timeRange = this.calculateTimeRange(tasks);
        this.applyTimelineMetrics(timeRange);
        this.renderTimelineHeader(timeRange);

        if (tasks.length === 0) {
            this.elements.ganttTasks.innerHTML = '<div class="gantt-empty-tasks">暂无任务，点击“添加任务”开始</div>';
            this.timeline.rows = [];
        } else {
            this.elements.ganttTasks.innerHTML = tasks.map(task => this.renderTaskRow(task, timeRange, summary)).join('');
            // 缓存每行任务条的位置（以单元格为单位），滚动和缩放时不再读取 DOM
            this.timeline.rows = [...this.elements.ganttTasks.children].map(element => {
                const bar = element.querySelector('.gantt-bar');
                const start = Number(bar.dataset.start);
                const span = Number(bar.dataset.span);
                return {
                    element, bar, start, span, end: start + span,
                    hintLeft: element.querySelector('.bar-hint-left'),
                    hintRight: element.querySelector('.bar-hint-right'),
                    leftVisible: false, rightVisible: false, labeled: false, shift: 0
                };
            });
        }

        this.positionTimeline(timeRange);
    },

    calculateTimeRange(tasks) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        let startDate = new Date(today);
        let endDate = new Date(today);

        // 根据视图模式调整默认显示范围
        const viewMode = AppState.viewMode;

        if (viewMode === 'day') {
            // 日视图：显示任务的完整范围 + 前后缓冲
            if (tasks && tasks.length > 0) {
                const dates = tasks.flatMap(t => [DateUtils.parse(t.startDate), DateUtils.parse(t.endDate)]);
                const minDate = new Date(Math.min(...dates));
                const maxDate = new Date(Math.max(...dates));

                // 起始日期：取今天和最早任务日期中较早的，再往前7天
                startDate = new Date(Math.min(today.getTime(), minDate.getTime()));
                startDate.setDate(startDate.getDate() - 7);

                // 结束日期：取今天和最晚任务日期中较晚的，再往后14天
                endDate = new Date(Math.max(today.getTime(), maxDate.getTime()));
                endDate.setDate(endDate.getDate() + 14);
            } else {
                // 无任务：当前日期的前三天和后三天
                startDate.setDate(startDate.getDate() - 3);
                endDate.setDate(endDate.getDate() + 7);
            }
        } else if (viewMode === 'week') {
            endDate.setDate(endDate.getDate() + 90); // 显示约3个月

            if (tasks && tasks.length > 0) {
                const dates = tasks.flatMap(t => [DateUtils.parse(t.startDate), DateUtils.parse(t.endDate)]);
                const minDate = new Date(Math.min(...dates));
                const maxDate = new Date(Math.max(...dates));

                // 向前扩展7天，向后扩展14天
                startDate = new Date(Math.min(today, minDate));
                startDate.setDate(startDate.getDate() - 7);

                endDate = new Date(Math.max(endDate, maxDate));
                endDate.setDate(endDate.getDate() + 14);
            }
        } else if (viewMode === 'month') {
            endDate.setMonth(endDate.getMonth() + 6); // 显示6个月

            if (tasks && tasks.length > 0) {
                const dates = tasks.flatMap(t => [DateUtils.parse(t.startDate), DateUtils.parse(t.endDate)]);
                const minDate = new Date(Math.min(...dates));
                const maxDate = new Date(Math.max(...dates));

                // 向前扩展7天，向后扩展14天
                startDate = new Date(Math.min(today, minDate));
                startDate.setDate(startDate.getDate() - 7);

                endDate = new Date(Math.max(endDate, maxDate));
                endDate.setDate(endDate.getDate() + 14);
            }
        }

        // 单元格从本地午夜开始，才能与"今天"及任务日期按日对齐
        startDate.setHours(0, 0, 0, 0);

        // 根据视图模式构建日期数组
        const dates = [];
        const current = new Date(startDate);

        if (viewMode === 'day') {
            // 每天一个单元格
            while (current <= endDate) {
                dates.push({ date: new Date(current), type: 'day' });
                current.setDate(current.getDate() + 1);
            }
        } else if (viewMode === 'week') {
            // 找到第一个周一
            while (current.getDay() !== 1 && current <= endDate) {
                current.setDate(current.getDate() + 1);
            }
            // 每周一个单元格
            while (current <= endDate) {
                dates.push({ date: new Date(current), type: 'week' });
                current.setDate(current.getDate() + 7);
            }
        } else if (viewMode === 'month') {
            // 每月一个单元格
            current.setDate(1); // 移到月初
            while (current <= endDate) {
                dates.push({ date: new Date(current), type: 'month' });
                current.setMonth(current.getMonth() + 1);
            }
        }

        return { startDate, endDate, dates, today, viewMode };
    },

    renderTimelineHeader(timeRange) {
        const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
        const { viewMode, dates } = timeRange;

        // 上层分组：日、周视图按年月，月视图按年
        const groups = [];
        for (const { date } of dates) {
            const label = viewMode === 'month' ? `${date.getFullYear()}年` : `${date.getFullYear()}年${date.getMonth() + 1}月`;
            const last = groups[groups.length - 1];
            if (last && last.label === label) last.span++;
            else groups.push({ label, span: 1 });
        }
        const groupsHtml = groups.map(group =>
            `<div class="timeline-group" style="--span: ${group.span};"><span>${group.label}</span></div>`
        ).join('');

        const cellsHtml = dates.map(item => {
            const date = item.date;
            let name = '';
            let label;
            if (item.type === 'day') {
                name = dayNames[date.getDay()];
                label = `${date.getDate()}`;
            } else if (item.type === 'week') {
                name = `第${this.getWeekNumber(date)}周`;
                label = `${date.getMonth() + 1}/${date.getDate()}`;
            } else {
                label = `${date.getMonth() + 1}月`;
            }
            const classes = ['timeline-cell'];
            if (this.isTodayCell(item, timeRange.today)) classes.push('today');
            if (item.type === 'day' && (date.getDay() === 0 || date.getDay() === 6)) classes.push('weekend');
            return `<div class="${classes.join(' ')}">${name ? `<span class="day-name">${name}</span>` : ''}<span class="day-num">${label}</span></div>`;
        }).join('');

        this.elements.timelineHeader.innerHTML = `
            <div class="timeline-groups">${groupsHtml}</div>
            <div class="timeline-cells">${cellsHtml}</div>
            <div class="timeline-today-marker"></div>
        `;
    },

    // 单元格宽度；缩放仅作用于日视图
    getCellWidth(viewMode) {
        const baseCellWidth = { day: 40, week: 72, month: 96 }[viewMode] || 40;
        return viewMode === 'day' ? baseCellWidth * (AppState.zoomLevel || 1) : baseCellWidth;
    },

    // 今天是否落在该单元格（日、周、月）内
    isTodayCell(item, today) {
        const date = item.date;
        if (item.type === 'week') {
            const weekEnd = new Date(date);
            weekEnd.setDate(weekEnd.getDate() + 6);
            return today >= date && today <= weekEnd;
        }
        if (item.type === 'month') {
            return today.getFullYear() === date.getFullYear() && today.getMonth() === date.getMonth();
        }
        return date.getTime() === today.getTime();
    },

    // 任务条的位置和长度，以单元格为单位：从开始日期的左边缘到结束日期的右边缘。
    // 以第一个表头单元格为原点（周视图的第一格是周一，月视图的第一格是月初）。
    barCells(task, timeRange) {
        if (!timeRange.dates[0]) return { start: 0, span: 0 };
        const startDay = DateUtils.startOfDay(task.startDate);
        const endDay = DateUtils.startOfDay(task.endDate);
        const endDayCells = timeRange.viewMode === 'month' ? 1 / DateUtils.daysInMonth(endDay)
            : timeRange.viewMode === 'week' ? 1 / 7 : 1;
        const start = this.dateToCells(startDay, timeRange);
        const span = this.dateToCells(endDay, timeRange) + endDayCells - start;
        if (!Number.isFinite(start) || !Number.isFinite(span)) return { start: 0, span: 0 };
        return { start: Math.max(0, start), span: Math.max(0, span) };
    },

    // 日期在时间轴上的位置：距第一个表头单元格左边缘多少个单元格（可为小数）
    dateToCells(date, timeRange) {
        const origin = timeRange.dates[0]?.date;
        if (!origin) return 0;
        const day = DateUtils.startOfDay(date);
        const dayFraction = Math.min(1, Math.max(0, (date - day) / 86400000));
        if (timeRange.viewMode === 'month') {
            const months = (day.getFullYear() - origin.getFullYear()) * 12 + day.getMonth() - origin.getMonth();
            return months + (day.getDate() - 1 + dayFraction) / DateUtils.daysInMonth(day);
        }
        const daysPerCell = timeRange.viewMode === 'week' ? 7 : 1;
        return (DateUtils.daysBetween(origin, day) + dayFraction) / daysPerCell;
    },

    // dateToCells 的逆运算
    cellsToDate(cells, timeRange) {
        const origin = timeRange.dates[0]?.date;
        if (!origin) return new Date(timeRange.today);
        let date;
        let days;
        if (timeRange.viewMode === 'month') {
            const months = Math.floor(cells);
            date = new Date(origin.getFullYear(), origin.getMonth() + months, 1);
            days = (cells - months) * DateUtils.daysInMonth(date);
        } else {
            date = new Date(origin);
            days = cells * (timeRange.viewMode === 'week' ? 7 : 1);
        }
        date.setDate(date.getDate() + Math.floor(days));
        date.setTime(date.getTime() + (days - Math.floor(days)) * 86400000);
        return date;
    },

    // M/D；不在今年时带上年份
    formatDay(date, today = new Date()) {
        const day = `${date.getMonth() + 1}/${date.getDate()}`;
        return date.getFullYear() === today.getFullYear() ? day : `${date.getFullYear()}/${day}`;
    },

    // 左侧列表中的日期范围
    formatDateRange(task) {
        const start = DateUtils.parse(task.startDate);
        const end = DateUtils.parse(task.endDate);
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return '';
        return start.toDateString() === end.toDateString()
            ? this.formatDay(start)
            : `${this.formatDay(start)} – ${this.formatDay(end)}`;
    },

    // 提示框中的时间：同一天只显示一次日期，并注明跨越的天数
    formatTaskTime(task) {
        const start = DateUtils.parse(task.startDate);
        const end = DateUtils.parse(task.endDate);
        const pad = n => String(n).padStart(2, '0');
        const time = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        if (start.toDateString() === end.toDateString()) {
            return `${this.formatDay(start)} ${time(start)} – ${time(end)}`;
        }
        const days = DateUtils.daysBetween(start, end) + 1;
        return `${this.formatDay(start)} ${time(start)} – ${this.formatDay(end)} ${time(end)} · 共 ${days} 天`;
    },

    // 未完成任务距截止日期的状态：已过期、今天到期、一周内到期；其余不显示
    dueStatus(task, today) {
        if (this.isTaskCompleted(task)) return null;
        const end = DateUtils.parse(task.endDate);
        if (!Number.isFinite(end.getTime())) return null;
        const days = DateUtils.daysBetween(today, end);
        if (days < 0) return { className: 'due-overdue', text: `已过期 ${-days} 天` };
        if (days === 0) return { className: 'due-today', text: '今天到期' };
        if (days <= 7) return { className: 'due-soon', text: `剩 ${days} 天` };
        return null;
    },

    // 任务条颜色较浅时，条内文字改用深色
    isLightColor(hex) {
        const channel = offset => {
            const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
            return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.5;
    },

    isTaskCompleted(task) {
        // 兼容旧数据：progress === 100 也视为已完成
        return task.completed === true || task.progress === 100;
    },

    // ISO 8601 周数：每周从周一开始，包含当年第一个周四的那一周为第 1 周
    getWeekNumber(date) {
        const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
        day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
        const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
        return Math.ceil(((day - yearStart) / 86400000 + 1) / 7);
    },

    renderTaskRow(task, timeRange, summary) {
        const { start, span } = this.barCells(task, timeRange);
        const isCompleted = this.isTaskCompleted(task);
        const color = this.safeColor(task.color);
        const name = this.escapeHtml(task.name);
        const taskId = this.escapeHtml(task.id);
        const due = this.dueStatus(task, timeRange.today);
        const recurrence = Number(task.recurrence) > 0 ? Number(task.recurrence) : 0;
        const startDate = DateUtils.parse(task.startDate);
        const endDate = DateUtils.parse(task.endDate);
        const hintLabel = date => Number.isFinite(date.getTime()) ? this.formatDay(date, timeRange.today) : '';

        const checkbox = summary ? '' : `
                    <div class="task-checkbox ${isCompleted ? 'checked' : ''}"
                         role="checkbox" aria-checked="${isCompleted}" tabindex="0"
                         aria-label="${this.escapeHtml(`完成任务：${task.name}`)}"
                         data-task-id="${taskId}">${this.icon('check')}</div>`;
        const meta = [
            summary ? `<span class="task-project" title="所属项目">${this.escapeHtml(task.projectName)}</span>` : '',
            `<span class="task-dates">${this.formatDateRange(task)}</span>`,
            recurrence ? `<span title="每 ${recurrence} 天重复">${this.icon('repeat')}</span>` : '',
            task.reminder?.enabled ? `<span title="已开启到期提醒">${this.icon('bell')}</span>` : ''
        ].join('');

        return `
            <div class="gantt-task-row" data-task-id="${taskId}"${summary ? ` data-project-id="${this.escapeHtml(task.projectId)}"` : ''}>
                <div class="task-info">${checkbox}
                    <div class="task-text">
                        <span class="task-name ${isCompleted ? 'completed' : ''}" role="button" tabindex="0">${name}</span>
                        <span class="task-meta">${meta}</span>
                    </div>
                    ${due ? `<span class="task-due ${due.className}">${due.text}</span>` : ''}
                </div>
                <div class="task-track">
                    <button type="button" class="bar-hint bar-hint-left" aria-label="${this.escapeHtml(`滚动到任务：${task.name}`)}">${this.icon('chevron-left')}<span>${hintLabel(endDate)}</span></button>
                    <div class="gantt-bar ${isCompleted ? 'completed' : ''} ${this.isLightColor(color) ? 'on-light' : ''}"
                         style="--start: ${start}; --span: ${span}; --bar-color: ${color}; background-color: ${color};"
                         data-task-id="${taskId}" data-start="${start}" data-span="${span}"
                         data-tooltip-title="${name}"
                         data-tooltip-time="${this.escapeHtml(this.formatTaskTime(task))}"
                         data-tooltip-project="${summary ? this.escapeHtml(task.projectName) : ''}"
                         data-tooltip-notes="${this.escapeHtml(task.notes?.trim() || '')}"><span class="gantt-bar-label">${name}</span></div>
                    <button type="button" class="bar-hint bar-hint-right" aria-label="${this.escapeHtml(`滚动到任务：${task.name}`)}"><span>${hintLabel(startDate)}</span>${this.icon('chevron-right')}</button>
                </div>
            </div>
        `;
    },

    // 任务区的点击：勾选、视野外提示、汇总视图跳转、打开编辑
    handleTaskAreaClick(e) {
        const row = e.target.closest('.gantt-task-row');
        if (!row) return;
        this.hideTooltip();

        if (e.target.closest('.bar-hint')) {
            this.scrollToBar(row);
        } else if (e.target.closest('.task-checkbox')) {
            this.toggleTaskComplete(row.dataset.taskId);
        } else if (row.dataset.projectId) {
            // 汇总视图：点击整行跳转到任务所属的项目
            this.navigateToTask(row.dataset.projectId, row.dataset.taskId);
        } else if (e.target.closest('.task-name, .gantt-bar')) {
            this.openTaskModal(row.dataset.taskId);
        }
    },

    // ==========================================
    // Tooltip 功能
    // ==========================================

    handleBarPointerOver(e) {
        const bar = e.target.closest?.('.gantt-bar');
        if (!bar || bar === this.tooltipBar) return;
        this.tooltipBar = bar;

        const tooltip = this.elements.tooltip;
        tooltip.querySelector('.tooltip-title').textContent = bar.dataset.tooltipTitle || '';
        tooltip.querySelector('.tooltip-time').textContent = bar.dataset.tooltipTime || '';
        tooltip.querySelector('.tooltip-project').textContent = bar.dataset.tooltipProject || '';
        tooltip.querySelector('.tooltip-notes').textContent = bar.dataset.tooltipNotes || '';

        // 先读取尺寸，再一次性写入位置：位于任务条下方、指针附近；下方放不下时翻到上方
        const rect = bar.getBoundingClientRect();
        const width = tooltip.offsetWidth;
        const height = tooltip.offsetHeight;
        const margin = 8;
        const left = Math.max(margin, Math.min(window.innerWidth - width - margin, e.clientX - width / 2));
        const below = rect.bottom + margin;
        const top = below + height > window.innerHeight - margin ? Math.max(margin, rect.top - height - margin) : below;
        tooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
        tooltip.classList.add('visible');
    },

    handleBarPointerOut(e) {
        if (this.tooltipBar && !this.tooltipBar.contains(e.relatedTarget)) this.hideTooltip();
    },

    hideTooltip() {
        if (!this.tooltipBar) return;
        this.tooltipBar = null;
        this.elements.tooltip.classList.remove('visible');
    },

    // ==========================================
    // 项目操作
    // ==========================================

    selectProject(projectId) {
        AppState.currentProjectId = projectId;
        AppState.isSummaryView = false;
        this.render();
        // 移动端选择后收起侧边栏
        this.closeSidebar();
    },

    openProjectModal(projectId = null) {
        const modal = this.elements.projectModal;

        if (projectId) {
            const project = AppState.data.projects.find(p => p.id === projectId);
            if (project) {
                this.elements.projectModalTitle.textContent = '编辑项目';
                this.elements.projectName.value = project.name;
                this.elements.projectId.value = project.id;
                this.elements.deleteProject.hidden = false;
            }
        } else {
            this.elements.projectModalTitle.textContent = '新建项目';
            this.elements.projectForm.reset();
            this.elements.projectId.value = '';
            this.elements.deleteProject.hidden = true;
        }

        modal.classList.add('active');
        this.elements.projectName.focus();
    },

    closeProjectModal() {
        this.elements.projectModal.classList.remove('active');
    },

    saveProject() {
        const name = this.elements.projectName.value.trim();
        const id = this.elements.projectId.value;

        if (!name) {
            this.showToast('请输入项目名称', 'warning');
            return;
        }

        if (id) {
            // 编辑现有项目
            const project = AppState.data.projects.find(p => p.id === id);
            if (project) {
                project.name = name;
                this.showToast('项目已更新', 'success');
            }
        } else {
            // 创建新项目
            const newProject = {
                id: DataStore.generateId(),
                name: name,
                tasks: [],
                createdAt: Date.now()
            };
            AppState.data.projects.push(newProject);
            // 打开新建的项目（从汇总视图创建时也切换到项目视图）
            AppState.currentProjectId = newProject.id;
            AppState.isSummaryView = false;

            this.showToast('项目已创建', 'success');
        }

        AppState.save();


        this.closeProjectModal();
        this.render();

    },

    async deleteProject() {
        const id = this.elements.projectId.value;
        const project = AppState.data.projects.find(p => p.id === id);
        if (!project) return;
        const profile = AppState.profile;

        const taskCount = (project.tasks || []).length;
        const confirmed = await this.confirmDialog({
            title: `删除项目“${project.name}”？`,
            message: taskCount > 0 ? `项目中的 ${taskCount} 个任务会一并删除，此操作无法撤销。` : '此操作无法撤销。',
            confirmText: '删除项目',
            danger: true
        });
        // 等待确认期间档案可能已切换，或项目已在其他标签页被删除
        if (!confirmed || AppState.profile !== profile || !AppState.data.projects.some(p => p.id === id)) return;

        AppState.data.projects = AppState.data.projects.filter(p => p.id !== id);

        if (AppState.currentProjectId === id) {
            AppState.currentProjectId = AppState.data.projects[0]?.id || null;
        }

        AppState.save();
        this.closeProjectModal();
        this.render();
        this.showToast('项目已删除', 'success');
    },

    // ==========================================
    // 任务操作
    // ==========================================

    // 选中颜色：预设色高亮对应的色块，其余颜色显示在“自定义”按钮上
    setTaskColor(color) {
        const value = this.safeColor(color);
        this.elements.taskColorValue.value = value;
        let isPreset = false;
        this.elements.colorPicker.querySelectorAll('.color-option').forEach(btn => {
            const active = btn.dataset.color === value;
            btn.classList.toggle('active', active);
            if (active) isPreset = true;
        });
        const custom = this.elements.customColorBtn;
        custom.classList.toggle('active', !isPreset);
        if (isPreset) {
            custom.style.removeProperty('--custom-color');
        } else {
            custom.style.setProperty('--custom-color', value);
            this.elements.customColorPicker.value = value;
        }
    },

    openTaskModal(taskId = null) {
        const modal = this.elements.taskModal;
        const project = AppState.getCurrentProject();

        if (!project) {
            this.showToast('请先选择一个项目', 'warning');
            return;
        }

        // 载入提醒设置与任务重复；新任务使用默认值
        const loadReminderSettings = (reminder, recurrence) => {
            const enabled = Boolean(reminder?.enabled);
            const timing = Array.isArray(reminder?.timing) ? reminder.timing : [1];
            this.elements.reminderEnabled.checked = enabled;
            this.elements.reminderSettings.hidden = !enabled;
            this.elements.reminderBrowser.checked = reminder?.methods?.browser ?? true;
            this.elements.reminderEmail.checked = reminder?.methods?.email ?? false;

            // 提醒时间
            this.elements.remind0.checked = timing.includes(0);
            this.elements.remind1.checked = timing.includes(1);
            this.elements.remind3.checked = timing.includes(3);
            this.elements.remind7.checked = timing.includes(7);

            // 检查是否有自定义时间
            const customTiming = timing.find(t => ![0, 1, 3, 7].includes(t));
            this.elements.remindCustom.checked = !!customTiming;
            this.elements.remindCustomDays.value = customTiming || 14;

            // 任务重复
            const standardRecurrences = [0, 1, 7, 14, 30, 90, 180, 365];
            const rec = Number(recurrence) || 0;
            const isCustom = !standardRecurrences.includes(rec);
            this.elements.taskRecurrence.value = isCustom ? 'custom' : String(rec);
            this.elements.recurrenceCustomRow.hidden = !isCustom;
            this.elements.recurrenceCustomDays.value = isCustom ? rec : 14;
        };

        const task = taskId ? project.tasks.find(t => t.id === taskId) : null;
        if (taskId && !task) return;

        if (task) {
            this.elements.modalTitle.textContent = '编辑任务';
            this.elements.taskName.value = task.name;
            // datetime-local 输入框不接受带时区的 ISO 值（旧版周期任务曾这样保存），统一转换为本地时间
            this.elements.startDate.value = DateUtils.toInputValue(task.startDate);
            this.elements.endDate.value = DateUtils.toInputValue(task.endDate);
            this.elements.taskNotes.value = task.notes || '';
            this.elements.taskId.value = task.id;
            this.setTaskColor(task.color);
            loadReminderSettings(task.reminder, task.recurrence);
        } else {
            this.elements.modalTitle.textContent = '添加任务';
            this.elements.taskForm.reset();
            // 设置默认日期时间（datetime-local格式: YYYY-MM-DDTHH:mm）
            this.elements.startDate.value = DateUtils.toInputValue(new Date());
            this.elements.endDate.value = DateUtils.toInputValue(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
            this.elements.taskId.value = '';
            // 生成随机颜色（避免与现有任务重复）
            this.setTaskColor(this.generateRandomColor());
            loadReminderSettings(null, 0);
        }

        this.elements.deleteTask.hidden = !task;
        // 结束时间不早于开始时间；上一次打开时留下的限制不能带到这次
        this.elements.endDate.min = this.elements.startDate.value;
        this.elements.reminderBrowserHint.textContent = Reminders.permissionHint();
        modal.classList.add('active');
        this.elements.taskName.focus();
    },

    closeTaskModal() {
        this.elements.taskModal.classList.remove('active');
    },

    saveTask() {
        const project = AppState.getCurrentProject();
        if (!project) return;

        const name = this.elements.taskName.value.trim();
        const startDate = this.elements.startDate.value;
        const endDate = this.elements.endDate.value;

        const notes = this.elements.taskNotes.value.trim();
        const color = this.elements.taskColorValue.value;
        const id = this.elements.taskId.value;

        // 收集提醒设置（移除repeat，现在是独立的任务重复功能）
        const reminder = {
            enabled: this.elements.reminderEnabled.checked,
            methods: {
                browser: this.elements.reminderBrowser.checked,
                email: this.elements.reminderEmail.checked
            },
            timing: []
        };

        // 收集提醒时间（多选）
        if (this.elements.remind0.checked) reminder.timing.push(0);
        if (this.elements.remind1.checked) reminder.timing.push(1);
        if (this.elements.remind3.checked) reminder.timing.push(3);
        if (this.elements.remind7.checked) reminder.timing.push(7);
        if (this.elements.remindCustom.checked) {
            const days = this.parseDayCount(this.elements.remindCustomDays.value);
            if (days === null) {
                this.showToast('自定义提醒天数须为 1 到 365 之间的整数', 'warning');
                this.elements.remindCustomDays.focus();
                return;
            }
            if (!reminder.timing.includes(days)) reminder.timing.push(days);
        }

        // 任务重复（循环任务）
        const customRecurrence = this.elements.taskRecurrence.value === 'custom';
        const recurrence = customRecurrence
            ? this.parseDayCount(this.elements.recurrenceCustomDays.value)
            : parseInt(this.elements.taskRecurrence.value) || 0;
        if (recurrence === null) {
            this.showToast('自定义重复周期须为 1 到 365 之间的整数', 'warning');
            this.elements.recurrenceCustomDays.focus();
            return;
        }

        if (!name) {
            this.showToast('请输入任务名称', 'warning');
            return;
        }

        const start = DateUtils.parse(startDate);
        const end = DateUtils.parse(endDate);
        if (!startDate || !endDate || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
            this.showToast('请选择日期', 'warning');
            return;
        }

        if (start > end) {
            this.showToast('结束日期不能早于开始日期', 'warning');
            return;
        }

        // 勾选浏览器通知时，在这次点击中请求权限（浏览器要求由用户操作触发）
        if (reminder.enabled && reminder.methods.browser) Reminders.requestPermission();

        if (id) {
            // 编辑现有任务
            const task = project.tasks.find(t => t.id === id);
            if (task) {
                Object.assign(task, { name, startDate, endDate, notes, color, reminder, recurrence });
                this.showToast('任务已更新', 'success');
            }
        } else {
            // 创建新任务
            project.tasks.push({
                id: DataStore.generateId(),
                name,
                startDate,
                endDate,
                completed: false,
                notes,
                color,
                reminder,
                recurrence,
                createdAt: Date.now()
            });
            this.showToast('任务已创建', 'success');
        }

        AppState.save();
        this.closeTaskModal();
        this.render();
        Reminders.check();
    },

    // 天数输入：1 到 365 之间的整数，否则返回 null（空值、小数和 NaN 不能写入任务）
    parseDayCount(value) {
        const days = Number(String(value).trim());
        return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
    },

    async deleteTask() {
        const projectId = AppState.currentProjectId;
        const id = this.elements.taskId.value;
        const task = AppState.getCurrentProject()?.tasks.find(t => t.id === id);
        if (!task) return;
        const profile = AppState.profile;

        const confirmed = await this.confirmDialog({
            title: `删除任务“${task.name}”？`,
            message: '此操作无法撤销。',
            confirmText: '删除任务',
            danger: true
        });
        // 等待确认期间档案或当前项目可能已变化
        const project = AppState.getCurrentProject();
        if (!confirmed || AppState.profile !== profile || !project || project.id !== projectId) return;

        project.tasks = project.tasks.filter(t => t.id !== id);
        AppState.save();
        this.closeTaskModal();
        this.render();
        this.showToast('任务已删除', 'success');
    },

    toggleTaskComplete(taskId) {
        const project = AppState.getCurrentProject();
        if (!project) return;

        const task = project.tasks.find(t => t.id === taskId);
        if (task) {
            if (this.isTaskCompleted(task)) {
                task.completed = false;
                // 旧数据以 progress === 100 表示完成，取消完成时需一并清除，否则任务仍显示为已完成
                if (task.progress === 100) delete task.progress;
            } else {
                this.completeTask(project, task);
            }

            // 重新渲染会替换勾选框；用键盘操作时把焦点放回同一任务
            const keepFocus = document.activeElement?.classList?.contains('task-checkbox');
            AppState.save();
            this.render();
            if (keepFocus) {
                this.elements.ganttTasks.querySelector(`.task-checkbox[data-task-id="${CSS.escape(taskId)}"]`)?.focus();
            }
        }
    },

    // 标记任务完成；周期任务会创建下一个周期的任务，并直接删除已完成的当前任务
    completeTask(project, task) {
        task.completed = true;
        if (Number(task.recurrence) > 0) {
            this.createNextRecurringTask(project, task);
            const taskIndex = project.tasks.indexOf(task);
            if (taskIndex !== -1) {
                project.tasks.splice(taskIndex, 1);
            }
        }
    },

    // 创建下一个周期的重复任务
    createNextRecurringTask(project, completedTask) {
        const now = new Date();

        // 计算原任务的持续时间（毫秒）
        const originalStart = DateUtils.parse(completedTask.startDate);
        const originalEnd = DateUtils.parse(completedTask.endDate);
        const duration = originalEnd - originalStart;

        // 新任务的开始时间 = 当前时间 + 重复周期（天）
        const newStartDate = new Date(now);
        newStartDate.setDate(newStartDate.getDate() + Number(completedTask.recurrence));
        // 保持原任务的时分
        newStartDate.setHours(originalStart.getHours(), originalStart.getMinutes(), 0, 0);

        // 新任务的结束时间 = 新开始时间 + 原持续时间
        const newEndDate = new Date(newStartDate.getTime() + duration);

        // 创建新任务；日期与表单一致，保存为本地 datetime-local 字符串
        const newTask = {
            id: DataStore.generateId(),
            name: completedTask.name,
            startDate: DateUtils.toInputValue(newStartDate),
            endDate: DateUtils.toInputValue(newEndDate),
            completed: false,
            notes: completedTask.notes || '',
            color: completedTask.color || '#6366f1',
            reminder: completedTask.reminder ? { ...completedTask.reminder } : null,
            recurrence: completedTask.recurrence,
            createdAt: Date.now()
        };

        project.tasks.push(newTask);

        // 格式化日期显示
        const formatDate = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
        this.showToast(`已创建下一个周期任务: ${formatDate(newStartDate)}`, 'success');
    },

    // ==========================================
    // 设置和同步
    // ==========================================

    openSettingsModal() {
        const config = CloudAPI.getConfig();
        this.elements.jsonbinApiKey.value = config.apiKey || '';
        this.elements.jsonbinBinId.value = config.binId || '';
        this.elements.notificationEmail.value = CloudAPI.getProfileSetting('notification_email') || '';
        this.elements.masterBinId.value = CloudAPI.getProfileSetting('master_bin_id') || '';
        this.elements.syncStatus.className = 'sync-status';
        this.elements.syncStatus.textContent = '';
        this.elements.settingsModal.classList.add('active');
    },

    closeSettingsModal() {
        this.elements.settingsModal.classList.remove('active');
    },

    saveSettings() {
        if (this.followActiveProfile()) return;
        const apiKey = this.elements.jsonbinApiKey.value.trim();
        const binId = this.elements.jsonbinBinId.value.trim();
        const email = this.elements.notificationEmail.value.trim();
        const masterBinId = this.elements.masterBinId.value.trim();

        AppState.cancelAutoSync();
        CloudAPI.saveConfig(apiKey, binId || null);

        CloudAPI.saveProfileSetting('notification_email', email);
        CloudAPI.saveProfileSetting('master_bin_id', masterBinId);
        AppState.scheduleAutoSync();

        this.elements.syncStatus.className = 'sync-status success';
        this.elements.syncStatus.textContent = '设置已保存';

        setTimeout(() => {
            this.closeSettingsModal();
            this.showToast('设置已保存', 'success');
        }, 1000);
    },

    // 创建主控 Bin
    async handleCreateMasterBin() {
        if (this.followActiveProfile()) return;
        const profile = UserManager.getCurrentUser();
        if (!CloudAPI.isConfigured()) {
            this.showToast('请先填写 API Key', 'warning');
            return;
        }

        try {
            this.elements.syncStatus.textContent = '正在创建...';
            const masterBinId = await CloudAPI.createMasterBin();
            if (UserManager.getCurrentUser() !== profile) return;
            this.elements.masterBinId.value = masterBinId;
            this.elements.syncStatus.className = 'sync-status success';
            this.elements.syncStatus.textContent = '主控 Bin 已创建！请复制 ID 保存到 Cloudflare Worker 环境变量';
            this.showToast('主控 Bin 创建成功！', 'success');
        } catch (error) {
            this.elements.syncStatus.className = 'sync-status error';
            this.elements.syncStatus.textContent = '创建失败: ' + error.message;
        }
    },

    async uploadToCloud() {
        if (this.followActiveProfile()) return;
        const btn = this.elements.uploadBtn;
        const profile = UserManager.getCurrentUser();

        if (!CloudAPI.isConfigured()) {
            this.openSettingsModal();
            return;
        }

        btn.classList.add('syncing');
        btn.disabled = true;

        try {
            // 手动上传取代等待中的自动同步，并排在进行中的云端操作之后
            AppState.cancelAutoSync();
            if (!await AppState.runSync(() => AppState.upload(profile))) return;

            AppState.setSyncStatus('已同步 ✓');
            this.showToast('已上传到云端', 'success');
        } catch (error) {
            this.showToast('上传失败: ' + error.message, 'error');
        } finally {
            btn.classList.remove('syncing');
            btn.disabled = false;
        }
    },

    async downloadFromCloud() {
        if (this.followActiveProfile()) return;
        const btn = this.elements.downloadBtn;
        const profile = UserManager.getCurrentUser();

        if (!CloudAPI.isConfigured()) {
            this.openSettingsModal();
            return;
        }

        btn.classList.add('syncing');
        btn.disabled = true;

        try {
            // 排在进行中的上传之后读取，避免读到即将被覆盖的旧内容
            const cloudData = await AppState.runSync(() => {
                if (UserManager.getCurrentUser() !== profile) return null;
                CloudAPI.init();
                return CloudAPI.readData();
            });
            if (UserManager.getCurrentUser() !== profile || AppState.profile !== profile) return;

            if (cloudData) {
                // 下载会整体替换本地数据：本地已有项目时先确认，云端较旧时特别提示
                if (AppState.data.projects.length > 0) {
                    const stale = (cloudData.lastModified || 0) < (AppState.data.lastModified || 0);
                    const confirmed = await this.confirmDialog({
                        title: '用云端数据替换本地数据？',
                        message: `档案“${profile}”的全部本地数据将被云端数据替换。`,
                        details: [
                            `本地：${this.describeData(AppState.data)}`,
                            `云端：${this.describeData(cloudData)}`,
                            stale ? { text: '云端数据比本地旧，本地较新的修改会丢失。', warning: true } : null
                        ],
                        confirmText: '下载并替换',
                        danger: stale
                    });
                    if (!confirmed) {
                        this.showToast('已取消下载，本地数据未更改', 'warning');
                        return;
                    }
                    if (UserManager.getCurrentUser() !== profile || AppState.profile !== profile) return;
                }

                // 本地已与云端一致，等待中的自动上传不再需要
                AppState.cancelAutoSync();
                AppState.data = cloudData;
                DataStore.save(AppState.data, profile);
                AppState.setSyncStatus('已同步 ✓');

                // 更新当前项目（汇总视图不选中项目）
                if (!AppState.isSummaryView && !AppState.getCurrentProject()) {
                    AppState.currentProjectId = AppState.data.projects[0]?.id || null;
                }

                this.render();
                this.showToast('已从云端下载', 'success');
            } else {
                this.showToast('云端无数据', 'warning');
            }
        } catch (error) {
            this.showToast('下载失败: ' + error.message, 'error');
        } finally {
            btn.classList.remove('syncing');
            btn.disabled = false;
        }
    },

    // ==========================================
    // 本地备份
    // ==========================================

    countData(data) {
        const taskCount = data.projects.reduce((sum, project) => sum + (project.tasks?.length || 0), 0);
        return `${data.projects.length} 个项目、${taskCount} 个任务`;
    },

    // 用于确认提示：项目数、任务数与最后修改时间
    describeData(data) {
        const modified = Number.isFinite(data.lastModified) && data.lastModified > 0
            ? `，修改于 ${new Date(data.lastModified).toLocaleString('zh-CN')}` : '';
        return this.countData(data) + modified;
    },

    // 把当前档案的项目数据导出为 JSON 文件。不包含 API Key、Bin ID 和通知邮箱。
    exportBackup() {
        if (this.followActiveProfile()) return;
        const { notificationEmail, ...data } = AppState.data;
        const backup = {
            app: 'gantt-oss',
            formatVersion: 1,
            exportedAt: new Date().toISOString(),
            profile: AppState.profile,
            data
        };
        const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.download = `甘特图备份_${AppState.profile}_${DateUtils.toInputValue(new Date()).slice(0, 10)}.json`;
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.showToast(`已导出备份：${this.countData(data)}（不含云端设置）`, 'success');
    },

    // 解析备份内容：接受本应用导出的备份文件，也接受直接保存的档案数据（{ projects: [...] }）
    parseBackup(parsed) {
        const wrapped = Boolean(parsed) && parsed.app === 'gantt-oss' && 'data' in parsed;
        return {
            data: CloudAPI.validateData(wrapped ? parsed.data : parsed),
            profile: wrapped && typeof parsed.profile === 'string' ? parsed.profile : null,
            exportedAt: wrapped && typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null
        };
    },

    async importBackup(file) {
        if (this.followActiveProfile()) return;
        const profile = AppState.profile;
        if (!profile) return;

        let backup;
        try {
            backup = this.parseBackup(JSON.parse(await file.text()));
        } catch (error) {
            console.error('读取备份失败:', error);
            this.showToast('备份文件无法读取或格式无效，当前数据未更改', 'error');
            return;
        }
        // 读取文件期间，档案可能已在其他标签页切换
        if (UserManager.getCurrentUser() !== profile || AppState.profile !== profile) return;

        // 恢复会整体替换当前数据：已有项目时先确认
        if (AppState.data.projects.length > 0) {
            const exportedAt = new Date(backup.exportedAt);
            const source = [
                backup.profile && backup.profile !== profile ? `来自档案“${backup.profile}”` : '',
                Number.isFinite(exportedAt.getTime()) ? `导出于 ${exportedAt.toLocaleString('zh-CN')}` : ''
            ].filter(Boolean).join('，');
            const confirmed = await this.confirmDialog({
                title: '用备份文件替换当前数据？',
                message: `档案“${profile}”的全部本地数据将被备份文件替换，此操作无法撤销。建议先导出当前数据。`,
                details: [
                    `当前：${this.describeData(AppState.data)}`,
                    `备份：${this.describeData(backup.data)}${source ? `（${source}）` : ''}`
                ],
                confirmText: '恢复备份',
                danger: true
            });
            if (!confirmed || UserManager.getCurrentUser() !== profile || AppState.profile !== profile) return;
        }

        const previous = AppState.data;
        AppState.data = backup.data;
        if (!AppState.save()) {
            // 未能写入本地存储：保持页面与存储一致，继续使用原数据
            AppState.data = previous;
            return;
        }
        AppState.isSummaryView = true;
        AppState.currentProjectId = null;
        this.render();
        this.showToast(`已从备份恢复：${this.countData(backup.data)}`, 'success');
    },

    // ==========================================
    // 工具方法
    // ==========================================

    // 预设颜色，与任务表单中的色块一致
    presetColors: ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f59e0b', '#10b981', '#06b6d4', '#3b82f6'],

    // 生成随机颜色（避免与现有任务重复）
    generateRandomColor() {
        const project = AppState.getCurrentProject();
        const existingColors = project?.tasks?.map(t => t.color) || [];

        // 找到未使用的预设颜色
        const availableColors = this.presetColors.filter(color => !existingColors.includes(color));

        if (availableColors.length > 0) {
            // 随机选择一个未使用的颜色
            return availableColors[Math.floor(Math.random() * availableColors.length)];
        }

        // 如果所有预设颜色都被使用，生成随机颜色。须为 #rrggbb，否则 safeColor 会将其替换为默认色
        const hue = Math.floor(Math.random() * 360);
        const saturation = 60 + Math.floor(Math.random() * 20); // 60-80%
        const lightness = 50 + Math.floor(Math.random() * 10); // 50-60%
        return this.hslToHex(hue, saturation, lightness);
    },

    hslToHex(hue, saturation, lightness) {
        const s = saturation / 100;
        const l = lightness / 100;
        const a = s * Math.min(l, 1 - l);
        const channel = n => {
            const k = (n + hue / 30) % 12;
            const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
            return Math.round(value * 255).toString(16).padStart(2, '0');
        };
        return `#${channel(0)}${channel(8)}${channel(4)}`;
    },

    escapeHtml(text) {
        return String(text ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
    },

    safeColor(color) {
        return /^#[0-9a-f]{6}$/i.test(color) ? color : '#6366f1';
    },

    showToast(message, type = 'success', duration = 3000) {
        const icons = { success: 'success', error: 'error', warning: 'warning', info: 'bell' };
        const toast = document.createElement('div');
        toast.className = `toast ${icons[type] ? type : 'success'}`;
        toast.innerHTML = `
            <span class="toast-icon">${this.icon(icons[type] || icons.success)}</span>
            <span class="toast-message">${this.escapeHtml(message)}</span>
        `;

        this.elements.toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('leaving');
            setTimeout(() => toast.remove(), 220);
        }, duration);
    },

    // ==========================================
    // 用户登录管理
    // ==========================================

    handleLogin() {
        const username = this.elements.loginUsername.value.trim();

        if (!username) {
            this.showToast('请输入用户名', 'warning');
            return;
        }

        if (username.length < 2) {
            this.showToast('用户名至少需要2个字符', 'warning');
            return;
        }

        // 保存用户
        AppState.cancelAutoSync();
        UserManager.setCurrentUser(username);
        CloudAPI.init();

        // 重新加载用户数据，进入汇总视图
        AppState.loadProfile(username);

        // 隐藏登录框
        this.elements.loginModal.classList.remove('active');

        // 更新用户显示，并完整渲染（包括侧边栏项目列表）
        this.updateUserDisplay();
        this.render();

        // 检查过期任务
        const overdueTasks = this.checkOverdueTasks();

        if (overdueTasks.length > 0) {
            // 有过期任务，显示处理弹窗
            this.showOverdueModal(overdueTasks);
            this.showToast(`欢迎回来，${username}！您有 ${overdueTasks.length} 个过期任务需要处理`, 'warning');
        } else {
            this.showToast(`欢迎回来，${username}！`, 'success');
        }
        Reminders.check();
    },

    async handleLogout() {
        const profile = AppState.profile;
        const confirmed = await this.confirmDialog({
            title: '退出当前档案？',
            message: '项目数据仍保存在此浏览器中，再次输入同一档案名即可继续使用。',
            confirmText: '退出'
        });
        if (!confirmed || AppState.profile !== profile) return;

        // 退出前把等待中的修改送往云端
        AppState.flushPendingSync();
        UserManager.logout();
        CloudAPI.init();

        // 重置状态
        AppState.loadProfile(null);

        // 显示登录框
        this.closeAllModals();
        this.elements.loginModal.classList.add('active');
        this.elements.loginUsername.value = '';

        // 更新用户显示
        this.updateUserDisplay();

        // 渲染界面
        this.render();
        this.elements.loginUsername.focus();

        this.showToast('已退出登录', 'success');
    },

    updateUserDisplay() {
        const user = UserManager.getCurrentUser();
        if (CloudAPI.isConfigured()) AppState.setSyncStatus('自动同步已启用');
        else AppState.setSyncStatus('未配置云端', { disabled: true });

        if (user) {
            this.elements.userName.textContent = user;
            this.elements.userAvatar.textContent = [...user][0].toUpperCase();
        } else {
            this.elements.userName.textContent = '未登录';
            this.elements.userAvatar.innerHTML = this.icon('user');
        }
        this.elements.logoutBtn.hidden = !user;
    },

    // ==========================================
    // 多标签页同步
    // ==========================================

    // 其他标签页修改 localStorage 时触发（本页自己的写入不会触发）
    handleStorageChange(event) {
        if (event.storageArea !== localStorage) return;
        if (event.key === 'gantt_theme') {
            this.applyTheme(GanttTheme.resolve());
            return;
        }
        if (this.followActiveProfile()) return;

        const profile = AppState.profile;
        if (!profile || event.key === null) return;

        if (event.key === DataStore.getStorageKey(profile)) {
            // 同一档案的数据在其他标签页被修改：重新载入，避免之后用本页的旧数据覆盖
            AppState.data = DataStore.load(profile);
            if (!AppState.isSummaryView && !AppState.getCurrentProject()) {
                AppState.isSummaryView = true;
                AppState.currentProjectId = null;
            }
            this.render();
        } else if (['jsonbin_api_key', 'jsonbin_bin_id', 'notification_email', 'master_bin_id']
            .some(name => event.key === `${name}_${profile}`)) {
            // 当前档案的云端同步设置在其他标签页被修改
            CloudAPI.init();
            this.updateUserDisplay();
        }
    },

    // 当前档案已在其他标签页切换或退出时，本页跟随切换，避免把旧档案的数据写入新档案或其云端。
    // 返回 true 表示发生了切换，调用方应放弃原操作。
    followActiveProfile() {
        const profile = UserManager.getCurrentUser();
        if (profile === AppState.profile) return false;

        AppState.cancelAutoSync();
        CloudAPI.init();
        // 打开的表单仍是旧档案的内容
        this.closeAllModals();
        AppState.loadProfile(profile);
        this.elements.loginModal.classList.toggle('active', !profile);
        this.elements.loginUsername.value = '';
        this.updateUserDisplay();
        this.render();
        this.showToast(profile ? `已在其他标签页切换到档案：${profile}` : '已在其他标签页退出登录', 'warning');
        Reminders.check();
        return true;
    },

    closeAllModals() {
        [this.elements.taskModal, this.elements.projectModal, this.elements.settingsModal,
            this.elements.exportModal, this.elements.overdueModal].forEach(modal => modal.classList.remove('active'));
        this.closeDialog(false);
        this.closeFullscreenPreview();
        this.hideTooltip();
    },

    checkLoginStatus() {
        // 登录框默认不显示，已登录时刷新页面不会闪现
        this.elements.loginModal.classList.toggle('active', !UserManager.isLoggedIn());
        this.updateUserDisplay();
    },

    // ==========================================
    // 汇总视图
    // ==========================================

    enterSummaryView() {
        AppState.isSummaryView = true;
        AppState.currentProjectId = null;

        // 完整渲染：同时刷新侧边栏（项目列表、任务数和选中状态）
        this.render();
    },

    renderSummaryView() {
        // 收集所有项目的未完成任务
        const allTasks = [];
        AppState.data.projects.forEach(project => {
            (project.tasks || []).forEach(task => {
                if (!this.isTaskCompleted(task)) {
                    allTasks.push({
                        ...task,
                        projectId: project.id,
                        projectName: project.name
                    });
                }
            });
        });

        // 按截止时间排序（早的在前）
        allTasks.sort((a, b) => DateUtils.parse(a.endDate) - DateUtils.parse(b.endDate));

        // 更新标题
        this.elements.currentProjectName.textContent = '汇总视图';
        this.elements.addTaskBtn.disabled = true;

        if (allTasks.length === 0) {
            if (AppState.data.projects.length === 0) {
                this.showEmptyState('开始管理你的项目', '创建一个新项目或选择现有项目来查看甘特图', true);
            } else {
                this.showEmptyState('没有未完成的任务', '所有任务都已完成，或还没有添加任务。在左侧选择项目即可添加。', false);
            }
            return;
        }

        this.showChart();
        this.renderChart(allTasks, { summary: true });
    },

    navigateToTask(projectId, taskId) {
        // 切换到项目视图
        this.selectProject(projectId);

        const row = this.elements.ganttTasks.querySelector(`.gantt-task-row[data-task-id="${CSS.escape(taskId)}"]`);
        if (!row) return;

        // 任务条不在今天附近时直接滚动到它，并把该行滚到可见区域中部
        const metrics = this.timeline.rows.find(item => item.element === row);
        if (metrics && (metrics.leftVisible || metrics.rightVisible)) this.scrollToBar(row, false);
        const viewport = this.elements.ganttViewport;
        viewport.scrollTop = Math.max(0, row.offsetTop - (viewport.clientHeight - row.offsetHeight) / 2);

        row.classList.add('highlight');
        setTimeout(() => row.classList.remove('highlight'), 2000);
    },

    // ==========================================
    // 过期任务处理
    // ==========================================

    checkOverdueTasks() {
        const today = DateUtils.startOfDay(new Date());
        const overdueTasks = [];

        AppState.data.projects.forEach(project => {
            (project.tasks || []).forEach(task => {
                if (this.isTaskCompleted(task)) return;

                if (DateUtils.startOfDay(task.endDate) < today) {
                    overdueTasks.push({
                        ...task,
                        projectId: project.id,
                        projectName: project.name
                    });
                }
            });
        });

        return overdueTasks;
    },

    showOverdueModal(overdueTasks) {
        if (overdueTasks.length === 0) return;

        const formatDate = (dateStr) => {
            const d = DateUtils.parse(dateStr);
            return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
        };

        this.elements.overdueTaskList.innerHTML = overdueTasks.map(task => `
            <div class="overdue-task-item" data-task-id="${this.escapeHtml(task.id)}" data-project-id="${this.escapeHtml(task.projectId)}">
                <div class="overdue-task-header">
                    <div>
                        <div class="overdue-task-name">${this.escapeHtml(task.name)}</div>
                        <div class="overdue-task-project">${this.escapeHtml(task.projectName)}</div>
                    </div>
                    <div class="overdue-task-date">过期于 ${formatDate(task.endDate)}</div>
                </div>
                <div class="overdue-actions">
                    <button class="overdue-action-btn" data-action="extend" data-days="1">+1天</button>
                    <button class="overdue-action-btn" data-action="extend" data-days="3">+3天</button>
                    <button class="overdue-action-btn" data-action="extend" data-days="7">+1周</button>
                    <button class="overdue-action-btn" data-action="custom">自定义</button>
                    <button class="overdue-action-btn complete-btn" data-action="complete">标记完成</button>
                </div>
            </div>
        `).join('');

        this.elements.overdueModal.classList.add('active');
    },

    // 选择某个过期任务的处理方式（确认前可以更改）
    async handleOverdueAction(e) {
        const btn = e.target.closest('.overdue-action-btn');
        if (!btn) return;
        const taskItem = btn.closest('.overdue-task-item');
        let { action, days } = btn.dataset;

        if (action === 'custom') {
            const value = await this.promptNumber({
                title: '延长多少天？',
                message: '新的截止日期从今天起计算。',
                value: taskItem.dataset.extendDays || 7,
                min: 1,
                max: 365,
                suffix: '天',
                confirmText: '延长'
            });
            // 取消输入时保留原有选择；等待期间列表可能已被替换
            if (value === null || !document.contains(btn)) return;
            action = 'extend';
            days = String(value);
            btn.textContent = `+${value}天`;
        }

        // 同一任务只保留当前选中的操作
        taskItem.querySelectorAll('.overdue-action-btn').forEach(b => b.classList.toggle('active', b === btn));
        taskItem.dataset.selectedAction = action;
        taskItem.dataset.extendDays = days || '';
    },

    // 延长过期任务：新的截止日期为"今天 + days 天"（保留原时刻）。若在已过去的截止日期上累加，
    // 过期较久的任务延期后仍然过期。开始时间已过去时按相同天数平移，保持任务时长。
    extendOverdueTask(task, days, now = new Date()) {
        const endDate = DateUtils.parse(task.endDate);
        const shift = Math.max(0, DateUtils.daysBetween(endDate, now)) + days;
        endDate.setDate(endDate.getDate() + shift);
        task.endDate = DateUtils.toInputValue(endDate);

        const startDate = DateUtils.parse(task.startDate);
        if (startDate < now) {
            startDate.setDate(startDate.getDate() + shift);
            task.startDate = DateUtils.toInputValue(startDate);
        }
    },

    confirmOverdueActions() {
        const taskItems = this.elements.overdueTaskList.querySelectorAll('.overdue-task-item');
        let hasChanges = false;

        taskItems.forEach(item => {
            const taskId = item.dataset.taskId;
            const projectId = item.dataset.projectId;
            const action = item.dataset.selectedAction;

            if (!action) return;

            const project = AppState.data.projects.find(p => p.id === projectId);
            if (!project) return;

            const task = project.tasks.find(t => t.id === taskId);
            if (!task) return;

            if (action === 'complete') {
                // 与勾选完成一致：周期任务会创建下一个周期
                this.completeTask(project, task);
                hasChanges = true;
            } else if (action === 'extend') {
                this.extendOverdueTask(task, parseInt(item.dataset.extendDays) || 1);
                hasChanges = true;
            }
        });

        if (hasChanges) {
            AppState.save();
            this.showToast('过期任务已处理', 'success');
        }

        this.elements.overdueModal.classList.remove('active');

        // 进入汇总视图
        this.enterSummaryView();
    },

    // ==========================================
    // 导出功能
    // ==========================================

    // 获取导出数据（支持汇总视图和项目视图）
    getExportData() {
        if (AppState.isSummaryView) {
            // 汇总视图：收集所有未完成任务
            const allTasks = [];
            AppState.data.projects.forEach(project => {
                (project.tasks || []).forEach(task => {
                    if (!this.isTaskCompleted(task)) {
                        allTasks.push(this.toExportTask(task));
                    }
                });
            });

            // 按截止时间排序
            allTasks.sort((a, b) => DateUtils.parse(a.endDate) - DateUtils.parse(b.endDate));

            return {
                name: '汇总视图',
                tasks: allTasks
            };
        } else {
            // 项目视图：过滤掉已完成任务
            const project = AppState.getCurrentProject();
            if (!project) return null;

            const incompleteTasks = (project.tasks || [])
                .filter(task => !this.isTaskCompleted(task))
                .map(task => this.toExportTask(task));

            return {
                name: project.name,
                tasks: incompleteTasks
            };
        }
    },

    // 导出用的任务副本：日期统一为本地时间字符串，颜色与页面显示一致
    toExportTask(task) {
        return {
            ...task,
            startDate: DateUtils.toInputValue(task.startDate),
            endDate: DateUtils.toInputValue(task.endDate),
            color: this.safeColor(task.color)
        };
    },

    openExportModal() {
        const exportData = this.getExportData();
        if (!exportData || !exportData.tasks || exportData.tasks.length === 0) {
            this.showToast('没有未完成的任务可导出', 'warning');
            return;
        }
        // 没有手动选过样式时，默认样式与当前界面主题同名
        if (!this.exportStyleChosen) {
            const current = document.documentElement.dataset.theme;
            const preferred = GanttTheme.ids.includes(current) ? current : 'dark';
            const radio = document.querySelector(`input[name="exportStyle"][value="${preferred}"]`);
            if (radio) radio.checked = true;
        }
        this.elements.exportModal.classList.add('active');
        this.updateExportPreview();
    },

    closeExportModal() {
        this.elements.exportModal.classList.remove('active');
        this.exportCanvas = null;
    },

    exportOptions() {
        const checked = name => document.querySelector(`input[name="${name}"]:checked`)?.value;
        return {
            size: checked('exportSize') || 'a4-landscape',
            version: checked('exportVersion') || 'simple',
            style: checked('exportStyle') || 'dark'
        };
    },

    // 生成导出画布并在预览区显示缩略图。连续切换选项时只保留最后一次请求的结果。
    async updateExportPreview() {
        const exportData = this.getExportData();
        if (!exportData) return;

        const requestId = this.exportRequestId = (this.exportRequestId || 0) + 1;
        this.exportCanvas = null;
        if (!this.elements.exportPreview.querySelector('canvas')) {
            this.elements.exportPreview.innerHTML = '<div class="preview-placeholder">生成预览中...</div>';
        }

        try {
            const { size, version, style } = this.exportOptions();
            const canvas = await EnhancedExport.createCanvas(exportData, size, version, style);
            // 等待期间选项又变了，或弹窗已关闭：丢弃这次结果
            if (requestId !== this.exportRequestId || !this.elements.exportModal.classList.contains('active')) return;
            this.exportCanvas = canvas;

            // 缩略图按预览区宽度和屏幕像素密度缩小，保持清晰
            const density = Math.min(window.devicePixelRatio || 1, 2);
            const scale = Math.min(1, (520 * density) / canvas.width, (360 * density) / canvas.height);
            const preview = document.createElement('canvas');
            preview.width = Math.max(1, Math.round(canvas.width * scale));
            preview.height = Math.max(1, Math.round(canvas.height * scale));
            preview.style.width = `${Math.round(preview.width / density)}px`;
            preview.title = '点击查看大图';
            preview.getContext('2d').drawImage(canvas, 0, 0, preview.width, preview.height);
            this.elements.exportPreview.replaceChildren(preview);

            if (canvas.omittedTasks > 0) {
                this.showToast(`任务过多，图片只包含前 ${exportData.tasks.length - canvas.omittedTasks} 个任务`, 'warning', 6000);
            }
        } catch (error) {
            if (requestId !== this.exportRequestId) return;
            console.error('预览生成失败:', error);
            this.elements.exportPreview.innerHTML = '<div class="preview-placeholder">预览生成失败</div>';
        }
    },

    canvasToBlob(canvas) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片生成失败')), 'image/png');
        });
    },

    // 全屏查看当前预览对应的原图
    async showFullscreenPreview() {
        const canvas = this.exportCanvas;
        if (!canvas || document.querySelector('.preview-fullscreen-overlay')) return;

        const overlay = document.createElement('div');
        overlay.className = 'preview-fullscreen-overlay';
        const image = document.createElement('img');
        image.alt = '导出预览';
        const hint = document.createElement('div');
        hint.className = 'preview-fullscreen-hint';
        hint.textContent = '点击空白处或按 Esc 关闭';
        overlay.append(image, hint);
        overlay.addEventListener('click', (e) => {
            if (e.target !== image) this.closeFullscreenPreview();
        });
        document.body.appendChild(overlay);

        try {
            const url = URL.createObjectURL(await this.canvasToBlob(canvas));
            overlay.dataset.url = url;
            // 生成图片期间预览可能已被关闭
            if (document.contains(overlay)) image.src = url;
            else URL.revokeObjectURL(url);
        } catch (error) {
            this.closeFullscreenPreview();
            this.showToast('无法显示大图: ' + error.message, 'error');
        }
    },

    closeFullscreenPreview() {
        const overlay = document.querySelector('.preview-fullscreen-overlay');
        if (!overlay) return;
        if (overlay.dataset.url) URL.revokeObjectURL(overlay.dataset.url);
        overlay.remove();
    },

    async doExport() {
        const exportData = this.getExportData();
        if (!exportData) return;

        const exportBtn = this.elements.doExport;
        const btnText = exportBtn.querySelector('.export-btn-text');
        const btnLoading = exportBtn.querySelector('.export-btn-loading');

        // 显示加载状态
        btnText.hidden = true;
        btnLoading.hidden = false;
        exportBtn.disabled = true;

        try {
            // 预览已生成同一张图时直接使用，不重复绘制
            const { size, version, style } = this.exportOptions();
            const canvas = this.exportCanvas || await EnhancedExport.createCanvas(exportData, size, version, style);

            // 异步编码为文件，不阻塞界面
            const url = URL.createObjectURL(await this.canvasToBlob(canvas));
            const link = document.createElement('a');
            link.download = `${exportData.name}_甘特图_${DateUtils.toInputValue(new Date()).slice(0, 10)}.png`;
            link.href = url;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);

            this.showToast('导出成功！', 'success');
            this.closeExportModal();
        } catch (error) {
            console.error('导出失败:', error);
            this.showToast('导出失败: ' + error.message, 'error');
        } finally {
            btnText.hidden = false;
            btnLoading.hidden = true;
            exportBtn.disabled = false;
        }
    }
};

// ==========================================
// 初始化应用
// ==========================================

document.addEventListener('DOMContentLoaded', () => {
    UI.cacheElements();
    UI.bindEvents();

    // 其他标签页切换档案或修改数据时保持同步
    window.addEventListener('storage', (event) => UI.handleStorageChange(event));

    // 关闭页面或转入后台时，立即发出等待中的自动同步。只有修改可能来不及送达时才提示确认。
    window.addEventListener('beforeunload', (event) => {
        if (AppState.flushPendingSync()) {
            event.preventDefault();
            event.returnValue = '';
        }
    });
    window.addEventListener('pagehide', () => AppState.flushPendingSync());
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) AppState.flushPendingSync();
    });

    // 检查登录状态
    UI.checkLoginStatus();

    // 只有已登录才加载数据
    if (UserManager.isLoggedIn()) {
        AppState.init();
        UI.render();
        UI.updateUserDisplay();
    }

    Reminders.start();
});
