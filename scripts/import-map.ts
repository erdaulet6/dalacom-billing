/**
 * Imports the Manshuk GPON network map (map-src/manshuk-gpon-map/index.html — the author's file, «FINAL Manshuk GPON map11»,
 * stays untouched) into the billing:
 *   public/map/manshuk/index.html = the original + small hooks:
 *     1. the house card emits "map:building" (so DALACOM adds its "Подключить" block to the card),
 *     2. window.ManshukMap exposes the house elements and select() (to paint subscribers), "map:ready",
 *     3. a link /map/manshuk/#obj=<house> skips the globe intro and opens that house,
 *     4. /map/dalacom-connect.js + .css are loaded,
 *     5. the network data (houses, cabinets, route length) are embedded as JSON for the billing.
 * The map generates its houses along the streets in its own script; this importer runs that same code, so the billing
 * (src/domain/coverage.ts) and the map always show the same houses — one source of truth.
 *   npm run map:import                      (MANSHUK_MAP_SRC=<path to another original index.html>)
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SRC = process.env.MANSHUK_MAP_SRC ?? join(ROOT, "map-src", "manshuk-gpon-map", "index.html");
const OUT = join(ROOT, "public", "map", "manshuk", "index.html");
if (!existsSync(SRC)) { console.log(`Карта не найдена: ${SRC}. Укажите MANSHUK_MAP_SRC.`); process.exit(2); }
let s = readFileSync(SRC, "utf8");
const fail = (name: string, marker: string) => { console.error(`✖ ${name}: в карте не найдено «${marker.slice(0, 60)}» — формат файла изменился`); process.exit(1); };
// no demo subscribers: the map's random «подключён» houses are dropped — every house near a cabinet is «можно подключить»;
// a roof turns green only for a real DALACOM subscription from the billing (ManshukMap.setStatus)
{ const m = "st=bd>70?'none':r<.55?'on':'can';"; if (!s.includes(m)) fail("статусы домов", m); s = s.replace(m, "st=bd>70?'none':'can';"); }

// --- the village of the ВПТС scheme (the user's decision, 11.12): the map draws the real houses of public/map/manshuk-vpts.json
// (+ the ЖК of manshuk-mdu.json) at their scheme points, not the author's demo houses generated along drawn streets.
// 1 map unit = 1 m; the village centre (ВПТС origin) sits at the map's 3D centre (605, 462). House id = the address id
// ADDR-MNS-NNN, so the app, the billing and the tech module speak of the same house. Streets: the scheme has no street lines —
// each street is the axis between its two rows of houses (one row: 20 m from it, toward the village centre). Places of the
// author's file (school, shops, farm…) stood at invented points and are not drawn; the school, акимат and ФАП of the scheme
// are houses with the «социальный объект» roof. No demo outage.
const UNIT_M = process.env.MANSHUK_MAP_DEMO ? 2.1 : 1;
if (!process.env.MANSHUK_MAP_DEMO) {
  const V = JSON.parse(readFileSync(join(ROOT, "public", "map", "manshuk-vpts.json"), "utf8"));
  const MDU = JSON.parse(readFileSync(join(ROOT, "public", "map", "manshuk-mdu.json"), "utf8"));
  const CX = 605, CY = 462, r1 = (v: number) => Math.round(v * 10) / 10;
  const MY = 111320, MX = MY * Math.cos((V.origin.lat * Math.PI) / 180);
  const xy = (p: number[]) => [r1(CX + p[0]), r1(CY + p[1])];
  const ll = (lat: number, lon: number) => xy([(lon - V.origin.lon) * MX, (V.origin.lat - lat) * MY]);
  const houses: any[] = V.houses.map((h: any) => ({ ...h, q: xy(h.p) }));
  for (const b of MDU.blocks ?? []) {
    const h = houses.find((x) => x.id === b.id);
    const big = { flats: b.flats, s: b.storeys ?? b.floors ?? 2 };
    if (h) Object.assign(h, { big, street: b.street ?? h.street, number: b.number ?? h.number, feasibility: "confirmed" });
    else if (b.lat != null) houses.push({ id: b.id, street: b.street, number: b.number, kind: "жилой", feasibility: "confirmed", box: b.box, q: ll(b.lat, b.lon), big });
  }
  // streets: the axis between the two rows of houses (PCA), 25 m past the last house at each end
  const streets: any[] = [];
  const angle: Record<string, number> = {};
  for (const st of V.streets) {
    const ps = houses.filter((h) => h.street === st.short).map((h) => h.q);
    if (ps.length < 2) continue;
    const n = ps.length, cx = ps.reduce((a: number, p: number[]) => a + p[0], 0) / n, cy = ps.reduce((a: number, p: number[]) => a + p[1], 0) / n;
    let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of ps) { sxx += (x - cx) ** 2; syy += (y - cy) ** 2; sxy += (x - cx) * (y - cy); }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
    const t = ps.map(([x, y]: number[]) => (x - cx) * ux + (y - cy) * uy), o = ps.map(([x, y]: number[]) => -(x - cx) * uy + (y - cy) * ux);
    const neg = o.filter((v: number) => v < -6), pos = o.filter((v: number) => v > 6);
    let off: number;
    if (neg.length && pos.length) off = (Math.max(...neg) + Math.min(...pos)) / 2;
    else { const toCentre = -(CX - cx) * uy + (CY - cy) * ux; off = (o.reduce((a: number, v: number) => a + v, 0) / n) + (toCentre > 0 ? 20 : -20); }
    const ax = cx - uy * off, ay = cy + ux * off, t0 = Math.min(...t) - 25, t1 = Math.max(...t) + 25;
    streets.push({ n: st.short, main: ["Независимости", "Тауке Хана"].includes(st.short) ? 1 : undefined, p: [[r1(ax + ux * t0), r1(ay + uy * t0)], [r1(ax + ux * t1), r1(ay + uy * t1)]] });
    angle[st.short] = (th * 180) / Math.PI;
  }
  const near = (q: number[]) => streets.reduce((b, st) => { const d = distSeg(q, st.p[0], st.p[1]); return !b || d < b.d ? { st, d } : b; }, null as any)?.st;
  function distSeg(p: number[], a: number[], b: number[]) { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1; let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); }
  const boxes = new Map<string, any>(V.boxes.filter((b: any) => b.p).map((b: any) => [b.id, b]));
  for (const b of MDU.blocks ?? []) for (const x of b.network?.boxes ?? []) if (!boxes.has(x.id) && x.lat != null) boxes.set(x.id, { id: x.id, short: x.short ?? x.name ?? x.id, p: null, q: ll(x.lat, x.lon) });
  const cabs = [...boxes.values()].map((b) => { const [x, y] = b.q ?? xy(b.p); return { id: b.short ?? b.id, x, y, ork: 1 }; });
  const cabOf = (id: string | null) => (id && boxes.has(id) ? (boxes.get(id).short ?? id) : null);
  const H = houses.map((h) => {
    const st = h.street ?? near(h.q)?.n;
    const cab = cabOf(h.box);
    return { id: h.id, x: h.q[0], y: h.q[1], a: Math.round(angle[st] ?? 0), st: h.feasibility === "confirmed" ? "can" : h.feasibility === "social" ? "soc" : "none",
      cab: cab ?? (cabs.reduce((b, c) => (!b || Math.hypot(c.x - h.q[0], c.y - h.q[1]) < Math.hypot(b.x - h.q[0], b.y - h.q[1]) ? c : b), null as any)?.id ?? ""),
      addr: h.title ?? (h.street ? `${h.street}, ${h.number}` : `д. ${h.number ?? "б/н"}`), street: h.street ?? "", ...(h.big ? { big: h.big } : {}) };
  });
  // poles and manholes on the cable routes; a cable vertex within 3 m of one snaps onto it (the aerial sag hangs from the poles)
  const nodes = V.structures.filter((x: any) => ["pole", "manhole"].includes(x.kind) && x.p).map((x: any) => { const [px, py] = xy(x.p); return { x: px, y: py, well: x.kind === "manhole", id: x.name.replace(/^Опора\s*|^Колодец\s*/i, "") }; });
  const snap = ([x, y]: number[]) => { const n = nodes.find((k: any) => Math.hypot(k.x - x, k.y - y) < 3); return n ? [n.x, n.y] : [x, y]; };
  const inside = ([x, y]: number[]) => Math.abs(x - CX) < 460 && Math.abs(y - CY) < 460;
  const capOf = (f: number) => (f >= 24 ? "OK24" : f >= 12 ? "OK12" : f >= 8 ? "OK8" : f >= 4 ? "OK4" : "OK2");
  const cables = V.cables.map((c: any) => ({ id: c.id, from: c.name, to: c.id, cap: capOf(c.fibers), pts: c.g.map(xy).filter(inside).map(snap) })).filter((c: any) => c.pts.length > 1);
  const OLT = V.site ? xy(V.site.p) : [CX, CY];
  const J = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  const i0 = s.indexOf("const OLT="), i1 = s.indexOf("/* ---------- активная авария");
  if (i0 < 0 || i1 < i0) fail("данные сети (ВПТС)", i0 < 0 ? "const OLT=" : "активная авария");
  const stLine = /const ST=\{.*?\};\nconst stOf=[^\n]*\n/s.exec(s.slice(i0, i1))?.[0];
  if (!stLine) fail("статусы (ВПТС)", "const ST=");
  s = s.slice(0, i0) + `/* DALACOM: сеть и дома по исполнительной схеме ВПТС (scripts/import-map.ts), 1 ед. = 1 м */
const OLT=${J(OLT)};
const C=${J(cables)};const CABS=${J(cabs)};
const PARENT={};C.forEach(c=>PARENT[c.to]=c);
const nodes=new Map();${J(nodes)}.forEach(n=>nodes.set(n.x+','+n.y,n));
C.forEach(c=>c.pts.forEach(p=>{const n=nodes.get(p.join(','));if(n&&!n.cable)n.cable=c}));
nodes.forEach((n,k)=>{if(!n.cable)nodes.delete(k)});
const NODES=[...nodes.values()];
const STREETS=${J(streets)};
${stLine}ST.soc={c:'#8FB0DA',ru:'Социальный объект'};
const HOUSES=${J(H)};const HUE=['#2563EB','#0E7490','#16A34A','#C2410C','#9333EA','#B45309','#0F766E','#DB2777'];
const POI=[];
function distSeg(p,a,b){const dx=b[0]-a[0],dy=b[1]-a[1],L=dx*dx+dy*dy||1;let t=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/L;t=Math.max(0,Math.min(1,t));return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy)}
const cabHue=id=>HUE[Math.max(0,CABS.findIndex(c=>c.id===id))%HUE.length];
HOUSES.forEach(h=>{if(h.st!=='on')return;let best=null,bd=1e9;[...NODES,...CABS].forEach(n=>{const d=Math.hypot(n.x-h.x,n.y-h.y);if(d<bd){bd=d;best=n}});h.drop=best});
const routeM=C.reduce((s,c)=>s+c.pts.reduce((a,p,i)=>i?a+Math.hypot(p[0]-c.pts[i-1][0],p[1]-c.pts[i-1][1]):0,0),0);
` + s.slice(i1);
  // no demo outage on the real network: an empty ALARM, no red chip
  const al = /const ALARM=\{[^\n]*\};/.exec(s)?.[0]; if (!al) fail("авария", "const ALARM=");
  s = s.replace(al!, "const ALARM={id:'',cable:'—',x:-99999,y:-99999,cause:'',started:'',eta:'',crew:''};");
  swap0("document.getElementById('stats').innerHTML=`<button", "document.getElementById('stats').innerHTML=(ALARM.id?`<button", "чип аварии");
  swap0("без связи</button>`+[", "без связи</button>`:'<i id=\"alarmChip\" hidden></i>')+[", "чип аварии");
  // metres: 1 unit = 1 m (the author's 2.1 m per unit)
  swap0("const mPerPx=2.1/k;", "const mPerPx=1/k;", "масштаб");
  swap0(":0,0)*2.1;", ":0,0);", "длина кабеля");
  swap0("Math.round(bd*2.1)", "Math.round(bd)", "расстояние до шкафа");
  // a block of flats (ЖК) is a long building of its storeys, not a cottage
  swap0("g.userData.base=1;scene.add(g);houseObj.set(h,", "if(h.big)g.scale.set(2.4,Math.max(1,h.big.s*.7),1.6);g.userData.base=1;scene.add(g);houseObj.set(h,", "ЖК");
  // the trees and fields of the author's village: the same, around the real one
}
function swap0(from: string, to: string, name: string) { if (!s.includes(from)) fail(name, from); s = s.split(from).join(to); }

// --- the network data: run the map's own data block (streets → houses, cabinets, cables) ---
const a = s.indexOf("const CAP="), b = s.indexOf("const nOn=");
if (a < 0 || b < a) fail("данные сети", a < 0 ? "const CAP=" : "const nOn=");
const net = new Function(s.slice(a, b) + "\nreturn { CABS, C, HOUSES, PARENT, STREETS };")() as any;
const len = (pts: number[][]) => pts.reduce((m, p, i) => (i ? m + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
const M = UNIT_M;   // metres per map unit: 1 for the ВПТС village, 2.1 in the author's demo
const chainM = (cab: string) => { let m = 0, c = net.PARENT[cab]; while (c) { m += len(c.pts); c = net.PARENT[c.from]; } return m * M; };
const cabs = new Map<string, any>(net.CABS.map((c: any) => [c.id, c]));
const buildings = net.HOUSES.map((h: any) => {
  const c = cabs.get(h.cab);
  const drop = c ? Math.hypot(c.x - h.x, c.y - h.y) * M : null;
  return {
    id: h.id, kind: "house", street: h.street, number: String(h.addr).split(", ").pop(),
    status: h.st,                                   // on — подключён, can — можно подключить, none — нет техвозможности
    cabinet_id: h.st === "none" ? null : h.cab, nearest_cabinet: h.cab,
    route_m: c && h.st !== "none" ? Math.round(drop!) : null, drop_m: drop != null ? Math.round(drop) : null,   // house → zone cabinet
    olt_m: c ? Math.round(chainM(h.cab) + drop!) : null,                                                                  // house → OLT along the cables
    via: h.drop?.id ?? null, alarm: !!h.alarm,
  };
});
const cabinets = net.CABS.map((c: any) => ({ id: c.id, ports: 8, splitter: !c.ork }));
const data = { meta: { title: "Маншук · сеть GPON", source: "map-src/manshuk-gpon-map/index.html" }, buildings, cabinets };

// --- hooks ---
// the house status is spoken plainly and painted on the roof (3D) and the house (2D):
// green — connected, yellow — can be connected, red — internet cut (an outage upstream), grey — far from the fibre
const swap = (from: string, to: string, name: string) => { if (!s.includes(from)) fail(name, from); s = s.split(from).join(to); };
swap(`const ST={on:{c:'#16A34A',ru:'Подключён'},can:{c:'#EAB308',ru:'Можно подключить'},alarm:{c:'#DC2626',ru:'Авария — нет связи'},none:{c:'#9CA3AF',ru:'Нет техвозможности'}};`,
  `const ST={on:{c:'#16A34A',ru:'Подключён — интернет работает'},can:{c:'#EAB308',ru:'Можно подключить'},alarm:{c:'#DC2626',ru:'Обрыв интернета'},none:{c:'#9CA3AF',ru:'Далеко от оптики'}};`, "статусы домов");
swap("</svg>Подключён, связь есть</div>", "</svg>Зелёная крыша — подключён, интернет работает</div>", "легенда: подключён");
swap("</svg>Можно подключить</div>", "</svg>Жёлтая крыша — можно подключить</div>", "легенда: можно подключить");
swap("</svg>Авария — нет связи</div>", "</svg>Красная крыша — обрыв интернета</div>", "легенда: обрыв");
swap("</svg>Нет техвозможности</div>", "</svg>Серая крыша — далеко от оптики</div>", "легенда: далеко");
// no clouds over the village
swap("for(let i=0;i<7;i++){const g=new THREE.Group();for(let j=0;j<4;j++){const s=new THREE.Mesh(new THREE.IcosahedronGeometry(14+j*3,1),cm)",
  "/* DALACOM: без облаков */if(false)for(let i=0;i<7;i++){const g=new THREE.Group();for(let j=0;j<4;j++){const s=new THREE.Mesh(new THREE.IcosahedronGeometry(14+j*3,1),cm)", "облака");
swap("облака и машины", "машины", "описание страницы");
// the village is a «село» (Маншук Маметова), not a «посёлок»: the words are changed on import, the author's file stays as it is
for (const [from, to] of [["Весь посёлок", "Всё село"], ["посёлком", "селом"], ["посёлке", "селе"], ["посёлку", "селу"], ["посёлка", "села"], ["Посёлок", "Село"], ["посёлок", "село"]] as const) s = s.split(from).join(to);
// the 3D house meshes are reachable, so a status from the billing can repaint a roof
swap("return{camTo,camRaw,intro,dim,layers,setNight,wrap,ctr}}", "return{camTo,camRaw,intro,dim,layers,setNight,wrap,ctr,houseObj,cabObj,aMark,og,scene,ren,cam,sun,hemi}}", "3D-дома");
// the map inside the app (embed=1) moves like 2GIS: one finger / the left mouse button drags the map, two fingers zoom and turn it,
// the wheel and the + / − buttons zoom, the right mouse button turns it
swap("const ctr=new THREE.OrbitControls(cam,ren.domElement);",
  "const ctr=new THREE.OrbitControls(cam,ren.domElement);/* DALACOM */if(/[?&]embed=1/.test(location.search)){ctr.mouseButtons={LEFT:THREE.MOUSE.PAN,MIDDLE:THREE.MOUSE.DOLLY,RIGHT:THREE.MOUSE.ROTATE};ctr.touches={ONE:THREE.TOUCH.PAN,TWO:THREE.TOUCH.DOLLY_ROTATE};ctr.screenSpacePanning=false;ctr.zoomSpeed=1.2;ctr.panSpeed=1.1}", "управление как в 2GIS");
// embed=1: the dark globe intro never shows, even while the map libraries load — a light «Загружаем карту…» instead
swap("<head>", `<head>
<script>if(/[?&]embed=1/.test(location.search))document.documentElement.classList.add("dc-early")</script>`, "светлая загрузка");
// embed=1: light colours even when the phone is in dark mode; no entrance show — the houses stand at once, the camera settles in 0.5 s
swap(`<head>
<script>if(/[?&]embed=1/.test(location.search))document.documentElement.classList.add("dc-early")</script>`,
  `<head>
<script>if(/[?&]embed=1/.test(location.search)){document.documentElement.classList.add("dc-early");document.documentElement.dataset.theme="light"}</script>`, "светлая тема в приложении");
swap("function intro(){revealT=performance.now();",
  "function intro(){/* DALACOM */if(/[?&]embed=1/.test(location.search)){revealT=null;camRaw(new THREE.Vector3(-430,430,560),new THREE.Vector3(10,0,10),500);return}revealT=performance.now();", "без вступления в приложении");
// the map libraries are served by the billing itself (public/map/vendor): no waiting for outside CDNs
for (const [from, to] of [["https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js", "/map/vendor/d3.min.js"], ["https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js", "/map/vendor/three.min.js"],
  ["https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js", "/map/vendor/OrbitControls.js"], ["https://cdnjs.cloudflare.com/ajax/libs/topojson/3.0.2/topojson.min.js", "/map/vendor/topojson.min.js"]] as const)
  swap(`src="${from}"`, `src="${to}"`, "локальные библиотеки карты");
const replaceAfter = (anchor: string, marker: string, insert: string, name: string) => {
  const i = s.indexOf(anchor); if (i < 0) fail(name, anchor);
  const j = s.indexOf(marker, i); if (j < 0) fail(name, marker);
  s = s.slice(0, j) + insert + s.slice(j + marker.length);
};
replaceAfter("function selHouse(h){", "fly(h.x,h.y,fitK()*6)}",
  `fly(h.x,h.y,fitK()*(/[?&]embed=1/.test(location.search)?2.6:6));/* DALACOM */window.__dcSel=h.id;document.dispatchEvent(new CustomEvent("map:building",{detail:{id:h.id,card:document.getElementById("pbody")}}))}`, "карточка дома");
// the subscriber's map (?sub=1) never fades the other houses: the chosen one is marked by its emerald roof instead
replaceAfter("function setOp(mats,o){", "function dim(cabId,house){", "function dim(cabId,house){/* DALACOM */if(window.__dcNoDim)cabId=null;", "без затемнения у абонента");
replaceAfter("function closePanel(){", "function closePanel(){", `function closePanel(){/* DALACOM */window.__dcSel=null;`, "закрытие карточки");
replaceAfter("setMode(mode3d);", "applyLayers();playIntro();",
  `/* DALACOM */ window.ManshukMap={buildingEl:(id)=>hSel.filter((d)=>d.id===id).node(),select:(id)=>{const h=HOUSES.find((x)=>x.id===id);if(h)selHouse(h)},buildings:()=>HOUSES.map((h)=>h.id),selected:()=>window.__dcSel||null,card:()=>document.getElementById("pbody"),
 status:(id)=>{const h=HOUSES.find((x)=>x.id===id);return h?stOf(h):null},
 /* the point picker of the app (where exactly the installer should come): the ground point under the middle of the screen,
    a flight to a map point, and one-finger panning over the ground instead of turning the camera (map units, 1 unit ≈ 2.1 m) */
 center:()=>{if(mode3d&&r3){const t=r3.ctr.target;return{x:t.x+605,y:t.z+462}}const t=d3.zoomTransform(svg.node()),p=t.invert([centerX(),(H()+60)/2]);return{x:p[0],y:p[1]}},
 look:(x,y,dist)=>{if(mode3d&&r3)r3.camTo(x,y,dist||170,800);else fly(x,y,fitK()*6)},
 panMode:()=>{if(!r3)return;const c=r3.ctr,T=THREE;c.screenSpacePanning=false;c.mouseButtons={LEFT:T.MOUSE.PAN,MIDDLE:T.MOUSE.DOLLY,RIGHT:T.MOUSE.ROTATE};c.touches={ONE:T.TOUCH.PAN,TWO:T.TOUCH.DOLLY_ROTATE}},
 /* the subscriber's map (?sub=1): houses, roads and places only — cables, poles, cabinets, the OLT and the outage marker are hidden */
 sub:()=>{window.__dcNoDim=true;window.__dcSub=true;lay.cables=0;lay.flow=0;lay.nodes=0;applyLayers();if(!r3)return;
  r3.cabObj.forEach((o)=>{o.b.visible=false});r3.aMark.visible=false;r3.og.visible=false;
  /* a village seen from a drone (the approved mockup), not a game board: grass and yards, light asphalt, natural roofs, round trees, poplars */
  const T=THREE,sc=r3.scene,M=(c,o={})=>new T.MeshLambertMaterial(Object.assign({color:c},o));
    sc.background=new T.Color(0x9fbd6c);sc.fog=null;r3.hemi.color.set(0xf4f7ff);r3.hemi.groundColor.set(0x5f7044);r3.hemi.intensity=.55;r3.sun.intensity=.72;
  const recol={0xdcd6c2:0x93ad62,0xeae4d3:0xa3bd70,0xc9c1ad:0xd8d5cc,0xb9b2a2:0xc9c6bd,0xcfd8a8:0xa9c071,0xd9cf9a:0xcfc47c,0xbfcf9c:0x98b566,0xe1d7ab:0xbfc77f};
  const crowns=[],pulse=[];sc.traverse((o)=>{const m=o.material;if(!m||!m.color||Array.isArray(m))return;const k=recol[m.color.getHex()];if(k!==undefined&&!o.parent.userData.base)m.color.set(k);
   if(o.geometry&&o.geometry.type==='IcosahedronGeometry'&&o.geometry.parameters.radius===4.2)crowns.push(o);
   if(o.geometry&&o.geometry.type==='SphereGeometry'&&o.geometry.parameters.radius===1.05)pulse.push(o)});
  pulse.forEach((o)=>o.parent.remove(o));   /* the signal pulses of the cables: network internals, not for the subscriber */
  const smooth=new T.IcosahedronGeometry(4.2,2),cm=[M(0x4a8236),M(0x5b9440),M(0x3d7330),M(0x6aa048)];crowns.forEach((o,i)=>{o.geometry=smooth;o.material=cm[i%4]});
  /* every house: its own yard, warm walls; the roof says the status (the user's rule): green — connected, yellow — can be connected, grey — far from the fibre */
  const walls=[0xf6f1e6,0xefe6d4,0xfaf7f0,0xece3d1];
  const ytG=new T.CylinderGeometry(.35,.5,3.4,6);ytG.translate(0,1.7,0);const trunkM=M(0x6b5136);const yardG=new T.PlaneGeometry(26,22),yardM=[M(0x80ab55),M(0x76a14d),M(0x8bb35d)],edgeM=M(0xd8d0b8);
  /* no flicker near the houses (the user, 10.12): the beige edge is a frame around the yard (no overlap, so they share one height),
     and each house sits on one of three levels by its yard colour — where neighbouring yards overlap, the higher level wins every frame.
     All levels keep 0.06 from the village ground (.1) and from the roads (.3+): no depth fight while the camera moves. */
  const frame=new T.Shape([new T.Vector2(-13.7,-11.7),new T.Vector2(13.7,-11.7),new T.Vector2(13.7,11.7),new T.Vector2(-13.7,11.7)]);
  frame.holes.push(new T.Path([new T.Vector2(-13,-11),new T.Vector2(-13,11),new T.Vector2(13,11),new T.Vector2(13,-11)]));const edgeG=new T.ShapeGeometry(frame);
  HOUSES.forEach((h,i)=>{const o=r3.houseObj.get(h);if(!o)return;o.mats[1].color.set(ST[stOf(h)].c);o.mats[0].color.set(walls[i%4]);
   const lv=.16+(i%3)*.04,e=new T.Mesh(edgeG,edgeM);e.rotation.x=-Math.PI/2;e.position.set(0,lv,1);e.receiveShadow=true;o.g.add(e);
   const y=new T.Mesh(yardG,yardM[i%3]);y.rotation.x=-Math.PI/2;y.position.set(0,lv,1);y.receiveShadow=true;o.g.add(y);
   /* one or two fruit trees in the back of every yard */
   [[-9.5,-7.5],[9.8,-6.5],[10,9]].slice(0,1+(i%3===0?2:i%2)).forEach(([tx,tz],k)=>{const t=new T.Group(),tr=new T.Mesh(ytG,trunkM),cr=new T.Mesh(smooth,cm[(i+k)%4]);const sc3=.55+((i*13+k*7)%5)*.06;
    cr.position.y=5.2;cr.scale.set(sc3,sc3,sc3);tr.castShadow=cr.castShadow=true;t.add(tr,cr);t.position.set(tx,0,tz);o.g.add(t)})});
  /* poplars along the streets, like in the aul */
  const popG=new T.ConeGeometry(2.3,18,16);popG.translate(0,11,0);const popM=[M(0x3e7233),M(0x4b8039)],trunk=new T.CylinderGeometry(.4,.5,3,6);trunk.translate(0,1.5,0);const trM=M(0x6b5136);
  let sd=7;const rnd=()=>(sd=(sd*16807)%2147483647)/2147483647;
  STREETS.forEach((st)=>{for(let j=1;j<st.p.length;j++){const a=st.p[j-1],b=st.p[j],L=Math.hypot(b[0]-a[0],b[1]-a[1]),n=Math.floor(L/26);
   for(let k=0;k<n;k++){if(rnd()<.45)continue;const t=(k+.5)/n,side=rnd()<.5?1:-1,off=(st.main?14:9)*side,nx=-(b[1]-a[1])/L,ny=(b[0]-a[0])/L,x=a[0]+(b[0]-a[0])*t+nx*off,y=a[1]+(b[1]-a[1])*t+ny*off;
    if(HOUSES.some((h)=>Math.hypot(h.x-x,h.y-y)<14))continue;const g=new T.Group();const c=new T.Mesh(popG,popM[k%2]);c.castShadow=true;const tr=new T.Mesh(trunk,trM);g.add(tr,c);const sc2=.8+rnd()*.45;g.scale.set(sc2,sc2,sc2);g.position.set(x-605,0,y-462);sc.add(g)}}});
  /* the camera of a drone over the village centre: closer and steeper than the network view */
  r3.camRaw(new T.Vector3(-190,300,280),new T.Vector3(-10,0,40),700);r3.ctr.maxDistance=820},
 /* the chosen house (subscriber's map): a green outline of its plot and a pin that drops onto it; the previous one is cleared */
 mark:(id)=>{const T=THREE;const was=HOUSES.find((x)=>x.id===window.__dcMark);
  const paint=(h,c)=>{const o=r3&&r3.houseObj.get(h);if(o)o.mats[1].color.set(c)};
  if(was){paint(was,ST[stOf(was)].c);const o=r3&&r3.houseObj.get(was);if(o&&o.g.userData.mk){o.g.remove(o.g.userData.mk);o.g.userData.mk=null}}
  const h=HOUSES.find((x)=>x.id===id);window.__dcMark=h?id:null;if(!h||!r3)return;const o=r3.houseObj.get(h);if(!o)return;
  if(!window.__dcSub){paint(h,'#0F7A43');return}
  const E=0x0F7A43,line=new T.MeshBasicMaterial({color:0x19C26A}),mk=new T.Group();
  const fill=new T.Mesh(new T.PlaneGeometry(27,23),new T.MeshBasicMaterial({color:E,transparent:true,opacity:.16,depthWrite:false}));fill.rotation.x=-Math.PI/2;fill.position.set(0,.3,1);mk.add(fill);
  [[0,-10.5,28,1.1],[0,12.5,28,1.1],[-13.5,1,1.1,24],[13.5,1,1.1,24]].forEach(([x,z,w,d])=>{const b=new T.Mesh(new T.BoxGeometry(w,.5,d),line);b.position.set(x,.4,z);mk.add(b)});
  const pin=new T.Group(),pm=new T.MeshLambertMaterial({color:0x0E8A48,emissive:0x0B6B38,emissiveIntensity:.35});
  const head=new T.Mesh(new T.SphereGeometry(3.6,24,16),pm);head.position.y=6.4;const tip=new T.Mesh(new T.ConeGeometry(3.1,6.2,24),pm);tip.rotation.x=Math.PI;tip.position.y=3.1;
  const dot=new T.Mesh(new T.SphereGeometry(1.45,16,12),new T.MeshBasicMaterial({color:0xffffff}));dot.position.set(0,6.6,0);dot.scale.set(1,1,.35);
  const sh=new T.Mesh(new T.CircleGeometry(2.4,20),new T.MeshBasicMaterial({color:0x0b3a2a,transparent:true,opacity:.22,depthWrite:false}));sh.rotation.x=-Math.PI/2;sh.position.y=.35;
  pin.add(head,tip,dot);pin.scale.set(1.35,1.35,1.35);mk.add(pin,sh);pin.position.y=14;o.g.add(mk);o.g.userData.mk=mk;
  /* the drop: 420 ms ease-out from 9 above, then still; reduced motion — it is simply there */
  const still=matchMedia('(prefers-reduced-motion: reduce)').matches,t0=performance.now(),base=14;
  const ease=(t)=>1-Math.pow(1-t,3);const step=(now)=>{const t=Math.min(1,(now-t0)/420);pin.position.y=base+9*(1-ease(t));if(t<1&&o.g.userData.mk===mk)requestAnimationFrame(step)};
  if(still)pin.position.y=base;else requestAnimationFrame(step)},
 /* the gate the subscriber marked for the installer (map units): a red pin on the ground; null — none */
 pin:(x,y)=>{if(!r3)return;const T=THREE;if(window.__dcPin){r3.scene.remove(window.__dcPin);window.__dcPin=null}if(x==null)return;
  const g=new T.Group(),m=new T.MeshLambertMaterial({color:0xD92D33,emissive:0x8A1418,emissiveIntensity:.3});
  const head=new T.Mesh(new T.SphereGeometry(3,20,14),m);head.position.y=10;const tip=new T.Mesh(new T.ConeGeometry(2.6,7,20),m);tip.rotation.x=Math.PI;tip.position.y=4.5;
  const dot=new T.Mesh(new T.SphereGeometry(1.2,12,10),new T.MeshBasicMaterial({color:0xffffff}));dot.position.y=10.2;dot.scale.set(1,1,.4);
  g.add(head,tip,dot);g.position.set(x-605,0,y-462);r3.scene.add(g);window.__dcPin=g},
 close:()=>{closePanel();window.ManshukMap.mark(null)},alarm:()=>({id:ALARM.id,cause:ALARM.cause,eta:ALARM.eta,crew:ALARM.crew,cabs:ALARM.cabs}),
 /* status from the billing: "on" — a DALACOM subscriber lives here; undefined — back to the map's own status. A connected house behind the cut cable turns red. */
 setStatus:(id,st)=>{const h=HOUSES.find((x)=>x.id===id);if(!h)return;if(h.st0===undefined)h.st0=h.st;h.st=st||h.st0;h.alarm=h.st==='on'&&ALARM.cabs.includes(h.cab);
  const c=ST[stOf(h)].c;hSel.filter((d)=>d===h).attr('fill',c+(h.st==='none'?'40':'66')).attr('stroke',c);const o=r3&&r3.houseObj&&r3.houseObj.get(h);if(o)o.mats[1].color.set(!window.__dcSub&&h.id===window.__dcMark?'#0F7A43':c)}};
applyLayers();
{const dcObj=/[#&]obj=([\\w-]+)/.exec(location.hash)?.[1];
 /* embed=1 — the map inside the phone of the app: no globe intro, compact chrome (dalacom-connect.css body.dc-embed) */
 if(/[?&]embed=1/.test(location.search)){document.body.classList.add("dc-embed");seqId++;enterMap();document.getElementById("intro").hidden=true}
 else if(dcObj&&HOUSES.some((h)=>h.id===dcObj)){seqId++;enterMap();setTimeout(()=>window.ManshukMap.select(dcObj),1700)}else playIntro();}
document.dispatchEvent(new Event("map:ready"));`, "запуск карты");
const before = (marker: string, insert: string, name: string) => { const i = s.lastIndexOf(marker); if (i < 0) fail(name, marker); s = s.slice(0, i) + insert + s.slice(i); };
// the DALACOM files carry a content version (?v=…): a browser never keeps an old copy after a change
const ver = (f: string) => { try { return createHash("sha1").update(readFileSync(join(ROOT, "public", "map", f))).digest("hex").slice(0, 10); } catch { return "0"; } };
before("</head>", `<link rel="stylesheet" href="/map/dalacom-connect.css?v=${ver("dalacom-connect.css")}">\n`, "стили DALACOM");
before("</body>", `<script type="application/json" id="data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>\n<script src="/map/dalacom-connect.js?v=${ver("dalacom-connect.js")}" defer></script>\n`, "скрипт DALACOM");

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, s);
// a flat plan of the village for the installer's job card (streets and houses in map units, 1 unit ≈ M metres): no network, no statuses
const r1 = (v: number) => Math.round(v * 10) / 10;
writeFileSync(join(ROOT, "public", "map", "manshuk-geo.json"), JSON.stringify({ unitM: M,
  streets: net.STREETS.map((x: any) => ({ n: x.n, main: !!x.main, p: x.p })),
  houses: net.HOUSES.map((h: any) => ({ id: h.id, x: r1(h.x), y: r1(h.y), a: Math.round(h.a), street: h.street, number: String(h.addr).split(", ").pop() })) }));
const st = (k: string) => buildings.filter((x: any) => x.status === k).length;
console.log(`✔ Карта «${data.meta.title}» импортирована: ${buildings.length} домов (подключено ${st("on")}, можно подключить ${st("can")}, нет техвозможности ${st("none")}), ${cabinets.length} шкафов → ${OUT}`);
