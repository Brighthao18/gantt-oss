import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function enter(page, profile = '示例档案') {
    await page.goto('/');
    await page.locator('#loginUsername').fill(profile);
    await page.locator('#loginBtn').click();
    await expect(page.locator('#loginModal')).not.toHaveClass(/active/);
}
async function addProject(page, name = '示例研究计划') {
    await page.locator('#addProjectBtn').click();
    await page.locator('#projectName').fill(name);
    await page.locator('#saveProject').click();
    await page.locator('.project-item').filter({ hasText: name }).click();
}
async function futureDates(page) {
    return page.evaluate(() => {
        const format = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}T09:00`;
        const start = new Date(); start.setDate(start.getDate() + 2);
        const end = new Date(); end.setDate(end.getDate() + 8);
        return [format(start), format(end)];
    });
}
async function addTask(page, name = '文献整理') {
    const [start, end] = await futureDates(page);
    await page.locator('#addTaskBtn').click();
    await page.locator('#taskName').fill(name);
    await page.locator('#startDate').fill(start);
    await page.locator('#endDate').fill(end);
    await page.locator('#taskNotes').fill('示例备注，仅用于测试');
    await page.locator('#saveTask').click();
    await expect(page.locator('.task-name').filter({ hasText: name })).toBeVisible();
}
// Stores fictional data for a profile that has not been opened yet. Task dates are [days from today, 'HH:MM'].
async function seedProfile(page, profile, projects) {
    await page.evaluate(([profile, projects]) => {
        const at = ([days, time]) => {
            const date = new Date(); date.setDate(date.getDate() + days);
            return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}T${time}`;
        };
        localStorage.setItem(`gantt_data_${profile}`, JSON.stringify({ version: 1, lastModified: 1,
            projects: projects.map(project => ({ ...project, tasks: project.tasks.map(({ start, end, ...task }) => ({
                startDate: at(start), endDate: at(end), color: '#6366f1', completed: false, recurrence: 0, ...task })) })) }));
    }, [profile, projects]);
}
// Header label of the cell that contains each bar's left edge on screen, in display order.
function barStartLabels(page) {
    return page.evaluate(() => {
        const cells = [...document.querySelectorAll('#timelineHeader .timeline-cell')];
        const origin = cells[0].getBoundingClientRect().left;
        const cellWidth = cells[0].getBoundingClientRect().width;
        return [...document.querySelectorAll('.gantt-bar')].map(bar =>
            cells[Math.floor((bar.getBoundingClientRect().left - origin) / cellWidth + 1e-6)].querySelector('.day-num').textContent);
    });
}
// Confirmations are in-page dialogs, not native confirm() boxes.
async function logout(page) {
    await page.locator('#logoutBtn').click();
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('#loginModal')).toHaveClass(/active/);
}

test('local use creates and persists tasks, changes views, completes and deletes tasks', async ({ page }) => {
    const errors = [];
    const external = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!request.url().startsWith('http://127.0.0.1:4175/')) external.push(request.url()); });
    await enter(page);
    await expect(page.locator('#autoSyncStatus')).toHaveClass(/disabled/);
    await addProject(page);
    await addTask(page);
    await page.reload();
    await page.locator('.project-item').click();
    await expect(page.locator('.task-name')).toHaveText('文献整理');
    for (const mode of ['week', 'month', 'day']) {
        await page.locator(`[data-view="${mode}"]`).click();
        await expect(page.locator('.gantt-bar')).toBeVisible();
    }
    await page.locator('.task-checkbox').click();
    await expect(page.locator('.task-name')).toHaveClass(/completed/);
    await page.locator('.task-name').click();
    await page.locator('#deleteTask').click();
    await expect(page.locator('#dialogTitle')).toHaveText('删除任务“文献整理”？');
    await page.locator('#dialogCancel').click();
    await expect(page.locator('#taskModal')).toHaveClass(/active/);
    await page.locator('#deleteTask').click();
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('.task-name')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
});

test('PNG preview and downloaded PNG are readable', async ({ page }) => {
    await enter(page); await addProject(page); await addTask(page);
    await page.locator('#exportBtn').click();
    await expect(page.locator('#exportPreview canvas')).toBeVisible();
    for (const style of ['light', 'academic', 'cyber', 'cartoon', 'festive', 'dark']) {
        await page.locator(`label:has(input[name="exportStyle"][value="${style}"])`).click();
        await expect(page.locator(`input[name="exportStyle"][value="${style}"]`)).toBeChecked();
        await expect(page.locator('#exportPreview canvas')).toBeVisible();
    }
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#doExport').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^示例研究计划_甘特图_\d{4}-\d{2}-\d{2}\.png$/);
    const bytes = await readFile(await download.path());
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(bytes.readUInt32BE(16)).toBeGreaterThan(300);
    expect(bytes.readUInt32BE(20)).toBeGreaterThan(300);
});

test('settings, data, and pending uploads remain isolated when switching profiles', async ({ page }) => {
    let providerCalls = 0;
    await page.route('https://api.jsonbin.io/**', async route => {
        providerCalls++;
        await route.fulfill({ json: { metadata: { id: 'test-bin' }, record: { projects: [] } } });
    });
    await enter(page, '档案甲'); await addProject(page, '甲的项目');
    await page.locator('#settingsBtn').click();
    await page.locator('#jsonbinApiKey').fill('test-profile-key');
    await page.locator('#notificationEmail').fill('you@example.com');
    await page.locator('#saveSettings').click();
    await expect(page.locator('#settingsModal')).not.toHaveClass(/active/);
    await logout(page);
    await page.locator('#loginUsername').fill('档案乙'); await page.locator('#loginBtn').click();
    await page.locator('#settingsBtn').click();
    await expect(page.locator('#jsonbinApiKey')).toHaveValue('');
    await expect(page.locator('#notificationEmail')).toHaveValue('');
    await expect(page.locator('.project-item')).toHaveCount(0);
    expect(await page.evaluate(() => AppState.autoSyncTimer)).toBeNull();
    expect(providerCalls).toBe(0);
});

test('blank key disables cloud sync for the active profile', async ({ page }) => {
    await enter(page);
    await page.evaluate(() => { CloudAPI.saveConfig('test-key', 'test-bin'); AppState.scheduleAutoSync(); });
    await page.locator('#settingsBtn').click();
    await page.locator('#jsonbinApiKey').fill('');
    await page.locator('#saveSettings').click();
    expect(await page.evaluate(() => CloudAPI.isConfigured())).toBe(false);
    expect(await page.evaluate(() => AppState.autoSyncTimer)).toBeNull();
    await expect(page.locator('#autoSyncStatus')).toHaveClass(/disabled/);
});

test('hostile profile, attribute and style strings are rendered as inert text', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await enter(page, '<img src=x>');
    const dates = await futureDates(page);
    await page.evaluate(([startDate, endDate]) => {
        globalThis.injectionRan = false;
        AppState.data.projects = [{ id: 'project" data-injected="yes', name: '<script>example()</script>', tasks: [{
            id: 'task" data-injected="yes', name: '<img src=x onerror="injectionRan=true">',
            startDate, endDate,
            notes: '" onmouseover="injectionRan=true', color: 'red;" data-injected="yes', completed: false
        }] }];
        UI.selectProject(AppState.data.projects[0].id);
        UI.showToast('<img src=x onerror="injectionRan=true">');
    }, dates);
    await expect(page.locator('[data-injected]')).toHaveCount(0);
    await expect(page.locator('.task-name img, .toast-message img, .project-name script')).toHaveCount(0);
    await expect(page.locator('.gantt-bar')).toHaveCSS('background-color', 'rgb(99, 102, 241)');
    expect(await page.evaluate(() => globalThis.injectionRan)).toBe(false);
    expect(errors).toEqual([]);
});

test('static server exposes public browser assets only and applies CSP', async ({ request }) => {
    const home = await request.get('/');
    expect(home.status()).toBe(200);
    expect(home.headers()['content-security-policy']).toContain("script-src 'self';");
    for (const path of ['/.dev.vars', '/wrangler.jsonc', '/worker.js', '/package.json', '/.git/config', '/Codex/work/', '/%2e%2e/.dev.vars']) {
        expect((await request.get(path)).status()).toBe(404);
    }
    expect((await request.post('/')).status()).toBe(405);
});

test('sample overview screenshot uses fictional data only', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await enter(page, '示例档案');
    await page.evaluate(() => {
        const start = new Date(); start.setDate(start.getDate() - 2); start.setHours(9, 0, 0, 0);
        const format = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}T09:00`;
        const tasks = [ ['资料准备', 0, 2, '#6366f1'], ['文献整理', 1, 5, '#0ea5e9'],
            ['实验计划', 3, 8, '#10b981'], ['阶段汇报', 6, 10, '#f59e0b'] ].map(([name, offset, duration, color], index) => {
            const from = new Date(start); from.setDate(from.getDate()+offset);
            const to = new Date(start); to.setDate(to.getDate()+duration);
            return { id: `sample-task-${index}`, name, startDate: format(from), endDate: format(to), color,
                notes: '虚构任务，仅用于展示', completed: false, recurrence: 0, reminder: { enabled: false } };
        });
        AppState.data.projects = [{ id: 'sample-project', name: '示例研究计划', tasks }];
        UI.selectProject('sample-project');
        document.getElementById('toastContainer').replaceChildren();
    });
    await expect(page.locator('.gantt-bar')).toHaveCount(4);
    // Screenshots are test artifacts; normal test runs never rewrite documentation.
    await page.screenshot({ path: testInfo.outputPath('overview.png'), fullPage: true, animations: 'disabled' });
});

test('configured upload and download round-trip fictional project data', async ({ page }) => {
    let cloud;
    await page.route('https://api.jsonbin.io/**', async route => {
        if (route.request().method() === 'PUT') {
            cloud = route.request().postDataJSON();
            await route.fulfill({ json: { metadata: { id: 'test-bin' } } });
        } else await route.fulfill({ json: { record: cloud } });
    });
    await enter(page); await addProject(page, '本地示例项目');
    await page.evaluate(() => {
        CloudAPI.saveConfig('test-key', 'test-bin');
        CloudAPI.saveProfileSetting('notification_email', 'you@example.com');
    });
    await page.locator('#uploadBtn').click();
    await expect(page.locator('#uploadBtn')).toBeEnabled();
    expect(cloud.notificationEmail).toBe('you@example.com');
    cloud.projects[0].name = '云端示例项目';
    // Downloading replaces local data, so it asks first and warns when the cloud copy is older.
    cloud.lastModified = 1;
    await page.locator('#downloadBtn').click();
    await expect(page.locator('#dialogDetails li')).toHaveCount(3);
    await expect(page.locator('#dialogDetails')).toContainText('1 个项目');
    await expect(page.locator('#dialogDetails .dialog-warning')).toContainText('云端数据比本地旧');
    await page.keyboard.press('Escape');
    await expect(page.locator('.toast-message').filter({ hasText: '已取消下载' })).toBeVisible();
    await expect(page.locator('.project-name')).toHaveText('本地示例项目');
    await page.locator('#downloadBtn').click();
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('.project-name')).toHaveText('云端示例项目');
    expect(await page.evaluate(() => DataStore.load().projects[0].name)).toBe('云端示例项目');
});

test('a delayed download cannot overwrite another profile after logout', async ({ page }) => {
    let release;
    let requested = false;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route('https://api.jsonbin.io/**', async route => {
        requested = true;
        await waiting;
        await route.fulfill({ json: { record: { projects: [{ id: 'old-project', name: '旧档案项目', tasks: [] }] } } });
    });
    await enter(page, '档案甲');
    await page.evaluate(() => CloudAPI.saveConfig('test-key', 'test-bin'));
    await page.locator('#downloadBtn').click();
    await expect.poll(() => requested).toBe(true);
    await logout(page);
    await page.locator('#loginUsername').fill('档案乙'); await page.locator('#loginBtn').click();
    release();
    await expect(page.locator('#downloadBtn')).toBeEnabled();
    await expect(page.locator('.project-item')).toHaveCount(0);
    expect(await page.evaluate(() => DataStore.load().projects)).toEqual([]);
});

test('bars start in the header cell of their start date in every view, with zoom and scrolling', async ({ page }) => {
    await page.goto('/');
    await seedProfile(page, '时间轴档案', [{ id: 'timeline-project', name: '示例时间轴', tasks: [
        { id: 'started', name: '进行中任务', start: [-2, '09:00'], end: [3, '18:00'] },
        { id: 'later', name: '后续任务', start: [20, '09:00'], end: [40, '18:00'] }
    ] }]);
    await page.locator('#loginUsername').fill('时间轴档案');
    await page.locator('#loginBtn').click();
    // The sidebar lists existing projects right after login.
    await expect(page.locator('.project-name')).toHaveText(['示例时间轴']);
    const expected = await page.evaluate(() => {
        const starts = [-2, 20].map(days => { const date = new Date(); date.setDate(date.getDate() + days); return date; });
        const label = date => `${date.getMonth() + 1}/${date.getDate()}`;
        const monday = date => { const day = new Date(date); day.setDate(day.getDate() - (day.getDay() + 6) % 7); return day; };
        return { day: starts.map(date => `${date.getDate()}`), week: starts.map(date => label(monday(date))), month: starts.map(date => `${date.getMonth() + 1}月`) };
    });
    for (const [title, select] of [['汇总视图', null], ['示例时间轴', '.project-item']]) {
        if (select) await page.locator(select).click();
        for (const mode of ['week', 'month', 'day']) {
            await page.locator(`[data-view="${mode}"]`).click();
            await expect(page.locator('#currentProjectName')).toHaveText(title);
            await expect(page.locator('.gantt-bar')).toHaveCount(2);
            expect(await barStartLabels(page)).toEqual(expected[mode]);
        }
        await expect(page.locator('#timelineHeader .timeline-cell.today')).toHaveCount(1);
    }

    // Zooming changes one CSS variable: the same elements are resized, none are rebuilt, and bars stay on their dates.
    await page.evaluate(() => { window.barBeforeZoom = document.querySelector('.gantt-bar'); });
    await page.locator('#timelineHeader').hover();
    await page.mouse.wheel(0, -200);
    await expect.poll(() => page.evaluate(() => AppState.zoomLevel)).toBeGreaterThan(1);
    const zoomed = await page.evaluate(() => ({
        sameElement: document.querySelector('.gantt-bar') === window.barBeforeZoom,
        headerCell: document.querySelector('#timelineHeader .timeline-cell').getBoundingClientRect().width,
        variable: parseFloat(getComputedStyle(document.getElementById('ganttCanvas')).getPropertyValue('--cell-w')),
        gridCells: document.querySelectorAll('.grid-line').length }));
    expect(zoomed.sameElement).toBe(true);
    expect(zoomed.headerCell).toBeGreaterThan(40);
    expect(zoomed.variable).toBe(zoomed.headerCell);
    expect(zoomed.gridCells).toBe(0);
    expect(await barStartLabels(page)).toEqual(expected.day);

    // The scroll position survives a re-render.
    await page.locator('#ganttViewport').evaluate(viewport => { viewport.scrollLeft = 120; });
    await expect.poll(() => page.evaluate(() => UI.positionedScrollLeft !== 120 && Boolean(UI.timelineAnchor))).toBe(true);
    await page.waitForTimeout(50);
    await page.locator('[data-view="day"]').click();
    expect(await page.locator('#ganttViewport').evaluate(viewport => viewport.scrollLeft)).toBe(120);

    await page.locator('#summaryViewEntry').click();
    await page.locator('#timelineHeader').hover();
    await page.mouse.wheel(0, 200);
    await expect(page.locator('#currentProjectName')).toHaveText('汇总视图');
    await expect(page.locator('.gantt-bar')).toHaveCount(2);
});

test('completed recurring tasks continue as editable local-time tasks', async ({ page }) => {
    await enter(page); await addProject(page);
    const [start, end] = await futureDates(page);
    await page.locator('#addTaskBtn').click();
    await page.locator('#taskName').fill('每周例会');
    await page.locator('#startDate').fill(start);
    await page.locator('#endDate').fill(end);
    await page.locator('#taskRecurrence').selectOption('7');
    await page.locator('#saveTask').click();
    await page.locator('.task-checkbox').click();
    await expect(page.locator('.toast-message').filter({ hasText: '已创建下一个周期任务' })).toBeVisible();
    await expect(page.locator('.task-checkbox.checked')).toHaveCount(0);
    const next = await page.evaluate(() => AppState.getCurrentProject().tasks[0]);
    expect(next.startDate).toMatch(/^\d{4}-\d{2}-\d{2}T09:00$/);
    await page.locator('.task-name').click();
    await expect(page.locator('#startDate')).toHaveValue(next.startDate);
    await expect(page.locator('#endDate')).toHaveValue(next.endDate);
    await page.keyboard.press('Escape');
    await expect(page.locator('#taskModal')).not.toHaveClass(/active/);

    // Earlier versions saved recurring tasks as UTC ISO strings, which datetime-local inputs reject.
    const local = await page.evaluate(() => {
        const start = new Date(); start.setDate(start.getDate() + 3); start.setHours(9, 0, 0, 0);
        const end = new Date(start); end.setHours(11);
        Object.assign(AppState.getCurrentProject().tasks[0], { startDate: start.toISOString(), endDate: end.toISOString() });
        UI.render();
        const format = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}T${String(date.getHours()).padStart(2,'0')}:00`;
        return [format(start), format(end)];
    });
    await page.locator('.task-name').click();
    await expect(page.locator('#startDate')).toHaveValue(local[0]);
    await expect(page.locator('#endDate')).toHaveValue(local[1]);
    await page.locator('#saveTask').click();
    await expect(page.locator('#taskModal')).not.toHaveClass(/active/);
    expect(await page.evaluate(() => AppState.getCurrentProject().tasks[0].startDate)).toBe(local[0]);
});

test('overdue tasks are extended from today, and completing a recurring one continues it', async ({ page }) => {
    await page.goto('/');
    await seedProfile(page, '过期示例', [{ id: 'overdue-project', name: '过期项目', tasks: [
        { id: 'late', name: '十天前到期', start: [-20, '08:00'], end: [-10, '18:00'] },
        { id: 'weekly', name: '每周汇报', start: [-9, '09:00'], end: [-8, '10:00'], recurrence: 7 }
    ] }]);
    await page.locator('#loginUsername').fill('过期示例');
    await page.locator('#loginBtn').click();
    await expect(page.locator('#overdueModal')).toHaveClass(/active/);
    await expect(page.locator('.project-name')).toHaveText(['过期项目']);
    const late = page.locator('.overdue-task-item[data-task-id="late"]');
    await late.locator('[data-days="1"]').click();
    await late.locator('[data-action="custom"]').click();
    await page.locator('#dialogInput').fill('0');
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('#dialogError')).toContainText('1 到 365');
    await page.locator('#dialogCancel').click();
    await expect(late.locator('.overdue-action-btn.active')).toHaveText('+1天');
    await page.locator('.overdue-task-item[data-task-id="weekly"] [data-action="complete"]').click();
    await page.locator('#confirmOverdue').click();

    const result = await page.evaluate(() => {
        const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
        return { tasks: AppState.data.projects[0].tasks, overdue: UI.checkOverdueTasks().length,
            tomorrow: `${tomorrow.getFullYear()}-${String(tomorrow.getMonth()+1).padStart(2,'0')}-${String(tomorrow.getDate()).padStart(2,'0')}` };
    });
    expect(result.overdue).toBe(0);
    expect(result.tasks.find(task => task.id === 'late').endDate).toBe(`${result.tomorrow}T18:00`);
    expect(result.tasks.find(task => task.id === 'weekly')).toBeUndefined();
    expect(result.tasks.find(task => task.name === '每周汇报')).toMatchObject({ completed: false, recurrence: 7 });
});

test('a profile switch in another tab is followed instead of overwriting either profile', async ({ context }) => {
    const first = await context.newPage();
    await enter(first, '档案甲'); await addProject(first, '甲的项目');
    const second = await context.newPage();
    await second.goto('/');
    await expect(second.locator('#userName')).toHaveText('档案甲');
    await logout(second);
    await expect(first.locator('#loginModal')).toHaveClass(/active/);
    await second.locator('#loginUsername').fill('档案乙');
    await second.locator('#loginBtn').click();
    await addProject(second, '乙的项目');
    await expect(first.locator('#userName')).toHaveText('档案乙');
    await expect(first.locator('.project-name')).toHaveText(['乙的项目']);
    await first.locator('.project-item').click();
    await addTask(first, '第一个标签页的任务');
    const stored = await first.evaluate(() => ['档案甲', '档案乙'].map(profile =>
        JSON.parse(localStorage.getItem(`gantt_data_${profile}`)).projects.map(project => [project.name, project.tasks.length])));
    expect(stored).toEqual([[['甲的项目', 0]], [['乙的项目', 1]]]);
});

test('changes saved in another tab of the same profile are kept', async ({ context }) => {
    const first = await context.newPage();
    await enter(first, '共享档案'); await addProject(first, '项目一');
    const second = await context.newPage();
    await second.goto('/');
    await addProject(second, '项目二');
    await expect(first.locator('.project-name')).toHaveText(['项目一', '项目二']);
    await addProject(first, '项目三');
    await expect(second.locator('.project-name')).toHaveText(['项目一', '项目二', '项目三']);
    expect(await first.evaluate(() => DataStore.load().projects.map(project => project.name)))
        .toEqual(['项目一', '项目二', '项目三']);
});

test('a tab that missed a profile switch saves to its own profile and resyncs before cloud actions', async ({ page }) => {
    let providerCalls = 0;
    await page.route('https://api.jsonbin.io/**', route => { providerCalls++; return route.fulfill({ json: {} }); });
    await enter(page, '档案甲'); await addProject(page, '甲的项目');
    // Same-page writes do not fire storage events, as if the event from another tab had not arrived yet.
    await page.evaluate(() => {
        localStorage.setItem('gantt_data_档案乙', JSON.stringify({ version: 1, lastModified: 1,
            projects: [{ id: 'second-project', name: '乙的项目', tasks: [] }] }));
        localStorage.setItem('jsonbin_api_key_档案乙', 'test-key');
        localStorage.setItem('jsonbin_bin_id_档案乙', 'test-bin');
        localStorage.setItem('gantt_current_user', '档案乙');
    });
    await page.locator('.project-menu').click();
    await page.locator('#projectName').fill('甲改名');
    await page.locator('#saveProject').click();
    expect(await page.evaluate(() => AppState.autoSyncTimer)).toBeNull();
    await page.locator('#uploadBtn').click();
    await expect(page.locator('#userName')).toHaveText('档案乙');
    await expect(page.locator('.project-name')).toHaveText(['乙的项目']);
    const stored = await page.evaluate(() => ['档案甲', '档案乙'].map(profile =>
        JSON.parse(localStorage.getItem(`gantt_data_${profile}`)).projects.map(project => project.name)));
    expect(stored).toEqual([['甲改名'], ['乙的项目']]);
    expect(providerCalls).toBe(0);
});

test('PNG export grows to fit many tasks instead of clipping them', async ({ page }) => {
    await enter(page); await addProject(page);
    const [startDate, endDate] = await futureDates(page);
    await page.evaluate(([startDate, endDate]) => {
        AppState.getCurrentProject().tasks = Array.from({ length: 40 }, (_, index) => ({ id: `bulk-${index}`,
            name: `示例任务${index + 1}`, startDate, endDate, color: '#6366f1', notes: '', completed: false }));
        AppState.save(); UI.render();
    }, [startDate, endDate]);
    await page.locator('#exportBtn').click();
    await expect(page.locator('#exportPreview canvas')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#doExport').click();
    const bytes = await readFile(await (await downloadPromise).path());
    // A4 landscape is 1123 x 794 px, drawn at 2x; 40 rows of 32 px need more height than one page.
    expect(bytes.readUInt32BE(16)).toBe(1123 * 2);
    expect(bytes.readUInt32BE(20)).toBeGreaterThan(40 * 32 * 2);
});

test('every export style renders, and an oversized export is trimmed with a clear notice', async ({ page }) => {
    await enter(page); await addProject(page);
    const [startDate, endDate] = await futureDates(page);
    const result = await page.evaluate(async ([startDate, endDate]) => {
        const makeTasks = count => Array.from({ length: count }, (_, index) => ({ id: `t-${index}`,
            name: `示例任务${index + 1}`, startDate, endDate, color: '#6366f1', notes: index === 0 ? '示例备注' : '', completed: false }));
        const styles = {};
        for (const style of Object.keys(EnhancedExport.themes)) {
            const canvas = await EnhancedExport.createCanvas({ name: '示例项目', tasks: makeTasks(6) }, 'a4-landscape', 'detailed', style);
            // The corner pixel shows the theme background was painted.
            const corner = [...canvas.getContext('2d').getImageData(2, 2, 1, 1).data];
            styles[style] = { width: canvas.width, height: canvas.height, scale: canvas.exportScale, painted: corner[3] === 255 };
        }
        const huge = await EnhancedExport.createCanvas({ name: '示例项目', tasks: makeTasks(2000) }, 'a4-landscape', 'simple', 'dark');
        AppState.getCurrentProject().tasks = makeTasks(2000);
        AppState.save(); UI.render();
        return { styles, huge: { width: huge.width, height: huge.height, scale: huge.exportScale, omitted: huge.omittedTasks } };
    }, [startDate, endDate]);

    expect(Object.keys(result.styles)).toEqual(['dark', 'light', 'academic', 'cyber', 'cartoon', 'festive']);
    for (const style of Object.values(result.styles)) {
        expect(style).toEqual({ width: 2246, height: 1588, scale: 2, painted: true });
    }
    expect(result.huge.scale).toBe(1);
    expect(result.huge.width).toBe(1123);
    expect(result.huge.height).toBeLessThanOrEqual(16000);
    expect(result.huge.omitted).toBeGreaterThan(1000);

    await page.locator('#exportBtn').click();
    await expect(page.locator('#exportPreview canvas')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#doExport').click();
    await downloadPromise;
    await expect(page.locator('.toast').filter({ hasText: '图片只包含前' })).toBeVisible();
});

test('a local backup file restores a profile, including on a fresh origin, and never includes credentials', async ({ page }) => {
    await enter(page, '备份档案'); await addProject(page, '备份项目'); await addTask(page, '备份任务');
    await page.evaluate(() => {
        CloudAPI.saveConfig('test-secret-key', 'test-bin');
        CloudAPI.saveProfileSetting('notification_email', 'you@example.com');
    });
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportBackupBtn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^甘特图备份_备份档案_\d{4}-\d{2}-\d{2}\.json$/);
    const text = await readFile(await download.path(), 'utf8');
    const backup = JSON.parse(text);
    expect(backup).toMatchObject({ app: 'gantt-oss', formatVersion: 1, profile: '备份档案' });
    expect(backup.data.projects.map(project => [project.name, project.tasks.map(task => task.name)])).toEqual([['备份项目', ['备份任务']]]);
    expect(text).not.toContain('test-secret-key');
    expect(text).not.toContain('you@example.com');

    // Restoring replaces existing data only after confirmation.
    await page.evaluate(() => { AppState.data.projects[0].name = '之后改名'; AppState.data.projects[0].tasks = []; AppState.save(); UI.render(); });
    const file = { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) };
    await page.locator('#importBackupFile').setInputFiles(file);
    await expect(page.locator('#dialogDetails li').first()).toContainText('当前：1 个项目、0 个任务');
    await expect(page.locator('#dialogDetails li').last()).toContainText('备份：1 个项目、1 个任务');
    await page.locator('#dialogCancel').click();
    await expect(page.locator('.project-name')).toHaveText(['之后改名']);

    await page.locator('#importBackupFile').setInputFiles({ ...file, buffer: Buffer.from('{"projects":"invalid"}') });
    await expect(page.locator('.toast-message').filter({ hasText: '格式无效' })).toBeVisible();
    expect(await page.evaluate(() => DataStore.load().projects[0].name)).toBe('之后改名');

    await page.locator('#importBackupFile').setInputFiles(file);
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('.project-name')).toHaveText(['备份项目']);
    expect(await page.evaluate(() => DataStore.load().projects[0].tasks[0].name)).toBe('备份任务');

    // A profile on another origin starts empty; the stored record copied from the old site restores it without a prompt.
    await logout(page);
    await page.locator('#loginUsername').fill('新站点档案'); await page.locator('#loginBtn').click();
    await page.locator('#importBackupFile').setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify(backup.data)) });
    await expect(page.locator('.project-name')).toHaveText(['备份项目']);
    await page.reload();
    await expect(page.locator('.gantt-bar')).toHaveCount(1);
});

test('tasks, projects and the summary entry work from the keyboard', async ({ page }) => {
    await enter(page); await addProject(page); await addTask(page);
    await page.locator('#summaryViewEntry').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#currentProjectName')).toHaveText('汇总视图');
    await page.locator('.project-item').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#currentProjectName')).toHaveText('示例研究计划');
    const checkbox = page.locator('.task-checkbox');
    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(checkbox).toHaveAttribute('aria-checked', 'true');
    await expect(checkbox).toBeFocused();
    await page.keyboard.press('Space');
    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    await page.locator('.task-name').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#taskModal')).toHaveClass(/active/);
    await expect(page.locator('#taskName')).toHaveValue('文献整理');
});

test('the chart opens at today, keeps the viewed date across re-renders, and points to off-screen bars', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 700 });
    await page.goto('/');
    await seedProfile(page, '定位档案', [{ id: 'position-project', name: '示例定位项目', tasks: [
        { id: 'long', name: '长期任务', start: [-160, '09:00'], end: [220, '18:00'] },
        { id: 'soon', name: '近期任务', start: [2, '09:00'], end: [4, '18:00'] },
        { id: 'far', name: '远期任务', start: [120, '09:00'], end: [121, '18:00'] }
    ] }]);
    await page.locator('#loginUsername').fill('定位档案');
    await page.locator('#loginBtn').click();
    const view = () => page.evaluate(() => {
        const viewport = document.getElementById('ganttViewport');
        // The visible part of the timeline: the viewport minus the fixed task column.
        const frame = viewport.getBoundingClientRect();
        const left = document.querySelector('.gantt-corner').getBoundingClientRect().right;
        const inView = element => { const box = element?.getBoundingClientRect(); return Boolean(box) && box.left >= left && box.right <= frame.right; };
        return { scrollLeft: viewport.scrollLeft, today: inView(document.querySelector('.timeline-cell.today')),
            bars: Object.fromEntries([...document.querySelectorAll('.gantt-bar')].map(bar => [bar.dataset.taskId, inView(bar)])),
            hints: [...document.querySelectorAll('.bar-hint.visible')].map(hint => `${hint.classList.contains('bar-hint-left') ? '<' : '>'}${hint.textContent.trim()}`) };
    });
    const farLabel = await page.evaluate(() => {
        const date = new Date(); date.setDate(date.getDate() + 120);
        const day = `${date.getMonth() + 1}/${date.getDate()}`;
        return `>${date.getFullYear() === new Date().getFullYear() ? day : `${date.getFullYear()}/${day}`}`;
    });

    // The timeline starts months before today; the view opens on today, not at the start.
    let state = await view();
    expect(state.scrollLeft).toBeGreaterThan(1000);
    expect(state.today).toBe(true);
    expect(state.bars).toMatchObject({ soon: true, far: false });
    expect(state.hints).toEqual([farLabel]);
    await expect(page.locator('.task-project')).toHaveText(['示例定位项目', '示例定位项目', '示例定位项目']);
    const home = state.scrollLeft;

    // The header and the task column stay fixed while the timeline scrolls under them.
    const fixed = () => page.evaluate(() => ['.gantt-corner', '.task-info', '.timeline-group span'].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top)]; }));
    const before = await fixed();
    await page.locator('#ganttViewport').evaluate(viewport => { viewport.scrollLeft += 200; });
    expect((await fixed()).slice(0, 2)).toEqual(before.slice(0, 2));
    await page.locator('#todayBtn').click();

    // The hint scrolls to its bar without leaving the summary view.
    await page.locator('.bar-hint.visible').click();
    await expect.poll(async () => (await view()).bars.far).toBe(true);
    await expect(page.locator('#currentProjectName')).toHaveText('汇总视图');
    expect((await view()).hints.some(hint => hint.startsWith('<'))).toBe(true);
    await page.locator('#todayBtn').click();
    expect((await view()).scrollLeft).toBe(home);

    // A position the user scrolled to survives view switches, including a view too narrow to scroll.
    await page.locator('#ganttViewport').evaluate(viewport => { viewport.scrollLeft += 400; });
    await expect.poll(() => page.evaluate(() => Boolean(UI.timelineAnchor) && UI.positionedScrollLeft !== document.getElementById('ganttViewport').scrollLeft)).toBe(true);
    await page.waitForTimeout(50);
    for (const mode of ['week', 'month', 'day']) await page.locator(`[data-view="${mode}"]`).click();
    state = await view();
    expect(Math.abs(state.scrollLeft - (home + 400))).toBeLessThanOrEqual(1);

    // Another project starts at today again.
    await page.locator('.project-item').click();
    state = await view();
    expect(state.today).toBe(true);
    expect(state.scrollLeft).toBe(home);
});

test('custom reminder and recurrence days are validated before a task is saved', async ({ page }) => {
    await enter(page); await addProject(page);
    const [start, end] = await futureDates(page);
    await page.locator('#addTaskBtn').click();
    await page.locator('#taskName').fill('校验任务');
    await page.locator('#startDate').fill(start);
    await page.locator('#endDate').fill(end);
    await page.locator('#taskRecurrence').selectOption('custom');
    await page.locator('#recurrenceCustomDays').fill('');
    await page.locator('#saveTask').click();
    await expect(page.locator('.toast-message').filter({ hasText: '自定义重复周期' })).toBeVisible();
    await expect(page.locator('#taskModal')).toHaveClass(/active/);
    await page.locator('#recurrenceCustomDays').fill('10');
    await page.locator('#reminderEnabled').check();
    await page.locator('#remindCustom').check();
    await page.locator('#remindCustomDays').fill('400');
    await page.locator('#saveTask').click();
    await expect(page.locator('.toast-message').filter({ hasText: '自定义提醒天数' })).toBeVisible();
    expect(await page.evaluate(() => AppState.getCurrentProject().tasks.length)).toBe(0);
    await page.locator('#remindCustomDays').fill('5');
    await page.locator('#saveTask').click();
    await expect(page.locator('#taskModal')).not.toHaveClass(/active/);
    expect(await page.evaluate(() => { const task = AppState.getCurrentProject().tasks[0]; return [task.recurrence, task.reminder.timing]; }))
        .toEqual([10, [1, 5]]);
});

test('browser reminders ask for permission on save and notify once for tasks due on a chosen day', async ({ page }) => {
    await page.addInitScript(() => {
        window.shownNotifications = [];
        window.Notification = class {
            static permission = 'default';
            static requestPermission() { window.Notification.permission = 'granted'; return Promise.resolve('granted'); }
            constructor(title, options) { window.shownNotifications.push(`${title}｜${options.body}`); }
        };
    });
    await enter(page); await addProject(page, '提醒项目');
    const tomorrow = await page.evaluate(() => {
        const date = new Date(); date.setDate(date.getDate() + 1);
        return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    });
    await page.locator('#addTaskBtn').click();
    await page.locator('#taskName').fill('明天交报告');
    await page.locator('#startDate').fill(`${tomorrow}T09:00`);
    await page.locator('#endDate').fill(`${tomorrow}T18:00`);
    await page.locator('#reminderEnabled').check();
    await expect(page.locator('#reminderBrowserHint')).toContainText('保存任务时会请求通知权限');
    await expect(page.locator('#reminderBrowserHint')).toContainText('仅在本页面打开时提醒');
    await page.locator('#saveTask').click();
    await expect.poll(() => page.evaluate(() => window.shownNotifications)).toEqual(['任务提醒：明天交报告｜提醒项目 · 明天到期']);
    // Reloading, or checking again, does not repeat today's reminder.
    await page.reload();
    await page.evaluate(() => Reminders.check());
    expect(await page.evaluate(() => window.shownNotifications)).toEqual([]);
    // A completed task is not announced.
    await page.evaluate(() => { localStorage.removeItem('gantt_reminder_log_示例档案'); AppState.data.projects[0].tasks[0].completed = true; });
    expect(await page.evaluate(() => Reminders.check().length)).toBe(0);
});

test('an edit waiting for auto-sync is uploaded when the page is closed', async ({ page }) => {
    const uploads = [];
    const keepalive = [];
    await page.addInitScript(() => {
        const original = window.fetch;
        window.keepaliveFlags = [];
        window.fetch = (url, init) => { window.keepaliveFlags.push(Boolean(init?.keepalive)); return original(url, init); };
    });
    await page.route('https://api.jsonbin.io/**', async route => {
        keepalive.push(...await page.evaluate(() => window.keepaliveFlags.splice(0)));
        uploads.push(route.request().postDataJSON().projects.map(project => project.name));
        return route.fulfill({ json: { metadata: { id: 'test-bin' } } });
    });
    await enter(page);
    await page.evaluate(() => CloudAPI.saveConfig('test-key', 'test-bin'));
    await addProject(page, '关闭前新增');
    expect(await page.evaluate(() => AppState.autoSyncTimer !== null)).toBe(true);
    expect(uploads).toEqual([]);
    // Leaving the page sends the upload at once, as a keepalive request the browser completes after the page is gone,
    // instead of dropping the 5 s timer. The unload events are dispatched directly: request interception cannot
    // reliably observe requests from a page that is really being torn down.
    const asked = await page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    });
    expect(asked).toBe(false); // small enough to outlive the page, so there is no "leave site?" prompt
    await expect.poll(() => uploads).toEqual([['关闭前新增']]);
    expect(keepalive).toEqual([true]);
    // Moving the tab to the background does the same.
    await addProject(page, '切到后台前新增');
    await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => uploads.length).toBe(2);
    expect(uploads[1]).toEqual(['关闭前新增', '切到后台前新增']);
    expect(await page.evaluate(() => AppState.autoSyncTimer)).toBeNull();
});

const pickTheme = async (page, choice) => {
    await page.locator('#themeToggle').click();
    await page.locator(`#themeMenu [data-theme-choice="${choice}"]`).click();
    await expect(page.locator('#themeMenu')).toBeHidden();
};
const THEMES = ['dark', 'light', 'academic', 'cyber', 'cartoon', 'festive'];

test('the theme follows the system until one is picked, then persists and reaches other tabs', async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: 'light' });
    const page = await context.newPage();
    const theme = target => target.evaluate(() => document.documentElement.dataset.theme);
    const surface = target => target.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await enter(page);
    expect(await theme(page)).toBe('light');
    const lightSurface = await surface(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => theme(page)).toBe('dark');
    expect(await surface(page)).not.toBe(lightSurface);

    const other = await context.newPage();
    await other.goto('/');
    await pickTheme(page, 'light');
    expect(await theme(page)).toBe('light');
    await expect.poll(() => theme(other)).toBe('light');
    // An explicit choice wins over the system setting, including on the next load before the app script runs.
    await page.reload();
    expect(await theme(page)).toBe('light');
    expect(await page.evaluate(() => localStorage.getItem('gantt_theme'))).toBe('light');
    // Native date and time controls follow the theme instead of staying white on dark.
    await pickTheme(page, 'cyber');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
    await expect.poll(() => theme(other)).toBe('cyber');

    // "Follow the system" clears the choice here and in the other tab.
    await pickTheme(page, 'system');
    expect(await page.evaluate(() => localStorage.getItem('gantt_theme'))).toBeNull();
    expect(await theme(page)).toBe('dark');
    // The other tab was not switched to a dark system setting, so it goes back to light.
    await expect.poll(() => theme(other)).toBe('light');
    // A stored value from some other version is ignored instead of leaving the page unstyled.
    await page.evaluate(() => localStorage.setItem('gantt_theme', 'unknown-theme'));
    await page.reload();
    expect(await theme(page)).toBe('dark');
    await context.close();
});

test('the theme menu lists every theme and works from the keyboard', async ({ page }) => {
    await enter(page);
    const toggle = page.locator('#themeToggle');
    const menu = page.locator('#themeMenu');
    await expect(menu).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await menu.locator('[data-theme-choice]').evaluateAll(options => options.map(option => option.dataset.themeChoice)))
        .toEqual(['system', ...THEMES]);
    // Nothing chosen yet: "follow the system" is the checked and focused item.
    await expect(menu.locator('[aria-checked="true"]')).toHaveAttribute('data-theme-choice', 'system');
    await expect(menu.locator('[data-theme-choice="system"]')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator('[data-theme-choice="dark"]')).toBeFocused();
    await page.keyboard.press('End');
    await expect(menu.locator('[data-theme-choice="festive"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('festive');

    // Escape closes only the menu; a click outside closes it as well.
    await toggle.click();
    await expect(menu.locator('[aria-checked="true"]')).toHaveAttribute('data-theme-choice', 'festive');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await page.locator('#ganttContainer').click({ position: { x: 300, y: 300 } });
    await expect(menu).toBeHidden();
    // The menu stays inside the window on a phone.
    await page.setViewportSize({ width: 390, height: 780 });
    await toggle.click();
    const box = await menu.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
});

test('every theme keeps text readable and gives the page its own look', async ({ page }) => {
    await enter(page); await addProject(page); await addTask(page, '示例任务');
    await page.evaluate(() => {
        const day = offset => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T09:00`; };
        AppState.getCurrentProject().tasks.push({ id: 'late', name: '示例过期任务', startDate: day(-9), endDate: day(-5), color: '#6366f1', notes: '', completed: false });
        AppState.save(); UI.render();
    });
    const surfaces = new Set();
    for (const theme of THEMES) {
        await pickTheme(page, theme);
        await page.mouse.move(700, 600);
        // Colours ease between themes; measure once they have settled.
        await page.waitForTimeout(400);
        const result = await page.evaluate(() => {
            const parse = colour => colour.match(/[\d.]+/g).map(Number);
            const luminance = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
            const over = (top, base) => { const alpha = top[3] ?? 1; return [0, 1, 2].map(i => top[i] * alpha + base[i] * (1 - alpha)); };
            const backdrop = element => {
                const layers = [];
                for (let node = element; node; node = node.parentElement) {
                    const colour = parse(getComputedStyle(node).backgroundColor);
                    layers.push(colour);
                    if ((colour[3] ?? 1) === 1) break;
                }
                let base = layers.pop();
                while (layers.length) base = over(layers.pop(), base);
                return base;
            };
            const contrast = selector => {
                const element = document.querySelector(selector);
                const base = backdrop(element);
                const [light, dark] = [luminance(over(parse(getComputedStyle(element).color), base)), luminance(base)].sort((a, b) => b - a);
                return (light + 0.05) / (dark + 0.05);
            };
            const selectors = ['.current-project-name', '.logo', '.project-item.active .project-name', '.section-header', '.task-name',
                '.task-dates', '.task-due.due-overdue', '.timeline-cell .day-num', '.timeline-cell.today .day-num', '.btn-tool',
                '.btn-view:not(.active)', '.btn-view.active', '.btn-sync', '.sync-text', '.btn-settings', '.gantt-corner', '.user-name'];
            return {
                low: selectors.map(selector => [selector, contrast(selector)]).filter(([, ratio]) => ratio < 4.5).map(([selector, ratio]) => `${selector} ${ratio.toFixed(2)}`),
                surface: getComputedStyle(document.body).backgroundColor + getComputedStyle(document.querySelector('.gantt-card')).backgroundColor,
                bar: getComputedStyle(document.querySelector('.gantt-bar')).backgroundColor
            };
        });
        expect(result.low, `low-contrast text in the ${theme} theme`).toEqual([]);
        // The task's own colour is kept in every theme.
        expect(result.bar).toBe('rgb(99, 102, 241)');
        surfaces.add(result.surface);
    }
    expect(surfaces.size).toBe(THEMES.length);
});

test('task bars keep their colour when an extension strips inline custom properties', async ({ page }) => {
    await enter(page); await addProject(page); await addTask(page, '示例任务');
    await page.evaluate(() => { AppState.getCurrentProject().tasks[0].color = '#10b981'; AppState.save(); UI.render(); });
    // Colour-rewriting extensions replace the page's variables; the fill must not depend on them.
    await page.addStyleTag({ content: '.gantt-bar { --bar-color: initial !important; }' });
    expect(await page.locator('.gantt-bar').evaluate(bar => getComputedStyle(bar).backgroundColor)).toBe('rgb(16, 185, 129)');
    expect(await page.locator('meta[name="darkreader-lock"]').count()).toBe(1);
});

test('the export style starts from the interface theme until one is picked by hand', async ({ page }) => {
    await enter(page); await addProject(page); await addTask(page, '示例任务');
    const checkedStyle = () => page.evaluate(() => document.querySelector('input[name="exportStyle"]:checked').value);
    const current = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.locator('#exportBtn').click();
    await expect(page.locator('#exportPreview canvas')).toBeVisible();
    expect(await checkedStyle()).toBe(current);
    await page.locator('#cancelExport').click();

    // Interface themes and export styles share their names.
    for (const theme of ['festive', 'academic']) {
        await pickTheme(page, theme);
        await page.locator('#exportBtn').click();
        expect(await checkedStyle()).toBe(theme);
        await page.locator('#cancelExport').click();
    }
    // A style picked by hand is kept when the theme changes again.
    await page.locator('#exportBtn').click();
    await page.locator('input[name="exportStyle"][value="cartoon"]').check({ force: true });
    await page.locator('#cancelExport').click();
    await pickTheme(page, 'cyber');
    await page.locator('#exportBtn').click();
    expect(await checkedStyle()).toBe('cartoon');
});

test('confirmation dialogs trap focus, close with Escape, and default to the safe action', async ({ page }) => {
    await enter(page); await addProject(page, '待删除项目');
    await page.locator('.project-menu').click();
    await page.locator('#deleteProject').click();
    await expect(page.locator('#dialogModal')).toHaveClass(/active/);
    await expect(page.locator('#dialogCancel')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#dialogConfirm')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#dialogCancel')).toBeFocused();
    // Escape closes only the dialog; the form underneath stays open and nothing is deleted.
    await page.keyboard.press('Escape');
    await expect(page.locator('#dialogModal')).not.toHaveClass(/active/);
    await expect(page.locator('#projectModal')).toHaveClass(/active/);
    await expect(page.locator('#deleteProject')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // focus is on "取消"
    await expect(page.locator('#dialogModal')).not.toHaveClass(/active/);
    expect(await page.evaluate(() => AppState.data.projects.length)).toBe(1);
    await page.locator('#deleteProject').click();
    await page.locator('#dialogConfirm').click();
    await expect(page.locator('.project-item')).toHaveCount(0);
    await expect(page.locator('#emptyTitle')).toHaveText('开始管理你的项目');
});

test('a large chart stays small in the DOM, and zoom keeps the date under the pointer', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.goto('/');
    await seedProfile(page, '大型档案', [{ id: 'large-project', name: '大型项目', tasks: Array.from({ length: 200 }, (_, index) => (
        { id: `task-${index}`, name: `示例任务 ${index + 1}`, start: [index === 0 ? -170 : index % 150, '09:00'], end: [index === 0 ? 195 : index % 150 + 4, '18:00'] })) }]);
    await page.locator('#loginUsername').fill('大型档案');
    await page.locator('#loginBtn').click();
    await page.locator('.project-item').click();
    await expect(page.locator('.gantt-task-row')).toHaveCount(200);
    // 200 rows across a year used to need about 80,000 elements, most of them grid lines.
    const size = await page.evaluate(() => ({ chart: document.querySelectorAll('#ganttCard *').length,
        perRow: document.querySelector('.gantt-task-row').querySelectorAll('*').length, cells: document.querySelectorAll('.timeline-cell').length }));
    expect(size.cells).toBeGreaterThan(360);
    expect(size.perRow).toBeLessThan(25);
    expect(size.chart).toBeLessThan(200 * 25 + size.cells * 3 + 100);

    // The header stays in place when the rows scroll vertically.
    const headerTop = () => page.locator('#ganttHeader').evaluate(header => Math.round(header.getBoundingClientRect().top));
    const top = await headerTop();
    await page.locator('#ganttViewport').evaluate(viewport => { viewport.scrollTop = 3000; });
    expect(await headerTop()).toBe(top);

    // Ctrl + wheel zooms anywhere on the chart, around the pointer.
    const box = await page.locator('#ganttViewport').boundingBox();
    const pointer = { x: box.x + 900, y: box.y + 300 };
    const dateAtPointer = () => page.evaluate(x => {
        const viewport = document.getElementById('ganttViewport');
        const offset = x - viewport.getBoundingClientRect().left - UI.timeline.infoWidth;
        return UI.cellsToDate((viewport.scrollLeft + offset) / UI.timeline.cellWidth, UI.timeline.range).getTime();
    }, pointer.x);
    await page.mouse.move(pointer.x, pointer.y);
    const before = await dateAtPointer();
    await page.keyboard.down('Control');
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expect.poll(() => page.evaluate(() => AppState.zoomLevel)).toBeGreaterThan(1.2);
    // Within a small fraction of a day: scroll positions are whole pixels.
    expect(Math.abs(await dateAtPointer() - before)).toBeLessThan(86400000 / 20);
    // A plain wheel over the rows scrolls instead of zooming.
    const zoom = await page.evaluate(() => AppState.zoomLevel);
    await page.mouse.wheel(0, 300);
    expect(await page.evaluate(() => AppState.zoomLevel)).toBe(zoom);
});

test('on a phone the sidebar is a drawer, and edit controls do not depend on hover', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await enter(page);
    const sidebarLeft = () => page.locator('#sidebar').evaluate(sidebar => Math.round(sidebar.getBoundingClientRect().right));
    expect(await sidebarLeft()).toBeLessThanOrEqual(0);
    await page.locator('#sidebarToggle').click();
    await expect.poll(sidebarLeft).toBeGreaterThan(200);
    await page.locator('#addProjectBtn').click();
    await page.locator('#projectName').fill('手机项目');
    await page.locator('#saveProject').click();
    // Creating a project opens it; the drawer stays open until something is chosen from it.
    await expect(page.locator('.project-menu')).toBeVisible();
    expect(await page.locator('.project-menu').evaluate(button => getComputedStyle(button).opacity)).toBe('1');
    await expect(page.locator('#logoutBtn')).toBeVisible();
    await page.locator('.project-item').click();
    await expect.poll(sidebarLeft).toBeLessThanOrEqual(0);
    await expect(page.locator('#currentProjectName')).toHaveText('手机项目');
    // Nothing overflows the screen horizontally.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await context.close();
});

test('the summary explains an empty state that is not the first run', async ({ page }) => {
    await enter(page);
    await expect(page.locator('#emptyTitle')).toHaveText('开始管理你的项目');
    await expect(page.locator('#emptyAddProject')).toBeVisible();
    await addProject(page); await addTask(page);
    await page.locator('.task-checkbox').click();
    await page.locator('#summaryViewEntry').click();
    await expect(page.locator('#emptyTitle')).toHaveText('没有未完成的任务');
    await expect(page.locator('#emptyAddProject')).toBeHidden();
    await expect(page.locator('#ganttCard')).toBeHidden();
});
