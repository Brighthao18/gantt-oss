import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

// A zone west of UTC with daylight saving exposes date-only parsing and day-boundary errors.
process.env.TZ = 'America/New_York';

const [apiSource, appSource] = await Promise.all(['api.js', 'app.js']
    .map(name => readFile(new URL(`../../${name}`, import.meta.url), 'utf8')));

function setup(initial = {}, fetch = async () => { throw new Error('Unexpected network request'); }) {
    const values = new Map(Object.entries(initial));
    const localStorage = { getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(String(key), String(value)), removeItem: key => values.delete(key) };
    const context = vm.createContext({ localStorage, setTimeout, clearTimeout, AbortController,
        document: { addEventListener() {}, getElementById: () => null },
        fetch, console: { log() {}, error() {} } });
    vm.runInContext(`${apiSource}\n${appSource}\nglobalThis.app = { DateUtils, DataStore, AppState, UI, CloudAPI, Reminders };`, context);
    const { app } = context;
    // These tests cover data logic; rendering and toasts need the page and are covered by browser tests.
    const toasts = [];
    app.UI.render = () => {};
    app.UI.showToast = (message, type) => { toasts.push([type, message]); };
    return { ...app, values, localStorage, toasts, context };
}
const local = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

test('task dates parse as local wall-clock dates and convert to datetime-local values', () => {
    const { DateUtils } = setup();
    const legacyDay = DateUtils.parse('2026-09-01');
    assert.deepEqual([legacyDay.getFullYear(), legacyDay.getMonth(), legacyDay.getDate(), legacyDay.getHours()], [2026, 8, 1, 0]);
    assert.equal(DateUtils.toInputValue('2026-10-06T09:00'), '2026-10-06T09:00');
    assert.equal(DateUtils.toInputValue('2026-10-13T13:00:00.000Z'), '2026-10-13T09:00');
    assert.equal(DateUtils.toInputValue('invalid-date'), '');
    // 2026-11-01 has 25 hours in this zone; calendar days must stay whole.
    assert.equal(DateUtils.daysBetween('2026-10-31T23:00', '2026-11-02T00:30'), 2);
});

test('timeline cells start at midnight and bars span the header cells of their dates', () => {
    const { AppState, UI } = setup();
    // Past dates make the range start at the task rather than today, so the layout is deterministic.
    const tasks = [{ startDate: '2020-03-04T09:00', endDate: '2020-03-05T01:00' }];
    const layout = viewMode => {
        AppState.viewMode = viewMode;
        const range = UI.calculateTimeRange(tasks);
        return { range, bar: UI.barCells(tasks[0], range) };
    };
    const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);

    // Bars are measured in header cells from the first cell, so they scale with the cell width.
    const day = layout('day');
    assert.equal(local(day.range.dates[0].date), '2020-02-26');
    assert.equal(day.range.dates[0].date.getHours(), 0);
    assert.deepEqual({ ...day.bar }, { start: 7, span: 2 }); // Mar 4 and Mar 5 cells

    const week = layout('week');
    assert.equal(local(week.range.dates[0].date), '2020-03-02'); // first Monday cell
    near(week.bar.start, 2 / 7);
    near(week.bar.span, 2 / 7);

    const month = layout('month');
    assert.equal(local(month.range.dates[0].date), '2020-02-01');
    near(month.bar.start, 1 + 3 / 31); // March cell, not February
    near(month.bar.span, 2 / 31);

    // Unparseable dates produce an empty bar instead of NaN in the page.
    assert.deepEqual({ ...UI.barCells({ startDate: 'invalid', endDate: 'invalid' }, day.range) }, { start: 0, span: 0 });
});

test('timeline positions convert to dates and back in every view, across DST and month lengths', () => {
    const { AppState, UI } = setup();
    const tasks = [{ startDate: '2020-01-20T09:00', endDate: '2020-12-05T18:00' }];
    for (const viewMode of ['day', 'week', 'month']) {
        AppState.viewMode = viewMode;
        const range = UI.calculateTimeRange(tasks);
        assert.equal(UI.dateToCells(range.dates[0].date, range), 0);
        assert.equal(UI.dateToCells(range.dates[3].date, range), 3);
        for (const date of [new Date(2020, 1, 29), new Date(2020, 2, 8, 12), new Date(2020, 9, 31, 6), new Date(2020, 10, 1)]) {
            const cells = UI.dateToCells(date, range);
            // Half a day is at most half a day off around a DST change; whole days are exact.
            const roundTrip = UI.cellsToDate(cells, range);
            assert.ok(Math.abs(roundTrip - date) <= 3600000, `${viewMode} ${date.toISOString()} -> ${roundTrip.toISOString()}`);
            assert.ok(Math.abs(UI.dateToCells(roundTrip, range) - cells) < 0.05);
        }
    }
});

test('zoom applies to the day view only, and row status and bar contrast are derived from the task', () => {
    const { AppState, UI } = setup();
    AppState.zoomLevel = 1.5;
    assert.deepEqual(['day', 'week', 'month'].map(mode => UI.getCellWidth(mode)), [60, 72, 96]);

    const today = new Date(2026, 9, 6);
    const due = endDate => UI.dueStatus({ endDate }, today)?.text;
    assert.deepEqual(['2026-10-03T09:00', '2026-10-06T23:00', '2026-10-08T09:00', '2026-10-13T09:00', '2026-10-14T09:00'].map(due),
        ['已过期 3 天', '今天到期', '剩 2 天', '剩 7 天', undefined]);
    assert.equal(UI.dueStatus({ endDate: '2026-10-03T09:00', completed: true }, today), null);
    assert.equal(UI.dueStatus({ endDate: '2026-10-03T09:00', progress: 100 }, today), null);

    // Light bars get dark text, dark bars get white text.
    assert.deepEqual(['#fde68a', '#ffffff', '#6366f1', '#111827'].map(color => UI.isLightColor(color)), [true, true, false, false]);
    assert.equal(UI.formatDateRange({ startDate: '2026-10-03T09:00', endDate: '2026-10-03T18:00' }), `${UI.formatDay(new Date(2026, 9, 3))}`);
});

test('extending an overdue task counts from today and keeps local wall-clock times', () => {
    const { UI } = setup();
    const now = new Date(2026, 9, 6, 10, 30);
    const task = { startDate: '2026-09-16T08:00', endDate: '2026-09-26T18:00' };
    UI.extendOverdueTask(task, 1, now);
    assert.deepEqual({ ...task }, { startDate: '2026-09-27T08:00', endDate: '2026-10-07T18:00' });

    // Legacy UTC ISO values are converted to the datetime-local format.
    const legacy = { startDate: '2026-09-16T12:00:00.000Z', endDate: '2026-09-26T22:00:00.000Z' };
    UI.extendOverdueTask(legacy, 3, now);
    assert.deepEqual({ ...legacy }, { startDate: '2026-09-29T08:00', endDate: '2026-10-09T18:00' });
});

test('completing a recurring task replaces it with an incomplete next cycle in datetime-local format', () => {
    const { UI } = setup();
    const done = { id: 'once', name: 'One-off', startDate: '2026-10-01T09:00', endDate: '2026-10-01T10:30', recurrence: 0 };
    const weekly = { id: 'weekly', name: 'Weekly review', startDate: '2026-10-01T09:00', endDate: '2026-10-01T10:30',
        recurrence: 7, color: '#10b981', reminder: { enabled: true, methods: { email: false }, timing: [1] } };
    const project = { tasks: [done, weekly] };
    const nextDay = () => { const date = new Date(); date.setDate(date.getDate() + 7); return local(date); };
    const before = nextDay();
    UI.completeTask(project, done);
    UI.completeTask(project, weekly);
    const after = nextDay();

    assert.equal(done.completed, true);
    assert.equal(project.tasks.length, 2);
    const next = project.tasks[1];
    assert.notEqual(next.id, 'weekly');
    assert.ok([before, after].includes(next.startDate.slice(0, 10)));
    assert.match(next.startDate, /^\d{4}-\d{2}-\d{2}T09:00$/);
    assert.match(next.endDate, /^\d{4}-\d{2}-\d{2}T10:30$/);
    assert.deepEqual([next.completed, next.recurrence, next.color], [false, 7, '#10b981']);
});

test('legacy tasks completed through progress can be marked incomplete', () => {
    const { AppState, UI } = setup({ gantt_current_user: 'test-profile' });
    AppState.init();
    AppState.data.projects = [{ id: 'p', name: 'Project', tasks: [
        { id: 'legacy', name: 'Task', startDate: '2026-09-01', endDate: '2026-09-03', progress: 100 }
    ] }];
    AppState.currentProjectId = 'p';
    // Documented compatibility rule, also applied by the reminder Worker.
    const isCompleted = task => task.completed === true || task.progress === 100;
    UI.toggleTaskComplete('legacy');
    const task = AppState.data.projects[0].tasks[0];
    assert.equal(isCompleted(task), false);
    UI.toggleTaskComplete('legacy');
    assert.equal(isCompleted(task), true);
});

test('random task colors are always hex values the renderer accepts', () => {
    const { AppState, UI } = setup();
    AppState.data = { projects: [{ id: 'p', tasks: UI.presetColors.map(color => ({ color })) }] };
    AppState.currentProjectId = 'p';
    for (let i = 0; i < 20; i++) {
        const color = UI.generateRandomColor();
        assert.match(color, /^#[0-9a-f]{6}$/);
        assert.equal(UI.safeColor(color), color);
    }
    assert.equal(UI.hslToHex(0, 100, 50), '#ff0000');
    assert.equal(UI.hslToHex(120, 100, 25), '#008000');
});

test('backups accept exported files and bare stored records, and reject malformed data', () => {
    const { UI } = setup();
    const data = { projects: [{ id: 'p', name: 'Project', tasks: [
        { id: 't', name: 'Task', startDate: '2026-10-05T09:00', endDate: '2026-10-06T09:00' }
    ] }], lastModified: 1, version: 1 };
    const exported = UI.parseBackup({ app: 'gantt-oss', formatVersion: 1, exportedAt: '2026-10-05T01:00:00.000Z', profile: 'profile-one', data });
    assert.equal(exported.data, data);
    assert.deepEqual([exported.profile, exported.exportedAt], ['profile-one', '2026-10-05T01:00:00.000Z']);
    assert.deepEqual({ ...UI.parseBackup(data) }, { data, profile: null, exportedAt: null });
    assert.equal(UI.describeData({ projects: data.projects }), '1 个项目、1 个任务');
    for (const malformed of [null, [], { app: 'gantt-oss', data: null }, { projects: [{ id: 'p', name: 'Project' }] },
        { projects: [{ id: 'p', name: 'Project', tasks: [{ id: 't', name: 'Task', startDate: 'invalid', endDate: '2026-10-06' }] }] }]) {
        assert.throws(() => UI.parseBackup(malformed), /数据格式无效/);
    }
});

test('saves go to the profile that owns the loaded data after another tab switches profiles', () => {
    const { AppState, CloudAPI, values, localStorage } = setup({ gantt_current_user: 'profile-one',
        'jsonbin_api_key_profile-two': 'test-key' });
    AppState.init();
    AppState.data.projects.push({ id: 'p1', name: 'Profile one project', tasks: [] });
    // Another tab switched profiles; this page has not processed the storage event yet.
    localStorage.setItem('gantt_current_user', 'profile-two');
    CloudAPI.init();
    AppState.save();
    assert.equal(JSON.parse(values.get('gantt_data_profile-one')).projects[0].name, 'Profile one project');
    assert.equal(values.has('gantt_data_profile-two'), false);
    // No upload is scheduled with the other profile's cloud settings.
    assert.equal(AppState.autoSyncTimer, null);
    AppState.cancelAutoSync();
});

test('custom day counts must be whole numbers from 1 to 365', () => {
    const { UI } = setup();
    assert.deepEqual(['1', ' 14 ', '365'].map(value => UI.parseDayCount(value)), [1, 14, 365]);
    for (const invalid of ['', '0', '366', '-3', '2.5', 'abc', 'NaN']) assert.equal(UI.parseDayCount(invalid), null);
});

test('browser reminders pick incomplete tasks due on a chosen day and fire once per day', () => {
    const { AppState, Reminders, toasts, values } = setup({ gantt_current_user: 'profile-one' });
    const now = new Date(2026, 9, 6, 10, 0);
    const task = (id, endDate, patch = {}) => ({ id, name: `Task ${id}`, startDate: '2026-10-01T09:00', endDate,
        reminder: { enabled: true, methods: { browser: true, email: false }, timing: [0, 1] }, ...patch });
    AppState.init();
    AppState.data.projects = [{ id: 'p', name: 'Project', tasks: [
        task('today', '2026-10-06T23:30'), task('tomorrow', '2026-10-07T00:10'), task('later', '2026-10-09T09:00'),
        task('done', '2026-10-06T09:00', { completed: true }), task('legacy-done', '2026-10-06T09:00', { progress: 100 }),
        task('off', '2026-10-06T09:00', { reminder: { enabled: false, methods: { browser: true }, timing: [0] } }),
        task('email-only', '2026-10-06T09:00', { reminder: { enabled: true, methods: { browser: false, email: true }, timing: [0] } }),
        task('invalid', 'invalid-date')
    ] }];
    // Arrays created inside the vm context have another realm's prototype; compare plain strings instead.
    const ids = items => items.map(item => `${item.task.id}:${item.daysUntilDue}`).join(',');
    assert.equal(ids(Reminders.collectDue(AppState.data, now)), 'today:0,tomorrow:1');

    // No Notification API here, so reminders fall back to one in-page message.
    assert.equal(ids(Reminders.check(now)), 'today:0,tomorrow:1');
    assert.equal(toasts.length, 1);
    assert.match(toasts[0][1], /Task today（今天到期）、Task tomorrow（明天到期）/);
    assert.equal(Reminders.check(now).length, 0);
    assert.equal(toasts.length, 1);
    assert.deepEqual(JSON.parse(values.get('gantt_reminder_log_profile-one')).keys, ['today:0', 'tomorrow:1']);
    // The next day, the task due then is announced again as "today".
    assert.equal(ids(Reminders.check(new Date(2026, 9, 7, 8, 0))), 'tomorrow:0');
});

test('cloud operations run one at a time, so a first sync cannot create two bins', async () => {
    const calls = [];
    let active = 0;
    let maxActive = 0;
    const { AppState, CloudAPI, values } = setup({ gantt_current_user: 'profile-one' }, async (url, init) => {
        calls.push(`${init.method || 'GET'} ${url.replace('https://api.jsonbin.io/v3', '')}`);
        active++; maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return Response.json({ metadata: { id: 'test-bin' }, record: { projects: [] } });
    });
    CloudAPI.saveConfig('test-key');
    AppState.init();
    AppState.data.projects.push({ id: 'p', name: 'Project', tasks: [] });
    AppState.save();
    assert.notEqual(AppState.autoSyncTimer, null);
    // The debounced upload fires while a manual upload is requested.
    const auto = AppState.runAutoSync();
    const manual = AppState.runSync(() => AppState.upload('profile-one'));
    assert.equal(AppState.autoSyncTimer, null);
    await Promise.all([auto, manual]);
    assert.equal(maxActive, 1);
    assert.deepEqual(calls, ['POST /b', 'PUT /b/test-bin']);
    assert.equal(values.get('jsonbin_bin_id_profile-one'), 'test-bin');
    assert.equal(AppState.activeSyncs, 0);
});

test('a pending upload is sent when the page closes, and only unsendable changes ask for confirmation', async () => {
    const sent = [];
    const { AppState, CloudAPI } = setup({ gantt_current_user: 'profile-one' }, async (url, init) => {
        sent.push({ method: init.method, keepalive: init.keepalive, projects: JSON.parse(init.body).projects.length });
        return Response.json({ metadata: { id: 'test-bin' } });
    });
    AppState.init();
    assert.equal(AppState.flushPendingSync(), false); // nothing pending

    CloudAPI.saveConfig('test-key', 'test-bin');
    AppState.data.projects.push({ id: 'p', name: 'Project', tasks: [] });
    AppState.save();
    assert.equal(AppState.flushPendingSync(), false); // small payload outlives the page
    assert.equal(AppState.autoSyncTimer, null);
    await AppState.syncChain;
    assert.deepEqual(sent, [{ method: 'PUT', keepalive: true, projects: 1 }]);

    // Too large for a keepalive request: the page asks before closing.
    AppState.data.projects[0].tasks = Array.from({ length: 400 }, (_, index) => ({ id: `t${index}`, name: '示例任务',
        startDate: '2026-10-05T09:00', endDate: '2026-10-06T09:00', notes: '备注'.repeat(40) }));
    AppState.save();
    assert.equal(AppState.flushPendingSync(), true);
    await AppState.syncChain;
    assert.equal(sent[1].keepalive, false);
    AppState.cancelAutoSync();
});
