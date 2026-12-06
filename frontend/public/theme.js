// Applies the stored theme and logo palette before first paint, so a reload never flashes the default.
// A classic script from this origin, since the Content-Security-Policy allows no inline script.
// The key and its shape are src/lib/viewPrefs.ts's; an unknown name falls back to graphite in the stylesheet.
// The custom palette's colours go on <html> as --custom-arm-1..8 and --custom-head, as ViewPrefsProvider puts them;
// it also sets --custom-eye, the favicon and the theme-color once React runs.
(function () {
  try {
    var prefs = JSON.parse(localStorage.getItem("octopushy.prefs") || "null");
    var root = document.documentElement;
    var hex = /^#[0-9a-fA-F]{6}$/;
    if (!prefs) return;
    if (/^[a-z0-9-]{1,32}$/.test(prefs.theme)) root.setAttribute("data-theme", prefs.theme);
    if (/^[a-z0-9-]{1,32}$/.test(prefs.palette)) root.setAttribute("data-palette", prefs.palette);
    if (prefs.view === "simple" || prefs.view === "advanced") root.setAttribute("data-view", prefs.view);
    if (prefs.theme === "paper") {
      var scheme = document.querySelector('meta[name="color-scheme"]');
      if (scheme) scheme.setAttribute("content", "light");
    }
    var custom = prefs.custom;
    if (custom && custom.arms && custom.arms.length === 8 && custom.arms.every(function (c) { return hex.test(c); })) {
      for (var i = 0; i < 8; i++) root.style.setProperty("--custom-arm-" + (i + 1), custom.arms[i]);
      if (hex.test(custom.head)) root.style.setProperty("--custom-head", custom.head);
    }
  } catch (e) {
    // Blocked storage or a damaged entry: the defaults in index.html stand.
  }
})();
