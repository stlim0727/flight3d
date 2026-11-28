import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const [base,final]=process.argv.slice(2).map(p=>resolve(p));
const load=(tree,path)=>import(pathToFileURL(resolve(tree,path)));
const { PMTiles }=createRequire(resolve(final,'package.json'))('pmtiles');
const { buildingArchiveUrl }=await load(final,'src/geospatial/buildingArchive.js');
const { wgs84ToTile,tileToWgs84 }=await load(final,'src/geospatial/TileCoordinateSystem.js');
const models=await Promise.all([base,final].map(async tree=>(await load(tree,'src/environment/GeographicBuildings.js')).buildGeographicBuildingTile));
const source=new PMTiles(buildingArchiveUrl), output={archive:buildingArchiveUrl,regions:{}};
for(const [name,lat,lon] of [['songdo',37.38820,126.65464],['seongsan',33.461,126.932]]) {
  const project=(latitude,longitude)=>[(longitude-lon)*111320*Math.cos(lat*Math.PI/180),(lat-latitude)*111320];
  const center=wgs84ToTile(lat,lon,14),segments=new Map();
  let rings=0,holes=0,boundaryPieces=0,gabledBoundary=0,gabledCourtyards=0,changedHeights=0;
  const heights=[[],[]];
  for(let dx=-1;dx<=1;dx++) for(let dy=-1;dy<=1;dy++) {
    const tile={x:center.x+dx,y:center.y+dy};
    const data=(await source.getZxy(14,tile.x,tile.y))?.data;
    if(!data) continue;
    const geometries=models.map(build=>{
      const colliders=[];
      build(data,tile,project,{getHeight:()=>10},undefined,colliders)?.dispose();
      return colliders;
    });
    const [prior,next]=geometries;
    assert.equal(prior.length,next.length);
    const nw=tileToWgs84(tile.x,tile.y,14),se=tileToWgs84(tile.x+1,tile.y+1,14);
    const [west,north]=project(nw.latitude,nw.longitude),[east,south]=project(se.latitude,se.longitude);
    const onEdge=(p)=>[Math.abs(p[0]-west),Math.abs(p[0]-east),Math.abs(p[1]-north),Math.abs(p[1]-south)].map(d=>d<0.00001);
    for(const [i,c] of next.entries()){
      assert.deepEqual(c.rings,prior[i].rings);
      rings+=c.rings.length; holes+=c.rings.length-1;
      if(c.gable && c.rings.length>1)gabledCourtyards++;
      const h0=prior[i].roof-10,h1=c.roof-10;
      heights[0].push(h0);heights[1].push(h1);
      if(Math.abs(h1-h0)>.001)changedHeights++;
      const boundary=c.rings[0].some(p=>onEdge(p).some(Boolean));
      if(boundary)boundaryPieces++;
      if(boundary && c.gable)gabledBoundary++;
      for(const ring of c.rings)for(let j=0;j<ring.length;j++){
        const p=ring[j],q=ring[(j+1)%ring.length],edge=onEdge(q);
        if(!onEdge(p).some((v,k)=>v&&edge[k]))continue;
        const key=[p,q].map(v=>v.map(x=>Math.round(x*1000)).join(',')).sort().join('/');
        if(!segments.has(key))segments.set(key,[]);
        segments.get(key).push({tile:tile.x+'/'+tile.y,h0,h1});
      }
    }
  }
  const pairs=[...segments.values()].filter(a=>a.length===2 && a[0].tile!==a[1].tile);
  const split=(a,k)=>Math.abs(a[0][k]-a[1][k]);
  output.regions[name]={polygons:heights[0].length,rings,holes,boundaryPieces,gabledBoundary,gabledCourtyards,changedHeights,pairedSegments:pairs.length,
    differingAcrossSeamBefore:pairs.filter(a=>split(a,'h0')>.01).length,differingAcrossSeamAfter:pairs.filter(a=>split(a,'h1')>.01).length,
    newHeightMismatch:pairs.filter(a=>split(a,'h0')<=.01 && split(a,'h1')>.01).length,
    heightQuantiles:heights.map(values=>{values.sort((a,b)=>a-b);return [.1,.5,.9,.99].map(q=>values[Math.ceil(values.length*q)-1]);})};
  console.log(name,output.regions[name]);
}
await writeFile('footprints.json',JSON.stringify(output,null,2));
