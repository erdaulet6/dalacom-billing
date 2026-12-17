/**
 * Интро DALACOM (≈6,5 с, один раз за сессию вкладки):
 *  0–1 с   из тёплого фона проявляется объёмное казахстанское село;
 *  1–2 с   камера мягко наезжает, деревья и листья колышет ветер, по селу проходит тёплый свет;
 *  2–3 с   вышка «включается»: от неё расходятся мягкие волны сигнала;
 *  3–4 с   нарисованная лента оживает: её место занимает настоящая 3D-лента из изумрудного стекла
 *          (преломление, отражения, блики от окружения) и начинает плыть вокруг села;
 *  4–5 с   лента стягивается и превращается в контур буквы D, контур «наливается» стеклом — фирменная эмблема;
 *  5–6 с   D встаёт в слово DALACOM, по логотипу проходит блик, логотип улетает на место в шапке.
 * Управление (пропуск кликом/Esc/Enter/пробелом, страховочные таймеры, уборка) — во встроенном скрипте index.html.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { D_CONTOUR, EMBLEM, WORDMARK, VILLAGE, PAINTED_RIBBON } from './geometry.ts';
import villageUrl from './assets/village.webp';
import villageCleanUrl from './assets/village-clean.webp';

type Ctl = { key: string; started: boolean; skipped?: boolean; abort?: boolean; skip?: () => void; finish?: () => void; onSkip?: () => void };

const T = { appear: 1.0, dollyEnd: 2.7, waves: 2.0, ribbon: 3.0, morph: 4.0, morphEnd: 4.95, emblem: 4.8, lockup: 5.05, sheen: 5.45, fly: 6.05, end: 6.6 };
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
const smooth = (x: number) => x * x * (3 - 2 * x);

const loadTex = (loader: THREE.TextureLoader, url: string) => new Promise<THREE.Texture>((res, rej) => loader.load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; res(t); }, undefined, rej));

export async function runIntro(): Promise<void> {
  const I = (window as any).__dlIntro as Ctl | undefined;
  const ov = document.getElementById('dl-intro');
  if (!I || !ov || I.abort || I.skipped) return;
  const canvas = ov.querySelector<HTMLCanvasElement>('.dl-gl')!;
  const lockup = ov.querySelector<HTMLElement>('.dl-brand')!;
  const bigD = ov.querySelector<HTMLElement>('.dl-d')!;
  const letters = ov.querySelector<HTMLElement>('.dl-letters')!;
  const full = ov.querySelector<HTMLElement>('.dl-full')!;

  /* ── рендер ── */
  const mobile = Math.min(innerWidth, innerHeight) < 600;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, mobile ? 1.75 : 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  const loader = new THREE.TextureLoader();
  const [village, villageClean] = await Promise.all([loadTex(loader, villageUrl), loadTex(loader, villageCleanUrl)]);
  if (I.skipped) { renderer.dispose(); return; }
  for (const t of [village, villageClean]) { t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }

  const scene = new THREE.Scene();
  // Светлый фон: белый в центре, лавандовый к краям (это же видит стекло при преломлении)
  const bg = document.createElement('canvas'); bg.width = 512; bg.height = 512;
  const g2 = bg.getContext('2d')!;
  const grd = g2.createRadialGradient(256, 230, 20, 256, 256, 400);
  grd.addColorStop(0, '#FFFFFF'); grd.addColorStop(0.45, '#F5F2FF'); grd.addColorStop(1, '#DDD0FF');
  g2.fillStyle = grd; g2.fillRect(0, 0, 512, 512);
  const bgTex = new THREE.CanvasTexture(bg); bgTex.colorSpace = THREE.SRGBColorSpace;
  scene.background = bgTex;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environment = envTex;
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2); sun.position.set(-3, 5, 6); scene.add(sun);
  scene.add(new THREE.AmbientLight(0xfff6ea, 0.6));

  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.1, 100);
  const Z_END = 10;
  const visH = 2 * Z_END * Math.tan(THREE.MathUtils.degToRad(15));
  const visW = visH * camera.aspect;
  const pxToWorld = visH / innerHeight;

  /* ── село: картинка с ветром, тёплым светом и подменой нарисованной ленты ── */
  const VW = 6; const k = VW / VILLAGE.w; const VH = VILLAGE.h * k;
  const fit = Math.min(1, (0.86 * visW) / 6.7, (0.62 * visH) / 3.3);
  const world = new THREE.Group(); world.scale.setScalar(fit); scene.add(world);
  const villageGroup = new THREE.Group(); world.add(villageGroup);
  const vMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { map: { value: village }, mapClean: { value: villageClean }, uTime: { value: 0 }, uWind: { value: 0 }, uSwap: { value: 0 }, uOpacity: { value: 0 }, uSun: { value: -1 }, uLight: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `
      uniform sampler2D map, mapClean; uniform float uTime, uWind, uSwap, uOpacity, uSun, uLight; varying vec2 vUv;
      void main(){
        vec2 uv = vUv;
        vec4 base = texture2D(map, uv);
        float green = smoothstep(0.015, 0.09, base.g - max(base.r, base.b) * 0.93);
        float upper = smoothstep(0.30, 0.95, uv.y);
        float sway = sin(uTime * 2.2 + uv.x * 17.0 + uv.y * 5.0) * 0.65 + sin(uTime * 3.4 + uv.x * 29.0) * 0.35;
        uv.x += sway * 0.0018 * uWind * green * upper;
        uv.y += cos(uTime * 2.8 + uv.x * 23.0) * 0.0007 * uWind * green * upper;
        vec4 a = texture2D(map, uv), b = texture2D(mapClean, uv);
        // нарисованная лента на картинке была зелёной: где картинка отличается от «чистой» — перекрашиваем в фирменный градиент
        float rib = smoothstep(0.10, 0.28, length(a.rgb * a.a - b.rgb * b.a)) * smoothstep(-0.02, 0.05, a.g - max(a.r, a.b) * 0.9);
        float lum = dot(a.rgb, vec3(0.299, 0.587, 0.114));
        vec3 tint = mix(vec3(0.588, 0.443, 0.965), vec3(0.082, 0.475, 0.902), smoothstep(0.15, 0.85, uv.x));
        a.rgb = mix(a.rgb, tint * (0.35 + lum * 0.95) + vec3(pow(lum, 4.0)) * 0.6, rib);
        vec4 c = mix(a, b, uSwap);
        float band = exp(-pow((uv.x - uv.y * 0.35 - uSun) * 3.0, 2.0));
        c.rgb += vec3(1.0, 0.86, 0.62) * band * 0.16;
        c.rgb *= 0.93 + 0.08 * uLight;
        gl_FragColor = vec4(c.rgb, c.a * uOpacity);
        #include <colorspace_fragment>
      }`,
  });
  const vMesh = new THREE.Mesh(new THREE.PlaneGeometry(VW, VH), vMat);
  villageGroup.add(vMesh);
  // мягкая тень под островом
  const shTex = (() => { const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d')!;
    const r = x.createRadialGradient(128, 32, 4, 128, 32, 128); r.addColorStop(0, 'rgba(92,60,30,.45)'); r.addColorStop(1, 'rgba(92,60,30,0)');
    x.setTransform(1, 0, 0, 0.25, 0, 24); x.fillStyle = r; x.fillRect(0, 0, 256, 256); return new THREE.CanvasTexture(c); })();
  const shMat = new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false, opacity: 0 });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(VW * 0.72, VH * 0.28), shMat);
  shadow.position.set(-0.15, -VH * 0.47, -0.05); villageGroup.add(shadow);

  /* ── сигнал вышки ── */
  const tower = new THREE.Vector3((VILLAGE.tower.x - VILLAGE.w / 2) * k, (VILLAGE.h / 2 - VILLAGE.tower.y) * k, 0.03);
  const waveMat = () => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uP: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uP; varying vec2 vUv;
      void main(){ float r = length(vUv * vec2(1.0, 1.35)); float R = 0.08 + uP * 0.9; float w = 0.035 + uP * 0.05;
        float ring = exp(-pow((r - R) / w, 2.0)); float a = ring * (1.0 - smoothstep(0.55, 1.0, uP)) * smoothstep(0.0, 0.08, uP) * 0.55;
        vec3 col = mix(vec3(0.588, 0.443, 0.965), vec3(0.082, 0.475, 0.902), uP);
        gl_FragColor = vec4(col, a);
#include <colorspace_fragment>
}`,
  });
  const waves = [0, 1, 2].map(() => { const m = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2), waveMat()); m.position.copy(tower); villageGroup.add(m); return m; });
  const glowMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { uA: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uA; varying vec2 vUv; void main(){ float r = length(vUv); float a = exp(-r * r * 7.0) * uA; gl_FragColor = vec4(vec3(0.74, 0.65, 1.0), a);
#include <colorspace_fragment>
}` });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.7), glowMat); glow.position.copy(tower); villageGroup.add(glow);

  /* ── стеклянная лента: изогнутое сечение (5 точек поперёк) — блики бегут вдоль, как по настоящему стеклу ── */
  const N = D_CONTOUR.length, ROWS = 5;
  const ribbonGeo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * ROWS * 3);
  const uvs = new Float32Array(N * ROWS * 2);
  const idx: number[] = [];
  for (let i = 0; i < N; i++) for (let r = 0; r < ROWS; r++) {
    uvs.set([i / (N - 1), r / (ROWS - 1)], (i * ROWS + r) * 2);
    if (i < N - 1 && r < ROWS - 1) { const a = i * ROWS + r, b = a + ROWS; idx.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  ribbonGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  ribbonGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  ribbonGeo.setIndex(idx);
  const glass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#DDD0FF'), metalness: 0, roughness: 0.05, transmission: 1, thickness: 0.35, ior: 1.5,
    attenuationColor: new THREE.Color('#6C44D9'), attenuationDistance: 1.1, clearcoat: 1, clearcoatRoughness: 0.03,
    specularIntensity: 1, specularColor: new THREE.Color('#ffffff'), envMapIntensity: 2.2, emissive: new THREE.Color('#9671F6'), emissiveIntensity: 0.16,
    iridescence: 0.25, iridescenceIOR: 1.3, side: THREE.DoubleSide, transparent: true, opacity: 0,
  });
  const ribbon = new THREE.Mesh(ribbonGeo, glass);
  ribbon.renderOrder = 2;
  world.add(ribbon);
  // замыкание контура D: последний столбец соединяется с первым (виден только в конце превращения)
  const closeGeo = new THREE.BufferGeometry(); const closePos = new Float32Array(2 * ROWS * 3);
  const cIdx: number[] = []; for (let r = 0; r < ROWS - 1; r++) cIdx.push(r, r + 1, ROWS + r, r + 1, ROWS + r + 1, ROWS + r);
  closeGeo.setAttribute('position', new THREE.BufferAttribute(closePos, 3)); closeGeo.setIndex(cIdx);
  const closeMesh = new THREE.Mesh(closeGeo, glass); world.add(closeMesh);

  // эллипс нарисованной ленты → 3D: окружность в наклонной плоскости вокруг острова
  const R = PAINTED_RIBBON;
  const ecx = (R.cx - VILLAGE.w / 2) * k, ecy = (VILLAGE.h / 2 - R.cy) * k, erx = R.rx * k, ery = R.ry * k, erz = 1.7;
  const rot = THREE.MathUtils.degToRad(-R.rot);
  const TURNS = 1.12, BW = 0.21;
  const ellipsePoint = (s: number, phase: number, out: THREE.Vector3) => {
    const th = Math.PI * 0.92 + s * Math.PI * 2 * TURNS + phase;
    const x = erx * Math.cos(th), y = ery * Math.sin(th) - 0.26 * s, z = -erz * Math.sin(th);
    out.set(ecx + x * Math.cos(rot) - y * Math.sin(rot), ecy + x * Math.sin(rot) + y * Math.cos(rot), z);
    return out;
  };
  // контур D в мировых координатах «мира» (world), куда потом встанет настоящая эмблема (DOM) по центру экрана
  const dHpx = Math.min(innerHeight * 0.42, (innerWidth * 0.62) / (EMBLEM.w / EMBLEM.h));
  const dH = (dHpx * pxToWorld) / fit;
  // начало контура — ближайшая к началу ленты точка (меньше перекрещиваний при превращении)
  const start = new THREE.Vector3(); ellipsePoint(0, 0, start);
  let off = 0, best = Infinity;
  for (let i = 0; i < N; i++) { const [x, y] = D_CONTOUR[i]; const d = Math.hypot(x * dH - start.x, y * dH - start.y); if (d < best) { best = d; off = i; } }
  const target = D_CONTOUR.map((_, i) => { const [x, y] = D_CONTOUR[(i + off) % N]; return new THREE.Vector3(x * dH, y * dH, 0); });
  const tNormal = target.map((p, i) => { const a = target[(i - 1 + N) % N], b = target[(i + 1) % N];
    const t = new THREE.Vector3().subVectors(b, a).normalize(); return new THREE.Vector3(t.y, -t.x, 0); }); // наружу (контур против часовой)
  const C = Array.from({ length: N }, () => new THREE.Vector3()), S = Array.from({ length: N }, () => new THREE.Vector3()), Wd = new Float32Array(N);
  const tmpE = new THREE.Vector3(), up = new THREE.Vector3(), tan = new THREE.Vector3(), nrm = new THREE.Vector3();
  const setRibbon = (phase: number, morph: number) => {
    up.set(-Math.sin(rot) * 0.15, 1, 0.18).normalize();       // боковая ось ленты вокруг села — «вверх» с наклоном плоскости
    for (let i = 0; i < N; i++) {
      const s = i / (N - 1);
      ellipsePoint(s, phase, tmpE);
      const m = easeInOut(clamp01(morph * 1.3 - s * 0.3));      // начало ленты превращается первым — бегущая волна
      C[i].copy(tmpE).lerp(target[i], m);
      S[i].copy(up).lerp(tNormal[i], m).normalize();
      const taper = THREE.MathUtils.lerp(smooth(clamp01(s / 0.09)) * smooth(clamp01((1 - s) / 0.09)), 1, m);
      Wd[i] = THREE.MathUtils.lerp(BW, dH * 0.075, m) * taper;
    }
    for (let i = 0; i < N; i++) {
      tan.subVectors(C[Math.min(N - 1, i + 1)], C[Math.max(0, i - 1)]).normalize();
      nrm.crossVectors(tan, S[i]).normalize();
      for (let r = 0; r < ROWS; r++) {
        const v = r / (ROWS - 1) - 0.5, bulge = (1 - 4 * v * v) * 0.16 * Wd[i];
        const o = (i * ROWS + r) * 3;
        pos[o] = C[i].x + S[i].x * Wd[i] * v + nrm.x * bulge;
        pos[o + 1] = C[i].y + S[i].y * Wd[i] * v + nrm.y * bulge;
        pos[o + 2] = C[i].z + S[i].z * Wd[i] * v + nrm.z * bulge;
      }
    }
    ribbonGeo.attributes.position.needsUpdate = true;
    ribbonGeo.computeVertexNormals();
    // замыкание: от последнего столбца к первому, когда лента стала контуром
    const c = clamp01((morph - 0.82) / 0.18), L = (N - 1) * ROWS * 3;
    for (let r = 0; r < ROWS * 3; r++) { closePos[r] = pos[L + r]; closePos[ROWS * 3 + r] = THREE.MathUtils.lerp(pos[L + r], pos[r], c); }
    closeGeo.attributes.position.needsUpdate = true; closeGeo.computeVertexNormals();
    closeMesh.visible = c > 0;
  };

  /* ── DOM-логотип: эмблема по центру → встаёт в слово DALACOM ── */
  const lockW = Math.min(innerWidth * 0.8, 640), lockH = (lockW * WORDMARK.h) / WORDMARK.w;
  Object.assign(lockup.style, { width: `${lockW}px`, height: `${lockH}px` });
  const dW = dHpx * (EMBLEM.w / EMBLEM.h);
  Object.assign(bigD.style, { width: `${dW}px`, height: `${dHpx}px` });
  // куда встаёт эмблема внутри слова: по высоте буквы D в слове, центр к центру
  const slot = WORDMARK.d, sk = lockW / WORDMARK.w;
  const slotH = (slot.y1 - slot.y0) * sk, slotCx = ((slot.x0 + slot.x1) / 2) * sk - lockW / 2, slotCy = ((slot.y0 + slot.y1) / 2) * sk - lockH / 2;
  const visScale = slotH / (dHpx * (EMBLEM.vis / EMBLEM.h)); // видимая высота знака в эмблеме

  /* ── таймлайн ── */
  let raf = 0, last = performance.now(); const t0 = last; let stopped = false; let lockupStarted = false, flyStarted = false;
  const stop = () => { if (stopped) return; stopped = true; cancelAnimationFrame(raf); removeEventListener('resize', onResize);
    renderer.dispose(); ribbonGeo.dispose(); closeGeo.dispose(); glass.dispose(); vMat.dispose(); village.dispose(); villageClean.dispose(); envTex.dispose(); pmrem.dispose(); bgTex.dispose(); };
  I.onSkip = stop;
  const onResize = () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); };
  addEventListener('resize', onResize);
  I.started = true;
  try { sessionStorage.setItem(I.key, '1'); } catch { /* приватный режим */ }

  const frame = (now: number) => {
    if (stopped || I.skipped) { stop(); return; }
    const t = (now - t0) / 1000; last = now;
    // камера: лёгкий кинематографический наезд с облётом
    const d = easeInOut(seg(t, 0, T.dollyEnd));
    camera.position.set(THREE.MathUtils.lerp(0.55, 0, d), THREE.MathUtils.lerp(0.35, 0, d), THREE.MathUtils.lerp(12.2, Z_END, d));
    camera.lookAt(0, THREE.MathUtils.lerp(-0.1, 0, d), 0);
    // село
    const ap = easeOut(seg(t, 0.05, T.appear));
    const out = easeInOut(seg(t, T.morph, T.morph + 0.6));
    vMat.uniforms.uOpacity.value = ap * (1 - out);
    shMat.opacity = ap * (1 - out) * 0.8;
    villageGroup.position.y = THREE.MathUtils.lerp(-0.22, 0, ap) - out * 0.25;
    villageGroup.scale.setScalar(THREE.MathUtils.lerp(0.96, 1, ap) * THREE.MathUtils.lerp(1, 0.9, out));
    vMat.uniforms.uTime.value = t;
    vMat.uniforms.uWind.value = smooth(seg(t, 0.8, 1.8));
    vMat.uniforms.uSun.value = THREE.MathUtils.lerp(-0.6, 1.4, seg(t, 0.9, 2.6));
    vMat.uniforms.uLight.value = smooth(seg(t, 0.9, 2.0));
    vMat.uniforms.uSwap.value = smooth(seg(t, T.ribbon, T.ribbon + 0.35));
    // сигнал
    waves.forEach((w, i) => { (w.material as THREE.ShaderMaterial).uniforms.uP.value = seg(t, T.waves + i * 0.32, T.waves + i * 0.32 + 1.25); w.visible = t > T.waves + i * 0.32 && t < T.waves + i * 0.32 + 1.3; });
    glowMat.uniforms.uA.value = smooth(seg(t, T.waves - 0.15, T.waves + 0.2)) * (0.75 + 0.25 * Math.sin(t * 9)) * (1 - seg(t, 3.4, 4.0));
    // лента
    const rIn = smooth(seg(t, T.ribbon, T.ribbon + 0.3));
    const rOut = smooth(seg(t, T.emblem + 0.05, T.emblem + 0.3));
    glass.opacity = rIn * (1 - rOut);
    ribbon.visible = glass.opacity > 0.001;
    if (ribbon.visible) {
      const rt = Math.max(0, t - T.ribbon);
      const phase = 0.55 * rt * rt + 0.5 * rt;                    // разгоняется вокруг села
      setRibbon(phase, easeInOut(seg(t, T.morph, T.morphEnd)));
    } else closeMesh.visible = false;
    // эмблема (DOM) проявляется точно на контуре
    if (t >= T.emblem - 0.05 && !lockupStarted) {
      lockupStarted = true;
      lockup.style.visibility = 'visible'; ov.classList.add('is-lockup');
      const dl = (T.sheen - T.emblem + 0.15) * 1000;
      bigD.animate([{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], { duration: dl, fill: 'forwards' });
      bigD.animate([{ filter: 'brightness(1.5) saturate(1.2)' }, { filter: 'brightness(1.12)', offset: 0.6 }, { filter: 'brightness(1)' }], { duration: 420, fill: 'forwards', easing: 'ease-out' });
      bigD.animate([{ transform: 'translate(-50%, -50%) scale(1)' }, { transform: 'translate(-50%, -50%) scale(1)', offset: 0.35 },
        { transform: `translate(calc(-50% + ${slotCx}px), calc(-50% + ${slotCy}px)) scale(${visScale})` }], { duration: (T.sheen - T.emblem) * 1000, fill: 'forwards', easing: 'cubic-bezier(.65,0,.25,1)' });
      letters.animate([{ clipPath: 'inset(0 78% 0 22%)', opacity: 0 }, { clipPath: 'inset(0 78% 0 22%)', opacity: 0, offset: 0.4 }, { clipPath: 'inset(0 0% 0 22%)', opacity: 1 }],
        { duration: (T.sheen - T.emblem + 0.1) * 1000, fill: 'forwards', easing: 'cubic-bezier(.22,.8,.25,1)' });
      full.animate([{ opacity: 0 }, { opacity: 0, offset: 0.9 }, { opacity: 1 }], { duration: (T.sheen - T.emblem + 0.1) * 1000, fill: 'forwards' });
      ov.querySelectorAll<HTMLElement>('.dl-sheen').forEach((s) => s.animate([{ transform: 'translateX(-120%)' }, { transform: 'translateX(120%)' }],
        { duration: 620, delay: (T.sheen - T.emblem) * 1000, fill: 'both', easing: 'cubic-bezier(.4,0,.2,1)' }));
    }
    if (t >= T.fly && !flyStarted) { flyStarted = true; I.finish?.(); }
    renderer.render(scene, camera);
    if (t < T.end + 1) raf = requestAnimationFrame(frame); else stop();
  };
  setRibbon(0, 0);
  raf = requestAnimationFrame(frame);
}
