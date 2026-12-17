/* DALACOM brand intro: decides before the first paint whether it plays (once per browser session, shared by the
   console, the subscriber app, the site and the network map), covers the page with the warm ground and plays the
   pre-rendered 60 fps video — no WebGL on the page, so it is equally smooth on any computer or phone.
   Skipped: already seen in this session, prefers-reduced-motion, automated browsers, ?intro=0; ?intro=1 forces it.
   The page underneath keeps loading; if the video cannot start within 3 s the intro steps aside by itself.
   ?introT=<s> instead renders one frame of the WebGL source scene (/brand/intro.js, used by scripts/intro-video.ts). */
(function () {
  var KEY = 'dalacom-intro-v3', q = location.search, root = document.documentElement;
  if (/[?&]introT=/.test(q)) {                        // frame renderer for the video
    var r = document.createElement('script'); r.type = 'module'; r.src = '/brand/intro.js'; document.head.appendChild(r);
    return;
  }
  var force = /[?&]intro=1\b/.test(q);
  try {
    if (!force) {
      if (/[?&]intro=0\b/.test(q) || navigator.webdriver) return;
      if (sessionStorage.getItem(KEY) === '1') return;
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) { sessionStorage.setItem(KEY, '1'); return; }
    }
    var probe = document.createElement('video');
    if (!probe.canPlayType || !probe.canPlayType('video/mp4; codecs="avc1.640028"')) return;
    sessionStorage.setItem(KEY, '1');
  } catch (e) { return; }

  var GROUND = 'radial-gradient(ellipse 75% 75% at 50% 50%,#FFD4A0 0%,#FFDCB4 60%,#FEE2C1 100%)';   // the video's own edge colours: the frame melts into the ground
  root.classList.add('dl-intro');
  var css = document.createElement('style');
  css.textContent =
    'html.dl-intro,html.dl-intro body{overflow:hidden}' +
    'html.dl-intro::before{content:"";position:fixed;inset:0;z-index:2147483600;background:' + GROUND + '}' +
    '#dl-intro{position:fixed;inset:0;z-index:2147483601;background:' + GROUND + ';cursor:pointer;-webkit-tap-highlight-color:transparent;transition:opacity .55s cubic-bezier(.4,0,.2,1)}' +
    '#dl-intro video{position:absolute;left:50%;top:50%;width:var(--dl-w,100vw);height:var(--dl-h,100vh);transform:translate(-50%,-50%);object-fit:cover;display:block;opacity:0;transition:opacity .35s ease}' +
    '#dl-intro.is-inset video{-webkit-mask-image:radial-gradient(ellipse 60% 60% at 50% 50%,#000 76%,transparent 100%);mask-image:radial-gradient(ellipse 60% 60% at 50% 50%,#000 76%,transparent 100%)}' +
    '#dl-intro.is-on video{opacity:1}' +
    '#dl-intro.is-leaving{opacity:0;pointer-events:none}' +
    '#dl-intro .dl-intro__skip{position:absolute;right:max(20px,env(safe-area-inset-right));bottom:max(20px,env(safe-area-inset-bottom));display:inline-flex;gap:8px;align-items:center;' +
    'padding:10px 16px;border-radius:999px;border:1px solid rgba(108,68,217,.22);background:rgba(255,255,255,.78);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);' +
    'color:#4B2E83;font:600 14px/1 "Golos Text",system-ui,sans-serif;letter-spacing:.01em;cursor:pointer;opacity:0;transition:opacity .5s ease .6s,background .2s ease,transform .2s ease}' +
    '#dl-intro.is-on .dl-intro__skip{opacity:1}' +
    '#dl-intro .dl-intro__skip:hover{background:rgba(255,255,255,.95);transform:translateY(-1px)}' +
    '#dl-intro .dl-intro__skip:focus-visible{outline:2px solid #6C44D9;outline-offset:3px}';
  document.head.appendChild(css);

  var state = { key: KEY, done: false };
  window.__dlIntro = state;
  var ov, video, leaving = false, timers = [];
  function finish() {
    if (state.done) return; state.done = true;
    timers.forEach(clearTimeout);
    root.classList.remove('dl-intro');
    if (ov) ov.remove();
    removeEventListener('keydown', onKey, true); removeEventListener('resize', fit);
    dispatchEvent(new CustomEvent('dalacom:intro-done'));
  }
  function leave(fast) {
    if (leaving || state.done) return; leaving = true;
    root.classList.remove('dl-intro');                 // the page shows through as the intro dissolves
    if (!ov) { finish(); return; }
    if (fast) ov.style.transitionDuration = '.3s';
    ov.classList.add('is-leaving');
    timers.push(setTimeout(finish, fast ? 350 : 600));
  }
  function onKey(e) { if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); leave(true); } }
  addEventListener('keydown', onKey, true);

  /* The video fills the screen edge to edge (its ground is the page ground) unless that would crop the scene: the
     rendered scene keeps inside a safe box of the frame (landscape: 80 % × 88 %, portrait: 90 % × 72 %, measured over
     the whole timeline by __introBounds in web/intro/intro.ts). Then it is scaled down just enough and its edges melt. */
  function fit() {
    if (!ov) return;
    var portrait = ov.dataset.portrait === '1';
    var vw = portrait ? 1080 : 1920, vh = portrait ? 1920 : 1080, sw = portrait ? 0.9 : 0.8, sh = portrait ? 0.72 : 0.88;
    var W = innerWidth, H = innerHeight;
    var cover = Math.max(W / vw, H / vh), safe = Math.min(W / (vw * sw), H / (vh * sh));
    var k = Math.min(cover, safe);
    ov.style.setProperty('--dl-w', (vw * k) + 'px'); ov.style.setProperty('--dl-h', (vh * k) + 'px');
    ov.classList.toggle('is-inset', k < cover - 1e-6);
  }
  function mount() {
    if (state.done) return;
    var portrait = innerHeight > innerWidth * 1.15;
    ov = document.createElement('div');
    ov.id = 'dl-intro';
    ov.dataset.portrait = portrait ? '1' : '0';
    ov.setAttribute('role', 'presentation');
    video = document.createElement('video');
    video.muted = true; video.defaultMuted = true; video.playsInline = true; video.preload = 'auto';
    video.setAttribute('muted', ''); video.setAttribute('playsinline', ''); video.setAttribute('aria-hidden', 'true');
    video.src = '/brand/intro/intro-' + (portrait ? 'portrait' : 'landscape') + '.mp4';
    fit();
    addEventListener('resize', fit);
    var skip = document.createElement('button');
    skip.type = 'button'; skip.className = 'dl-intro__skip'; skip.setAttribute('aria-label', 'Пропустить заставку');
    skip.innerHTML = 'Пропустить<span aria-hidden="true">→</span>';
    ov.appendChild(video); ov.appendChild(skip);
    ov.addEventListener('click', function () { leave(true); });
    document.body.appendChild(ov);
    video.addEventListener('playing', function () { ov.classList.add('is-on'); }, { once: true });
    video.addEventListener('ended', function () { leave(false); });
    video.addEventListener('error', function () { leave(true); });
    // the last frame (the logo) holds; dissolve a little before the end so the hand-over feels continuous
    video.addEventListener('timeupdate', function () { if (video.duration && video.currentTime > video.duration - 0.12) leave(false); });
    var p = video.play(); if (p && p.catch) p.catch(function () { leave(true); });
    timers.push(setTimeout(function () { if (!ov.classList.contains('is-on')) leave(true); }, 3000));
    timers.push(setTimeout(function () { leave(false); }, 12000));      // whatever happens, the interface is reachable
  }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });
})();
