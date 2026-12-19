// Builds Smurfy's icons from the logo artwork. Run: npx electron scripts/brand-assets.cjs
//
// Input:  resources/brand/smurfy-logo-source.png (the original artwork, never modified)
// Output: resources/brand/smurfy-logo.png   cleaned, cropped, square, 1024 px
//         resources/icon.png                512 px, used for the window and Linux
//         resources/icon.ico                16 to 256 px, used for Windows and the installer
//         src/renderer/src/assets/logo.png  160 px, shown inside the app
//
// Cleaning: the source has faint specks left from background removal, and its shape is slightly
// see-through. Faint pixels are cleared, the shape is made solid, and any small islands are removed.
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'resources/brand/smurfy-logo-source.png');

const CLEAR_BELOW = 90; // alpha under this becomes fully transparent
const SOLID_FROM = 170; // alpha at or over this becomes fully opaque
const MIN_ISLAND = 0.002; // islands smaller than this share of the shape are removed
const MARGIN = 0.07; // empty border around the cropped shape, as a share of the side

function clean(bmp, width, height) {
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const a = bmp[i * 4 + 3];
    alpha[i] = a < CLEAR_BELOW ? 0 : a >= SOLID_FROM ? 255 : Math.round(((a - CLEAR_BELOW) / (SOLID_FROM - CLEAR_BELOW)) * 255);
  }
  // Label connected regions (4-neighbour flood fill) and keep only the large ones.
  const label = new Int32Array(width * height).fill(-1);
  const sizes = [];
  const stack = [];
  for (let start = 0; start < alpha.length; start++) {
    if (alpha[start] === 0 || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const p = stack.pop();
      size++;
      const x = p % width;
      const neighbours = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width];
      for (const n of neighbours) {
        if (n < 0 || n >= alpha.length || alpha[n] === 0 || label[n] !== -1) continue;
        label[n] = id;
        stack.push(n);
      }
    }
    sizes.push(size);
  }
  const total = sizes.reduce((a, b) => a + b, 0);
  const keep = sizes.map((s) => s >= total * MIN_ISLAND);
  let minX = width, minY = height, maxX = 0, maxY = 0;
  const out = Buffer.from(bmp);
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i] > 0 && keep[label[i]] ? alpha[i] : 0;
    out[i * 4 + 3] = a;
    if (a === 0) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 0;
      continue;
    }
    const x = i % width;
    const y = (i - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { out, box: { minX, minY, maxX, maxY }, removedIslands: keep.filter((k) => !k).length };
}

/** Copies the cropped shape into the middle of a transparent square with a margin. */
function squareCrop(bmp, width, box) {
  const w = box.maxX - box.minX + 1;
  const h = box.maxY - box.minY + 1;
  const side = Math.ceil(Math.max(w, h) / (1 - 2 * MARGIN));
  const out = Buffer.alloc(side * side * 4);
  const ox = Math.floor((side - w) / 2);
  const oy = Math.floor((side - h) / 2);
  for (let y = 0; y < h; y++) {
    const from = ((box.minY + y) * width + box.minX) * 4;
    bmp.copy(out, ((oy + y) * side + ox) * 4, from, from + w * 4);
  }
  return { out, side };
}

function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(source);
  if (img.isEmpty()) throw new Error(`Cannot read ${source}`);
  const { width, height } = img.getSize();
  const { out, box, removedIslands } = clean(img.toBitmap(), width, height);
  const { out: square, side } = squareCrop(out, width, box);
  const master = nativeImage.createFromBitmap(square, { width: side, height: side });
  const at = (size) => master.resize({ width: size, height: size, quality: 'best' }).toPNG();

  fs.writeFileSync(path.join(root, 'resources/brand/smurfy-logo.png'), at(1024));
  fs.writeFileSync(path.join(root, 'resources/icon.png'), at(512));
  fs.writeFileSync(path.join(root, 'resources/icon.ico'), ico([16, 20, 24, 32, 40, 48, 64, 128, 256].map((size) => ({ size, data: at(size) }))));
  fs.mkdirSync(path.join(root, 'src/renderer/src/assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/renderer/src/assets/logo.png'), at(160));
  console.log(JSON.stringify({ source: `${width}x${height}`, crop: box, square: side, removedIslands }));
  app.quit();
});
