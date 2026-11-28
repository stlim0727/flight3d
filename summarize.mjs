import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const read=name=>JSON.parse(readFileSync(name,'utf8'));
const stages=['base','style','gable'];
const quantile=(values,p=.5)=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*p)-1];
const range=values=>[Math.min(...values),Math.max(...values)];
const metrics={};
for(const [region,alts] of Object.entries({songdo:[220,110],seongsan:[220,100,45]})){
  metrics[region]={};
  for(const alt of alts){
    const records=stages.map(stage=>[1,2,3].map(pass=>read([region,stage,alt,pass].join('-')+'.json')));
    const reference=records[0][0];
    const all=records.flat();
    for(const r of all){
      assert.deepEqual(r.before.tiles,reference.before.tiles);
      assert.deepEqual(r.after.tiles,reference.after.tiles);
      assert.deepEqual(r.after.overview,reference.after.overview);
      assert.equal(r.after.quality,'balanced');assert.equal(r.after.shadow,reference.after.shadow);
      assert.equal(r.after.timeOfDay,12);assert.deepEqual(r.after.buffer,[1280,720]);
      assert.equal(r.after.fov,reference.after.fov);
      assert.ok(r.after.camera.every((v,i)=>Math.abs(v-reference.after.camera[i])<.05));
      assert.ok(r.after.rotation.every((v,i)=>Math.abs(v-reference.after.rotation[i])<.002));
      assert.equal(r.samples.length,120);
    }
    const indices=Array.from({length:120},(_,i)=>i).filter(i=>all.every(r=>r.samples[i][3]===0));
    assert.ok(indices.length>=90);
    const result={commonFrames:indices.length,stages:{}};
    for(const [s,runs] of records.entries()){
      const details=runs.map(r=>{
        const rows=indices.map(i=>r.samples[i]);
        return {values:[quantile(rows.map(v=>v[0])),quantile(rows.map(v=>v[0]),.95),quantile(rows.map(v=>v[1])),quantile(rows.map(v=>v[2]))],
          warmupSec:(alt===220?r.sinceNavigationMs:r.warmupMs)/1000,loading:r.samples.filter(v=>v[3]).length,
          elapsed:r.after.time-r.before.time,geometry:r.geometry};
      });
      const values=details.map(v=>v.values);
      result.stages[stages[s]]={median:values[0].map((_,i)=>quantile(values.map(v=>v[i]))),
        range:values[0].map((_,i)=>range(values.map(v=>v[i]))),details};
    }
    metrics[region][alt]=result;
  }
}
writeFileSync('metrics.json',JSON.stringify(metrics,null,2));
for(const [region,alts] of Object.entries(metrics))for(const [alt,r] of Object.entries(alts))
  for(const [stage,s] of Object.entries(r.stages))
    console.log(region,alt,stage,r.commonFrames,s.median.map(v=>+v.toFixed(2)),s.range.map(a=>a.map(v=>+v.toFixed(2))),s.details.map(v=>+v.warmupSec.toFixed(1)));
