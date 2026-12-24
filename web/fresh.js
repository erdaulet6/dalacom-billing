/* A page left in the browser's cache from before an update: the hosting's nginx serves dist/ without Cache-Control, so the browser
   may show the old page for hours. The page asks the server for itself once; if the new one names other files — one reload.
   Built into every page by vite.config.ts as an inline script: it works even when the files of the old build are gone. */
(function () {
  var files = function (html) { return html.match(/\/assets\/[\w.-]+\.(?:js|css)/g) || []; };
  var mine = files(document.documentElement.innerHTML);
  if (!mine.length) return;
  fetch(location.pathname, { cache: "reload" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (html) {
    var now = files(html), key = "dalacom-fresh:" + now.join();
    if (!now.length || now.every(function (f) { return mine.indexOf(f) >= 0; })) return;
    if (sessionStorage.getItem(key)) return;               // reloaded for this version already: never a loop
    sessionStorage.setItem(key, "1");
    location.reload();
  }).catch(function () { /* no network or no storage: the page stays as it is */ });
})();
