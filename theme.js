/**
 * 主题启动脚本
 * 在 <head> 中同步加载，赶在首次绘制前设置 <html data-theme>，避免先显示另一种主题再切换。
 * 用户选择保存在 gantt_theme；未选择时跟随系统的深色 / 浅色设置。
 * 主题名称与导出样式一致：dark、light、academic、cyber、cartoon、festive。
 */
(function () {
    var ids = ['dark', 'light', 'academic', 'cyber', 'cartoon', 'festive'];

    function stored() {
        try {
            var value = localStorage.getItem('gantt_theme');
            return ids.indexOf(value) >= 0 ? value : null;
        } catch (error) {
            // 存储不可用时跟随系统设置
            return null;
        }
    }

    function system() {
        return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }

    window.GanttTheme = {
        ids: ids,
        stored: stored,
        system: system,
        resolve: function () { return stored() || system(); }
    };
    document.documentElement.dataset.theme = window.GanttTheme.resolve();
})();
