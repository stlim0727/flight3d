// Minimal 8-bit PNG encoder/decoder (grey, RGB, RGBA; no interlace, no palette)
// for packed data textures. Writes no gamma or colour-profile chunks, so a
// browser decodes the bytes unchanged.
import { deflateSync, inflateSync } from 'node:zlib';

const COLOR_TYPE = { 1: 0, 2: 4, 3: 2, 4: 6 };
const CHANNELS = { 0: 1, 4: 2, 2: 3, 6: 4 };

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

function filterRow(type, row, previous, bpp, out) {
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = previous ? previous[i] : 0;
    const c = previous && i >= bpp ? previous[i - bpp] : 0;
    const predictor = type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? paeth(a, b, c) : 0;
    out[i] = (row[i] - predictor) & 0xff;
  }
}

/** Encode `data` (rows top to bottom, `channels` bytes per pixel) as a PNG buffer. */
export function encodePng({ width, height, channels, data }) {
  const stride = width * channels;
  if (data.length !== stride * height) throw new Error('PNG data size does not match its dimensions');
  const raw = Buffer.alloc((stride + 1) * height);
  const candidate = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * stride, (y + 1) * stride);
    const previous = y ? data.subarray((y - 1) * stride, y * stride) : null;
    // Adaptive filter: the type with the smallest sum of absolute residuals.
    let best = 0, bestScore = Infinity;
    for (let type = 0; type < 5; type++) {
      filterRow(type, row, previous, channels, candidate);
      let score = 0;
      for (const value of candidate) score += value < 128 ? value : 256 - value;
      if (score < bestScore) { bestScore = score; best = type; }
    }
    raw[y * (stride + 1)] = best;
    filterRow(best, row, previous, channels, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = COLOR_TYPE[channels];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Decode a PNG written by `encodePng` (or any non-interlaced 8-bit grey/RGB/RGBA PNG). */
export function decodePng(buffer) {
  const bytes = Buffer.from(buffer);
  let offset = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  const chunks = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push(type);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('Only 8-bit non-interlaced PNGs are supported');
      channels = CHANNELS[data[9]];
      if (!channels) throw new Error(`Unsupported PNG colour type ${data[9]}`);
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[y * stride + i - channels] : 0;
      const b = y ? out[(y - 1) * stride + i] : 0;
      const c = y && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      const predictor = type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? paeth(a, b, c) : 0;
      out[y * stride + i] = (src[i] + predictor) & 0xff;
    }
  }
  return { width, height, channels, data: out, chunks };
}
