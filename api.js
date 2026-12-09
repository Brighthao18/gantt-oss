/**
 * 云端同步 API 模块
 * 使用 JSONBin.io 作为免费云端存储
 */

const CloudAPI = {
    // JSONBin.io 配置
    baseUrl: 'https://api.jsonbin.io/v3',
    apiKey: null,
    binId: null,

    /**
     * 获取当前用户的 Bin ID 存储 key
     */
    getBinIdKey() {
        const username = localStorage.getItem('gantt_current_user') || 'default';
        return `jsonbin_bin_id_${username}`;
    },

    getProfileKey(key) {
        const username = localStorage.getItem('gantt_current_user');
        return username ? `${key}_${username}` : null;
    },

    getProfileSetting(key) {
        const storageKey = this.getProfileKey(key);
        return storageKey ? localStorage.getItem(storageKey) : null;
    },

    saveProfileSetting(key, value) {
        const storageKey = this.getProfileKey(key);
        if (!storageKey) return;
        if (value) localStorage.setItem(storageKey, value);
        else localStorage.removeItem(storageKey);
    },

    /**
     * 初始化 API 配置
     */
    init() {
        // Migrate legacy global settings once, into the active local profile.
        // Keeping the old global fallback would share credentials across profiles.
        if (localStorage.getItem('gantt_current_user')) {
            for (const key of ['jsonbin_api_key', 'notification_email', 'master_bin_id']) {
                const legacy = localStorage.getItem(key);
                if (legacy !== null) {
                    if (this.getProfileSetting(key) === null) this.saveProfileSetting(key, legacy);
                    localStorage.removeItem(key);
                }
            }
        }
        this.apiKey = this.getProfileSetting('jsonbin_api_key') || null;
        this.binId = localStorage.getItem('gantt_current_user')
            ? localStorage.getItem(this.getBinIdKey()) || null : null;
    },

    /**
     * 检查是否已配置
     */
    isConfigured() {
        return this.apiKey !== null && this.apiKey !== '';
    },

    /**
     * 保存配置
     */
    saveConfig(apiKey, binId = null) {
        this.apiKey = apiKey || null;
        this.binId = binId;
        this.saveProfileSetting('jsonbin_api_key', apiKey);
        if (binId) {
            localStorage.setItem(this.getBinIdKey(), binId);
        } else localStorage.removeItem(this.getBinIdKey());
    },

    /**
     * 获取配置
     */
    getConfig() {
        this.init();
        return {
            apiKey: this.apiKey,
            binId: this.binId
        };
    },

    // 单次请求的最长等待时间
    requestTimeoutMs: 15000,

    // 带 keepalive 的请求在页面关闭后仍会完成，但浏览器限制其总大小为 64KB。
    // UTF-16 的每个码元在 UTF-8 中最多占 3 字节，按此保守估算。
    keepaliveLimit: 60 * 1024,
    canOutlivePage(body) {
        return body.length * 3 <= this.keepaliveLimit;
    },

    /**
     * 发起请求并解析 JSON。超时后中止；失败时给出可读的原因：
     * 网关返回 HTML 或纯文本（502、429 等）时，不能让 JSON 解析错误掩盖真正的状态码。
     */
    async requestJson(url, options, failureMessage) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
        try {
            let response;
            let text;
            try {
                response = await fetch(url, { ...options, signal: controller.signal });
                text = await response.text();
            } catch (error) {
                throw new Error(controller.signal.aborted
                    ? `${failureMessage}：请求超时，请检查网络后重试`
                    : `${failureMessage}：网络连接失败`);
            }
            let body = null;
            try {
                body = JSON.parse(text);
            } catch (error) {
                // 非 JSON 响应，下面按状态码处理
            }
            if (!response.ok) {
                const detail = body && typeof body.message === 'string' ? body.message : '';
                throw new Error(detail || `${failureMessage}（HTTP ${response.status}）`);
            }
            if (body === null) throw new Error(`${failureMessage}：服务返回的内容无法识别`);
            return body;
        } finally {
            clearTimeout(timer);
        }
    },

    /**
     * 创建新的 Bin
     */
    async createBin(data) {
        if (!this.apiKey) {
            throw new Error('未配置 API Key');
        }

        // Do not put profile names in provider metadata or non-ASCII HTTP headers.
        const binName = `gantt-${Date.now()}`;
        const storageKey = this.getBinIdKey();

        const body = JSON.stringify(data);
        const result = await this.requestJson(`${this.baseUrl}/b`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Master-Key': this.apiKey,
                'X-Bin-Name': binName,
                'X-Bin-Private': 'true'
            },
            body,
            keepalive: this.canOutlivePage(body)
        }, '创建存储失败');
        const binId = result.metadata?.id;
        if (typeof binId !== 'string' || !binId) throw new Error('创建存储失败：服务未返回 Bin ID');
        localStorage.setItem(storageKey, binId);
        if (storageKey === this.getBinIdKey()) this.binId = binId;
        return result;
    },

    /**
     * 读取数据
     */
    validateData(data) {
        if (!data || !Array.isArray(data.projects)) throw new Error('云端项目数据格式无效');
        for (const project of data.projects) {
            if (!project || typeof project.id !== 'string' || typeof project.name !== 'string' || !Array.isArray(project.tasks)) {
                throw new Error('云端项目数据格式无效');
            }
            for (const task of project.tasks) {
                if (!task || typeof task.id !== 'string' || typeof task.name !== 'string' ||
                    typeof task.startDate !== 'string' || typeof task.endDate !== 'string' ||
                    !Number.isFinite(new Date(task.startDate).getTime()) || !Number.isFinite(new Date(task.endDate).getTime()) ||
                    new Date(task.startDate) > new Date(task.endDate)) {
                    throw new Error('云端任务数据格式无效');
                }
            }
        }
        return data;
    },

    async readData() {
        if (!this.apiKey || !this.binId) {
            throw new Error('未配置 API Key 或 Bin ID');
        }

        const result = await this.requestJson(`${this.baseUrl}/b/${this.binId}/latest`, {
            method: 'GET',
            headers: {
                'X-Master-Key': this.apiKey
            }
        }, '读取数据失败');
        return this.validateData(result.record);
    },

    /**
     * 更新数据
     */
    async updateData(data) {
        if (!this.apiKey) {
            throw new Error('未配置 API Key');
        }

        // 如果没有 Bin ID，先创建一个
        if (!this.binId) {
            return this.createBin(data);
        }

        const body = JSON.stringify(data);
        return this.requestJson(`${this.baseUrl}/b/${this.binId}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Master-Key': this.apiKey
            },
            body,
            keepalive: this.canOutlivePage(body)
        }, '保存数据失败');
    },

    /**
     * 注册当前用户的 Bin ID 到主控 Bin
     */
    async registerToMasterBin() {
        if (!this.apiKey || !this.binId) return;
        const apiKey = this.apiKey;
        const binId = this.binId;

        try {
            // 获取或创建主控 Bin ID
            const masterBinId = this.getProfileSetting('master_bin_id');

            if (!masterBinId) {
                // 尝试读取用户之前保存的主控 Bin ID
                // 如果没有，需要手动设置或首次创建
                console.log('提示: 如需启用邮件提醒，请在设置中配置主控 Bin ID');
                return;
            }

            // 读取主控 Bin 当前数据
            const data = await this.requestJson(`${this.baseUrl}/b/${masterBinId}/latest`, {
                headers: { 'X-Master-Key': apiKey }
            }, '读取主控 Bin 失败');
            const binIds = Array.isArray(data.record) ? data.record : data.record?.binIds;
            if (!Array.isArray(binIds) || binIds.some(id => typeof id !== 'string')) {
                throw new Error('主控 Bin 数据格式无效');
            }

            // 添加当前用户的 Bin ID（如果不存在）
            if (!binIds.includes(binId)) {
                binIds.push(binId);

                // 更新主控 Bin
                await this.requestJson(`${this.baseUrl}/b/${masterBinId}`, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Master-Key': apiKey
                    },
                    body: JSON.stringify({ binIds, lastUpdated: Date.now() })
                }, '更新主控 Bin 失败');

                console.log('已注册到主控 Bin');
            }
        } catch (error) {
            console.error('注册到主控 Bin 失败:', error);
            // 不抛出错误，不影响正常上传
        }
    },

    /**
     * 创建主控 Bin（仅需执行一次）
     */
    async createMasterBin() {
        if (!this.apiKey) {
            throw new Error('未配置 API Key');
        }
        // 没有当前档案时不发请求：否则结果会写入名为 "null" 的存储键
        const storageKey = this.getProfileKey('master_bin_id');
        if (!storageKey) throw new Error('请先选择本地档案');

        const result = await this.requestJson(`${this.baseUrl}/b`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Master-Key': this.apiKey,
                'X-Bin-Name': 'gantt-master-registry',
                'X-Bin-Private': 'true'
            },
            body: JSON.stringify({ binIds: [], createdAt: Date.now() })
        }, '创建主控 Bin 失败');
        const masterBinId = result.metadata?.id;
        if (typeof masterBinId !== 'string' || !masterBinId) throw new Error('创建主控 Bin 失败：服务未返回 Bin ID');
        localStorage.setItem(storageKey, masterBinId);
        return masterBinId;
    }
};

// 初始化
CloudAPI.init();
