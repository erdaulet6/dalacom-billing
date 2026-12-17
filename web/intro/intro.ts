/**
 * DALACOM brand intro — the SOURCE of the intro video. The page never runs WebGL: it plays
 * public/brand/intro/intro-*.mp4 (60 fps), rendered from this scene by `npx tsx scripts/intro-video.ts`.
 *   0–1 s     the Kazakh village appears on a warm cream ground
 *   1–2 s     one long camera push-in; trees sway, the sunlight comes up
 *   2–3 s     the telecom tower lights up and sends soft signal waves
 *   2.7–4.5 s a glass ribbon in the brand gradient (lavender → purple → blue → sky) (MeshPhysicalMaterial transmission) wraps the village in exactly one turn
 *   3.7–5 s   the village recedes, the ribbon rises to face the viewer and draws itself into the D outline
 *   5–6 s     the D fills with glass, DALACOM rises, one light sweep
 * Every motion is a smootherstep of t. ?introT=4.6 on any page with intro-boot.js renders that one moment.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import D_SHAPE from "./d-contour.json" with { type: "json" };


const BRAND = "/brand";
const PLATE = { w: 1536, h: 1024, tower: [1012, 62], village: [800, 470] };   // village plate pixels (the client's 1536×1024 art)
const C = { cream: "#FBF0E0", peach: "#FCD0A0", purple: "#6C44D9", lavender: "#9671F6", blue: "#1579E6", sky: "#5BAFF9", navy: "#0A1F44" };
/** the brand gradient 135° #9671F6 0 % → #6C44D9 30 % → #1579E6 72 % → #5BAFF9 100 %, laid along the ribbon */
const GRAD = [[0, C.lavender], [0.3, C.purple], [0.72, C.blue], [1, C.sky]] as const;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);   // in-out cubic
const out3 = (x: number) => 1 - Math.pow(1 - x, 3);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

function loadTex(r: THREE.WebGLRenderer, url: string, srgb = true) {
  return new Promise<THREE.Texture>((ok, bad) => new THREE.TextureLoader().load(url, (t) => {
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = r.capabilities.getMaxAnisotropy(); t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    ok(t);
  }, undefined, bad));
}

/** the warm ground and the village plate, one opaque full-frame quad (so the glass refracts it) */
function groundMaterial(plate: THREE.Texture) {
  return new THREE.ShaderMaterial({
    depthWrite: false, depthTest: false,
    uniforms: {
      uPlate: { value: plate }, uRect: { value: new THREE.Vector4() }, uT: { value: 0 },
      uReveal: { value: 0 }, uLight: { value: 0 }, uSway: { value: 0 }, uFade: { value: 0 },
      uCream: { value: new THREE.Color(C.cream) }, uPeach: { value: new THREE.Color("#FCD1A1") }, uSun: { value: new THREE.Color("#FFE7BF") },
    },
    vertexShader: /* glsl */`
      varying vec2 vW;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xy; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uPlate; uniform vec4 uRect; uniform float uT, uReveal, uLight, uSway, uFade;
      uniform vec3 uCream, uPeach, uSun;
      varying vec2 vW;
      void main() {
        vec2 uv = (vW - uRect.xy) / uRect.zw + 0.5;                 // plate uv, y up
        // ground: cream, warming to the plate's own peach behind the village
        vec2 q = (vW - uRect.xy) / (uRect.zw * vec2(0.78, 1.25));
        float halo = 1.0 - smoothstep(0.55, 1.35, length(q));      // the plate sits wholly inside its own peach
        vec3 ground = mix(uCream, uPeach, halo * (1.0 - 0.55 * uFade));
        vec3 col = ground;
        if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
          vec2 tuv = uv;                                             // textures load with flipY: uv is already upright
          vec3 c0 = texture2D(uPlate, tuv).rgb;
          // trees and leaves breathe: green, high pixels sway with the wind
          float green = smoothstep(0.03, 0.16, c0.g - max(c0.r * 0.92, c0.b)) * smoothstep(0.25, 0.75, uv.y);
          float w = sin(uT * 1.9 + tuv.y * 34.0 + tuv.x * 9.0) + 0.5 * sin(uT * 3.1 + tuv.x * 21.0);
          vec2 suv = tuv + vec2(w * 0.0016, -w * 0.0006) * green * uSway;
          vec3 c = texture2D(uPlate, suv).rgb;
          // the sun comes up: exposure, warm key from upper left, a slow light drift across
          float key = smoothstep(1.2, -0.2, uv.x * 0.8 - uv.y * 0.6 + 0.35);
          float drift = exp(-pow((uv.x - mix(-0.3, 1.3, fract(uT * 0.11 + 0.15))) * 3.0 - (uv.y - 0.5), 2.0) * 1.4);
          c *= mix(0.78, 1.0, uLight);
          c = mix(c, c * uSun * 1.12, 0.22 * key * uLight + 0.12 * drift * uLight);
          // feather the plate into the ground (the plate's background is the same peach)
          vec2 e = min(uv, 1.0 - uv);
          float feather = smoothstep(0.0, 0.16, e.x) * smoothstep(0.0, 0.12, e.y);
          float a = feather * uReveal * (1.0 - uFade);
          col = mix(ground, c, a);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
        gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 160.0;   // dither: no banding after encoding
      }`,
  });
}

/** one soft signal ring (screen-facing ellipse, alpha only, brand blue) */
function waveMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    uniforms: { uP: { value: 0 }, uCol: { value: new THREE.Color(C.blue) }, uK: { value: 1 } },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uP, uK; uniform vec3 uCol; varying vec2 vUv;
      void main() {
        float r = length(vUv * vec2(1.0, 1.0));
        float band = exp(-pow((r - uP) / (0.035 + 0.05 * uP), 2.0));
        float a = band * pow(1.0 - uP, 1.6) * 0.75 * uK;
        gl_FragColor = vec4(uCol, a);
        #include <colorspace_fragment>
      }`,
  });
}

function beaconMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    uniforms: { uK: { value: 0 }, uT: { value: 0 } },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uK, uT; varying vec2 vUv;
      void main() {
        float r = length(vUv);
        float pulse = 0.82 + 0.18 * sin(uT * 7.0);
        vec3 c = mix(vec3(0.55, 1.0, 0.62), vec3(1.0), smoothstep(0.35, 0.0, r));
        float a = (exp(-r * r * 9.0) * 0.9 + exp(-r * r * 2.2) * 0.25) * uK * pulse;
        gl_FragColor = vec4(c, a);
        #include <colorspace_fragment>
      }`,
  });
}

/** the D (or the DALACOM wordmark) as a textured quad: diagonal reveal + a light sweep */
function logoMaterial(tex: THREE.Texture) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    uniforms: { uTex: { value: tex }, uReveal: { value: 0 }, uSweep: { value: -1 }, uGlow: { value: 0 } },
    vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex; uniform float uReveal, uSweep, uGlow; varying vec2 vUv;
      void main() {
        vec4 t = texture2D(uTex, vUv);
        float d = vUv.x * 0.75 + (1.0 - vUv.y) * 0.25;               // reveal runs from the tail to the bowl
        float rev = smoothstep(uReveal * 1.35 - 0.35, uReveal * 1.35, d);
        rev = 1.0 - rev;
        float s = vUv.x + vUv.y * 0.55 - uSweep;                     // a narrow diagonal highlight
        float sweep = exp(-s * s * 420.0) * 0.6 + exp(-s * s * 30.0) * 0.1;
        vec3 c = t.rgb + sweep * vec3(1.0, 1.0, 0.94) * t.a + uGlow * vec3(0.2, 0.45, 0.25) * t.a;
        gl_FragColor = vec4(min(c, 1.0), t.a * rev);
        #include <colorspace_fragment>
      }`,
  });
}

/** points of the D outline, resampled to n, in units of the D height, y up, centred */
function dOutline(n: number) {
  const src = (D_SHAPE as unknown as { contour: [number, number][] }).contour;
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < n; i++) {
    const f = (i / n) * src.length, j = Math.floor(f), k = f - j;
    const a = src[j % src.length], b = src[(j + 1) % src.length];
    out.push(new THREE.Vector2(mix(a[0], b[0], k), mix(a[1], b[1], k)));
  }
  return out;
}

export async function renderIntro() {
  if (!document.body) await new Promise((ok) => addEventListener("DOMContentLoaded", ok, { once: true }));
  document.documentElement.classList.add("dl-intro-render");
  const overlay = document.createElement("div");
  overlay.id = "dl-intro";
  overlay.style.cssText = "position:fixed;inset:0;z-index:2147483601";
  document.body.appendChild(overlay);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(devicePixelRatio || 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
  overlay.prepend(renderer.domElement);

  // ── assets ────────────────────────────────────────────────────────────────────────────────────────────
  const [plateTex, matteTex, dTex, wordTex] = await Promise.all([
    loadTex(renderer, `${BRAND}/intro/plate.webp`), loadTex(renderer, `${BRAND}/intro/matte.png`, false),
    loadTex(renderer, `${BRAND}/d-emblem.webp`), loadTex(renderer, `${BRAND}/wordmark.webp`),
  ]);

  // ── scene: 1 world unit = 1 CSS pixel on the z = 0 plane at the resting camera distance ─────────────
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 20000);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = 1.15;
  const sun = new THREE.DirectionalLight("#fff3dc", 2.2); sun.position.set(-0.6, 1, 0.9); scene.add(sun);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), groundMaterial(plateTex));
  ground.renderOrder = -10; scene.add(ground);
  // the village's silhouette only writes depth: the ribbon's back arc passes behind the houses and trees
  const matte = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ alphaMap: matteTex, alphaTest: 0.5, colorWrite: false }));
  matte.renderOrder = -9; scene.add(matte);

  const waves = [0, 1, 2].map(() => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), waveMaterial()); m.renderOrder = 5; scene.add(m); return m; });
  const beacon = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), beaconMaterial()); beacon.renderOrder = 6; scene.add(beacon);

  // the glass ribbon: N points, two vertices each, rebuilt on the CPU every frame (cheap: ~1.4k vertices)
  const N = 360;
  const target = dOutline(N);
  const dCentre = target.reduce((s, p) => s.add(p), new THREE.Vector2()).divideScalar(N);
  // each ribbon point keeps the polar angle of its D point, so the loop winds into the letter without crossing itself
  const ang: number[] = []; { let prev = 0; target.forEach((p, i) => { let a = Math.atan2(p.y - dCentre.y, p.x - dCentre.x); if (i) { while (a - prev > Math.PI) a -= 2 * Math.PI; while (a - prev < -Math.PI) a += 2 * Math.PI; } ang.push(a); prev = a; }); }
  const angDir = Math.sign(ang[N - 1] - ang[0]) || 1;      // which way the outline turns round its centre
  const rGeo = new THREE.BufferGeometry();
  const pos = new Float32Array((N + 1) * 2 * 3), nor = new Float32Array((N + 1) * 2 * 3), uvs = new Float32Array((N + 1) * 2 * 2);
  for (let i = 0; i <= N; i++) { uvs.set([i / N, 0, i / N, 1], i * 4); }
  const idx: number[] = []; for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  rGeo.setIndex(idx);
  rGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  rGeo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  rGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  const glass = new THREE.MeshPhysicalMaterial({
    color: C.purple, roughness: 0.12, metalness: 0, transmission: 0.28, thickness: 26, ior: 1.45,
    attenuationColor: new THREE.Color("#4B2E83"), attenuationDistance: 5, clearcoat: 0.55, clearcoatRoughness: 0.08,
    specularIntensity: 0.3, specularColor: new THREE.Color("#DDD0FF"), envMapIntensity: 0.38,
    emissive: new THREE.Color(C.purple), emissiveIntensity: 1.0,
    side: THREE.DoubleSide, transparent: true, opacity: 1,
  });
  const flowU = { uFlow: { value: 0 }, uGlow: { value: 0 }, uG0: { value: new THREE.Color(GRAD[0][1]) }, uG1: { value: new THREE.Color(GRAD[1][1]) }, uG2: { value: new THREE.Color(GRAD[2][1]) }, uG3: { value: new THREE.Color(GRAD[3][1]) } };
  glass.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, flowU);
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vRib;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRib = uv;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vRib; uniform float uFlow, uGlow; uniform vec3 uG0, uG1, uG2, uG3;\nvec3 brandGrad(float x) { return x < 0.3 ? mix(uG0, uG1, x / 0.3) : x < 0.72 ? mix(uG1, uG2, (x - 0.3) / 0.42) : mix(uG2, uG3, (x - 0.72) / 0.28); }")
      // the ribbon glows in the brand gradient along its length (the emissive term carries the colour, like the old single emerald)
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance = brandGrad(clamp(vRib.x, 0.0, 1.0)) * 0.55;")
      .replace("#include <opaque_fragment>", `
        float edge = smoothstep(0.78, 1.0, abs(vRib.y * 2.0 - 1.0));
        float run = pow(max(0.0, sin(vRib.x * 6.2831 * 3.0 - uFlow)), 28.0);
        outgoingLight += vec3(0.87, 0.84, 1.0) * (run * 0.55 + edge * 0.22) * uGlow;
        #include <opaque_fragment>`);
  };
  const ribbon = new THREE.Mesh(rGeo, glass); ribbon.renderOrder = 10; ribbon.frustumCulled = false; scene.add(ribbon);

  const dLogo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), logoMaterial(dTex)); dLogo.renderOrder = 20; scene.add(dLogo);
  const word = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), logoMaterial(wordTex)); word.renderOrder = 20; scene.add(word);
  const dAspect = (D_SHAPE as { aspect: number }).aspect, wAspect = 815 / 133;

  // ── layout (CSS pixels) ───────────────────────────────────────────────────────────────────────────────
  const L = { w: 0, h: 0, dist: 0, pw: 0, ph: 0, pc: new THREE.Vector2(), dh: 0, dc: new THREE.Vector2(), wc: new THREE.Vector2(), wh: 0 };
  function layout() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    L.w = w; L.h = h; L.dist = (h / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const portrait = h > w;
    // the whole scene — the plate with its leaves, the beacon waves, the ribbon in perspective — stays inside a 7 % safe area
    // at every moment (measured by __introBounds over the timeline; see scripts/intro-video.ts)
    L.pw = Math.min(portrait ? w * 0.78 : w * 0.7, h * 1.2);
    L.ph = L.pw * PLATE.h / PLATE.w;
    L.pc.set(0, portrait ? h * 0.03 : -h * 0.022);
    L.dh = Math.min(h * (portrait ? 0.2 : 0.3), w * 0.62 / dAspect);
    L.dc.set(0, L.dh * 0.32);
    L.wh = L.dh * 0.22; L.wc.set(0, L.dc.y - L.dh * 0.5 - L.wh * 1.35);
    ground.scale.set(w * 3, h * 3, 1);
  }
  layout();

  const toPlate = (px: number, py: number, scale = 1) => new THREE.Vector3(L.pc.x + (px / PLATE.w - 0.5) * L.pw * scale, L.pc.y + (0.5 - py / PLATE.h) * L.ph * scale, 0);
  const g = ground.material as THREE.ShaderMaterial;

  // ── one frame at time t (seconds): every motion is a C2-smooth curve of t, so the video has no jolts ──────
  const ss = (x: number) => x * x * x * (x * (x * 6 - 15) + 10);           // smootherstep
  const sg = (t: number, a0: number, a1: number) => ss(seg(t, a0, a1));
  const cen: THREE.Vector3[] = Array.from({ length: N + 1 }, () => new THREE.Vector3());
  const wid: THREE.Vector3[] = Array.from({ length: N + 1 }, () => new THREE.Vector3());
  const nrm = new THREE.Vector3(), tan = new THREE.Vector3(), up = new THREE.Vector3(), rad = new THREE.Vector3(), nW = new THREE.Vector3(), X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
  function frame(t: number) {
    const reveal = sg(t, 0.0, 1.15);
    const lift = sg(t, 3.7, 4.5);                         // the ribbon rises off the village and turns to the viewer
    const form = sg(t, 4.3, 5.05);                        // …and draws itself into the D
    const fade = sg(t, 3.65, 4.45);                       // the village recedes
    const plateScale = mix(0.965, 1, reveal) * mix(1, 0.9, fade);
    const push = sg(t, 0.15, 3.8) * 0.085;               // one long push-in, then settle at rest (1 unit = 1 px)
    camera.position.set(Math.sin(t * 0.45) * 5 * (1 - lift), 0, L.dist * mix(1.06 - push, 1, sg(t, 3.7, 4.7)));
    camera.lookAt(0, 0, 0);

    g.uniforms.uRect.value.set(L.pc.x, L.pc.y, L.pw * plateScale, L.ph * plateScale);
    g.uniforms.uT.value = t; g.uniforms.uReveal.value = reveal; g.uniforms.uFade.value = fade;
    g.uniforms.uLight.value = sg(t, 0.5, 2.0); g.uniforms.uSway.value = sg(t, 0.8, 1.9);
    matte.position.set(L.pc.x, L.pc.y, 0); matte.scale.set(L.pw * plateScale, L.ph * plateScale, 1); matte.visible = fade < 0.35;

    // tower: the beacon lights, three soft waves leave it
    const tw = toPlate(PLATE.tower[0], PLATE.tower[1], plateScale);
    const bk = sg(t, 1.85, 2.25) * (1 - fade);
    beacon.position.copy(tw).setZ(1); beacon.scale.setScalar(L.pw * 0.07 * (0.6 + 0.4 * bk));
    (beacon.material as THREE.ShaderMaterial).uniforms.uK.value = bk; (beacon.material as THREE.ShaderMaterial).uniforms.uT.value = t;
    waves.forEach((m, i) => {
      const p = seg(t, 1.95 + i * 0.36, 3.35 + i * 0.36);
      m.visible = p > 0 && p < 1;
      m.position.copy(tw).setZ(1); m.scale.set(L.pw * 0.44, L.pw * 0.2, 1);
      const u = (m.material as THREE.ShaderMaterial).uniforms; u.uP.value = out3(p); u.uK.value = 1 - fade;
    });

    // ribbon: grows around the village while making exactly one turn (2.7–4.5 s), rises to face the viewer as a ring
    // round the coming letter, then every point slides to its own point of the D outline (same polar angle: no crossings)
    const grow = sg(t, 2.65, 3.6);
    const turn = 2 * Math.PI * sg(t, 2.65, 4.5);
    const vc = toPlate(PLATE.village[0], PLATE.village[1], plateScale);
    const cx0 = mix(vc.x, L.dc.x, lift), cy0 = mix(vc.y, L.dc.y + dCentre.y * L.dh, lift);
    const Rx = mix(L.pw * 0.5 * mix(0.86, 1, grow), L.dh * dAspect * 0.62, lift), Rz = mix(L.pw * 0.5 * mix(0.86, 1, grow), L.dh * 0.64, lift);
    const tilt = mix(0.3, Math.PI / 2, lift), roll = mix(-0.09, 0, lift);
    const ringW = mix(L.pw * 0.034, L.dh * 0.075, lift), dW = L.dh * 0.07;
    const st = Math.sin(tilt), ct = Math.cos(tilt), sr = Math.sin(roll), cr = Math.cos(roll);
    for (let i = 0; i <= N; i++) {
      const j = i % N, u = i / N;
      // the ring itself runs evenly (the D outline doubles back at its notch); at tilt = 90° its screen angle ≈ the D point's
      const a = -(ang[0] + angDir * 2 * Math.PI * u + turn);
      const ca = Math.cos(a), sa = Math.sin(a);
      const lx = ca * Rx, lz = sa * Rz;
      let y = -lz * st; const z = lz * ct;
      const x = lx * cr - y * sr; y = lx * sr + y * cr;
      // width: the ring's up axis twisted about the tangent; as it rises it lies flat (radial) in the screen plane
      const phi = mix(0.95 * Math.sin(a * 2 + turn * 0.5) + 0.25, -Math.PI / 2, lift);
      up.set(0, ct, st).applyAxisAngle(Z, roll);
      rad.set(ca, 0, sa).applyAxisAngle(X, -tilt).applyAxisAngle(Z, roll);
      wid[i].copy(up).multiplyScalar(Math.cos(phi)).addScaledVector(rad, Math.sin(phi));
      // the D point and its outline normal
      const p = target[j], pn = target[(j + 1) % N], pp = target[(j + N - 1) % N];
      const tx = pn.x - pp.x, ty = pn.y - pp.y, tl = Math.hypot(tx, ty) || 1;
      nW.set(ty / tl, -tx / tl, 0);
      if (nW.dot(wid[i]) < 0) nW.negate();
      cen[i].set(mix(cx0 + x, L.dc.x + p.x * L.dh, form), mix(cy0 + y, L.dc.y + p.y * L.dh, form), mix(z, 0, form));
      const taper = 1 - (1 - lift) * 0.45 * Math.pow(Math.abs(u * 2 - 1), 6);   // the growing ends are slimmer
      wid[i].lerp(nW, form).normalize().multiplyScalar(mix(ringW, dW, form) * taper);
    }
    for (let i = 0; i <= N; i++) {
      tan.subVectors(cen[i === N ? 1 : i + 1], cen[i === 0 ? N - 1 : i - 1]);
      nrm.crossVectors(tan, wid[i]).normalize();
      const c = cen[i], w = wid[i], o = i * 6;
      pos[o] = c.x - w.x / 2; pos[o + 1] = c.y - w.y / 2; pos[o + 2] = c.z - w.z / 2;
      pos[o + 3] = c.x + w.x / 2; pos[o + 4] = c.y + w.y / 2; pos[o + 5] = c.z + w.z / 2;
      nor[o] = nor[o + 3] = nrm.x; nor[o + 1] = nor[o + 4] = nrm.y; nor[o + 2] = nor[o + 5] = nrm.z;
    }
    rGeo.attributes.position.needsUpdate = true; rGeo.attributes.normal.needsUpdate = true;
    rGeo.setDrawRange(0, Math.round(grow * N) * 6);
    ribbon.visible = grow > 0.002 && t < 5.45;
    glass.opacity = 1 - sg(t, 4.95, 5.4);
    flowU.uFlow.value = t * 4.2; flowU.uGlow.value = sg(t, 2.65, 3.3) * (1 - sg(t, 4.95, 5.4)) + 0.5 * sg(t, 4.6, 5.0);

    // the D fills with glass inside its outline, DALACOM rises under it, one light sweep
    const dr = sg(t, 4.85, 5.35), wr = sg(t, 5.05, 5.55);
    const dm = dLogo.material as THREE.ShaderMaterial, wm = word.material as THREE.ShaderMaterial;
    dLogo.visible = dr > 0; dLogo.position.set(L.dc.x, L.dc.y, 2); dLogo.scale.set(L.dh * dAspect * mix(0.985, 1, dr), L.dh * mix(0.985, 1, dr), 1);
    dm.uniforms.uReveal.value = dr; dm.uniforms.uSweep.value = mix(-0.4, 1.9, sg(t, 5.3, 5.95)); dm.uniforms.uGlow.value = 0.22 * Math.sin(Math.PI * seg(t, 5.3, 5.95));
    word.visible = wr > 0; word.position.set(L.wc.x, L.wc.y - (1 - wr) * L.wh * 0.35, 2); word.scale.set(L.wh * wAspect, L.wh, 1);
    wm.uniforms.uReveal.value = wr; wm.uniforms.uSweep.value = mix(-0.4, 1.9, sg(t, 5.4, 6.0));
    renderer.render(scene, camera);
  }

  // ── the recorder (scripts/intro-video.ts) asks for frames one by one ─────────────────────────────────────
  (window as unknown as { __introFrame: (t: number) => void }).__introFrame = frame;
  // layout check (scripts/intro-video.ts): the screen box of everything drawn at time t, as fractions of the frame.
  // Plate (art incl. its leaves), beacon, waves, the ribbon's vertices and the logo are projected with the camera.
  (window as unknown as { __introBounds: (t: number) => number[] }).__introBounds = (t: number) => {
    frame(t);
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const v = new THREE.Vector3();
    const add = (x: number, y: number, z: number) => {
      v.set(x, y, z).project(camera);
      const sx = (v.x + 1) / 2, sy = (1 - v.y) / 2;
      b[0] = Math.min(b[0], sx); b[1] = Math.min(b[1], sy); b[2] = Math.max(b[2], sx); b[3] = Math.max(b[3], sy);
    };
    const quad = (m: THREE.Object3D, k = 1) => { if (!m.visible) return; for (const [dx, dy] of [[-.5, -.5], [.5, -.5], [-.5, .5], [.5, .5]]) add(m.position.x + dx * m.scale.x * k, m.position.y + dy * m.scale.y * k, m.position.z); };
    const u = g.uniforms.uRect.value as THREE.Vector4;
    if (g.uniforms.uFade.value < 0.98) for (const [dx, dy] of [[-.5, -.5], [.5, -.5], [-.5, .5], [.5, .5]]) add(u.x + dx * u.z, u.y + dy * u.w, 0);
    quad(beacon);
    waves.forEach((m) => quad(m, Math.min(0.68, (m.material as THREE.ShaderMaterial).uniforms.uP.value)));   // beyond 0.68 a wave is under 12 % opacity
    if (ribbon.visible) { const n = Math.min(pos.length / 3, (rGeo.drawRange.count / 6) * 2 + 2); for (let i = 0; i < n; i++) add(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); }
    quad(dLogo); quad(word);
    return b;
  };
  renderer.compile(scene, camera);
  frame(Number(new URLSearchParams(location.search).get("introT") ?? 0));
  overlay.dataset.frame = "ready";
}

renderIntro();
