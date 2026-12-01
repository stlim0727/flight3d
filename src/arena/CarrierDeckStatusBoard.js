import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';

const text = new Map([
  ['off', ['STANDBY', '#bac5cc']],
  ['approach', ['APPROACH', '#81daff']],
  ['touchdown', ['ON DECK', '#ffc567']],
  ['arrested', ['WIRE CAUGHT', '#83f7ac']],
]);

export const isDeckStatusBoardState = state => text.has(state);

export function mountCarrierDeckStatusBoard(root, deck) {
  const canvas = globalThis.document?.createElement('canvas');
  const context = canvas?.getContext('2d');
  const texture = context ? new CanvasTexture(canvas) : null;
  if (texture) {
    canvas.width = 512;
    canvas.height = 128;
    texture.colorSpace = SRGBColorSpace;
  }
  const material = new MeshBasicMaterial({ map: texture, toneMapped: false });
  const board = new Mesh(new PlaneGeometry(8, 2), material);
  board.name = 'CarrierDeckStatusBoard';
  board.position.set(-deck.widthM * 0.5 + 4, deck.heightM + 2.5, deck.lengthM * 0.5 - 4);
  root.add(board);

  function setState(state) {
    const [label, color] = text.get(state);
    if (!context) {
      material.color.set(color);
      return;
    }
    context.fillStyle = '#121c21';
    context.fillRect(0, 0, 512, 128);
    context.strokeStyle = color;
    context.lineWidth = 5;
    context.strokeRect(8, 8, 496, 112);
    context.fillStyle = color;
    context.font = 'bold 57px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, 256, 64);
    texture.needsUpdate = true;
  }

  setState('off');
  return {
    setState,
    setVisible(visible) { board.visible = visible; },
    dispose() {
      board.removeFromParent();
      board.geometry.dispose();
      material.dispose();
      texture?.dispose();
    },
  };
}
