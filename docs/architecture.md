# 架构与数据流

浏览器页面先在 `<head>` 中加载 `theme.js`（在首次绘制前应用主题），再依次加载 `api.js`、`export-enhanced.js`、`app.js`。前端不依赖框架或服务器。`scripts/serve.mjs` 只为开发提供公开资源；静态托管发布 `dist/` 即可。

```mermaid
flowchart LR
    Browser[浏览器与本地档案] --> Local[localStorage]
    Browser -->|用户主动配置| JSONBin[自己的 JSONBin 存储]
    Worker[Cloudflare 提醒 Worker] -->|服务端密钥| JSONBin
    Worker -->|任务启用邮件| Resend[Resend]
    Resend --> Recipient[配置的通知邮箱]
```

`UserManager` 选择档案；`DataStore` 读写 `gantt_data_<档案名>`；`AppState` 处理当前视图和同步；`Reminders` 在页面打开期间检查到期任务并发出浏览器通知；`UI` 负责表单、时间轴、汇总和图片导出。`CloudAPI` 负责 JSONBin 读写，`worker.js` 在独立服务端运行。

数据顶层包含 `projects`、`lastModified`、`version`，项目包含 `id`、`name`、`tasks`，任务包含 `id`、`name`、`startDate`、`endDate`、`notes`、`color`、`completed`、`reminder` 与 `recurrence`。读取旧任务时仍兼容 `progress === 100`。

任务日期主要为 HTML `datetime-local` 的本地墙钟字符串。提醒 Worker 按 `REMINDER_TIMEZONE` 比较日历日期；带 UTC 标志或时区偏移的 ISO 时间先转换到该时区。默认 `Asia/Shanghai`，Cron 表达式始终使用 UTC。旧版本曾将周期任务的下一周期和过期延期保存为 UTC ISO 字符串；页面按其表示的时刻显示，编辑保存或再次延期时改写为本地墙钟字符串。

各档案独立保存 JSONBin Key、Bin ID、通知邮箱和主控 Bin ID。旧版全局 Key、通知邮箱、主控 Bin ID 首次升级时迁移给当前档案；如果没有当前档案，迁移至下一次选中的档案。其他档案需要单独配置。项目数据存储键不变。

同一浏览器的多个标签页共享当前档案：其他标签页切换或退出档案后，本页随之切换，本页的修改只写回数据所属的档案；同一档案的数据在其他标签页保存后，本页重新载入。两个标签页同时编辑同一任务时，以最后保存的为准。

同步上传为整条记录覆盖，下载替换当前本地数据；并不支持并发编辑合并。上传排队执行，同一时间只有一个请求，每个请求 15 秒超时。等待中的上传会在切换档案或关闭同步时取消；页面关闭或转入后台时立即发出。已经发出的网络请求无法撤回，返回后需核对档案是否仍然相同。

## 时间轴

时间轴是一个滚动容器：表头和任务名列用 `position: sticky` 固定。几何尺寸由 CSS 变量给出（`--cell-w` 单元格宽度、`--cells` 单元格数、`--info-w` 任务名列宽度、`--today-pos` 今日线位置），任务条用 `--start` 和 `--span` 以单元格为单位定位，因此缩放只需改写 `--cell-w`。网格线和周末底色是背景图，不为单元格生成元素。任务区的点击、键盘和悬停事件由容器统一委托处理。

## 界面主题

每套主题是 `styles.css` 中 `:root[data-theme="…"]` 下的一组设计变量（颜色、圆角、阴影、标题字体），加上少量只属于该主题的细节样式。`theme.js` 在首次绘制前设置 `<html data-theme>`，并提供 `GanttTheme`（主题列表、读取已保存的选择、系统设置）供 `app.js` 使用。任务条的填充色写在行内的 `background-color` 上，不经过自定义属性，改写页面颜色的浏览器扩展不会使它丢失；页面同时声明 `darkreader-lock`。

## 其他本地存储键

除 `gantt_data_<档案名>` 和各档案的同步设置外，页面还使用 `gantt_theme`（界面主题：`dark`、`light`、`academic`、`cyber`、`cartoon`、`festive` 之一，对所有档案生效；未设置或值无法识别时跟随系统的深浅设置）和 `gantt_reminder_log_<档案名>`（当天已发出的浏览器提醒，用于多个标签页之间去重）。两者都不随云端同步或备份文件传输，删除后不影响项目数据。

## 提醒 Worker 的写回

Worker 发送提醒后只向任务写入 `lastDueReminderKey`（到期提醒，值为“日期:提前天数”）和 `lastOverdueReminderDate`（过期提醒）。写回前重新读取云端记录，并按任务 ID 只合并这两个字段。页面读写任务时保留这些字段，不依赖它们。
