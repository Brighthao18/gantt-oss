import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../../api.js', import.meta.url), 'utf8');
function setup(initial = {}, fetch = async () => { throw new Error('Unexpected network request'); }) {
    const values = new Map(Object.entries(initial));
    const localStorage = { getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(String(key), String(value)), removeItem: key => values.delete(key) };
    const context = vm.createContext({ localStorage, fetch, AbortController, setTimeout, clearTimeout,
        console: { log() {}, error() {} } });
    vm.runInContext(`${source}\nglobalThis.api = CloudAPI;`, context);
    return { api: context.api, values, localStorage };
}

test('legacy settings migrate once to the active profile, without sharing keys', () => {
    const { api, values, localStorage } = setup({ gantt_current_user: '张同学',
        jsonbin_api_key: 'test-key', notification_email: 'you@example.com', master_bin_id: 'test-master' });
    assert.equal(api.apiKey, 'test-key');
    assert.equal(values.has('jsonbin_api_key'), false);
    assert.equal(api.getProfileSetting('notification_email'), 'you@example.com');
    localStorage.setItem('gantt_current_user', '李同学'); api.init();
    assert.equal(api.apiKey, null);
    assert.equal(api.getProfileSetting('notification_email'), null);
    assert.equal(api.getProfileSetting('master_bin_id'), null);
    localStorage.setItem('gantt_current_user', '张同学'); api.init();
    assert.equal(api.apiKey, 'test-key');
});

test('saveConfig can disable sync and clear an old bin selection', () => {
    const { api, values } = setup({ gantt_current_user: 'test-profile' });
    api.saveConfig('test-key', 'test-bin');
    assert.equal(api.isConfigured(), true);
    api.saveConfig('', null);
    assert.equal(api.isConfigured(), false);
    assert.equal(values.has('jsonbin_bin_id_test-profile'), false);
});

test('new bins are private and use ASCII metadata for Chinese profiles', async () => {
    let captured;
    const { api } = setup({ gantt_current_user: '张同学' }, async (url, init) => {
        captured = { url, init };
        return Response.json({ metadata: { id: 'test-bin' } });
    });
    api.saveConfig('test-key');
    await api.createBin({ projects: [] });
    assert.equal(captured.init.headers['X-Bin-Private'], 'true');
    assert.match(captured.init.headers['X-Bin-Name'], /^[\x20-\x7e]+$/);
    assert.equal(api.binId, 'test-bin');
});

test('an in-flight bin creation stores the result in the initiating profile', async () => {
    let finish;
    const { api, localStorage, values } = setup({ gantt_current_user: 'profile-one' },
        () => new Promise(resolve => { finish = resolve; }));
    api.saveConfig('test-key');
    const pending = api.createBin({ projects: [] });
    localStorage.setItem('gantt_current_user', 'profile-two'); api.init();
    finish(Response.json({ metadata: { id: 'test-bin' } })); await pending;
    assert.equal(values.get('jsonbin_bin_id_profile-one'), 'test-bin');
    assert.equal(values.has('jsonbin_bin_id_profile-two'), false);
    assert.equal(api.binId, null);
});

test('failed master registry reads never overwrite the registry with an empty list', async () => {
    const calls = [];
    const { api } = setup({ gantt_current_user: 'profile-one' }, async (url, init) => {
        calls.push(init.method || 'GET'); return new Response('', { status: 403 });
    });
    api.saveConfig('test-key', 'test-bin');
    api.saveProfileSetting('master_bin_id', 'test-master');
    await api.registerToMasterBin();
    assert.deepEqual(calls, ['GET']);
});

test('malformed downloaded records are rejected before local data can be replaced', async () => {
    const { api } = setup({ gantt_current_user: 'profile-one' },
        async () => Response.json({ record: { projects: 'invalid' } }));
    api.saveConfig('test-key', 'test-bin');
    await assert.rejects(api.readData(), /数据格式无效/);
    assert.throws(() => api.validateData({ projects: [{ id: 'p', name: 'Project', tasks: [{
        id: 't', name: 'Task', startDate: 'invalid', endDate: '2026-10-06'
    }] }] }), /任务数据格式无效/);
});

test('well-formed legacy completed tasks are accepted without migration', () => {
    const { api } = setup();
    const legacy = { projects: [{ id: 'p', name: 'Project', tasks: [{
        id: 't', name: 'Task', startDate: '2026-10-05', endDate: '2026-10-06', progress: 100
    }] }] };
    assert.equal(api.validateData(legacy), legacy);
});

test('requests time out, and failed responses report a readable cause', async () => {
    let signal;
    const hanging = setup({ gantt_current_user: 'profile-one' }, (url, init) => new Promise((resolve, reject) => {
        signal = init.signal;
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    hanging.api.saveConfig('test-key', 'test-bin');
    hanging.api.requestTimeoutMs = 20;
    await assert.rejects(hanging.api.readData(), /读取数据失败：请求超时/);
    assert.equal(signal.aborted, true);

    // A gateway error page is not JSON; the status must still be reported.
    const gateway = setup({ gantt_current_user: 'profile-one' },
        async () => new Response('<html>Bad Gateway</html>', { status: 502 }));
    gateway.api.saveConfig('test-key', 'test-bin');
    await assert.rejects(gateway.api.updateData({ projects: [] }), /保存数据失败（HTTP 502）/);

    const provider = setup({ gantt_current_user: 'profile-one' },
        async () => Response.json({ message: 'Invalid X-Master-Key' }, { status: 401 }));
    provider.api.saveConfig('test-key', 'test-bin');
    await assert.rejects(provider.api.readData(), /Invalid X-Master-Key/);

    const offline = setup({ gantt_current_user: 'profile-one' }, async () => { throw new TypeError('fetch failed'); });
    offline.api.saveConfig('test-key', 'test-bin');
    await assert.rejects(offline.api.readData(), /读取数据失败：网络连接失败/);
});

test('a registry is never created without an active profile', async () => {
    let calls = 0;
    const { api, values } = setup({}, async () => { calls++; return Response.json({ metadata: { id: 'test-master' } }); });
    api.apiKey = 'test-key';
    await assert.rejects(api.createMasterBin(), /请先选择本地档案/);
    assert.equal(calls, 0);
    assert.equal(values.has('null'), false);
});
