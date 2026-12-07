import * as THREE from 'three';
import { arrestingWires, signalArms } from './carrierLandingGuidance.js';

const SIGNAL_LABELS = {
  roger: ['Roger', '정상 접근'], high: ['High', '고도 높음'], low: ['Low', '고도 낮음'],
  fast: ['Fast', '속도 빠름'], slow: ['Slow', '속도 느림'], left: ['Come left', '좌측으로'],
  right: ['Come right', '우측으로'], cut: ['Cut · Reduce power', '착함 허가 · 출력 감소'],
  'wave-off': ['Wave-off · Go around', '착함 취소 · 복행'],
};

export function mountCarrierLandingGuidance(root, deck) {
  const x = deck.offsetX ?? 0;
  const stern = (deck.offsetZ ?? 0) + deck.lengthM / 2;
  const y = deck.heightM;
  const mesh = (parent, geometry, color, px, py, pz) => {
    const object = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }));
    object.position.set(px, py, pz);
    parent.add(object);
    return object;
  };
  const box = (parent, w, h, d, color, ...position) =>
    mesh(parent, new THREE.BoxGeometry(w, h, d), color, ...position);

  for (const wire of arrestingWires(deck)) {
    box(root, deck.widthM * 0.84, 0.045, 0.09, 0x343333, x, y + 0.04, wire);
  }
  if (deck.landingGuidance.kind === 'chakkan-shidoto') {
    const lamps = [];
    const spacing = 0.9;
    const separation = 12;
    for (const side of [-1, 1]) {
      for (const front of [false, true]) {
        const row = new THREE.Group();
        row.position.set(x + side * (deck.widthM / 2 + 2.4), y, stern - (front ? separation : 0));
        root.add(row);
        box(row, 4, 0.15, 0.34, 0x344344, 0, -0.24, 0);
        for (let index = 0; index < 4; index++) {
          const lamp = mesh(row, new THREE.SphereGeometry(0.13, 12, 8),
            front ? 0x50ffe1 : 0xff3535, (index - 1.5) * spacing, 0, 0);
          lamps.push({ row, lamp, front });
        }
      }
    }
    return (approach) => {
      const scale = Math.min(2.8, 1 + Math.max(0, approach?.range ?? 0) / 180);
      const drop = separation * Math.tan((approach?.slope ?? deck.landingGuidance.glideSlopeDeg) * Math.PI / 180);
      for (const { row, lamp, front } of lamps) {
        row.visible = Boolean(approach?.signal);
        if (front) row.position.y = y - drop;
        lamp.scale.setScalar(scale);
      }
    };
  }

  const officer = new THREE.Group();
  officer.name = 'LandingSignalOfficer';
  officer.position.set(x - deck.widthM / 2 + 0.8, y, stern - 3);
  root.add(officer);
  box(officer, 2.2, 0.16, 2.3, 0x525c60, 0, 0.08, 0);
  box(officer, 0.46, 0.65, 0.29, 0x344936, 0, 1.25, 0);
  mesh(officer, new THREE.SphereGeometry(0.15, 12, 8), 0xe2bd97, 0, 1.76, 0);
  const arms = [-1, 1].map(side => {
    box(officer, 0.15, 0.75, 0.19, 0x444d3e, side * 0.13, 0.52, 0);
    return {
      shoulder: new THREE.Vector3(side * 0.24, 1.48, 0),
      arm: box(officer, 0.12, 1, 0.13, 0x455843, 0, 0, 0),
      paddle: box(officer, 0.26, 0.34, 0.05, 0xffd360, 0, 0, 0),
      end: new THREE.Vector3(),
    };
  });
  const up = new THREE.Vector3(0, 1, 0);
  const direction = new THREE.Vector3();
  return (approach, time, panel, night) => {
    const signal = approach?.signal;
    const pose = signalArms(signal ?? 'low', time);
    arms.forEach(({ shoulder, arm, paddle, end }, index) => {
      end.copy(shoulder).add(direction.fromArray(pose[index]));
      arm.position.copy(shoulder).lerp(end, 0.5);
      arm.scale.y = direction.length();
      arm.quaternion.setFromUnitVectors(up, direction.normalize());
      paddle.position.copy(end);
      paddle.scale.set(night ? 0.23 : 1, night ? 1.35 : 1, 1);
      paddle.quaternion.copy(arm.quaternion);
    });
    if (panel && signal) paintPanel(panel, signal, arms, night);
  };
}

export function createLandingSignalPanel() {
  const panel = document.createElement('canvas');
  panel.width = 280;
  panel.height = 168;
  panel.setAttribute('role', 'img');
  panel.className = 'carrier-lso-panel';
  panel.style.cssText = 'position:fixed;top:clamp(58px,12vh,112px);right:12px;width:clamp(106px,15vw,154px);height:auto;border:1px solid #b2ae88;border-radius:5px;pointer-events:none;z-index:20';
  panel.hidden = true;
  document.body.append(panel);
  return panel;
}

function paintPanel(panel, signal, arms, night) {
  const ctx = panel.getContext('2d');
  const label = SIGNAL_LABELS[signal][document.documentElement.lang.startsWith('ko') ? 1 : 0];
  if (panel.getAttribute('aria-label') !== label) panel.setAttribute('aria-label', label);
  panel.hidden = false;
  ctx.fillStyle = '#172527';
  ctx.fillRect(0, 0, panel.width, panel.height);
  ctx.fillStyle = '#536049';
  ctx.fillRect(123, 62, 34, 66);
  ctx.fillStyle = '#e2bd97';
  ctx.beginPath();
  ctx.arc(140, 47, 12, 0, 2 * Math.PI);
  ctx.fill();
  for (const { shoulder, end } of arms) {
    const projectX = point => 140 + 105 * point.x / (2 - point.z);
    const projectY = point => 70 - 111 * (point.y - 1.48) / (2 - point.z);
    ctx.beginPath();
    ctx.moveTo(projectX(shoulder), projectY(shoulder));
    ctx.lineTo(projectX(end), projectY(end));
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#788361';
    ctx.stroke();
    ctx.fillStyle = '#ffd360';
    const width = night ? 6 : 20;
    ctx.fillRect(projectX(end) - width / 2, projectY(end) - 12, width, night ? 28 : 24);
  }
  ctx.fillStyle = signal === 'wave-off' ? '#ff9c70' : '#f6f1df';
  ctx.font = 'bold 19px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, 140, 151);
}
