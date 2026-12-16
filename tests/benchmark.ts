import * as fs from 'node:fs';
import * as path from 'node:path';
import { PNG } from 'pngjs';
import {
  PRESET_PALETTES,
  generateSyntheticSweetie16Scene,
  renderLayoutToBitmap,
  runPaletteRampPipeline,
  type RenderedBitmap,
} from '../src/core/index';

function savePng(
  filePath: string,
  width: number,
  height: number,
  data: Uint8Array | Uint8ClampedArray
): void {
  const png = new PNG({ width, height });
  png.data = Buffer.from(data);
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

function blit(
  dst: Uint8Array,
  dstW: number,
  dstH: number,
  src: RenderedBitmap,
  ox: number,
  oy: number
): void {
  for (let y = 0; y < src.height; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= dstH) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= dstW) continue;
      const so = (y * src.width + x) * 4;
      const doff = (dy * dstW + dx) * 4;
      dst[doff] = src.data[so];
      dst[doff + 1] = src.data[so + 1];
      dst[doff + 2] = src.data[so + 2];
      dst[doff + 3] = src.data[so + 3];
    }
  }
}

const outDir = path.resolve('output/bench');
fs.mkdirSync(outDir, { recursive: true });

interface Item {
  label: string;
  bmp: RenderedBitmap;
  summary: string;
}

const items: Item[] = [];

for (const preset of PRESET_PALETTES) {
  const res = runPaletteRampPipeline({ palette: preset.colors });
  const m = res.bestLayout.metrics;
  const bmp = renderLayoutToBitmap(res.bestLayout, res.colors, {
    cellSize: 16,
    borderWidth: 2,
    padding: 10,
    backgroundColor: '#66676e',
  });
  savePng(path.join(outDir, `${preset.id}.png`), bmp.width, bmp.height, bmp.data);
  const summary = `${preset.id.padEnd(12)} N=${String(res.colors.length).padStart(2)} E=${String(res.graph.edges.length).padStart(2)} strat=${res.bestLayout.strategy.padEnd(17)} ${m.width}x${m.height} stretch=${m.stretchCells} bridge=${m.bridgeCount} falseTouch=${m.falseTouches} miss=${m.missingEdges} lum=${Math.round(m.luminanceScore * 100)}% E=${m.totalEnergy.toFixed(1)}`;
  console.log(summary);
  items.push({ label: preset.name, bmp, summary });
}

// Image-guided test on Sweetie 16 synthetic scene
const scene = generateSyntheticSweetie16Scene();
savePng(path.join(outDir, 'sweetie16-scene.png'), scene.width, scene.height, scene.data);
const sweetiePal = PRESET_PALETTES.find((p) => p.id === 'sweetie16')!.colors;
const guidedRes = runPaletteRampPipeline({ palette: sweetiePal, image: scene });
const gm = guidedRes.bestLayout.metrics;
const guidedBmp = renderLayoutToBitmap(guidedRes.bestLayout, guidedRes.colors, {
  cellSize: 16,
  borderWidth: 2,
  padding: 10,
  backgroundColor: '#66676e',
});
savePng(path.join(outDir, 'sweetie16-guided.png'), guidedBmp.width, guidedBmp.height, guidedBmp.data);
console.log(
  `${'sweetie16+img'.padEnd(12)} N=16 E=${String(guidedRes.graph.edges.length).padStart(2)} strat=${guidedRes.bestLayout.strategy.padEnd(17)} ${gm.width}x${gm.height} stretch=${gm.stretchCells} bridge=${gm.bridgeCount} falseTouch=${gm.falseTouches} miss=${gm.missingEdges} lum=${Math.round(gm.luminanceScore * 100)}% E=${gm.totalEnergy.toFixed(1)}`
);
items.push({ label: 'Sweetie 16 (Image-Guided)', bmp: guidedBmp, summary: 'guided' });

// Pack all items into a clean contact sheet (2 rows of 5) on #66676e background
const cols = 5;
const rows = Math.ceil(items.length / cols);
const pad = 16;
const colW = new Array<number>(cols).fill(0);
const rowH = new Array<number>(rows).fill(0);

items.forEach((it, idx) => {
  const c = idx % cols;
  const r = Math.floor(idx / cols);
  colW[c] = Math.max(colW[c], it.bmp.width);
  rowH[r] = Math.max(rowH[r], it.bmp.height);
});

const sheetW = colW.reduce((a, b) => a + b, 0) + pad * (cols + 1);
const sheetH = rowH.reduce((a, b) => a + b, 0) + pad * (rows + 1);
const sheet = new Uint8Array(sheetW * sheetH * 4);
for (let i = 0; i < sheetW * sheetH; i++) {
  sheet[i * 4] = 0x66;
  sheet[i * 4 + 1] = 0x67;
  sheet[i * 4 + 2] = 0x6e;
  sheet[i * 4 + 3] = 255;
}

items.forEach((it, idx) => {
  const c = idx % cols;
  const r = Math.floor(idx / cols);
  let ox = pad;
  for (let i = 0; i < c; i++) ox += colW[i] + pad;
  let oy = pad;
  for (let i = 0; i < r; i++) oy += rowH[i] + pad;
  // Center inside cell slot
  ox += Math.floor((colW[c] - it.bmp.width) / 2);
  oy += Math.floor((rowH[r] - it.bmp.height) / 2);
  blit(sheet, sheetW, sheetH, it.bmp, ox, oy);
});

const sheetPath = path.join(outDir, 'contact-sheet.png');
savePng(sheetPath, sheetW, sheetH, sheet);
console.log(`\nSaved contact sheet: ${sheetPath} (${sheetW}x${sheetH})`);
