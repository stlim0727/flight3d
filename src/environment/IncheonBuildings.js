import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import pack from '../config/rksiScenery.json' with { type: 'json' };
import { createTexturedBuildings } from '../previews/incheonCityAssets.js';

// The frozen patch uses the Incheon world frame, not streamed RKSI ARP offsets.
export function placeArchitecture(scene, floors, height, config = pack) {
  for (const { id, feature } of config.buildings) {
    const root = scene.getObjectByName(id);
    const floor = floors.get(feature);
    if (!root?.getObjectByProperty('isMesh', true) || !Number.isFinite(floor)) {
      throw new Error('Incomplete RKSI building: ' + id);
    }
    root.position.y = floor;
    root.traverse(mesh => {
      if (!mesh.isMesh) return;
      const pos = mesh.geometry.attributes.position;
      // Keep the roof level while draping the base like placeBuilding().
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(pos.getY(i)) < .001) {
          pos.setY(i, height(pos.getX(i), pos.getZ(i)) - floor);
        }
      }
      pos.needsUpdate = true;
      mesh.geometry.computeBoundingBox();
      mesh.geometry.computeBoundingSphere();
      mesh.receiveShadow = true;
    });
  }
}

export function createIncheonBuildings(records, materials, height, lighting,
  load = url => new GLTFLoader().loadAsync(url), config = pack) {
  const prefix = config.prefix ?? 'rksi';
  const ids = new Set(config.buildings.map(entry => entry.feature));
  const floors = new Map(records.filter(r => ids.has(r.feature.id)).map(r => [r.feature.id, r.floor]));
  const buildings = createTexturedBuildings(records.filter(r => !ids.has(r.feature.id)), materials);
  const fallback = createTexturedBuildings(records.filter(r => ids.has(r.feature.id)), materials);
  fallback.name = prefix + '-original-shells';
  const lod = new THREE.LOD();
  lod.name = prefix + '-architecture';
  // Center the distance calculation over the complex, keeping patch coordinates intact.
  const [x, z] = config.center ?? [-360, -300];
  lod.position.set(x, 0, z);
  fallback.position.sub(lod.position);
  lod.addLevel(fallback, 3200, .1);
  buildings.add(lod);

  const ready = load((import.meta.env?.BASE_URL ?? '/') + config.asset).then(({ scene }) => {
    try {
      placeArchitecture(scene, floors, height, config);
      lighting.illuminateWindows(scene);
    } catch (error) {
      scene.traverse(mesh => {
        mesh.geometry?.dispose();
        mesh.material?.dispose();
      });
      throw error;
    }
    scene.name = prefix + '-detailed-shells';
    scene.position.sub(lod.position);
    lod.addLevel(scene, 0);
    return true;
  }).catch(error => {
    console.warn('Keeping original Incheon buildings', error);
    return false;
  });
  return { buildings, ready };
}
