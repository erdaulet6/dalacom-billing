// DALACOM intro (the user's file DALACOM-Intro.html, 21.12.2026): lines of fibre gather into the logo, then it flies into
// the brand mark of the console. Called once right after sign-in: await dalacomIntro(element). Esc skips it.
window.dalacomIntro=async function(target, manual=false){
 if(!target || (!manual && (matchMedia('(prefers-reduced-motion: reduce)').matches || window.__dalacomPlaying)))return;
 const img=new Image();
 img.src="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTcxNCIgaGVpZ2h0PSI0NDUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgdmlld0JveD0iMjkgMTcgMTcxNCA0NDUiPjx0aXRsZT5EQUxBQ09NPC90aXRsZT4KPGRlZnM+CjxyYWRpYWxHcmFkaWVudCBpZD0iaW5kaWdvIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgY3g9IjE1NSIgY3k9IjEwIiByPSI0MzUiIGdyYWRpZW50VHJhbnNmb3JtPSJtYXRyaXgoMSAwIDAgLjg4IDAgMCkiPgo8c3RvcCBzdG9wLWNvbG9yPSIjYzA4YmZjIi8+PHN0b3Agb2Zmc2V0PSIuMzEiIHN0b3AtY29sb3I9IiNhMzY5ZjciLz48c3RvcCBvZmZzZXQ9Ii42IiBzdG9wLWNvbG9yPSIjNjc0MWVmIi8+PHN0b3Agb2Zmc2V0PSIuODMiIHN0b3AtY29sb3I9IiMzMDMxYmIiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDNlOWUiLz4KPC9yYWRpYWxHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJmb2xkIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgeDE9IjMxIiB5MT0iMTQ5IiB4Mj0iMTI2IiB5Mj0iNTUiPgo8c3RvcCBzdG9wLWNvbG9yPSIjNjA0MmI0Ii8+PHN0b3Agb2Zmc2V0PSIuNyIgc3RvcC1jb2xvcj0iIzQyMmM4NCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzcxNTBjMiIvPgo8L2xpbmVhckdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9ImJsdWUiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiBjeD0iMjA0IiBjeT0iMzEwIiByPSIyODUiIGdyYWRpZW50VHJhbnNmb3JtPSJtYXRyaXgoMSAuMjIgLS4xNiAuNzggNTAgMjQpIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzI3YjdmZSIvPjxzdG9wIG9mZnNldD0iLjMzIiBzdG9wLWNvbG9yPSIjMTc5ZWY5Ii8+PHN0b3Agb2Zmc2V0PSIuNzIiIHN0b3AtY29sb3I9IiMwMDdmZjIiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDQwOTkiLz4KPC9yYWRpYWxHcmFkaWVudD4KPGxpbmVhckdyYWRpZW50IGlkPSJzaGFkb3ciIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiB4MT0iMzU2IiB5MT0iMjIyIiB4Mj0iMzQ4IiB5Mj0iMzQzIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzAwNTJjYiIgc3RvcC1vcGFjaXR5PSIuNzUiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDUyY2IiIHN0b3Atb3BhY2l0eT0iMCIvPgo8L2xpbmVhckdyYWRpZW50Pgo8L2RlZnM+CjxnIGlkPSJELXN5bWJvbCI+CjxwYXRoIGlkPSJpbm5lci1mb2xkIiBmaWxsPSJ1cmwoI2ZvbGQpIiBkPSJNMjkgMTdIMTE2TDE4NC42IDE0OVYyOTVMMjkgMTM2LjVaIi8+CjxwYXRoIGlkPSJ1cHBlci1yaWJib24iIGZpbGw9InVybCgjaW5kaWdvKSIgZD0iTTI5IDE3SDI0NEMzNjMgMTcgNDUyIDEwNiA0NTIgMjI2QzQ1MiAyOTcgNDIyIDM1MyAzODAgMzkwTDM0NCAyNThMMzc5LjYgMjIyQzM1OCAxOTggMzE1IDE3NSAyNjAgMTY3QzIzMCAxNjMgMjAzIDE2MCAxODQuNiAxNTRDMTQ0IDEyMiA3OSA2NSAyOSAxN1oiLz4KPGcgaWQ9Imxvd2VyLXJpYmJvbiI+CjxwYXRoIGZpbGw9InVybCgjYmx1ZSkiIGQ9Ik0yOSA0NjJWMzUxQzI5IDMyMSA3MyAyOTggMTQ1IDI5NC41QzIzNSAyOTAgMzIyIDI5MSAzNzkuNiAyMjJDNDIxIDI2MiA0MjAgMzQzIDM5MCAzODFDMzUyIDQxOCAzMDQgNDM4IDI1MCA0MzcuNUMxNzUgNDM2IDk4IDQzMyAyOSA0NjJaIi8+CjxwYXRoIGZpbGw9InVybCgjc2hhZG93KSIgZD0iTTI5IDQ2MlYzNTFDMjkgMzIxIDczIDI5OCAxNDUgMjk0LjVDMjM1IDI5MCAzMjIgMjkxIDM3OS42IDIyMkM0MjEgMjYyIDQyMCAzNDMgMzkwIDM4MUMzNTIgNDE4IDMwNCA0MzggMjUwIDQzNy41QzE3NSA0MzYgOTggNDMzIDI5IDQ2MloiLz4KPC9nPjwvZz4KPGcgaWQ9IkRBTEFDT00iIGZpbGw9IiMwMzAzMDMiIGZpbGwtcnVsZT0iZXZlbm9kZCI+CjxwYXRoIGlkPSJEIiBkPSJNNTE2LjUgMTM2SDU5MkM2NDcgMTM2IDY4NC41IDE3MyA2ODQuNSAyMjdTNjQ3IDMxNy41IDU5MiAzMTcuNUg1MTYuNVogTTU1Ny41IDE3MS41VjI4Mkg1OTBDNjIyIDI4MiA2NDMgMjYwIDY0MyAyMjdTNjIyIDE3MS41IDU5MCAxNzEuNVoiLz4KPHBhdGggaWQ9IkEiIGQ9Ik02NzMuNSAzMTcuNUw3NTEuNSAxMzZINzg4TDg2Ni41IDMxNy41SDgyMy41TDgwNSAyNzMuMkg3MzQuN0w3MTYuOCAzMTcuNVogTTc0NyAyMzkuNUg3OTIuOEw3NjkuOCAxNzguNVoiLz4KPHBhdGggaWQ9IkwiIGQ9Ik04NzYgMTM2SDkxNlYyNzguN0g5OTFWMzE3LjVIODc2WiIvPgo8cGF0aCBpZD0iQTIiIGQ9Ik05OTggMzE3LjVMMTA3NiAxMzZIMTExMkwxMTkwLjUgMzE3LjVIMTE0N0wxMTI5LjIgMjczLjJIMTA1OC43TDEwNDEgMzE3LjVaIE0xMDcxIDIzOS41SDExMTYuOEwxMDkzLjggMTc4LjVaIi8+CjxwYXRoIGlkPSJDIiBkPSJNMTM0MiAxNjdMMTMxNS4zIDE5Mi42QzEzMDQgMTc4IDEyOTAgMTcwLjUgMTI3MiAxNzAuNUMxMjQzIDE3MC41IDEyMjIgMTkzLjUgMTIyMiAyMjdDMTIyMiAyNjAgMTI0MyAyODIuNyAxMjcyIDI4Mi43QzEyOTAgMjgyLjcgMTMwNCAyNzUgMTMxNS4zIDI1OS44TDEzNDIuNyAyODUuM0MxMzI2IDMwOC41IDEzMDIgMzIwLjIgMTI3MS41IDMyMC4yQzEyMTggMzIwLjIgMTE4MC43IDI4MC44IDExODAuNyAyMjdDMTE4MC43IDE3MyAxMjE4IDEzMy41IDEyNzIgMTMzLjVDMTMwMiAxMzMuNSAxMzI2IDE0NSAxMzQyIDE2N1oiLz4KPHBhdGggaWQ9Ik8iIGQ9Ik0xNDQzLjMgMTMzLjVDMTQ5Ni44IDEzMy41IDE1MzUuMyAxNzMuMyAxNTM1LjMgMjI3UzE0OTYuOCAzMjAuMiAxNDQzLjMgMzIwLjJTMTM1MS4zIDI4MC44IDEzNTEuMyAyMjdTMTM4OS44IDEzMy41IDE0NDMuMyAxMzMuNVogTTE0NDMuMyAxNzAuNUMxNDE0IDE3MC41IDEzOTIuNSAxOTQgMTM5Mi41IDIyN1MxNDE0IDI4Mi44IDE0NDMuMyAyODIuOFMxNDk0IDI2MCAxNDk0IDIyN1MxNDcyLjYgMTcwLjUgMTQ0My4zIDE3MC41WiIvPgo8cGF0aCBpZD0iTSIgZD0iTTE1NTEgMzE3LjVWMTM2SDE1ODkuN0wxNjQ2LjMgMjMzLjlMMTcwMi44IDEzNkgxNzQyLjVWMzE3LjVIMTcwMlYyMDYuNUwxNjQ4IDI5Ni41SDE2NDVMMTU5MC44IDIwNi41VjMxNy41WiIvPgo8L2c+Cjwvc3ZnPgo=";
 await img.decode();
 const original=target.style.opacity;target.style.opacity='0';
 const c=document.createElement('canvas'), ctx=c.getContext('2d');
 c.style.cssText='position:fixed;inset:0;width:100%;height:100%;z-index:2147483646;pointer-events:none';
 c.setAttribute('aria-hidden','true');
 document.body.appendChild(c);
 const clamp=x=>Math.max(0,Math.min(1,x)),mix=(a,b,t)=>a+(b-a)*t;
 function frame(t){
 target.style.opacity=t>=2780?original:'0';
 const w=c.clientWidth,h=c.clientHeight,r=Math.min(devicePixelRatio,2);
 if(c.width!==Math.round(w*r)||c.height!==Math.round(h*r)){c.width=Math.round(w*r);c.height=Math.round(h*r)}
 ctx.setTransform(r,0,0,r,0,0);ctx.clearRect(0,0,w,h);
 const ease=(a,b)=>{let u=clamp((t-a)/(b-a));return u*u*(3-2*u)};
 const move=ease(1990,2780),fade=1-ease(2390,2780),s=Math.min(w/1500,h/860);
 ctx.save();ctx.globalAlpha=fade;
 ctx.fillStyle='#fafaff';ctx.fillRect(0,0,w,h);
 function glow(x,y,R,col,a){
 let g=ctx.createRadialGradient(x,y,0,x,y,R);g.addColorStop(0,col);g.addColorStop(1,col+'00');ctx.save();ctx.globalAlpha*=a;ctx.fillStyle=g;ctx.fillRect(x-R,y-R,2*R,2*R);ctx.restore()
 }
 glow(w*.16,h*.23,w*.58,'#beadff',.35);
 glow(w*.91,h*.86,w*.55,'#80c7ff',.32);
 glow(w*.5,h*.5,w*.43,'#ffffff',1);
 const amp=Math.min(w*.24,h*.4);
 for(let side of [-1,1]){
 let col=side<0?'#6940ef':'#1689fb';
 ctx.save();ctx.translate(w/2,h/2);ctx.scale(side,side);
 const strength=(1-ease(620,1480));
 if(strength>0){
 for(let i=0;i<32;i++){
 const f=i/31,phase=t*.0016+f*2;
 const a=amp*(.6+f*.95+.25*Math.sin(phase)),b=amp*(-1.1+.9*f+.42*Math.cos(phase)),d=amp*(.8+f*.66+.4*Math.sin(phase));
 const p=u=>[w*.54*u,3*(1-u)**2*u*a+3*(1-u)*u*u*b+u**3*d];
 let u=1-clamp((t-105*f-40*Math.sin(i*2))/570),v=1-clamp((t-680-180*f)/620);
 ctx.beginPath();
 for(let j=0;j<=90;j++){let [x,y]=p(mix(u,v,j/90));ctx.lineTo(x,y)}
 ctx.strokeStyle=col;ctx.globalAlpha=fade*strength*(.19+.18*f);ctx.lineWidth=Math.max(.65,1.15*s);ctx.stroke();
 if(i%3===0&&u>0&&u<1){
 let [x,y]=p(u);ctx.globalAlpha=fade;glow(x,y,18*s,col,.48);
 ctx.fillStyle='#fff';ctx.beginPath();ctx.arc(x,y,2.4*s,0,7);ctx.fill();
 }
 }
 }ctx.restore()
 }
 glow(w/2,h/2,Math.min(w*.45,h*.46),'#ffffff',ease(350,650)*(1-ease(700,1540)));
 ctx.restore();
 const box=target.getBoundingClientRect(), open=ease(840,1490),show=ease(465,870);
 const W=mix(Math.min(w*.7,510*s+Math.min(110,w*.14))*(.62+.38*show)*(1.15-.15*open),box.width,move);
 const H=W*445/1714,X=mix(w/2-W*mix(.1234,.5,open),box.left,move),Y=mix(h/2-H/2,box.top,move);
 ctx.save();ctx.translate(X,Y);ctx.scale(W/1714,W/1714);ctx.globalAlpha=show*(1-ease(2780,2810));
 ctx.beginPath();ctx.rect(0,0,430+1284*ease(950,1600),445);ctx.clip();
 ctx.drawImage(img,0,0,1714,445);
 ctx.restore();
 }
 if(manual)return frame;
 window.__dalacomPlaying=true;
 return new Promise(resolve=>{
 const start=performance.now();
 function done(){target.style.opacity=original;c.remove();window.__dalacomPlaying=false;removeEventListener('keydown',skip);removeEventListener('pointerdown',tap,true);resolve()}
 function skip(e){if(e.key==='Escape')done()}
 addEventListener('keydown',skip);
  // a click / tap anywhere skips it too: the logo is at once in its place in the menu
  function tap(e){e.preventDefault();e.stopPropagation();done()}
  addEventListener('pointerdown',tap,true);
 function run(now){if(!c.isConnected)return done();if(now-start>=2810)return done();frame(now-start);requestAnimationFrame(run)}
 run(start)
 })
}
