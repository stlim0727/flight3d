import { loadSihwaRegion } from '../geospatial/SihwaRegion.js';
import { loadIncheonTerrain } from '../geospatial/IncheonTerrain.js';
import { createSihwaScenery } from './SihwaScenery.js';
import { createDepartureJetBridge, createJetBridgeMaterials, findTerminalZ } from './DepartureJetBridge.js';
import { batchStaticCockpit } from '../aircraft/StaticCockpitBatch.js';
import * as THREE from 'three';
import { AirportNightLighting } from './AirportNightLighting.js';
import { DEPARTURE_GATE } from '../config/incheonDeparture.js';
import { createDepartureStand } from './DepartureStand.js';
import { createIncheonPavement } from './IncheonPavement.js';
import { applyLogDepthOffset } from './RunwayMarkings.js';
import { IncheonTraffic } from './IncheonTraffic.js';
import { IncheonParkedAirliners } from './IncheonParkedAirliners.js';
import { planParkedAirliners } from '../geospatial/incheonParking.js';
import { createControlTower } from './IncheonControlTower.js';
import { IncheonFlightSurface, INCHEON_AIRFIELD } from '../geospatial/IncheonFlightSurface.js';
import { generatePlanting, pointInRing, roadWidth, segmentDistance } from '../geospatial/incheonDressing.js';
import { serviceRoadGeometry } from './GeographicRoads.js';
import { placeBuilding } from '../previews/incheonGeometry.js';
import terminal2 from '../config/rksiTerminal2.json' with { type: 'json' };
import { createIncheonBuildings } from './IncheonBuildings.js';
import { createBuildingMaterials, createPlantingInstances } from '../previews/incheonCityAssets.js';

export const INCHEON_APRON_LAMPS = [
  { x: 60, z: -215, target: [90, -202] },
  { x: 72, z: -237, target: [88, -202] },
  { x: 92, z: -242, target: [92, -202] },
  { x: 108, z: -258, target: [145, -245] },
  { x: 108, z: -273, target: [145, -275] },
  { x: 100, z: -288, target: [130, -315] },
  { x: 75, z: -302, target: [65, -345] },
  { x: 40, z: -310, target: [10, -355] },
];

export function intersectsBuilding(c, x, z, radius = 0) {
  if (pointInRing(x, z, c.points) && !c.holes?.some(r => pointInRing(x, z, r))) return true;
  const near = ring => ring.some((b, i) => i > 0 && segmentDistance(x, z, ring[i-1], b) <= radius);
  return radius > 0 && (near(c.points) || !!c.holes?.some(near));
}

function shape(points) { return new THREE.Shape(points.slice(0,-1).map(([x,z])=>new THREE.Vector2(x,-z))); }
export async function loadIncheonAirport(base, options = {}) {
  const json=async file=> {const r=await fetch(base+file);if(!r.ok)throw new Error(`${file}: ${r.status}`);return r.json();};
  const [patch,dressing,trafficData,region,source]=await Promise.all([
    json('patch.json'),
    json('dressing.json'),
    json('traffic.json'),
    loadSihwaRegion(base),
    options.source ? Promise.resolve(options.source) : loadIncheonTerrain(base),
  ]);
  const terrain=new IncheonFlightSurface(source,region);
  terrain.mesh=new THREE.Group();
  const group=new THREE.Group();
  const sihwa=createSihwaScenery(region);
  group.add(sihwa.group);
  const height=(x,z)=>terrain.getHeight(x,z);
  group.add(createDepartureStand(INCHEON_AIRFIELD.elevationM));
  const bridgeMaterials = createJetBridgeMaterials();
  const departureBridge = createDepartureJetBridge(INCHEON_AIRFIELD.elevationM, DEPARTURE_GATE, {
    materials: bridgeMaterials,
  });
  group.add(departureBridge.group);
  const trees=generatePlanting(patch,dressing).filter(t=>!terrain.isRunwaySafetyArea(t.x,t.z));
  const records=[],colliders=[...sihwa.colliders];
  for(const feature of [...patch.features, terminal2.footprint].filter(f=>f.kind==='building')) for(const points of feature.parts) {
    const outline = shape(points);
    outline.holes = (feature.holes ?? []).map(shape);
    const geometry=new THREE.ExtrudeGeometry(outline,{depth:feature.height.meters,bevelEnabled:false,steps:1});
    geometry.rotateX(-Math.PI/2);
    const {floor}=placeBuilding(geometry,height,feature.height.meters);
    records.push({feature,geometry,floor});
    geometry.computeBoundingBox();
    colliders.push({points,holes:feature.holes,top:floor+feature.height.meters,bounds:geometry.boundingBox.clone()});
  }
  const nightLighting = new AirportNightLighting(group,
    INCHEON_AIRFIELD.surfaces.filter(s => s.kind === 'runway').map(s => ({
      start: [s.points[0][0], INCHEON_AIRFIELD.elevationM, s.points[0][1]],
      end: [s.points.at(-1)[0], INCHEON_AIRFIELD.elevationM, s.points.at(-1)[1]], width: s.width,
    })), INCHEON_APRON_LAMPS.map(lamp => ({
      x: lamp.x, y: INCHEON_AIRFIELD.elevationM, z: lamp.z, height: 20,
      target: [lamp.target[0], INCHEON_AIRFIELD.elevationM + 3, lamp.target[1]],
    })));
  const tower = createControlTower(height);
  colliders.push(tower.collider);
  group.add(tower.group);
  const materials = createBuildingMaterials();
  const { buildings: texturedBuildings, ready: architectureReady } =
    createIncheonBuildings(records.filter(r => r.feature !== terminal2.footprint), materials, height, nightLighting);
  const { buildings: t2Buildings, ready: terminal2Ready } =
    createIncheonBuildings(records.filter(r => r.feature === terminal2.footprint), materials, height, nightLighting,
      undefined, terminal2);
  group.add(texturedBuildings, t2Buildings);
  records.forEach(r=>r.geometry.dispose());
  const planting = createPlantingInstances(trees,height);
  planting.name = 'incheon-planting';
  group.add(planting);
  const serviceWays = patch.features
    .filter(f => f.kind === 'road' && !f.area && f.highway === 'service')
    .flatMap(f => f.parts.map(line => ({ line, width: roadWidth(f) })));
  const serviceGeometry = serviceRoadGeometry(serviceWays, height, (x, z, radius) =>
    height(x, z) > 0 && !terrain.surfaces.some(s => {
      const margin = radius + (s.kind === 'runway' ? 60 : 0);
      return terrain.nearby(s, x, z, margin) && terrain.distance(s, x, z) <= margin;
    }) && !colliders.some(c => x >= c.bounds.min.x - radius && x <= c.bounds.max.x + radius
      && z >= c.bounds.min.z - radius && z <= c.bounds.max.z + radius && intersectsBuilding(c, x, z, radius)));
  if (serviceGeometry) {
    const asphalt = applyLogDepthOffset(new THREE.MeshLambertMaterial({ color: 0x727579 }), 3);
    const roads = new THREE.Mesh(serviceGeometry, asphalt);
    roads.name = 'incheon-service-roads';
    group.add(roads);
  }
  const pavement = createIncheonPavement(INCHEON_AIRFIELD);
  group.add(pavement);
  const runwayDetails = new THREE.Group();
  runwayDetails.name = 'legacy-runway-details';
  group.add(runwayDetails);
  // Threshold bars identify the mapped endpoints; markings are illustrative.
  for(const surface of INCHEON_AIRFIELD.surfaces.filter(s=>s.kind==='runway')) {
    const a=surface.points[0],b=surface.points.at(-1),yaw=-Math.atan2(b[0]-a[0],a[1]-b[1]);
    for(const [i,p] of [a,b].entries()) {
      const bar=new THREE.Mesh(new THREE.BoxGeometry(surface.width, .025, 3),applyLogDepthOffset(new THREE.MeshBasicMaterial({color:0xffffff}), 3));
      bar.position.set(p[0],7.04,p[1]);bar.rotation.y=yaw;runwayDetails.add(bar);
      const canvas=document.createElement('canvas');canvas.width=128;canvas.height=256;
      const context=canvas.getContext('2d');context.fillStyle='#fff';context.textAlign='center';context.font='bold 85px sans-serif';
      const ref=surface.ref.split('/')[i];
      context.fillText(ref.slice(0,2),64,110);context.font='bold 75px sans-serif';context.fillText(ref.slice(2),64,205);
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      const marking=new THREE.Mesh(new THREE.PlaneGeometry(20,40),applyLogDepthOffset(new THREE.MeshBasicMaterial({map:texture,transparent:true,depthWrite:false}), 4));
      marking.rotation.set(-Math.PI/2,0,0);
      marking.rotateOnWorldAxis(new THREE.Vector3(0,1,0),yaw+(i?Math.PI:0));
      const direction=i?-1:1,length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      marking.position.set(p[0]+direction*(b[0]-a[0])/length*160,7.05,p[1]+direction*(b[1]-a[1])/length*160);
      runwayDetails.add(marking);
    }
  }
  nightLighting.illuminateWindows(group);
  group.traverse(o=>{if(o.isMesh)o.receiveShadow=true;});
  // The ground and city sheets live on terrain.mesh, outside `group`, and would
  // otherwise never receive the aircraft shadow on the grass beside the pavement.
  terrain.mesh.traverse(o=>{if(o.isMesh)o.receiveShadow=true;});
  const traffic=new IncheonTraffic(trafficData,height,(x,z)=>source.isLand(x,z) && !terrain.isOnRunway(x,z)
    && !colliders.some(c=>x>=c.bounds.min.x-1 && x<=c.bounds.max.x+1 && z>=c.bounds.min.z-1 && z<=c.bounds.max.z+1
      && intersectsBuilding(c,x,z,1)));
  group.add(traffic.mesh);
  const parkedStands = planParkedAirliners(INCHEON_AIRFIELD,patch);
  const terminalPoly = patch.features.find(f=>f.id==='relation/3917466')?.parts[0];
  const nearbyTerminalStands = parkedStands.filter(s => s.area === 'terminal'
    && Math.hypot(s.x - DEPARTURE_GATE.x, s.z - DEPARTURE_GATE.z) < 300);
  const standBridgesRoot = new THREE.Group();
  standBridgesRoot.name = 'incheon-stand-jetbridges';
  for (const stand of nearbyTerminalStands) {
    const tz = terminalPoly ? findTerminalZ(stand, terminalPoly) : -48;
    const standBridge = createDepartureJetBridge(INCHEON_AIRFIELD.elevationM, stand, {
      name: `jetbridge-${stand.id}`,
      terminalZ: tz,
      extension: 1,
      materials: bridgeMaterials,
      static: true,
    });
    standBridgesRoot.add(standBridge.group);
  }
  batchStaticCockpit(standBridgesRoot);
  group.add(standBridgesRoot);
  const parked=new IncheonParkedAirliners(parkedStands,INCHEON_AIRFIELD.elevationM);
  group.add(parked.group);parked.load(import.meta.env?.BASE_URL??'/');
  const gazeTargets = [
    { object: tower.group, kind: 'tower' },
    { object: t2Buildings, kind: 'building' },
    { object: texturedBuildings, kind: 'building' },
    { object: departureBridge.group, kind: 'building' },
    { object: standBridgesRoot, kind: 'building' },
  ];
  const COLLIDER_CELL_M = 256;
  const colliderCellKey = (cx, cz) => (cx + 1048576) * 2097152 + cz + 1048576;
  const colliderGrid = new Map();
  for (const c of colliders) {
    const b = c.bounds;
    if (!b) continue;
    for (let cx = Math.floor(b.min.x / COLLIDER_CELL_M); cx <= Math.floor(b.max.x / COLLIDER_CELL_M); cx++) {
      for (let cz = Math.floor(b.min.z / COLLIDER_CELL_M); cz <= Math.floor(b.max.z / COLLIDER_CELL_M); cz++) {
        const key = colliderCellKey(cx, cz);
        let list = colliderGrid.get(key);
        if (!list) { list = []; colliderGrid.set(key, list); }
        list.push(c);
      }
    }
  }
  return {terrain,group,architectureReady,terminal2Ready,nightLighting,departureBridge,pavement,legacyRunwayDetails:runwayDetails,isOnRunway:(x,z)=>terrain.isOnRunway(x,z),isRunwaySafetyArea:(x,z)=>terrain.isRunwaySafetyArea(x,z),traffic,parked,
    towerCab:tower.cab,
    hasModeledBuilding(x,z){
      const candidates = colliderGrid.get(colliderCellKey(Math.floor(x / COLLIDER_CELL_M), Math.floor(z / COLLIDER_CELL_M)));
      if (!candidates) return false;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i], b = c.bounds;
        if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue;
        if (intersectsBuilding(c, x, z)) return true;
      }
      return false;
    },
    getGazeTargets(){return gazeTargets;},
    resetTraffic(){traffic.reset();},
    update(dt,position,time,options={}){traffic.update(dt,options.cameraPosition??position,options.quality,options.paused);parked.update(options.cameraPosition??position,options.quality);},
    checkBuildingCollision(probes) {
      for (const p of probes) {
        const minCx = Math.floor((p.pos.x - p.radius) / COLLIDER_CELL_M);
        const maxCx = Math.floor((p.pos.x + p.radius) / COLLIDER_CELL_M);
        const minCz = Math.floor((p.pos.z - p.radius) / COLLIDER_CELL_M);
        const maxCz = Math.floor((p.pos.z + p.radius) / COLLIDER_CELL_M);
        const multiCell = minCx !== maxCx || minCz !== maxCz;
        const checked = multiCell ? new Set() : null;
        for (let cx = minCx; cx <= maxCx; cx++) {
          for (let cz = minCz; cz <= maxCz; cz++) {
            const candidates = colliderGrid.get(colliderCellKey(cx, cz));
            if (!candidates) continue;
            for (let i = 0; i < candidates.length; i++) {
              const c = candidates[i];
              if (checked) {
                if (checked.has(c)) continue;
                checked.add(c);
              }
              if (p.pos.y - p.radius > c.top || p.pos.y + p.radius < c.bounds.min.y
                || p.pos.x < c.bounds.min.x - p.radius || p.pos.x > c.bounds.max.x + p.radius
                || p.pos.z < c.bounds.min.z - p.radius || p.pos.z > c.bounds.max.z + p.radius) continue;
              if (intersectsBuilding(c, p.pos.x, p.pos.z, p.radius)) return { point: p.pos.clone(), get part() { return p.desc; } };
            }
          }
        }
      }
      return parked.checkCollision(probes);
    }};
}
