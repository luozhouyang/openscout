import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

/**
 * Renders the Product Intelligence tray glyphs.
 *
 * The app icon is a dark rounded square; scaled to 16px it is a black blob in
 * the macOS menu bar, so the tray uses the silhouette instead: the brand ring
 * plus the three ascending bars. The glyph is drawn on an 8x supersampled grid
 * and box-filtered down, which is all the anti-aliasing a 16px icon needs.
 *
 * Run: node scripts/generate-tray-icons.mjs
 */

const OUT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'apps',
  'desktop',
  'resources',
  'tray',
);

const SUPERSAMPLE = 8;

/** Shapes are authored in a 16-unit box and scaled to the target size. */
const RING_CENTER = 5.2;
const RING_OUTER = 4.6;
const RING_INNER = 2.9;
const BASELINE = 13.6;
const BAR_WIDTH = 1.5;
const BAR_GAP = 0.5;
const BAR_LEFT = 10.0;
const BAR_TOPS = [9.1, 6.6, 4.1];

function insideGlyph(x, y, scale) {
  const cx = RING_CENTER * scale;
  const cy = RING_CENTER * scale;
  const dx = x - cx;
  const dy = y - cy;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance <= RING_OUTER * scale && distance >= RING_INNER * scale) {
    return true;
  }

  const baseline = BASELINE * scale;
  for (let index = 0; index < BAR_TOPS.length; index += 1) {
    const left = (BAR_LEFT + index * (BAR_WIDTH + BAR_GAP)) * scale;
    const right = left + BAR_WIDTH * scale;
    const top = BAR_TOPS[index] * scale;
    if (x >= left && x <= right && y >= top && y <= baseline) {
      return true;
    }
  }
  return false;
}

function renderGlyph(size, [red, green, blue]) {
  const scale = size / 16;
  const pixels = Buffer.alloc(size * size * 4);
  const grid = size * SUPERSAMPLE;

  for (let sy = 0; sy < grid; sy += 1) {
    for (let sx = 0; sx < grid; sx += 1) {
      const x = (sx + 0.5) / SUPERSAMPLE;
      const y = (sy + 0.5) / SUPERSAMPLE;
      if (!insideGlyph(x, y, scale)) {
        continue;
      }
      const px = Math.floor(sx / SUPERSAMPLE);
      const py = Math.floor(sy / SUPERSAMPLE);
      const offset = (py * size + px) * 4;
      const alpha = pixels[offset + 3] + Math.round(255 / (SUPERSAMPLE * SUPERSAMPLE));
      pixels[offset] = red;
      pixels[offset + 1] = green;
      pixels[offset + 2] = blue;
      pixels[offset + 3] = Math.min(255, alpha);
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // no interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** @type {[number, number, number]} */
const BLACK = [0, 0, 0];
/** @type {[number, number, number]} */
const WHITE = [255, 255, 255];

mkdirSync(OUT_DIR, { recursive: true });

/**
 * macOS gets a template image the system tints itself; Windows and Linux need
 * an explicit black (light panel) and white (dark panel) glyph.
 *
 * @type {Array<[name: string, size: number, colour: [number, number, number]]>}
 */
const outputs = [
  ['trayTemplate.png', 16, BLACK],
  ['trayTemplate@2x.png', 32, BLACK],
  ['tray-light.png', 32, BLACK],
  ['tray-dark.png', 32, WHITE],
];

for (const [name, size, colour] of outputs) {
  const path = join(OUT_DIR, name);
  writeFileSync(path, encodePng(size, renderGlyph(size, colour)));
  console.log(`wrote ${path} (${size}x${size})`);
}
