import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// At distance, retain rooflines and emissive bands in two batches. All
// geometry uses airport-local metres, independent of the world's anchor.
function silhouette(facilities, coarse) {
  const shell = [];
  const windows = [];
  const ivory = 0xe2e5df, blue = 0x276078, teal = 0x248e99, roof = 0xbac6cd;
  function add(geometry, x, y, z, color, lit = false) {
    const rgb = new THREE.Color(color);
    const count = geometry.attributes.position.count;
    const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    for (let i = 0; i < count; i++) colors.setXYZ(i, rgb.r, rgb.g, rgb.b);
    geometry.setAttribute('color', colors);
    geometry.translate(x, y, z);
    (lit ? windows : shell).push(geometry);
  }
  function box(x, y, z, w, h, d, color, lit = false) {
    add(new THREE.BoxGeometry(w, h, d), x, y, z, color, lit);
  }

  const { tower, terminal, maintenance } = facilities;
  const [tx, ty, tz] = tower.position;
  const shaft = tower.height - tower.cabHeight;
  const sides = coarse ? 6 : 12;
  add(new THREE.CylinderGeometry(tower.shaftRadius, tower.shaftRadius, shaft, sides),
    tx, ty + shaft / 2, tz, ivory);
  add(new THREE.CylinderGeometry(tower.cabRadius, tower.shaftRadius, tower.cabHeight, sides),
    tx, ty + shaft + tower.cabHeight / 2, tz, blue, true);
  if (!coarse) box(tx, ty + tower.height, tz, 22, 1, 22, teal);

  const [x, y, z] = terminal.position;
  const [w, , d] = terminal.size;
  box(x, y + 8, z, w - 26, 16, d - 20, blue, true);
  box(x, y + 18, z, w - 18, 4, d - 10, roof);
  box(x, y + 21, z, 116, 5, d, ivory);
  if (!coarse) {
    for (const h of [6, 12]) box(x, y + h, z, w - 24, 1, d - 17, ivory);
    for (let dx = -210; dx <= 210; dx += 30) box(x + dx, y + 8, z, 2, 16, d - 12, ivory);
    for (const dx of [-150, -90, 90, 150]) {
      box(x + dx, y + 5, z - 54, 18, 10, 11, ivory);
      box(x + dx, y + 5, z - 70, 5, 4, 24, roof);
    }
    for (let dx = -195; dx <= 195; dx += 30) {
      if (Math.abs(dx) > 60) box(x + dx, y + 20, z, 4, 1, 84, blue);
    }
  }

  const [hx, hy, hz] = maintenance.position;
  const [width, height, depth] = maintenance.size;
  box(hx, hy + 8, hz, width - 2, 16, depth - 4, roof);
  box(hx, hy + 17, hz, width, height - 16, depth, ivory);
  if (!coarse) {
    for (const dx of [-35, 35]) {
      box(hx + dx, hy + 7, hz - 36, 60, 14, 2, blue);
      box(hx + dx, hy + 10, hz - 37, 60, 2, 1, ivory, true);
    }
  }

  const group = new THREE.Group();
  const glass = new THREE.MeshStandardMaterial({ vertexColors: true, emissive: 0xffcf92, emissiveIntensity: 0 });
  group.add(new THREE.Mesh(mergeGeometries(shell), new THREE.MeshStandardMaterial({ vertexColors: true })),
    new THREE.Mesh(mergeGeometries(windows), glass));
  group.visible = false;
  return { group, glass };
}

export function createJejuLod(detail, descriptors) {
  const facilities = Object.fromEntries(descriptors.map(f => [f.id, f]));
  if (!facilities.tower || !facilities.terminal || !facilities.maintenance) return null;
  const lod = new THREE.LOD();
  lod.name = 'rkpc-lod';
  lod.position.set(60, facilities.terminal.position[1], 260);
  const middle = silhouette(facilities, false);
  const far = silhouette(facilities, true);
  for (const child of [detail, middle.group, far.group]) child.position.sub(lod.position);
  lod.addLevel(detail, 0);
  lod.addLevel(middle.group, 1200, .1);
  lod.addLevel(far.group, 3500, .1);
  return {
    lod,
    setDusk(level) {
      middle.glass.emissiveIntensity = level;
      far.glass.emissiveIntensity = level;
    },
  };
}
