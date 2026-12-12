import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import layout from '../config/rkpcScenery.json' with { type: 'json' };
import { applyLogDepthOffset } from './RunwayMarkings.js';

// Coordinates are airport-local metres. Gate axes match the Blender gate lobbies.
export function buildJejuApron(fac) {
  const group = new THREE.Group();
  group.name = 'rkpc-apron';
  const [ox, elevation, oz] = fac.position;
  const parts = [];
  const lights = [];
  const markings = [];
  const colliders = [];
  const white = 0xe3e6df, blue = 0x167b8a, glass = 0x173747;
  const yellow = 0xffbd19, rubber = 0x232932, red = 0xcf4029;

  function add(geo, color, x, y, z, batch = parts) {
    const rgb = new THREE.Color(color);
    const colors = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, rgb.r, rgb.g, rgb.b);
    geo.setAttribute('color', colors);
    geo.translate(x - ox, y, z - oz);
    batch.push(geo);
  }

  function box(color, x, y, z, w, h, d, lit = false) {
    add(new THREE.BoxGeometry(w, h, d), color, x, y, z, lit ? lights : parts);
  }

  function obstacle(id, x, z, width, depth, bottom, top) {
    colliders.push({
      id, kind: 'equipment', minAltitudeM: elevation + bottom, maxAltitudeM: elevation + top,
      inside: (px, pz, r = 0) => Math.abs(px - x) <= width / 2 + r && Math.abs(pz - z) <= depth / 2 + r,
    });
  }

  function paint(color, x, z, w, d) {
    add(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), color, x, .065, z, markings);
  }

  function cart(x, z, tractor) {
    box(rubber, x, .47, z, 2, .32, 3.8);
    for (const side of [-1, 1]) {
      for (const axle of [-1.25, 1.25]) {
        const tire = new THREE.CylinderGeometry(.37, .37, .3, 12).rotateZ(Math.PI / 2);
        add(tire, rubber, x + side, .37, z + axle);
      }
    }
    if (tractor) {
      box(yellow, x, .94, z, 2, .72, 3.9);
      box(glass, x, 1.7, z - .7, 1.85, .9, 1.9);
      box(white, x, 2.2, z - .7, 2, .15, 2);
      box(white, x, 1, z - 1.97, 1.6, .16, .08, true);
    } else {
      box(white, x, 1.32, z, 1.9, 1.4, 3.7);
      box(blue, x, 1.5, z, 1.93, .35, 3.73);
    }
    obstacle(tractor ? 'tug' : 'cart', x, z, 2.3, 4, 0, tractor ? 2.3 : 2.02);
  }

  for (const x of [0, 60, 240, 300]) {
    // Shorter eastern bridge keeps the stand clear of runway 13/31.
    const end = x === 300 ? 244 : 231;
    const length = 261 - end;
    const mid = end + length / 2;
    box(white, x, 4.5, mid, 4.4, 3.9, length);
    box(blue, x, 2.7, mid, 4.55, .4, length);
    box(glass, x, 4.9, mid, 4.48, 1.65, length);
    for (let z = end; z < 260; z += 3) box(white, x, 4.9, z, 4.6, 1.7, .16);
    box(rubber, x, 4.5, end, 4.8, 4.1, 2);
    box(white, x, 4.55, end - 1, 3.6, 3.1, .12);
    box(blue, x, 1.6, end + 3, 2, 2, 2);
    for (const side of [-1, 1]) {
      add(new THREE.CylinderGeometry(.58, .58, .6, 16).rotateZ(Math.PI / 2),
        rubber, x + side, .58, end + 3);
      box(white, x + side * 2.24, 5.9, mid, .13, .16, length, true);
    }
    box(white, x, 6.3, end - 1.12, 4, .17, .2, true);
    obstacle('jetway', x, mid - .55, 4.8, length + 1.1, 2.45, 6.55);
    obstacle('jetway-support', x, end + 3, 2.6, 2, 0, 2.6);

    const stand = x - 12;
    const start = x === 300 ? 236 : x === 240 ? 200 : 174;
    paint(yellow, stand, (start + end) / 2, .45, end - start);
    paint(yellow, stand, end, 9, .55);
    for (const side of [-1, 1]) {
      paint(white, stand + side * 19, (start + end + 5) / 2, .35, end + 5 - start);
    }
    paint(red, stand, end + 5, 38, .45);
    for (let i = 0; i < 3; i++) cart(x + 10, 239 + i * 5, i === 0);
    for (const dx of [-5, 5]) {
      box(rubber, x + dx, .06, end, .75, .12, .75);
      add(new THREE.CylinderGeometry(.06, .3, .88, 10), 0xff580e, x + dx, .55, end);
      add(new THREE.CylinderGeometry(.14, .18, .16, 10), white, x + dx, .66, end);
    }
  }
  for (const x of [-227, -157]) paint(yellow, x, 265, .45, 36);
  // Service road and dashed vehicle lane through the central open apron.
  for (const z of [201, 211]) paint(white, 148, z, 118, .4);
  for (let x = 92; x < 206; x += 8) paint(white, x, 206, 4, .35);
  for (const x of [96, 197]) {
    for (let z = 202; z < 211; z += 1.5) paint(white, x, z, 5, .8);
  }
  for (const { points: [[left, center], [right]], widthM } of layout.aprons) {
    const z = center - widthM / 2 + 1;
    paint(white, (left + right) / 2, z, right - left, .35);
    for (let x = left + 4; x < right; x += 12) {
      box(0x9fe9ff, x, .12, z + 1, .5, .2, .5, true);
    }
  }
  const paintMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9 });
  applyLogDepthOffset(paintMat, 2);
  const stripes = new THREE.Mesh(mergeGeometries(markings), paintMat);
  stripes.name = 'stand-markings';
  group.add(stripes);
  let glow;
  for (const [batch, lit] of [[parts, false], [lights, true]]) {
    const mesh = new THREE.Mesh(mergeGeometries(batch), new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: .7, emissive: lit ? 0xffebcb : 0, emissiveIntensity: 0,
    }));
    if (lit) glow = mesh.material;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return { group, colliders, setDusk(level) { glow.emissiveIntensity = level * 2; } };
}
