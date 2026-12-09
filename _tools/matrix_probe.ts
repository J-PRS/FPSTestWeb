/* oxlint-disable no-console */
// Matrix coverage harness (JP 2026-12-09): N autopilot botbrain clients
// across parallel rooms, each self-probing hitvis, central aggregation.
// No victim scripting - victims are server bots + other probe clients;
// shot volume comes from concurrency, victim variety from botbrain play.
import { mkdirSync, writeFileSync } from 'node:fs';
import { launchClient, closeClient } from './e2e/browser.ts';

const ROOT = `C:/TEMP/_WEB/hitvis_matrix_${new Date().toISOString().replace(/[:.]/g, '-')}`;
mkdirSync(ROOT, { recursive: true });
const maxSecs = Number(process.argv[2] ?? 600);
const SHOOTERS = Number(process.argv[3] ?? 6);
const ROOMS = process.env.MATRIX_ROOM ? [process.env.MATRIX_ROOM] : process.argv[4] === 'one' ? ['matrix-solo'] : ['matrix-a', 'matrix-b'];

const PRELOAD = `try{
 localStorage.clear();
 localStorage.setItem('fps-autoq','0');
 localStorage.setItem('fps-class','heavy');
 localStorage.setItem('fps-loadout-heavy','19,19,19,19');
 localStorage.setItem('fps-server','');
 try{window.location.reload=()=>console.log('probe blocked reload')}catch(e){}
}catch{}`;

const INJECT = `(()=>{
 const CAPS={
  light:{eye:1.8,radius:0.5,height:2.0},
  medium:{eye:2,radius:0.65,height:2.2},
  heavy:{eye:2.5,radius:0.8,height:2.7},
 };
 for(const c of Object.values(CAPS)){c.centerOff=c.height/2-c.eye;c.half=Math.max(0,(c.height-2*c.radius)/2);}
 window.__hitvisProbe={events:[],aim:[],shots:new Map(),forced:false,caps:CAPS};
 window.__hitvisEvent=(e)=>{
   // Splash evals are per-victim per-explosion: keep only own wt35 rows;
   // confirms/stamps are rare and always kept.
   if(e.kind==='splashEval' && !(e.wt===35 && e.shotId))return;
   try{window.__hitvisProbe.events.push(JSON.parse(JSON.stringify(e)));if(window.__hitvisProbe.events.length>2500)window.__hitvisProbe.events.shift();}catch(err){}
 };
 const t=window.__test,nm=t.networkManager,p=t.player;
 const origSlot=p.armory.setLoadoutSlot.bind(p.armory);
 p.armory.setLoadoutSlot=(i,w)=>origSlot(i,19);
 for(let i=0;i<4;i++)origSlot(i,19);
 const origArmor=p.armory.setArmorClass.bind(p.armory);
 p.armory.setArmorClass=(cls)=>origArmor('heavy');
 const origClass=nm.sendClassUpdate.bind(nm);
 nm.sendClassUpdate=(cls)=>origClass('heavy');
 origClass('heavy');
 p.armory.pendingLoadout=[19,19,19,19];
 nm.sendRespawn();
 // Harness-only wire echo/destroy capture: exact server age vs the owned replica age.
 const pr=window.__hitvisProbe;
 pr.wire=[];
 const ownCreate=nm.onProjectileCreated,ownDestroy=nm.onProjectileDestroyed;
 nm.onProjectileCreated=(projectileId,ownerId,position,velocity,weaponType,shotId,pellet,srvAge,srvT,variant,bloomSeq)=>{
  try{
   if(weaponType===35&&shotId){
    const lp=t.world.projectileRegistry?.byShotId?.get(shotId);
    pr.wire.push({kind:'pcreate',shotId,projectileId,t:performance.now(),srvAge,srvT,lpAge:lp?.age,lpPos:lp&&{x:lp.pos.x,y:lp.pos.y,z:lp.pos.z},echoPos:position,echoVel:velocity});
   }
  }catch(e){}
  return ownCreate?.(projectileId,ownerId,position,velocity,weaponType,shotId,pellet,srvAge,srvT,variant,bloomSeq);
 };
 nm.onProjectileDestroyed=(projectileId,shotId,position,srvAge,fizzle,planted,hit)=>{
  try{
   if(shotId){
    const lp=t.world.projectileRegistry?.byId?.get(projectileId)??t.world.projectileRegistry?.byShotId?.get(shotId);
    pr.wire.push({kind:'pdestroy',shotId,projectileId,t:performance.now(),srvAge,fizzle,planted,hit,lpAge:lp?.age,lpPos:lp&&{x:lp.pos.x,y:lp.pos.y,z:lp.pos.z},lpVel:lp&&{x:lp.vel.x,y:lp.vel.y,z:lp.vel.z},destroyPos:position});
   }
  }catch(e){}
  return ownDestroy?.(projectileId,shotId,position,srvAge,fizzle,planted,hit);
 };

 function segVictimGap(p,rp,terrain){
  const cap=CAPS[rp.armorClass]||CAPS.medium;
  const cx=rp.position.x,cz=rp.position.z,cy=rp.position.y+cap.centerOff;
  const dx=p.pos.x-p.prevPos.x,dy=p.pos.y-p.prevPos.y,dz=p.pos.z-p.prevPos.z;
  const lenSq=dx*dx+dy*dy+dz*dz;
  let tc=1;
  if(lenSq>1e-9){
   const px=cx-p.prevPos.x,py=cy-p.prevPos.y,pz=cz-p.prevPos.z;
   tc=Math.max(0,Math.min(1,(px*dx+py*dy+pz*dz)/lenSq));
  }
  const qx=p.prevPos.x+dx*tc,qy=p.prevPos.y+dy*tc,qz=p.prevPos.z+dz*tc;
  const vx=qx-cx,vy=qy-cy,vz=qz-cz;
  const cyClamp=Math.max(-cap.half,Math.min(cap.half,vy));
  const yd=vy-cyClamp;
  const totalDist=Math.sqrt(vx*vx+yd*yd+vz*vz);
  const feetAbove=cy-cap.half-cap.radius-terrain.getHeight(cx,cz);
  const scale=Math.min(Math.max(feetAbove/20,0),1);
  const hr=p.hitRadius;
  const effR=p.config.bodyRadius+Math.max(0,hr-p.config.bodyRadius)*scale;
  const directThresh=cap.radius+p.config.bodyRadius;
  const wakeThresh=cap.radius+effR;
  return {totalDist,directSurf:totalDist-directThresh,wakeSurf:totalDist-wakeThresh,tc,q:{x:qx,y:qy,z:qz},capRadius:cap.radius,hr,effR,scale,feetAbove,
   victim:{x:rp.position.x,y:rp.position.y,z:rp.position.z},wire:{x:rp.wirePosition.x,y:rp.wirePosition.y,z:rp.wirePosition.z},
   spd:rp.vel.length(),cls:rp.armorClass,viewLagMs:rp.viewLagMs,renderDelayMs:rp.renderDelayMs};
 }
 function sampleShells(){
  const t=window.__test,pr=window.__hitvisProbe;
  for(const p of t.world.projectiles){
   if(p.shooterId||p.config.weaponType!==35||!p.shotId||p.exploded||p.dead)continue;
   let s=pr.shots.get(p.shotId);
   if(!s){s={shotId:p.shotId,birth:performance.now(),victims:{},last:{},serverProjectileId:null};pr.shots.set(p.shotId,s);}
   s.serverProjectileId=p.serverProjectileId||s.serverProjectileId;
   for(const [id,rp] of t.world.remotePlayers){
    if(rp.isDead||!id.startsWith('BOT-'))continue;
    const rec=t.networkManager.getPlayers().get(id);if(t.world.localTeam&&rec&&rec.team===t.world.localTeam)continue;
    const g=segVictimGap(p,rp,t.terrain);
    const old=s.victims[id];
    if(!old||g.wakeSurf<old.wakeSurf){
      s.victims[id]={...g,t:performance.now(),age:p.age,pos:{x:p.pos.x,y:p.pos.y,z:p.pos.z},prev:{x:p.prevPos.x,y:p.prevPos.y,z:p.prevPos.z}};
    }
    s.last[id]={wakeSurf:g.wakeSurf,directSurf:g.directSurf,t:performance.now(),age:p.age};
   }
  }
  if(pr.shots.size>90){
   for(const [k,v] of pr.shots){if(performance.now()-v.birth>15000)pr.shots.delete(k);}
  }
 }
 function solveShot(){
  const t=window.__test,p=t.player;
  if(p.isDead)return null;
  let best=null;
  for(const [id,rp] of t.world.remotePlayers){
   if(rp.isDead||!id.startsWith('BOT-'))continue;
   const rec=t.networkManager.getPlayers().get(id);if(t.world.localTeam&&rec&&rec.team===t.world.localTeam)continue;
   const dx=rp.position.x-p.pos.x,dz=rp.position.z-p.pos.z;
   const d=Math.hypot(dx,dz);
   if(d<8||d>75)continue;
   const sp=rp.vel.length();
   const score=d+sp*1.2;
   if(!best||score<best.score)best={id,rp,d,sp,score};
  }
  if(!best)return null;
  const cap=CAPS[best.rp.armorClass]||CAPS.medium;
  const o={x:p.pos.x,y:p.pos.y,z:p.pos.z};
  let bestSol=null;
  for(let tt=0.12;tt<=1.25;tt+=0.01){
   const tx=best.rp.position.x+best.rp.vel.x*tt;
   const ty=best.rp.position.y+cap.centerOff+best.rp.vel.y*tt;
   const tz=best.rp.position.z+best.rp.vel.z*tt;
   const vx=(tx-o.x)/tt-p.vel.x*0.5;
   const vy=(ty-o.y)/tt+10*tt-p.vel.y*0.5;
   const vz=(tz-o.z)/tt-p.vel.z*0.5;
   const sp=Math.hypot(vx,vy,vz);
   const err=Math.abs(sp-100);
   if(!bestSol||err<bestSol.err)bestSol={tt,vx,vy,vz,sp,err,tx,ty,tz};
  }
  if(!bestSol)return null;
  const len=Math.hypot(bestSol.vx,bestSol.vy,bestSol.vz);
  const dir={x:bestSol.vx/len,y:bestSol.vy/len,z:bestSol.vz/len};
  return {...bestSol,target:best.id,dist:best.d,targetSpd:best.sp,dir};
 }
 let releaseUntil=0,lastAimLog=0;
 function gunner(){
  const t=window.__test,p=t.player;
  sampleShells();
  const s=solveShot();
  if(s){
   p.yaw=Math.atan2(s.dir.x,s.dir.z);
   p.pitch=Math.asin(Math.max(-1,Math.min(1,s.dir.y)));
   const good=s.err<8&&s.dist<70;
   if(good&&performance.now()>=releaseUntil){
    p.input.mouseHeld=true;p.input.firePending=true;
    releaseUntil=performance.now()+170+Math.random()*80;
   }
   if(!good||p.input.needsRelease)p.input.mouseHeld=false;
   if(!good)p.input.needsRelease=false;
   if(performance.now()-lastAimLog>250){
    lastAimLog=performance.now();
    window.__hitvisProbe.aim.push({t:performance.now(),target:s.target,dist:s.dist,targetSpd:s.targetSpd,tt:s.tt,err:s.err,dir:s.dir,good});
    if(window.__hitvisProbe.aim.length>800)window.__hitvisProbe.aim.shift();
   }
  }else{
   p.input.mouseHeld=false;
  }
  requestAnimationFrame(gunner);
 }
 requestAnimationFrame(gunner);
 window.__hitvisProbe.forced=true;
})()`;

interface Shooter {
 idx: number;
 room: string;
 c: Awaited<ReturnType<typeof launchClient>>;
 booted: boolean;
 forced: boolean;
 state: Record<string, unknown>;
}

async function bootOne(idx: number): Promise<Shooter> {
 const room = ROOMS[idx % ROOMS.length]!;
 const base = process.env.MATRIX_BASE ?? 'http://localhost:5400';
 const srv = process.env.MATRIX_SERVER ? `&server=${process.env.MATRIX_SERVER}` : '';
 const url = `${base}/?room=${room}${srv}&autopilot=&pinweap=19&bots=${process.argv[5] ?? 16}`;
 const c = await launchClient(url, { preload: PRELOAD });
 const { page } = c;
 await page.setViewport({ width: 480, height: 320, deviceScaleFactor: 1 });
 await c.waitFor(`t.player && t.networkManager && t.world`, 60000);
 console.log(`BOOTED s${idx} room=${room}`);
 return { idx, room, c, booted: true, forced: false, state: {} };
}

async function forceHeavy(s: Shooter): Promise<void> {
 const { page } = s.c;
 await page.evaluate(`(()=>{
  const t=window.__test,nm=t.networkManager,p=t.player;
  const origSlot=p.armory.setLoadoutSlot.bind(p.armory);
  p.armory.setLoadoutSlot=(i,w)=>origSlot(i,19);
  for(let i=0;i<4;i++)origSlot(i,19);
  const origArmor=p.armory.setArmorClass.bind(p.armory);
  p.armory.setArmorClass=(cls)=>origArmor('heavy');
  const origClass=nm.sendClassUpdate.bind(nm);
  nm.sendClassUpdate=(cls)=>origClass('heavy');
  origClass('heavy');
  p.armory.pendingLoadout=[19,19,19,19];
  nm.sendRespawn();
 })()`);
 // inject probe + gunner
 await page.evaluate(INJECT);
 // wait for heavy ready
 for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 400));
  const st = await page.evaluate(`(()=>{const t=window.__test,p=t.player;return {cls:p.appliedClass,hp:p.health,dead:p.isDead,connected:t.networkManager.isConnected()}})()`);
  if (st.connected && st.cls !== 'heavy') await page.evaluate(`(()=>{const t=window.__test;t.player.armory.pendingLoadout=[19,19,19,19];t.networkManager.sendClassUpdate('heavy');t.networkManager.sendRespawn();})()`);
  if (st.connected && !st.dead && st.cls === 'heavy' && st.hp > 150) { s.forced = true; break; }
 }
 // zero counters
 await page.evaluate(`(()=>{
  const t=window.__test;
  t.parity.hitvisPainted=0;t.parity.hitvisPhantom=0;t.parity.hitvisBindMiss=0;t.parity.hitvisNoPaint=0;
  t.parity.echoesStamped=0;t.parity.echoesConfirmed=0;
  window.__hitvisProbe.events.length=0;
  window.__hitvisProbe.shots.clear();
  window.__hitvisProbe.wire=[];
  window.__hitvisProbe.measureStart=performance.now();
 })()`);
 console.log(`READY s${s.idx} forced=${s.forced}`);
}

async function sample(s: Shooter): Promise<Record<string, unknown>> {
 try {
  return await s.c.page.evaluate(`(()=>{
   const t=window.__test,p=t.player,nm=t.networkManager,pr=window.__hitvisProbe;
   const ev=pr.events;
   return {
    connected:nm.isConnected(),local:nm.getLocalPlayerId?.()??'',
    parity:{...t.parity},
    stamps:ev.filter(e=>e.kind==='stamp').length,confirms:ev.filter(e=>e.kind==='confirm').length,
    events:ev.length,shots:pr.shots.size,dead:p.isDead,
   };
  })()`);
 } catch (e) { return { connected: false, err: String(e) }; }
}

// boot staggered - 10 simultaneous chrome+webgl boots would spike the box
const shooters: Shooter[] = [];
for (let i = 0; i < SHOOTERS; i++) {
 try {
  const s = await bootOne(i);
  shooters.push(s);
  forceHeavy(s).catch((e) => console.log(`FORCEFAIL s${i}`, String(e).slice(0, 200)));
 } catch (e) { console.log(`BOOTFAIL s${i}`, String(e).slice(0, 200)); }
 await new Promise((r) => setTimeout(r, 6000));
}
// wait for all forceHeavy to settle
await new Promise((r) => setTimeout(r, 30000));
console.log('ALL_READY', shooters.map((s) => `s${s.idx}:${s.forced ? 1 : 0}`).join(' '));

const start = Date.now();
const series: Record<string, unknown>[] = [];
while ((Date.now() - start) / 1000 < maxSecs) {
 await new Promise((r) => setTimeout(r, 5000));
 const snap: Record<string, unknown> = { at: (Date.now() - start) / 1000 };
 for (const s of shooters) {
  const st = await sample(s);
  s.state = st;
  snap[`s${s.idx}`] = st;
 }
 series.push(snap);
 const line = shooters.map((s) => {
  const p = (s.state.parity ?? {}) as Record<string, number>;
  return `s${s.idx}[u${p.hitvisUnpaid ?? '?'} ph${p.hitvisPhantom ?? '?'} pt${p.hitvisPainted ?? '?'} np${p.hitvisNoPaint ?? '?'}]`;
 }).join(' ');
 console.log('TICK', Math.round((Date.now() - start) / 1000), line);
}
console.log('STOPWHY maxSecs');

// final harvest per shooter
const harvest: Record<string, unknown>[] = [];
for (const s of shooters) {
 try {
  const dump = await s.c.page.evaluate(`window.__parityDump ? window.__parityDump() : ['no dump']`);
  const out = await s.c.page.evaluate(`(()=>{
   const pr=window.__hitvisProbe;
   const shots={};for(const [k,v] of pr.shots)shots[k]=v;
   return {events:pr.events,aim:pr.aim,shots,wire:pr.wire||[]};
  })()`);
  harvest.push({ idx: s.idx, room: s.room, forced: s.forced, dump, ...out });
  console.log(`HARVEST s${s.idx} events=${out.events.length}`);
 } catch (e) { console.log(`HARVESTFAIL s${s.idx}`, String(e).slice(0, 200)); }
}
writeFileSync(`${ROOT}/matrix.json`, JSON.stringify({ series, harvest }, null, 2));
console.log('ROOT', ROOT);
for (const s of shooters) { await closeClient(s.c).catch(() => {}); }
