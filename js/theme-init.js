/* Runs in <head> before first paint to avoid a flash of the wrong theme. */
(function () {
    var theme = 'system';
    try { theme = localStorage.getItem('djen.theme') || 'system'; } catch (e) { /* storage blocked */ }
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var applied = theme === 'system' ? (dark ? 'dark' : 'light') : theme;
    document.documentElement.setAttribute('data-theme', applied);
    document.documentElement.setAttribute('data-theme-choice', theme);
})();
