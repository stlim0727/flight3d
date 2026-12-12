import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  getAirportOverride,
  AIRPORT_OVERRIDES,
} from '../src/config/airportOverrides.js';
import {
  buildExternalRunwayDescriptors,
  buildExternalTaxiwayDescriptors,
  buildExternalFacilityDescriptors,
  createExternalAirportMesh,
  createExternalTaxiwayMesh,
  createExternalAirportFacilities,
  createExternalAirportLighting,
  createExternalAirportRegion,
  ExternalAirportSurface,
  EXTERNAL_MESH_LIFT_M,
  MARKING_LIFT_M,
} from '../src/geospatial/externalAirportSurface.js';
import { projectToLocal } from '../src/geospatial/incheon.js';
import { CollisionDetector } from '../src/physics/CollisionDetector.js';
import { createWorldAirportFacade } from '../src/world/WorldAirportFacade.js';

// Real-world RKPC record from public/data/airports/
const RKPC_RECORD = {
  id: '5639',
  ident: 'RKPC',
  icao: 'RKPC',
  iata: 'CJU',
  name: 'Jeju International Airport',
  type: 'large_airport',
  latitude: 33.512058,
  longitude: 126.492548,
  elevationM: 35.97,
  country: 'KR',
  region: 'KR-49',
  municipality: 'Jeju City',
  runways: [
    {
      id: '237295',
      lengthM: 3180,
      widthM: 45.1,
      surface: 'ASP',
      lighted: true,
      ends: [
        {
          ident: '07',
          physical: { latitude: 33.500401, longitude: 126.469002, elevationM: 26.21 },
          threshold: { latitude: 33.500401, longitude: 126.469002, elevationM: 26.21 },
          displacedThresholdM: 0,
          headingDegT: 58.9,
        },
        {
          ident: '25',
          physical: { latitude: 33.5145, longitude: 126.497002, elevationM: 23.16 },
          threshold: { latitude: 33.5145, longitude: 126.497002, elevationM: 23.16 },
          displacedThresholdM: 0,
          headingDegT: 238.9,
        },
      ],
    },
    {
      id: '237296',
      lengthM: 1910.5,
      widthM: 45.1,
      surface: 'ASP',
      lighted: true,
      ends: [
        {
          ident: '13',
          physical: { latitude: 33.515499, longitude: 126.487, elevationM: 20.42 },
          threshold: { latitude: 33.515499, longitude: 126.487, elevationM: 20.42 },
          displacedThresholdM: 0,
          headingDegT: 125.2,
        },
        {
          ident: '31',
          physical: { latitude: 33.505501, longitude: 126.503998, elevationM: 32 },
          threshold: { latitude: 33.507634, longitude: 126.500372, elevationM: 29.53 },
          displacedThresholdM: 411.48,
          headingDegT: 305.2,
        },
      ],
    },
  ],
};

// Generic third-party airport record (RKNY Yangyang) with NO overrides
const RKNY_RECORD = {
  id: '5642',
  ident: 'RKNY',
  icao: 'RKNY',
  iata: 'YNY',
  name: 'Yangyang International Airport',
  type: 'medium_airport',
  latitude: 38.061401,
  longitude: 128.669006,
  elevationM: 73.15,
  country: 'KR',
  region: 'KR-42',
  municipality: 'Yangyang',
  runways: [
    {
      id: '237299',
      lengthM: 2500,
      widthM: 45,
      surface: 'CON',
      lighted: true,
      ends: [
        {
          ident: '15',
          physical: { latitude: 38.0716, longitude: 128.661, elevationM: 73.15 },
          threshold: { latitude: 38.0716, longitude: 128.661, elevationM: 73.15 },
          displacedThresholdM: 0,
          headingDegT: 150,
        },
        {
          ident: '33',
          physical: { latitude: 38.0512, longitude: 128.677, elevationM: 73.15 },
          threshold: { latitude: 38.0512, longitude: 128.677, elevationM: 73.15 },
          displacedThresholdM: 0,
          headingDegT: 330,
        },
      ],
    },
  ],
};

test('AIRPORT_OVERRIDES defines precision declarative data for RKPC', () => {
  const rkpcOverride = getAirportOverride('RKPC');
  assert.ok(rkpcOverride, 'RKPC override must be defined');
  assert.equal(rkpcOverride.elevationM, 36.0, 'RKPC elevation must be 36.0m');
  assert.ok(rkpcOverride.facilities.length >= 2, 'RKPC must define tower and terminal');
  assert.ok(rkpcOverride.runways.length >= 2, 'RKPC must define runway overrides for 07/25 and 13/31');
  assert.ok(rkpcOverride.taxiways.length >= 1, 'RKPC must define taxiway overrides');

  // Case insensitive lookup
  assert.equal(getAirportOverride('rkpc'), rkpcOverride);
  // Unknown airport returns null
  assert.equal(getAirportOverride('UNKNOWN_ICAO'), null);
});

test('buildExternalRunwayDescriptors applies elevation and lighting overrides for RKPC', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);

  assert.equal(descriptors.length, 2, 'Must build 2 runway descriptors');
  const rwy07 = descriptors[0];
  assert.equal(rwy07.ends[0].ident, '07');
  assert.equal(rwy07.ends[1].ident, '25');

  // All runway ends must be elevated to exact override elevation 36.0m
  assert.equal(rwy07.ends[0].physical.elevationM, 36.0);
  assert.equal(rwy07.ends[1].physical.elevationM, 36.0);
  assert.equal(descriptors[1].ends[0].physical.elevationM, 36.0);
  assert.equal(descriptors[1].ends[1].physical.elevationM, 36.0);

  // Lighting configs attached
  assert.ok(rwy07.lighting, 'Runway 07/25 must have lighting configured');
  assert.ok(rwy07.lighting.papi?.length >= 2, 'Runway 07/25 must have PAPI configured at both ends');
  assert.ok(rwy07.lighting.approachLighting?.length >= 1, 'Runway 07 must have approach lighting');
});

test('buildExternalTaxiwayDescriptors and createExternalTaxiwayMesh generate correct geometries', () => {
  const override = getAirportOverride('RKPC');
  const taxiways = buildExternalTaxiwayDescriptors(override.taxiways, { x: 0, z: 0 }, 36.0);

  assert.equal(taxiways.length, 6);
  assert.equal(taxiways[0].name, 'Parallel Taxiway P');
  assert.equal(taxiways[0].widthM, 23);

  const meshGroup = createExternalTaxiwayMesh(taxiways);
  assert.equal(meshGroup.children.length, 6);
  const mesh0 = meshGroup.children[0];
  assert.ok(mesh0.isMesh);
  assert.ok(mesh0.geometry.attributes.position.count > 0);

  // Mesh elevation sits at elevation + EXTERNAL_MESH_LIFT_M
  const y = mesh0.geometry.attributes.position.getY(0);
  assert.ok(Math.abs(y - (36.0 + EXTERNAL_MESH_LIFT_M)) < 1e-4);

  meshGroup.dispose();
  assert.equal(meshGroup.children.length, 0);
});

test('createExternalAirportFacilities builds towers, terminals, and handles collision detection', () => {
  const override = getAirportOverride('RKPC');
  const facilities = buildExternalFacilityDescriptors(override.facilities, 36.0);
  const result = createExternalAirportFacilities(facilities, 36.0);

  assert.equal(result.group.children.length, 4, 'Must create tower, terminal, hangars and apron');
  assert.equal(result.gazeTargets.length, 4, 'Must expose one gaze target per facility');
  assert.equal(result.gazeTargets[0].kind, 'tower');
  assert.equal(result.gazeTargets[1].kind, 'terminal');

  // Footprint check
  assert.equal(result.hasModeledBuilding(-80, 260), true, 'Inside tower footprint');
  assert.equal(result.hasModeledBuilding(150, 320), true, 'Inside terminal footprint');
  assert.equal(result.hasModeledBuilding(0, 0), false, 'Outside building footprints');

  // Probe collisions
  // Probe hitting tower below max altitude
  const hitTower = result.checkCollision([
    { pos: new THREE.Vector3(-80, 50, 260) },
  ]);
  assert.ok(hitTower, 'Must detect collision with control tower');
  assert.equal(hitTower.part, 'tower');
  assert.equal(hitTower.id, 'tower');

  // Probe flying above tower
  const missHigh = result.checkCollision([
    { pos: new THREE.Vector3(-80, 150, 260) },
  ]);
  assert.equal(missHigh, false, 'Must not collide above tower height');

  // Probe hitting terminal
  const hitTerminal = result.checkCollision([
    { pos: new THREE.Vector3(150, 45, 320) },
  ]);
  assert.ok(hitTerminal, 'Must detect collision with passenger terminal');
  assert.equal(hitTerminal.part, 'terminal');

  result.dispose();
  assert.equal(result.group.children.length, 0);
});

test('createExternalAirportLighting builds PAPI and updates glideslope indication interactively', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);
  const lighting = createExternalAirportLighting(descriptors, {
    apronLamps: override.lighting.apronLamps,
  });

  assert.ok(lighting.group.isGroup);
  assert.ok(lighting.papiSystems.length >= 3, 'Must have PAPI systems for RKPC runways');

  const rwy07Papi = lighting.papiSystems.find(p => p.units.length === 4);
  assert.ok(rwy07Papi);
  const center = rwy07Papi.center;

  // Approach vector for Runway 07: facing opposite approach
  const dir = rwy07Papi.approachDir;

  // 1. On glideslope (3.0°): aircraft 2000m out along approachDir at tan(3.0°) * 2000m altitude
  const onSlopeAlt = center.y + 2000 * Math.tan(THREE.MathUtils.degToRad(3.0));
  const onSlopePos = new THREE.Vector3(
    center.x + dir.x * 2000,
    onSlopeAlt,
    center.z + dir.z * 2000
  );
  lighting.update(0.5, onSlopePos);

  const colorsOnSlope = rwy07Papi.units.map(u => u.lensMat.color.getHex());
  // Standard ICAO/FAA 2 Red inner (units 0-1 nearest runway), 2 White outer (units 2-3 farthest)
  assert.equal(colorsOnSlope[0], 0xff1a1a, 'Unit 0 (innermost) must be red on slope');
  assert.equal(colorsOnSlope[1], 0xff1a1a, 'Unit 1 (inner) must be red on slope');
  assert.equal(colorsOnSlope[2], 0xffffff, 'Unit 2 (outer) must be white on slope');
  assert.equal(colorsOnSlope[3], 0xffffff, 'Unit 3 (outermost) must be white on slope');

  // 2. High approach (3.6° > 3.5°): 4 White
  const highAlt = center.y + 2000 * Math.tan(THREE.MathUtils.degToRad(3.6));
  const highPos = new THREE.Vector3(
    center.x + dir.x * 2000,
    highAlt,
    center.z + dir.z * 2000
  );
  lighting.update(0.5, highPos);
  const colorsHigh = rwy07Papi.units.map(u => u.lensMat.color.getHex());
  assert.deepEqual(colorsHigh, [0xffffff, 0xffffff, 0xffffff, 0xffffff], 'High approach must show 4 White');

  // 3. Low approach (2.2° < 2.5°): 4 Red
  const lowAlt = center.y + 2000 * Math.tan(THREE.MathUtils.degToRad(2.2));
  const lowPos = new THREE.Vector3(
    center.x + dir.x * 2000,
    lowAlt,
    center.z + dir.z * 2000
  );
  lighting.update(0.5, lowPos);
  const colorsLow = rwy07Papi.units.map(u => u.lensMat.color.getHex());
  assert.deepEqual(colorsLow, [0xff1a1a, 0xff1a1a, 0xff1a1a, 0xff1a1a], 'Low approach must show 4 Red');

  lighting.dispose();
});

test('createExternalAirportRegion creates fully unified airport for RKPC', () => {
  const [arpX, arpZ] = projectToLocal(RKPC_RECORD.latitude, RKPC_RECORD.longitude);
  const region = createExternalAirportRegion({
    airport: RKPC_RECORD,
    baseOffset: [arpX, arpZ],
    outsideHeight: () => 0,
  });

  assert.ok(region.terrain instanceof ExternalAirportSurface);
  assert.equal(region.terrain.elevationM, 36.0, 'Surface elevation must be overridden to 36.0m');

  // Runway elevation & contact height consistency
  const rwy07 = region.terrain.runways[0];
  const rwyCentre = rwy07.centre;
  const contactHeight = region.terrain.getHeight(rwyCentre.x, rwyCentre.z);
  assert.equal(contactHeight, 36.0, 'Runway contact height must exactly equal 36.0m');
  assert.equal(region.airport.isOnRunway(rwyCentre.x, rwyCentre.z), true);

  // Taxiway contact & safety area
  const twyPos = { x: -1400, z: 480 };
  assert.equal(region.airport.isOnTaxiway(twyPos.x, twyPos.z), true);
  assert.equal(region.airport.isRunwaySafetyArea(twyPos.x, twyPos.z), true);

  // Facilities & Gaze targets
  const targets = region.airport.getGazeTargets();
  assert.ok(targets.some(t => t.kind === 'tower'));
  assert.ok(targets.some(t => t.kind === 'terminal'));

  // Collisions
  const colHit = region.airport.checkBuildingCollision([{ pos: new THREE.Vector3(-80, 50, 260) }]);
  assert.ok(colHit);
  assert.equal(colHit.part, 'tower');

  region.dispose();
  assert.equal(region.group.children.length, 0);
});

test('createExternalAirportRegion creates autonomous valid airport for un-overridden airport (RKNY)', () => {
  const [arpX, arpZ] = projectToLocal(RKNY_RECORD.latitude, RKNY_RECORD.longitude);
  const region = createExternalAirportRegion({
    airport: RKNY_RECORD,
    baseOffset: [arpX, arpZ],
    outsideHeight: () => 0,
  });

  assert.ok(region.terrain instanceof ExternalAirportSurface);
  assert.equal(region.terrain.elevationM, 73.15, 'Must use OurAirports elevation 73.15m');

  const rwy15 = region.terrain.runways[0];
  const rwyCentre = rwy15.centre;
  assert.equal(region.airport.isOnRunway(rwyCentre.x, rwyCentre.z), true);
  assert.ok(Math.abs(region.terrain.getHeight(rwyCentre.x, rwyCentre.z) - 73.15) < 0.1);

  // Automatically generates default PAPI because lighted: true
  assert.ok(rwy15.lighting?.papi?.length >= 2, 'Lighted runway must get auto-generated PAPI');

  // Has no modeled buildings since no override
  assert.equal(region.airport.hasModeledBuilding(0, 0), false);
  assert.equal(region.airport.checkBuildingCollision([{ pos: new THREE.Vector3(0, 0, 0) }]), false);
  assert.deepEqual(region.airport.getGazeTargets(), []);

  region.dispose();
  assert.equal(region.group.children.length, 0);
});

test('PAPI lateral offset is inverted on reciprocal runway end to remain on pilot left', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);
  const lighting = createExternalAirportLighting(descriptors);

  const papi07 = lighting.papiSystems.find(p => p.endIdent === '07');
  const papi25 = lighting.papiSystems.find(p => p.endIdent === '25');
  assert.ok(papi07 && papi25);

  // Approach vector for 07 and 25
  const dir07 = papi07.approachDir;
  const dir25 = papi25.approachDir;

  // Pilot's left vector facing in approach direction
  // For 07 (dir ~ [0.4, 0, 0.9]): left is [-0.9, 0, 0.4]
  // For 25 (dir ~ [-0.4, 0, -0.9]): left is [0.9, 0, -0.4]
  const left07 = new THREE.Vector3(-dir07.z, 0, dir07.x);
  const left25 = new THREE.Vector3(-dir25.z, 0, dir25.x);

  // Vector from runway center to PAPI
  const rwy07Centre = descriptors[0].centre;
  const toPapi07 = papi07.center.clone().sub(new THREE.Vector3(rwy07Centre.x, 0, rwy07Centre.z));
  const toPapi25 = papi25.center.clone().sub(new THREE.Vector3(rwy07Centre.x, 0, rwy07Centre.z));

  // Dot product of (toPapi) with (left) must be positive on BOTH ends
  assert.ok(toPapi07.dot(left07) > 0, 'PAPI 07 must be positioned on pilot left');
  assert.ok(toPapi25.dot(left25) > 0, 'PAPI 25 must be positioned on pilot left');

  lighting.dispose();
});

test('unlighted runway creates no edge lights, threshold lights, or PAPI', () => {
  const unlightedRecord = {
    ...RKNY_RECORD,
    runways: [
      {
        ...RKNY_RECORD.runways[0],
        lighted: false,
      },
    ],
  };
  const descriptors = buildExternalRunwayDescriptors(unlightedRecord);
  assert.equal(descriptors[0].lighted, false);
  assert.equal(descriptors[0].lighting, null);

  const lighting = createExternalAirportLighting(descriptors);
  assert.equal(lighting.group.children.length, 0, 'Unlighted runway must generate no light meshes');
  assert.equal(lighting.papiSystems.length, 0, 'Unlighted runway must generate no PAPI');

  lighting.dispose();
});

test('PAPI nested lens geometries and materials are recursively disposed', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);
  const lighting = createExternalAirportLighting(descriptors);

  const papi07 = lighting.papiSystems[0];
  const unit = papi07.units[0];
  const lensMesh = unit.box.children.find(c => c.isMesh);
  assert.ok(lensMesh, 'Box must have child lens mesh');

  let lensGeoDisposed = false;
  let lensMatDisposed = false;
  lensMesh.geometry.dispose = () => { lensGeoDisposed = true; };
  lensMesh.material.dispose = () => { lensMatDisposed = true; };

  lighting.dispose();
  assert.equal(lensGeoDisposed, true, 'Lens geometry must be disposed recursively');
  assert.equal(lensMatDisposed, true, 'Lens material must be disposed recursively');
});

test('displaced threshold separates green threshold lights and red runway end lights', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);
  const rwy1331 = descriptors.find(d => d.ends.some(e => e.ident === '31'));
  assert.ok(rwy1331);

  const lighting = createExternalAirportLighting([rwy1331]);
  const haloMesh = lighting.group.children.find(c => c.name === 'airport-light-halos');
  assert.ok(haloMesh);

  const posAttr = haloMesh.geometry.attributes.position;
  const dirAttr = haloMesh.geometry.attributes.endDirection;

  let greenMode1Count = 0;
  let redMode2Count = 0;
  const greenThresholdZ = [];
  const redPhysicalZ = [];

  for (let i = 0; i < posAttr.count; i++) {
    const mode = dirAttr.getY(i);
    if (Math.abs(mode - 1) < 0.1) {
      greenMode1Count++;
      greenThresholdZ.push(posAttr.getZ(i));
    } else if (Math.abs(mode - 2) < 0.1) {
      redMode2Count++;
      redPhysicalZ.push(posAttr.getZ(i));
    }
  }

  assert.ok(greenMode1Count > 0, 'Must have mode 1 green threshold lights');
  assert.ok(redMode2Count > 0, 'Must have mode 2 red runway end lights');

  // The Z coordinates of green threshold and red end lights must differ significantly (displaced by ~411m)
  const avgGreenZ = greenThresholdZ.reduce((a, b) => a + b, 0) / greenThresholdZ.length;
  const avgRedZ = redPhysicalZ.reduce((a, b) => a + b, 0) / redPhysicalZ.length;
  assert.ok(Math.abs(avgGreenZ - avgRedZ) > 200, 'Green threshold and red end lights must be separated by displacement');

  lighting.dispose();
});

test('dynamically registered airport facilities are checked by CollisionDetector via airportRegions getter', () => {
  const world = {
    regions: new Map(),
    offsets: new Map(),
    isOnRunway: () => false,
    isRunwaySafetyArea: () => false,
    nightLightingUpdate: () => {},
  };
  const facade = createWorldAirportFacade(world);
  const detector = new CollisionDetector(null, null, null, null, null);
  detector.airport = facade;

  // Stream/register dynamic RKPC airport
  const rkpcRegion = createExternalAirportRegion({ airport: RKPC_RECORD });
  world.regions.set('RKPC', rkpcRegion);
  world.offsets.set('RKPC', [5000, 10000]);

  // Tower is at [-80, 36.0, 260], height 49m -> top at 85m
  // World position: [5000 - 80, 50, 10000 + 260] = [4920, 50, 10260]
  const towerProbe = [{ pos: new THREE.Vector3(4920, 50, 10260), radius: 1, desc: 'cockpit' }];
  const hit = detector.checkAirportBuildings(null, towerProbe);
  assert.ok(hit, 'Collision detector must hit tower in dynamically registered airport');
  assert.equal(hit.point.x, 4920);
  assert.equal(hit.point.z, 10260);

  rkpcRegion.dispose();
});

test('airportFacade.update updates PAPI using cameraPosition when provided', () => {
  const region = createExternalAirportRegion({ airport: RKPC_RECORD });
  const papi07 = region.airport.nightLighting.papiSystems.find(p => p.endIdent === '07');
  assert.ok(papi07, 'PAPI 07 system must exist');

  const aircraftPos = new THREE.Vector3(0, 0, 0);
  const dir = papi07.approachDir;
  const highAlt = papi07.center.y + 2000 * Math.tan(THREE.MathUtils.degToRad(3.8));
  const cameraHigh = new THREE.Vector3(
    papi07.center.x + dir.x * 2000,
    highAlt,
    papi07.center.z + dir.z * 2000
  );

  region.airport.update(0.016, aircraftPos, 0, { sunHeight: 0, cameraPosition: cameraHigh });

  const whiteCount = papi07.units.filter(u => u.lensMat.color.getHex() === 0xffffff).length;
  assert.equal(whiteCount, 4, 'High camera position must produce 4 white lights on PAPI');

  region.dispose();
});

test('facility ground contact height matches floor elevation without gaps under outsideHeight 0', () => {
  const surface = new ExternalAirportSurface({ airport: RKPC_RECORD, outsideHeight: () => 0 });

  // Tower center at [-80, 260]
  const towerH = surface.getHeight(-80, 260);
  assert.equal(towerH, 36.0, 'Tower center ground height must match base elevation 36.0');

  // Terminal center at [150, 320]
  const termH = surface.getHeight(150, 320);
  assert.equal(termH, 36.0, 'Terminal center ground height must match base elevation 36.0');

  // Terminal footprint point at [250, 350]
  const termFootprintH = surface.getHeight(250, 350);
  assert.equal(termFootprintH, 36.0, 'Terminal footprint ground height must remain 36.0');
});

test('apron lamps create spotlights aimed at target and adjust intensity with sunHeight', () => {
  const override = getAirportOverride('RKPC');
  const descriptors = buildExternalRunwayDescriptors(RKPC_RECORD, override);
  const lighting = createExternalAirportLighting(descriptors, { apronLamps: override.lighting.apronLamps });

  assert.equal(lighting.lamps.length, 2, 'Must create 2 apron lamp fixtures');
  const lamp0 = lighting.lamps[0];
  assert.ok(lamp0.light.isSpotLight, 'Lamp light must be a THREE.SpotLight');
  assert.equal(lamp0.light.target.position.x, 50);
  assert.equal(lamp0.light.target.position.z, 180);

  // Daytime: sunHeight = 1.0 -> dusk level = 0
  lighting.update(1.0);
  assert.equal(lamp0.light.intensity, 0, 'Daytime light intensity must be 0');
  assert.equal(lamp0.head.material.emissiveIntensity, 0, 'Daytime head emissive must be 0');

  // Nighttime: sunHeight = -0.5 -> dusk level = 1
  lighting.update(-0.5);
  assert.ok(lamp0.light.intensity > 1000, 'Nighttime light intensity must be active');
  assert.ok(lamp0.head.material.emissiveIntensity > 1, 'Nighttime head emissive must be active');

  lighting.dispose();
});

test('facility rotationY is applied to 3D mesh and collision detection box', () => {
  const rotatedFacility = {
    id: 'rotated-terminal',
    name: 'Rotated Terminal',
    kind: 'terminal',
    position: [0, 36.0, 0],
    size: [400, 20, 100], // width 400 along X, depth 100 along Z before rotation
    rotationY: Math.PI / 2, // 90 deg rotation: now depth 400 along Z, width 100 along X
    collision: {
      type: 'box',
      halfX: 200,
      halfZ: 50,
      maxAltitudeM: 60.0,
    },
  };

  const facilitiesResult = createExternalAirportFacilities([rotatedFacility], 36.0);
  const mesh = facilitiesResult.group.children.find(c => c.name === 'terminal-rotated-terminal');
  assert.ok(mesh, 'Terminal mesh must exist');
  assert.equal(mesh.rotation.y, Math.PI / 2, 'Mesh rotation.y must match rotationY');

  // Probe at [0, 50, 150] (along Z axis, inside rotated box because half-extent along Z is 200):
  const probeZ = [{ pos: new THREE.Vector3(0, 50, 150), radius: 0, desc: 'wing' }];
  const hitZ = facilitiesResult.checkCollision(probeZ);
  assert.ok(hitZ, 'Probe along rotated long axis (Z) must hit');
  assert.equal(hitZ.part, 'wing');

  // Probe at [150, 50, 0] (along X axis, outside rotated box because half-extent along X is 50):
  const probeX = [{ pos: new THREE.Vector3(150, 50, 0), radius: 0, desc: 'wing' }];
  const hitX = facilitiesResult.checkCollision(probeX);
  assert.equal(hitX, false, 'Probe along rotated short axis (X) must not hit');

  facilitiesResult.dispose();
});

test('facility collision detection accounts for aircraft probe radius on tower and terminal', () => {
  const rkpcFacilities = getAirportOverride('RKPC').facilities;
  const facilitiesResult = createExternalAirportFacilities(rkpcFacilities, 36.0);

  // RKPC Tower: position [-80, 36.0, 260], radius 12.0m, maxAlt 91m
  // Belly probe at horizontal distance 12.5m (x = -67.5, z = 260), y = 84.9m, radius 1.8m
  // Center is outside (12.5m > 12.0m), but radius 1.8m reaches 13.8m -> must hit!
  const towerBellyProbe = [{ pos: new THREE.Vector3(-67.5, 84.9, 260), radius: 1.8, desc: 'belly' }];
  const towerHit = facilitiesResult.checkCollision(towerBellyProbe);
  assert.ok(towerHit, 'Tower collision must trigger when probe boundary overlaps');
  assert.equal(towerHit.part, 'belly');

  // RKPC Terminal: position [150, 36.0, 320], halfX 230, halfZ 65, maxAlt 61m
  // Wingtip probe at x = 150 + 231 (1m outside halfX), radius 2.0m -> must hit!
  const termWingProbe = [{ pos: new THREE.Vector3(381, 45, 320), radius: 2.0, desc: 'wingtip' }];
  const termHit = facilitiesResult.checkCollision(termWingProbe);
  assert.ok(termHit, 'Terminal collision must trigger when probe radius overlaps');
  assert.equal(termHit.part, 'wingtip');

  facilitiesResult.dispose();
});

const VNLK_RECORD = {
  ident: 'VNLK',
  latitude: 27.686768,
  longitude: 86.729479,
  elevationM: 2859.02,
  runways: [{
    id: '307899',
    lengthM: 527,
    widthM: 29.9,
    ends: [
      { ident: '06', physical: { latitude: 27.685678, longitude: 86.727219, elevationM: 2784.04 },
        threshold: { latitude: 27.685678, longitude: 86.727219, elevationM: 2784.04 } },
      { ident: '24', physical: { latitude: 27.688025, longitude: 86.731718, elevationM: 2845 },
        threshold: { latitude: 27.688025, longitude: 86.731718, elevationM: 2845 } },
    ],
  }],
};

test('VNLK override preserves the sloped 06/24 runway grade', () => {
  const override = getAirportOverride('VNLK');
  const descriptors = buildExternalRunwayDescriptors(VNLK_RECORD, override);
  assert.equal(descriptors.length, 1);
  const ends = descriptors[0].ends;
  assert.equal(ends.find(end => end.ident === '06').physical.elevationM, 2805);
  assert.equal(ends.find(end => end.ident === '24').physical.elevationM, 2867);
  const dx = ends[1].physical.x - ends[0].physical.x;
  const dz = ends[1].physical.z - ends[0].physical.z;
  const heading = Math.atan2(dx, -dz) * 180 / Math.PI;
  assert.ok(Math.abs(heading - 58) < 1, `surveyed heading must survive projection (${heading.toFixed(2)}°)`);

  const surface = new ExternalAirportSurface({ airport: VNLK_RECORD, overrides: override });
  assert.ok(Math.abs(surface.getHeight(0, 0) - 2836) < 3, 'runway centre keeps the surveyed grade');
  assert.ok(surface.isOnRunway(0, 0), 'common surface owns the runway footprint');
});

test('RKSI override reproduces the surveyed 15R/33L runway geometry', async () => {
  const record = {
    ident: 'RKSI',
    latitude: 37.469101,
    longitude: 126.450996,
    elevationM: 7.01,
    runways: [{
      id: '237288',
      lengthM: 3750,
      widthM: 60,
      ends: [
        { ident: '15R', physical: { latitude: 37.4818, longitude: 126.435997, elevationM: 7.01 },
          threshold: { latitude: 37.4818, longitude: 126.435997, elevationM: 7.01 } },
        { ident: '33L', physical: { latitude: 37.4545, longitude: 126.461, elevationM: 7.01 },
          threshold: { latitude: 37.4545, longitude: 126.461, elevationM: 7.01 } },
      ],
    }],
  };
  const descriptors = buildExternalRunwayDescriptors(record, getAirportOverride('RKSI'));
  const ends = descriptors[0].ends;
  const fifteenR = ends.find(end => end.ident === '15R');
  assert.ok(Math.abs(fifteenR.physical.x + 1291.73) < 1, '15R keeps the authored world X');
  assert.ok(Math.abs(fifteenR.physical.z + 1405.24) < 1, '15R keeps the authored world Z');
  const dx = ends[1].physical.x - ends[0].physical.x;
  const dz = ends[1].physical.z - ends[0].physical.z;
  const heading = Math.atan2(dx, -dz) * 180 / Math.PI;
  assert.ok(Math.abs(heading - 144.682205) < 0.5, `surveyed heading (${heading.toFixed(2)}°)`);

  const { isExternalDestination } = await import('../src/config/externalDestinations.js');
  assert.equal(isExternalDestination('RKSI'), true);
});

test('RKSI hides the unmapped 16R/34L runway from the common region', () => {
  const record = {
    ident: 'RKSI',
    latitude: 37.469101,
    longitude: 126.450996,
    elevationM: 7.01,
    runways: [
      { id: '346105', lengthM: 3750, widthM: 60, ends: [
        { ident: '16R', physical: { latitude: 37.48, longitude: 126.44, elevationM: 7.01 },
          threshold: { latitude: 37.48, longitude: 126.44, elevationM: 7.01 } },
        { ident: '34L', physical: { latitude: 37.45, longitude: 126.46, elevationM: 7.01 },
          threshold: { latitude: 37.45, longitude: 126.46, elevationM: 7.01 } },
      ] },
      { id: '237288', lengthM: 3750, widthM: 60, ends: [
        { ident: '15R', physical: { latitude: 37.4818, longitude: 126.435997, elevationM: 7.01 },
          threshold: { latitude: 37.4818, longitude: 126.435997, elevationM: 7.01 } },
        { ident: '33L', physical: { latitude: 37.4545, longitude: 126.461, elevationM: 7.01 },
          threshold: { latitude: 37.4545, longitude: 126.461, elevationM: 7.01 } },
      ] },
    ],
  };
  const descriptors = buildExternalRunwayDescriptors(record, getAirportOverride('RKSI'));
  assert.deepEqual(descriptors.map(descriptor => descriptor.id), ['237288']);
});

test('VNLK declares its facilities once for the common region', () => {
  const facilities = getAirportOverride('VNLK').facilities;
  assert.ok(Array.isArray(facilities) && facilities.length >= 5);
  const descriptors = buildExternalFacilityDescriptors(facilities, 2836);
  const result = createExternalAirportFacilities(descriptors, 2836);
  for (const name of ['vnlk-terminal', 'vnlk-tower', 'vnlk-apron', 'vnlk-windsock', 'vnlk-wall']) {
    assert.equal(result.group.children.filter(child => child.name === name).length, 1, `${name} must be built once`);
  }
  const terminal = descriptors.find(facility => facility.kind === 'terminal');
  assert.equal(result.hasModeledBuilding(terminal.position[0], terminal.position[2]), true);
  result.dispose();
});

test('rotated facility collider uses the same orientation as its mesh', () => {
  const descriptor = {
    id: 'rotated-wall',
    kind: 'wall',
    position: [0, 0, 0],
    size: [40, 10, 20],
    rotationY: Math.PI / 4,
    collision: { type: 'box', halfX: 20, halfZ: 10, maxAltitudeM: 20 },
  };
  const result = createExternalAirportFacilities([descriptor], 0);
  const mesh = result.group.children.find(child => child.isMesh);
  const point = new THREE.Vector3(15, 0, 0).applyEuler(mesh.rotation);
  assert.equal(result.hasModeledBuilding(point.x, point.z), true);
  const hit = result.checkCollision([{ pos: new THREE.Vector3(point.x, 5, point.z), radius: 0, desc: 'belly' }]);
  assert.ok(hit, 'collision must follow the rendered rotation');
  result.dispose();
});

test('hidden RKSI runway is removed from normalized map records', async () => {
  const { applyAirportOverrides } = await import('../src/config/airportOverrides.js');
  const record = { ident: 'RKSI', runways: [{ id: '346105', ends: [] }, { id: '237288', ends: [] }] };
  assert.deepEqual(applyAirportOverrides(record).runways.map(runway => runway.id), ['237288']);
});

test('Jeju apron surfaces clear both runways and support the gate equipment', () => {
  const surface = new ExternalAirportSurface({ airport: RKPC_RECORD });
  const aprons = surface.taxiways.filter(t => t.id.endsWith('-apron'));
  assert.equal(aprons.length, 4);
  for (const { id, points: [[left, z], [right]], widthM } of aprons) {
    for (let x = left; x <= right; x++) {
      for (let dz = -widthM / 2; dz <= widthM / 2; dz++) {
        assert.equal(surface.isOnRunway(x, z + dz), false, id + ' at ' + [x, z + dz]);
      }
    }
  }
  const result = createExternalAirportFacilities(surface.facilities, 36);
  const hit = (x, y, z) => result.checkCollision([{ pos: new THREE.Vector3(x, y, z) }]);
  for (const x of [0, 60, 240, 300]) {
    assert.ok(surface.isOnTaxiway(x, 249));
    assert.equal(surface.getHeight(x, 249), 36);
    assert.equal(hit(x, 40, 251).id, 'jetway');
    assert.equal(hit(x, 37, 251), false);
    assert.equal(hit(x + 10, 37, 239).id, 'tug');
    assert.equal(hit(x + 10, 37, 244).id, 'cart');
    assert.equal(hit(x - 12, 37, 240), false);
  }
  result.dispose();
});

test('RKPC LOD tracks a translated camera with hysteresis, zoom and stable contacts', () => {
  const region = createExternalAirportRegion({ airport: RKPC_RECORD });
  region.group.position.set(4000, 0, -2000);
  region.group.updateMatrixWorld(true);
  const lod = region.group.getObjectByName('rkpc-lod');
  const camera = new THREE.PerspectiveCamera();
  const center = lod.getWorldPosition(new THREE.Vector3());
  const tower = region.group.getObjectByName('tower-tower');
  const anchor = tower.getWorldPosition(new THREE.Vector3());
  const levels = lod.levels.map(level => level.object);
  const released = new Set();
  for (const level of levels.slice(1)) {
    assert.equal(level.children.length, 2);
    for (const mesh of level.children) {
      mesh.geometry.addEventListener('dispose', () => released.add(mesh));
    }
  }
  for (const [distance, zoom, expected] of [
    [900, 1, 0], [1201, 1, 1], [1150, 1, 1], [1079, 1, 0],
    [3501, 1, 2], [3250, 1, 2], [3149, 1, 1], [4000, 4, 0],
  ]) {
    camera.position.copy(center);
    camera.position.z += distance;
    camera.zoom = zoom;
    camera.updateMatrixWorld();
    lod.update(camera);
    assert.equal(lod.getCurrentLevel(), expected);
    assert.equal(levels.filter(l => l.visible).length, 1);
    assert.ok(levels[expected].visible);
    assert.ok(region.airport.hasModeledBuilding(-80, 260));
    assert.ok(tower.getWorldPosition(new THREE.Vector3()).equals(anchor));
  }
  for (const sun of [-.2, .5]) {
    region.airport.nightLighting.update(sun);
    for (const level of levels.slice(1)) {
      assert.equal(level.children[1].material.emissiveIntensity, sun < 0 ? 1 : 0);
    }
  }
  region.dispose();
  assert.equal(released.size, 4);
  assert.equal(region.group.children.length, 0);
});
