import { buildPalette, oklabDist, rgbToHex, rgbToOklab } from './color';
import { MAX_PALETTE_COLORS, type ImageGuidanceData, type PaletteColor } from './types';

export interface RawImageData {
  width: number;
  height: number;
  /** Flat RGBA Uint8Array or Uint8ClampedArray of length width * height * 4 */
  data: Uint8Array | Uint8ClampedArray;
}

/**
 * Extract unique opaque colors from an RGBA pixel buffer (ordered by frequency desc).
 * Caps at maxColors if an image is anti-aliased/noisy by snapping rare pixels to top colors.
 */
export function extractPaletteFromImage(
  img: RawImageData,
  maxColors = MAX_PALETTE_COLORS,
  alphaThreshold = 128
): PaletteColor[] {
  const counts = new Map<string, number>();
  const { data, width, height } = img;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    if (data[off + 3] < alphaThreshold) continue;
    const hex = rgbToHex({ r: data[off], g: data[off + 1], b: data[off + 2] });
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  const sorted = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxColors)
    .map(([hex]) => hex);
  return buildPalette(sorted);
}

/**
 * Compute rich spatial color co-occurrence & shading-gradient evidence from an image
 * mapped onto a target palette.
 *
 * Combines:
 * 1. Ochiai / cosine boundary affinity (suppresses ubiquitous outline/background colors)
 * 2. Positive Normalized PMI (measures statistical over-representation of color borders)
 * 3. 3-pixel gradient sandwich support (A-B-C runs along rows/cols proving smooth shading)
 */
export function analyzeImageGuidance(
  img: RawImageData,
  palette: PaletteColor[],
  alphaThreshold = 128
): ImageGuidanceData {
  const n = palette.length;
  const { width, height, data } = img;

  // Build exact RGB lookup first, fall back to nearest OKLab if image has unmapped colors
  const exactMap = new Map<number, number>();
  for (const c of palette) {
    const key = (c.rgb.r << 16) | (c.rgb.g << 8) | c.rgb.b;
    exactMap.set(key, c.id);
  }
  const nearestCache = new Map<number, number>();

  const idxGrid = new Int16Array(width * height);
  const pixelCounts = new Array<number>(n).fill(0);

  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    if (data[off + 3] < alphaThreshold) {
      idxGrid[i] = -1;
      continue;
    }
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    const key = (r << 16) | (g << 8) | b;
    let cid = exactMap.get(key);
    if (cid === undefined) {
      cid = nearestCache.get(key);
      if (cid === undefined) {
        const lab = rgbToOklab({ r, g, b });
        let bestId = 0;
        let bestD = Infinity;
        for (let k = 0; k < n; k++) {
          const d = oklabDist(lab, palette[k].oklab);
          if (d < bestD) {
            bestD = d;
            bestId = k;
          }
        }
        cid = bestId;
        nearestCache.set(key, cid);
      }
    }
    idxGrid[i] = cid;
    pixelCounts[cid]++;
  }

  const adjCounts = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const gradientSupport = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  const addAdj = (a: number, b: number, w: number) => {
    if (a < 0 || b < 0 || a === b) return;
    adjCounts[a][b] += w;
    adjCounts[b][a] += w;
  };

  // Count 4-connected (weight 1.0) and diagonal 8-connected (weight 0.35) borders
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const c = idxGrid[row + x];
      if (c < 0) continue;
      if (x + 1 < width) addAdj(c, idxGrid[row + x + 1], 1.0);
      if (y + 1 < height) addAdj(c, idxGrid[row + width + x], 1.0);
      if (x + 1 < width && y + 1 < height) addAdj(c, idxGrid[row + width + x + 1], 0.35);
      if (x > 0 && y + 1 < height) addAdj(c, idxGrid[row + width + x - 1], 0.35);
    }
  }

  // Count 3-step run-length compressed shading transitions A -> B -> C (monotonic luminance)
  // Using run-length compression catches ramps even when bands are 2-8 pixels wide!
  const scanLine = (getColor: (t: number) => number, len: number) => {
    const runs: number[] = [];
    let prev = -2;
    for (let t = 0; t < len; t++) {
      const c = getColor(t);
      if (c !== prev) {
        runs.push(c);
        prev = c;
      }
    }
    for (let i = 0; i + 2 < runs.length; i++) {
      const a = runs[i];
      const b = runs[i + 1];
      const c = runs[i + 2];
      if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) continue;
      const la = palette[a].oklab.L;
      const lb = palette[b].oklab.L;
      const lc = palette[c].oklab.L;
      // Strictly monotonic luminance transition across 3 adjacent bands = strong ramp evidence!
      if ((la < lb && lb < lc) || (la > lb && lb > lc)) {
        gradientSupport[a][b] += 1;
        gradientSupport[b][a] += 1;
        gradientSupport[b][c] += 1;
        gradientSupport[c][b] += 1;
      }
    }
  };

  for (let y = 0; y < height; y++) {
    const row = y * width;
    scanLine((x) => idxGrid[row + x], width);
  }
  for (let x = 0; x < width; x++) {
    scanLine((y) => idxGrid[y * width + x], height);
  }

  // Boundary degree per color & total border contacts
  const borderDeg = new Array<number>(n).fill(0);
  let totalBorders = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += adjCounts[i][j];
    borderDeg[i] = s;
    totalBorders += s;
  }

  const ochiai = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const npmi = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const affinity = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  let maxGrad = 1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (gradientSupport[i][j] > maxGrad) maxGrad = gradientSupport[i][j];
    }
  }

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const w = adjCounts[i][j];
      if (w <= 0 || borderDeg[i] <= 0 || borderDeg[j] <= 0 || totalBorders <= 0) continue;

      const och = w / Math.sqrt(borderDeg[i] * borderDeg[j]);
      ochiai[i][j] = ochiai[j][i] = Math.min(1, och);

      // Symmetric PMI normalized to [0, 1]
      const pxy = (2 * w) / totalBorders;
      const px = borderDeg[i] / totalBorders;
      const py = borderDeg[j] / totalBorders;
      const rawPmi = Math.log(pxy / (px * py));
      const norm = -Math.log(pxy);
      const valNpmi = norm > 1e-9 ? Math.max(0, Math.min(1, rawPmi / norm)) : 0;
      npmi[i][j] = npmi[j][i] = valNpmi;

      // Normalized gradient sandwich bonus (log-scaled so minor sprites still register)
      const gradScore =
        gradientSupport[i][j] > 0
          ? Math.log1p(gradientSupport[i][j]) / Math.log1p(maxGrad)
          : 0;

      // Conditional coverage: if almost all borders of a rare shade touch its ramp neighbor
      const condMax = Math.max(w / borderDeg[i], w / borderDeg[j]);

      const combined = Math.min(
        1,
        0.4 * Math.sqrt(och) + 0.25 * valNpmi + 0.2 * gradScore + 0.15 * condMax
      );
      affinity[i][j] = affinity[j][i] = combined;
    }
  }

  return {
    width,
    height,
    pixelCounts,
    adjCounts,
    ochiai,
    npmi,
    gradientSupport,
    affinity,
  };
}
