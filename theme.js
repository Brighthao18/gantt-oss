/**
 * 主题启动脚本
 * 在 <head> 中同步加载，赶在首次绘制前设置 <html data-theme>，避免先显示另一种主题再切换。
 * 用户选择保存在 gantt_theme；未选择时跟随系统的深色 / 浅色设置。
 */
(function () {
    var stored = null;
    try {
        stored = localStorage.getItem('gantt_theme');
    } catch (error) {
        // 存储不可用时跟随系统设置
    }
    var prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    var theme = stored === 'light' || stored === 'dark' ? stored : (prefersLight ? 'light' : 'dark');
    document.documentElement.dataset.theme = theme;
})();
