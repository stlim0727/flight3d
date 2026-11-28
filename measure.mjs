import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run from the evidence directory with Flight3d's checkout as the first argument.
const root = resolve(process.argv[2]);
const { withBrowserSession } = await import(pathToFileURL(resolve(root,'scripts/lib/browserHarness.mjs')));
assert.ok(['d3d11','metal','vulkan'].includes(process.env.GPU_ANGLE));
const stages = {
  base: [5281, '8bc99a61f75e274b55fe337b31520d959d6f9d4c'],
  style: [5282, '16f2159895254be8fa87fc427724e3dd20df78ed'],
  gable: [5283, '9816cc892816b09d15ecb0a85ff46719124eda92'],
};
const regions = { songdo: [37.38820,126.65464], seongsan: [33.461,126.932] };

function state() {
  const b = sim.geographicBuildingLayer, t = sim.currentTerrain.openWorld;
  return {
    tiles: b && [...b.tiles.keys()].sort(), wanted: b?.wantedTiles?.length,
    meshes: b && [...b.tiles.values()].filter(v=>v.mesh).length, overview: b && [...b.overviewTiles.keys()].sort(),
    loading: !t || !b || !!(b.pending || b.pendingOverview || t.pending.size || t.pendingDetail || t.pendingImagery || t.pendingWater),
    time: sim.totalSimTime, hidden: document.hidden, focused: document.hasFocus(), background: sim.browserBackgrounded,
    aircraft: sim.currentAircraftId, position: sim.position.toArray(), camera: sim.camera.position.toArray(),
    rotation: sim.camera.quaternion.toArray(), fov: sim.camera.fov, timeOfDay: sim.sky.timeOfDay,
    quality: sim.renderQuality, shadow: sim.renderer.shadowMap.enabled, buffer: [sim.renderer.domElement.width,sim.renderer.domElement.height],
    terrainY: sim.currentTerrain.getHeight(sim.position.x,sim.position.z)
  };
}
function inventory() {
  const b = sim.geographicBuildingLayer;
  const colliders = new Set([...b.tiles.values()].flatMap(t=>[...t.collisionCells.values()].flat()));
  const entries = [...colliders].map(c=>({rings:c.rings.map(r=>r.map(p=>p.map(x=>Math.round(x*1000)))), height:c.roof-c.low, gable:!!c.gable}));
  return { entries, triangles: [...b.tiles.values()].reduce((a,t)=>a+(t.mesh?.geometry.attributes.position.count || 0)/3,0) };
}
async function measure() {
  const info=sim.renderer.info, autoReset=info.autoReset, rows=[];
  try {
    info.autoReset=false;
    let last=await new Promise(requestAnimationFrame);
    info.reset();
    for(let frame=1;frame<=120;frame++) {
      sim.position.z=-2*frame;
      sim.renderPose.reset(sim.position,sim.quaternion);
      // Match the eye point on every frame even when wall-clock frame periods differ.
      sim.aircraft.group.position.copy(sim.position);
      sim.aircraft.group.updateMatrixWorld(true);
      sim.cameraSystem.snapToTarget(sim.aircraft.group);
      const now=await new Promise(requestAnimationFrame);
      const b=sim.geographicBuildingLayer, t=sim.currentTerrain.openWorld;
      rows.push([now-last,info.render.calls,info.render.triangles,
        Number(!!(b.pending || b.pendingOverview || t.pending.size || t.pendingDetail || t.pendingImagery || t.pendingWater))]);
      last=now;
      info.reset();
    }
  } finally { info.autoReset=autoReset; }
  return rows;
}
async function liveFlight() {
  sim.position.set(0,220,0);
  sim.linearVelocity.set(0,0,-45);
  sim.freezePhysics=false;
  const start=sim.totalSimTime;
  while(sim.totalSimTime-start<1) await new Promise(requestAnimationFrame);
  return {seconds:sim.totalSimTime-start, position:sim.position.toArray(), crashed:sim.isCrashed, flow:sim.gameFlow.state};
}
await withBrowserSession({startVite:false,width:1280,height:720,timeoutMs:60000},async s=>{
  execFileSync(process.execPath,[resolve(root,'scripts/verify-browser-gpu.mjs'),'http://127.0.0.1:'+s.cdpPort],
    {stdio:'inherit',timeout:30000,env:{...process.env,GPU_REPORT:resolve('gpu.json')}});
  for(const [region,[lat,lon]] of Object.entries(regions)) {
    const order=['base','style','gable','style','gable','base','gable','base','style'];
    for(const [index,stage] of order.entries()) {
      const pass=Math.floor(index/3)+1;
      const [port,commit]=stages[stage];
      const url='http://127.0.0.1:'+port+'/?aircraft=C172&lat='+lat+'&lon='+lon+'&alt=220&heading=0&camera=chase&freeze=1';
      const t0=Date.now();
      await s.send('Page.navigate',{url}); await s.send('Page.bringToFront');
      for(let n=0;n<120&&!await s.evaluate('Boolean(window.sim?.startupReady)');n++) await s.delay(500);
      assert.ok(await s.evaluate('Boolean(window.sim?.startupReady)'),JSON.stringify(s.exceptions));
      await s.evaluate(()=>sim.setTimeOfDay(12,{persist:false}));
      for(const altitude of (region==='songdo'?[220,110]:[220,100,45])) {
        const key=[region,stage,altitude,pass].join('-');
        console.log('prepare',key);
        const resetAt=Date.now();
        await s.evaluate(alt=>{
          sim.position.set(0,alt,0); sim.telemetry.altitudeM=alt; sim.telemetry.altitudeFt=alt*3.28084;
          sim.renderPose.reset(sim.position,sim.quaternion);
          sim.cameraSystem.chasePitch=-0.55;
          sim.cameraSystem.chaseYaw=0;
        },altitude);
        let stable=0,previousKey='',before;
        for(let n=0;n<100&&stable<3;n++) {
          await s.delay(1000); before=await s.evaluate(state);
          const keys=JSON.stringify([before.tiles,before.overview]);
          stable=before.meshes && before.tiles.length===before.wanted && !before.loading && keys===previousKey ? stable+1:0;
          previousKey=keys;
          if(n%15===14)console.log('loading',key,JSON.stringify(before));
        }
        assert.equal(stable,3,JSON.stringify(before));
        const warmupMs=Date.now()-resetAt, sinceNavigationMs=Date.now()-t0;
        assert.equal(before.quality,'balanced'); assert.equal(before.aircraft,'C172');
        const samples=await s.evaluate(measure);
        const after=await s.evaluate(state);
        assert.ok(after.time>before.time && !after.hidden && after.focused && !after.background);
        assert.ok(samples.every(row=>row[1]>0 && row[2]>0));
        assert.deepEqual(after.position,[0,altitude,-240]);
        if(pass===1) await s.screenshot(key+'.png');
        const {entries,triangles}=await s.evaluate(inventory);
        const ringKey=e=>JSON.stringify(e.rings);
        const footprints=entries.map(ringKey).sort();
        const digest=createHash('sha256').update(JSON.stringify(footprints)).digest('hex');
        const heights=entries.map(e=>e.height).sort((a,b)=>a-b);
        const geometry={buildings:entries.length,holes:entries.reduce((n,e)=>n+e.rings.length-1,0),gables:entries.filter(e=>e.gable).length,
          gabledCourtyards:entries.filter(e=>e.gable && e.rings.length>1).length,triangles,footprintDigest:digest,heightQuantiles:[.1,.5,.9,.99].map(q=>heights[Math.ceil(q*heights.length)-1])};
        await writeFile(key+'.json',JSON.stringify({region,stage,pass,altitude,commit,url,warmupMs,sinceNavigationMs,before,after,geometry,samples}));
        console.log('done',key,geometry.buildings,geometry.gables,'loading frames',samples.filter(x=>x[3]).length);
      }
      if(pass===1) {
        const live=await s.evaluate(liveFlight);
        assert.ok(live.position[2]<-20 && !live.crashed, JSON.stringify(live));
        await writeFile(region+'-'+stage+'-flight.json',JSON.stringify(live));
      }
    }
  }
});
