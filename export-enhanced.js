/**
 * 甘特图 PNG 导出
 *
 * - 以 2 倍像素密度绘制，放进幻灯片或打印时文字与线条保持清晰；
 *   内容很长时按浏览器的画布上限降低倍数，仍放不下则只绘制前面的任务并告知调用方。
 * - 三种页面尺寸决定宽度和最小高度；任务多或备注长时图片向下加高，不截断内容。
 * - 六套主题各有自己的底纹、边框和任务条画法，而不只是换一组颜色。
 *
 * index.html 在 app.js 之前加载此文件，UI.updateExportPreview 与 UI.doExport 调用 EnhancedExport.createCanvas。
 */

const EnhancedExport = {
    // 页面尺寸（逻辑像素，96dpi 下的 A4 与常见手机屏幕）
    sizes: {
        'a4-landscape': { width: 1123, height: 794 },
        'a4-portrait': { width: 794, height: 1123 },
        'mobile': { width: 375, height: 667 }
    },

    // 浏览器对画布边长和总像素数有上限（移动端 Safari 最严格），超过后会得到一张空白图
    MAX_SIDE: 16000,
    MAX_AREA: 16000000,

    fonts: {
        sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
        serif: 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif',
        mono: '"SF Mono", Consolas, "Courier New", "PingFang SC", "Microsoft YaHei", monospace',
        round: '"Comic Sans MS", "Chalkboard SE", "Yuanti SC", "YouYuan", "PingFang SC", "Microsoft YaHei", sans-serif',
        kai: '"Kaiti SC", KaiTi, STKaiti, "Songti SC", "SimSun", serif'
    },

    /**
     * 主题。pattern：背景底纹；frame：图表外框；bar：任务条画法。
     */
    themes: {
        dark: {
            font: 'sans', background: '#0c0e13', surface: '#13161d', border: 'rgba(255,255,255,0.10)',
            grid: 'rgba(255,255,255,0.055)', weekend: 'rgba(255,255,255,0.028)', zebra: 'rgba(255,255,255,0.018)',
            title: '#e9ebf1', text: '#c9cedb', muted: '#8a92a3', accent: '#8f96ff',
            pattern: 'none', frame: 'card', bar: 'soft', barRadius: 6
        },
        light: {
            font: 'sans', background: '#f3f4f7', surface: '#ffffff', border: 'rgba(15,23,42,0.12)',
            grid: 'rgba(15,23,42,0.07)', weekend: 'rgba(15,23,42,0.03)', zebra: 'rgba(15,23,42,0.018)',
            title: '#141824', text: '#2f3747', muted: '#6a7282', accent: '#5457e5',
            pattern: 'none', frame: 'card', bar: 'soft', barRadius: 6
        },
        // 学术：纸面、衬线字体、细线表格，黑白打印也能分辨
        academic: {
            font: 'serif', background: '#fdfcf8', surface: '#fdfcf8', border: '#2b2b2b',
            grid: 'rgba(0,0,0,0.11)', weekend: 'rgba(0,0,0,0.035)', zebra: 'rgba(0,0,0,0)',
            title: '#111111', text: '#222222', muted: '#5c5c5c', accent: '#8c1c13',
            pattern: 'paper', frame: 'rules', bar: 'outline', barRadius: 1
        },
        // 赛博：纯黑底、点阵、等宽字体、发光的任务条和角标
        cyber: {
            font: 'mono', background: '#05070d', surface: 'rgba(8,14,26,0.92)', border: 'rgba(0,229,255,0.55)',
            grid: 'rgba(0,229,255,0.10)', weekend: 'rgba(0,229,255,0.035)', zebra: 'rgba(0,229,255,0.02)',
            title: '#5ffbf1', text: '#b8f3ff', muted: '#5f9fb3', accent: '#ff3df2',
            pattern: 'circuit', frame: 'brackets', bar: 'glow', barRadius: 2
        },
        // 卡通：暖色波点、粗描边、带错位投影的圆角任务条
        cartoon: {
            font: 'round', background: '#fff6dc', surface: '#fffdf5', border: '#2d2a26',
            grid: 'rgba(45,42,38,0.10)', weekend: 'rgba(255,170,60,0.12)', zebra: 'rgba(0,0,0,0)',
            title: '#2d2a26', text: '#3a352f', muted: '#7a6f61', accent: '#ff6b6b',
            pattern: 'dots', frame: 'comic', bar: 'comic', barRadius: 9
        },
        // 喜庆：暖红纸面、楷体、金色双线边框与角花
        festive: {
            font: 'kai', background: '#b3211b', surface: '#fff8ec', border: '#c9982e',
            grid: 'rgba(160,40,30,0.13)', weekend: 'rgba(201,152,46,0.12)', zebra: 'rgba(0,0,0,0)',
            title: '#9b1c16', text: '#5a1a14', muted: '#9a6a4a', accent: '#c9982e',
            pattern: 'clouds', frame: 'double', bar: 'gold', barRadius: 5
        }
    },

    /**
     * 创建导出画布
     * @param {Object} project - { name, tasks }
     * @param {string} size - 'a4-landscape' | 'a4-portrait' | 'mobile'
     * @param {string} version - 'simple' | 'detailed'（详细版在图后列出备注）
     * @param {string} style - 主题名
     * @returns {HTMLCanvasElement} 画布；canvas.omittedTasks 为因画布上限未绘制的任务数，canvas.exportScale 为像素倍数
     */
    async createCanvas(project, size, version, style = 'dark') {
        const page = this.sizes[size] || this.sizes['a4-landscape'];
        const theme = this.themes[style] || this.themes.dark;
        const font = this.fonts[theme.font];
        const compact = page.width < 500;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        // 日期无法解析的任务不参与绘制，否则整张图的时间范围都会失效
        const allTasks = (project.tasks || []).map(task => ({
            task, start: this.parseDay(task.startDate), end: this.parseDay(task.endDate)
        })).filter(item => item.start !== null && item.end !== null && item.start <= item.end);

        const pad = compact ? 16 : 30;
        const headerH = compact ? 76 : 70;
        const scaleH = 44;
        const rowH = compact ? 30 : 32;
        const frameInset = theme.frame === 'double' ? 22 : 0;

        // ----- 先量出全部内容的高度，再确定画布尺寸和像素倍数 -----
        const notesWidth = page.width - 2 * (pad + frameInset) - 34;
        ctx.font = `12px ${font}`;
        const measureNotes = items => (version === 'detailed' ? items : [])
            .filter(item => item.task.notes && item.task.notes.trim())
            .map(item => ({ ...item, lines: this.wrapText(ctx, item.task.notes.trim(), notesWidth) }));
        const heightFor = (rowCount, notes) => {
            const notesH = notes.length === 0 ? 0 : 54 + notes.reduce((sum, note) => sum + 30 + note.lines.length * 18, 0);
            return pad + frameInset + headerH + scaleH + Math.max(rowCount, 1) * rowH + notesH + pad + frameInset + 14;
        };

        let items = allTasks;
        let notes = measureNotes(items);
        let height = Math.max(page.height, Math.ceil(heightFor(items.length, notes)));
        let plan = this.planCanvas(page.width, height);
        if (!plan) {
            // 一倍像素也放不下：减少任务直到能放下
            while (items.length > 1 && !plan) {
                items = items.slice(0, Math.max(1, Math.floor(items.length * 0.9)));
                notes = measureNotes(items);
                height = Math.max(page.height, Math.ceil(heightFor(items.length, notes)));
                plan = this.planCanvas(page.width, height);
            }
            plan = plan || { scale: 1 };
        }

        canvas.width = Math.round(page.width * plan.scale);
        canvas.height = Math.round(height * plan.scale);
        canvas.exportScale = plan.scale;
        // 因画布上限未绘制的任务数；日期无效而跳过的任务不计入
        canvas.omittedTasks = allTasks.length - items.length;
        ctx.scale(plan.scale, plan.scale);
        ctx.textBaseline = 'alphabetic';

        const W = page.width;
        const H = height;

        // ----- 背景、底纹与外框 -----
        ctx.fillStyle = theme.background;
        ctx.fillRect(0, 0, W, H);
        this.drawPattern(ctx, theme, W, H);
        this.drawFrame(ctx, theme, W, H, frameInset);

        const left = pad + frameInset;
        const right = W - pad - frameInset;
        let y = pad + frameInset;

        // ----- 标题与摘要 -----
        ctx.fillStyle = theme.title;
        ctx.font = `700 ${compact ? 19 : 24}px ${font}`;
        ctx.fillText(this.fitText(ctx, String(project.name || ''), right - left), left, y + (compact ? 22 : 26));

        const now = new Date();
        const stamp = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        ctx.fillStyle = theme.muted;
        ctx.font = `12px ${font}`;
        if (items.length === 0) {
            ctx.fillText(`导出于 ${stamp}`, left, y + (compact ? 44 : 48));
            ctx.fillStyle = theme.text;
            ctx.font = `14px ${font}`;
            ctx.fillText('暂无任务', left, y + headerH + 40);
            return canvas;
        }

        const minDay = Math.min(...items.map(item => item.start));
        const maxDay = Math.max(...items.map(item => item.end));
        const totalDays = maxDay - minDay + 1;
        const span = `${this.formatDay(minDay)} – ${this.formatDay(maxDay)}`;
        const count = canvas.omittedTasks > 0 ? `前 ${items.length} 个任务（共 ${items.length + canvas.omittedTasks} 个）` : `${items.length} 个任务`;
        if (compact) {
            ctx.fillText(`${count} · ${span}`, left, y + 44);
            ctx.fillText(`导出于 ${stamp}`, left, y + 62);
        } else {
            ctx.fillText(`${count}  ·  ${span}  ·  导出于 ${stamp}`, left, y + 50);
        }
        y += headerH;

        // ----- 表格布局：左侧任务名，右侧时间线 -----
        ctx.font = `13px ${font}`;
        const widestName = Math.max(...items.map(item => ctx.measureText(String(item.task.name)).width));
        const nameW = Math.round(Math.max(72, Math.min(widestName + 28, (right - left) * (compact ? 0.36 : 0.28))));
        const tableTop = y;
        const rowsTop = tableTop + scaleH;
        const rowsBottom = rowsTop + items.length * rowH;
        const x0 = left + nameW;
        const timelineW = right - x0;
        const dayW = timelineW / totalDays;
        const dayX = day => x0 + (day - minDay) * dayW;

        // 表格底板；之后的内容裁剪在底板的圆角之内
        const tableRadius = theme.frame === 'card' ? 10 : theme.frame === 'comic' ? 14 : 0;
        this.drawTableSurface(ctx, theme, left, tableTop, right - left, rowsBottom - tableTop);
        ctx.save();
        this.roundRect(ctx, left, tableTop, right - left, rowsBottom - tableTop, tableRadius);
        ctx.clip();

        // 隔行底色与周末底纹
        items.forEach((item, index) => {
            if (index % 2 === 1 && theme.zebra !== 'rgba(0,0,0,0)') {
                ctx.fillStyle = theme.zebra;
                ctx.fillRect(left, rowsTop + index * rowH, right - left, rowH);
            }
        });
        if (dayW >= 5) {
            ctx.fillStyle = theme.weekend;
            for (let day = minDay; day <= maxDay; day++) {
                const weekday = this.dayToDate(day).getDay();
                if (weekday === 0 || weekday === 6) ctx.fillRect(dayX(day), rowsTop, dayW, rowsBottom - rowsTop);
            }
        }

        // ----- 时间刻度：按每天的像素宽度选择日、周或月 -----
        const ticks = this.planTicks(minDay, maxDay, dayW);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, tableTop, timelineW, rowsBottom - tableTop);
        ctx.clip();
        ctx.textAlign = 'left';
        ctx.fillStyle = theme.text;
        ctx.font = `600 11.5px ${font}`;
        for (const group of ticks.groups) {
            const gx = Math.max(dayX(group.day), x0);
            const next = dayX(group.endDay + 1);
            if (next - gx >= ctx.measureText(group.label).width + 12) ctx.fillText(group.label, gx + 6, tableTop + 16);
        }
        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        for (const group of ticks.groups.slice(1)) {
            this.line(ctx, dayX(group.day), tableTop + 4, dayX(group.day), tableTop + 20);
        }
        const today = this.parseDay(new Date());
        const todayInRange = today >= minDay && today <= maxDay;
        // 今日标记上的文字颜色：亮色标记配深色字
        const onAccent = theme.frame === 'double' || theme.bar === 'glow' ? '#1a1205' : '#ffffff';
        ctx.font = `${ticks.mode === 'day' && dayW < 21 ? 10 : 11}px ${font}`;
        ctx.textAlign = 'center';
        for (const tick of ticks.ticks) {
            const tx = dayX(tick.day);
            ctx.strokeStyle = theme.grid;
            this.line(ctx, tx, tableTop + scaleH - 20, tx, rowsBottom);
            if (!tick.label) continue;
            const cx = tx + tick.span * dayW / 2;
            const isToday = today >= tick.day && today < tick.day + tick.span;
            if (isToday) {
                // 今天所在的刻度衬一个强调色底，三种刻度写法一致
                const pillW = Math.max(ctx.measureText(tick.label).width + 8, 16);
                ctx.fillStyle = theme.accent;
                this.roundRect(ctx, cx - pillW / 2, tableTop + scaleH - 20, pillW, 16, 8);
                ctx.fill();
            }
            ctx.fillStyle = isToday ? onAccent : tick.weekend ? theme.muted : theme.text;
            ctx.fillText(tick.label, cx, tableTop + scaleH - 8);
        }
        ctx.restore();
        ctx.textAlign = 'left';

        // 表头与行分隔线
        ctx.strokeStyle = theme.frame === 'rules' ? theme.border : theme.grid;
        ctx.lineWidth = theme.frame === 'rules' ? 1.2 : 1;
        this.line(ctx, left, rowsTop, right, rowsTop);
        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        items.forEach((item, index) => {
            if (index > 0) this.line(ctx, left, rowsTop + index * rowH, right, rowsTop + index * rowH);
        });
        this.line(ctx, x0, tableTop, x0, rowsBottom);

        ctx.fillStyle = theme.muted;
        ctx.font = `600 11.5px ${font}`;
        ctx.fillText('任务', left + 12, tableTop + scaleH - 8);

        // ----- 任务行 -----
        items.forEach((item, index) => {
            const top = rowsTop + index * rowH;
            ctx.fillStyle = theme.text;
            ctx.font = `13px ${font}`;
            ctx.fillText(this.fitText(ctx, String(item.task.name), nameW - 22), left + 12, top + rowH / 2 + 4.5);

            const barH = compact ? 14 : 16;
            const gap = Math.min(1.5, dayW * 0.15);
            const bx = dayX(item.start) + gap;
            const bw = Math.max((item.end - item.start + 1) * dayW - 2 * gap, 4);
            this.drawBar(ctx, theme, bx, top + (rowH - barH) / 2, bw, barH, this.safeColor(item.task.color));
        });

        // 今日线：虚线标出确切位置，顶端加一个小三角与刻度上的色底呼应
        if (todayInRange) {
            const tx = dayX(today) + dayW / 2;
            ctx.save();
            ctx.strokeStyle = theme.accent;
            ctx.fillStyle = theme.accent;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 3]);
            this.line(ctx, tx, rowsTop, tx, rowsBottom);
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(tx - 4.5, rowsTop);
            ctx.lineTo(tx + 4.5, rowsTop);
            ctx.lineTo(tx, rowsTop + 6);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }
        ctx.restore(); // 结束表格裁剪
        this.drawTableBorder(ctx, theme, left, tableTop, right - left, rowsBottom - tableTop);

        // ----- 详细版：备注 -----
        if (notes.length > 0) {
            let ny = rowsBottom + 38;
            ctx.fillStyle = theme.title;
            ctx.font = `700 15px ${font}`;
            ctx.fillText('任务备注', left, ny);
            ctx.strokeStyle = theme.frame === 'rules' ? theme.border : theme.grid;
            this.line(ctx, left, ny + 9, right, ny + 9);
            ny += 16;

            for (const note of notes) {
                ny += 20;
                ctx.fillStyle = this.safeColor(note.task.color);
                this.roundRect(ctx, left + 2, ny - 9, 9, 9, 2.5);
                ctx.fill();
                ctx.fillStyle = theme.text;
                ctx.font = `600 13px ${font}`;
                ctx.fillText(this.fitText(ctx, String(note.task.name), right - left - 22), left + 18, ny);
                ctx.fillStyle = theme.muted;
                ctx.font = `12px ${font}`;
                for (const line of note.lines) {
                    ny += 18;
                    ctx.fillText(line, left + 18, ny);
                }
                ny += 10;
            }
        }

        return canvas;
    },

    // ==========================================
    // 布局计算（不依赖 DOM，可单独测试）
    // ==========================================

    /**
     * 在画布上限内选择最大的像素倍数；一倍也放不下时返回 null
     */
    planCanvas(width, height) {
        for (const scale of [2, 1.5, 1]) {
            const w = width * scale;
            const h = height * scale;
            if (w <= this.MAX_SIDE && h <= this.MAX_SIDE && w * h <= this.MAX_AREA) return { scale };
        }
        return null;
    },

    /**
     * 选择刻度密度：每天够宽时逐日标注，其次每周一，再次每月；上方按年月或年份分组。
     * @returns {{ ticks: Array<{day, span, label, weekend}>, groups: Array<{day, endDay, label}> }}
     */
    planTicks(minDay, maxDay, dayW) {
        const ticks = [];
        const groups = [];
        const mode = dayW >= 17 ? 'day' : dayW * 7 >= 34 ? 'week' : 'month';
        const groupLabel = date => mode === 'month' ? `${date.getFullYear()}年` : `${date.getFullYear()}年${date.getMonth() + 1}月`;

        for (let day = minDay; day <= maxDay; day++) {
            const date = this.dayToDate(day);
            const label = groupLabel(date);
            const last = groups[groups.length - 1];
            if (last && last.label === label) last.endDay = day;
            else groups.push({ day, endDay: day, label });

            if (mode === 'day') {
                ticks.push({ day, span: 1, label: String(date.getDate()), weekend: date.getDay() === 0 || date.getDay() === 6 });
            } else if (mode === 'week' && (date.getDay() === 1 || day === minDay)) {
                // 第一格可能不足一周：太窄时只画线不标日期
                const span = day === minDay ? ((8 - date.getDay()) % 7 || 7) : 7;
                ticks.push({ day, span: Math.min(span, maxDay - day + 1), label: span * dayW >= 30 ? `${date.getMonth() + 1}/${date.getDate()}` : '', weekend: false });
            } else if (mode === 'month' && (date.getDate() === 1 || day === minDay)) {
                const monthEnd = this.parseDay(new Date(date.getFullYear(), date.getMonth() + 1, 0));
                const span = Math.min(monthEnd, maxDay) - day + 1;
                ticks.push({ day, span, label: span * dayW >= 24 ? `${date.getMonth() + 1}月` : '', weekend: false });
            }
        }
        return { ticks, groups, mode };
    },

    /**
     * 按字符换行（适用于中文），保留备注中的手动换行
     * @returns {string[]} 各行文本
     */
    wrapText(ctx, text, maxWidth) {
        const lines = [];
        for (const paragraph of String(text).split('\n')) {
            let line = '';
            for (const char of paragraph) {
                const testLine = line + char;
                if (ctx.measureText(testLine).width > maxWidth && line.length > 0) {
                    lines.push(line);
                    line = char;
                } else {
                    line = testLine;
                }
            }
            lines.push(line);
        }
        return lines;
    },

    /**
     * 按实际像素宽度截断并加省略号（中英文字符宽度不同，不能按字数截断）
     */
    fitText(ctx, text, maxWidth) {
        if (ctx.measureText(text).width <= maxWidth) return text;
        const chars = [...text];
        let low = 0;
        let high = chars.length;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (ctx.measureText(chars.slice(0, mid).join('') + '…').width <= maxWidth) low = mid;
            else high = mid - 1;
        }
        return chars.slice(0, low).join('') + '…';
    },

    // 日期转为本地日历日序号；无法解析时返回 null。仅含日期的字符串按本地日期解析。
    parseDay(value) {
        let date = value;
        if (!(value instanceof Date)) {
            const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
            date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
        }
        if (!Number.isFinite(date.getTime())) return null;
        return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
    },

    dayToDate(day) {
        const utc = new Date(day * 86400000);
        return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
    },

    formatDay(day) {
        const date = this.dayToDate(day);
        return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
    },

    safeColor(color) {
        return /^#[0-9a-f]{6}$/i.test(color) ? color : '#6366f1';
    },

    // ==========================================
    // 绘制
    // ==========================================

    line(ctx, x1, y1, x2, y2) {
        ctx.beginPath();
        // 对齐到像素中心，1px 的线才不会发虚
        const snap = value => Math.round(value) + 0.5;
        if (x1 === x2) {
            ctx.moveTo(snap(x1), y1);
            ctx.lineTo(snap(x2), y2);
        } else {
            ctx.moveTo(x1, snap(y1));
            ctx.lineTo(x2, snap(y2));
        }
        ctx.stroke();
    },

    roundRect(ctx, x, y, width, height, radius) {
        const r = Math.max(0, Math.min(radius, width / 2, height / 2));
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + width, y, x + width, y + height, r);
        ctx.arcTo(x + width, y + height, x, y + height, r);
        ctx.arcTo(x, y + height, x, y, r);
        ctx.arcTo(x, y, x + width, y, r);
        ctx.closePath();
    },

    // 背景底纹
    drawPattern(ctx, theme, W, H) {
        ctx.save();
        if (theme.pattern === 'paper') {
            // 坐标纸：极细的方格
            ctx.strokeStyle = 'rgba(0,0,0,0.035)';
            ctx.lineWidth = 1;
            for (let x = 0; x <= W; x += 16) this.line(ctx, x, 0, x, H);
            for (let y = 0; y <= H; y += 16) this.line(ctx, 0, y, W, y);
        } else if (theme.pattern === 'circuit') {
            // 点阵，加一层自上而下的冷色光
            const glow = ctx.createLinearGradient(0, 0, 0, H);
            glow.addColorStop(0, 'rgba(0,229,255,0.10)');
            glow.addColorStop(0.35, 'rgba(0,229,255,0)');
            glow.addColorStop(1, 'rgba(255,61,242,0.07)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, W, H);
            ctx.fillStyle = 'rgba(0,229,255,0.16)';
            for (let y = 12; y < H; y += 22) {
                for (let x = 12; x < W; x += 22) ctx.fillRect(x, y, 1.2, 1.2);
            }
        } else if (theme.pattern === 'dots') {
            // 错位排列的波点
            ctx.fillStyle = 'rgba(255,170,60,0.17)';
            let row = 0;
            for (let y = 14; y < H; y += 26, row++) {
                for (let x = row % 2 ? 27 : 14; x < W; x += 26) {
                    ctx.beginPath();
                    ctx.arc(x, y, 3, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        } else if (theme.pattern === 'clouds') {
            // 红底上的暗纹：同心圆弧组成的祥云纹
            ctx.strokeStyle = 'rgba(255,214,128,0.10)';
            ctx.lineWidth = 1.2;
            let row = 0;
            for (let y = 0; y < H + 30; y += 30, row++) {
                for (let x = row % 2 ? 30 : 0; x < W + 60; x += 60) {
                    for (const r of [10, 18, 26]) {
                        ctx.beginPath();
                        ctx.arc(x, y, r, Math.PI, 0);
                        ctx.stroke();
                    }
                }
            }
        }
        ctx.restore();
    },

    // 整页外框
    drawFrame(ctx, theme, W, H, inset) {
        ctx.save();
        if (theme.frame === 'double') {
            // 纸面 + 金色双线 + 四角回纹
            const m = 12;
            ctx.fillStyle = theme.surface;
            this.roundRect(ctx, m, m, W - 2 * m, H - 2 * m, 6);
            ctx.fill();
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 2;
            this.roundRect(ctx, m + 5, m + 5, W - 2 * m - 10, H - 2 * m - 10, 3);
            ctx.stroke();
            ctx.lineWidth = 0.8;
            this.roundRect(ctx, m + 10, m + 10, W - 2 * m - 20, H - 2 * m - 20, 2);
            ctx.stroke();
            ctx.lineWidth = 1.6;
            const corner = (cx, cy, dx, dy) => {
                ctx.beginPath();
                ctx.moveTo(cx + dx * 26, cy);
                ctx.lineTo(cx, cy);
                ctx.lineTo(cx, cy + dy * 26);
                ctx.moveTo(cx + dx * 17, cy + dy * 6);
                ctx.lineTo(cx + dx * 6, cy + dy * 6);
                ctx.lineTo(cx + dx * 6, cy + dy * 17);
                ctx.lineTo(cx + dx * 12, cy + dy * 17);
                ctx.lineTo(cx + dx * 12, cy + dy * 11);
                ctx.stroke();
            };
            const o = m + 16;
            corner(o, o, 1, 1);
            corner(W - o, o, -1, 1);
            corner(o, H - o, 1, -1);
            corner(W - o, H - o, -1, -1);
        } else if (theme.frame === 'brackets') {
            // 四角的 L 形角标
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 1.5;
            ctx.shadowColor = theme.border;
            ctx.shadowBlur = 8;
            const m = 10;
            const len = 26;
            for (const [cx, cy, dx, dy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]]) {
                ctx.beginPath();
                ctx.moveTo(cx + dx * len, cy);
                ctx.lineTo(cx, cy);
                ctx.lineTo(cx, cy + dy * len);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    // 表格区域的底板
    drawTableSurface(ctx, theme, x, y, width, height) {
        ctx.save();
        if (theme.frame === 'card') {
            ctx.fillStyle = theme.surface;
            this.roundRect(ctx, x, y, width, height, 10);
            ctx.fill();
        } else if (theme.frame === 'rules') {
            // 三线表：上下粗线，无竖框
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 2;
            this.line(ctx, x, y, x + width, y);
            this.line(ctx, x, y + height, x + width, y + height);
        } else if (theme.frame === 'brackets') {
            ctx.fillStyle = theme.surface;
            ctx.fillRect(x, y, width, height);
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 1;
            ctx.shadowColor = theme.border;
            ctx.shadowBlur = 10;
            ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
        } else if (theme.frame === 'comic') {
            // 粗描边 + 向右下错位的实心投影
            ctx.fillStyle = theme.border;
            this.roundRect(ctx, x + 4, y + 5, width, height, 14);
            ctx.fill();
            ctx.fillStyle = theme.surface;
            this.roundRect(ctx, x, y, width, height, 14);
            ctx.fill();
        }
        ctx.restore();
    },

    // 表格边框：画在内容之上，盖住圆角处的网格线头
    drawTableBorder(ctx, theme, x, y, width, height) {
        ctx.save();
        ctx.strokeStyle = theme.border;
        if (theme.frame === 'card') {
            ctx.lineWidth = 1;
            this.roundRect(ctx, x + 0.5, y + 0.5, width - 1, height - 1, 10);
            ctx.stroke();
        } else if (theme.frame === 'comic') {
            ctx.lineWidth = 2.5;
            this.roundRect(ctx, x, y, width, height, 14);
            ctx.stroke();
        } else if (theme.frame === 'double') {
            ctx.lineWidth = 1.2;
            ctx.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
        }
        ctx.restore();
    },

    // 任务条
    drawBar(ctx, theme, x, y, width, height, color) {
        const radius = theme.barRadius;
        ctx.save();
        if (theme.bar === 'glow') {
            // 半透明填充 + 发光描边
            ctx.shadowColor = color;
            ctx.shadowBlur = 10;
            ctx.fillStyle = color;
            ctx.globalAlpha = 0.35;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            this.roundRect(ctx, x + 0.5, y + 0.5, Math.max(width - 1, 1), height - 1, radius);
            ctx.stroke();
        } else if (theme.bar === 'comic') {
            ctx.fillStyle = theme.border;
            this.roundRect(ctx, x + 2, y + 2.5, width, height, radius);
            ctx.fill();
            ctx.fillStyle = color;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.fill();
            // 顶部一道高光
            if (width > 14) {
                ctx.fillStyle = 'rgba(255,255,255,0.4)';
                this.roundRect(ctx, x + 5, y + 3, width - 10, 3, 1.5);
                ctx.fill();
            }
            ctx.strokeStyle = theme.border;
            ctx.lineWidth = 2;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.stroke();
        } else if (theme.bar === 'outline') {
            // 斜线纹理 + 深色细边：黑白打印时靠纹理也能看清范围
            ctx.fillStyle = color;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.fill();
            ctx.save();
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.clip();
            ctx.strokeStyle = 'rgba(255,255,255,0.35)';
            ctx.lineWidth = 1;
            for (let offset = -height; offset < width; offset += 5) {
                ctx.beginPath();
                ctx.moveTo(x + offset, y + height);
                ctx.lineTo(x + offset + height, y);
                ctx.stroke();
            }
            ctx.restore();
            ctx.strokeStyle = 'rgba(0,0,0,0.75)';
            ctx.lineWidth = 0.9;
            this.roundRect(ctx, x + 0.45, y + 0.45, Math.max(width - 0.9, 1), height - 0.9, radius);
            ctx.stroke();
        } else {
            // soft / gold：自上而下的微渐变和一条顶部内高光
            ctx.shadowColor = 'rgba(0,0,0,0.22)';
            ctx.shadowBlur = 3;
            ctx.shadowOffsetY = 1;
            ctx.fillStyle = color;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.fill();
            ctx.shadowColor = 'transparent';
            const shade = ctx.createLinearGradient(0, y, 0, y + height);
            shade.addColorStop(0, 'rgba(255,255,255,0.22)');
            shade.addColorStop(0.55, 'rgba(255,255,255,0)');
            shade.addColorStop(1, 'rgba(0,0,0,0.12)');
            ctx.fillStyle = shade;
            this.roundRect(ctx, x, y, width, height, radius);
            ctx.fill();
            if (theme.bar === 'gold') {
                ctx.strokeStyle = theme.border;
                ctx.lineWidth = 1.2;
                this.roundRect(ctx, x + 0.5, y + 0.5, Math.max(width - 1, 1), height - 1, radius);
                ctx.stroke();
            }
        }
        ctx.restore();
    }
};

// 如果在浏览器环境中，将其暴露到全局
if (typeof window !== 'undefined') {
    window.EnhancedExport = EnhancedExport;
}

// 如果在 Node.js 环境中，导出模块
if (typeof module !== 'undefined' && module.exports) {
    module.exports = EnhancedExport;
}
