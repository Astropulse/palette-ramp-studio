import { ciede2000, hueDiffDeg, oklabDist, signedHueDelta } from './color';
import {
  DEFAULT_GRAPH_OPTIONS,
  type GraphOptions,
  type ImageGuidanceData,
  type OKLab,
  type PaletteColor,
} from './types';

export interface PrimaryRamp {
  id: number;
  /** Strictly ordered darkest -> lightest (ascending OKLab L) */
  colorIds: number[];
  /** Average OKLCH hue in degrees [0..360), or -1 if neutral */
  meanHue: number;
  meanChroma: number;
  isNeutral: boolean;
}

export interface SideBranch {
  /** Color id on an existing PrimaryRamp that this short branch attaches to */
  parentColorId: number;
  parentRampId: number;
  /** Ordered outward from parent (length 1..3) */
  colorIds: number[];
}

export interface RampLink {
  fromRamp: number;
  fromColor: number;
  toRamp: number;
  toColor: number;
  role: 'highlight' | 'shadow' | 'bridge';
  cost: number;
  imageAffinity: number;
}

export interface DualBandStructure {
  /** Universal neutral/extreme spine (darkest -> lightest, e.g. black -> plum -> gray -> cream) */
  spine: number[];
  /** Upper/light chromatic band ordered smoothly by hue around the wheel */
  lightBand: number[];
  /** Lower/dark chromatic band ordered smoothly by hue around the wheel */
  darkBand: number[];
}

export interface RampDecomposition {
  colors: PaletteColor[];
  /** Main monotonic shading ramps (dark -> light) */
  ramps: PrimaryRamp[];
  /** Short 1-3 color accent branches attached to a primary ramp */
  sideBranches: SideBranch[];
  /** Intentional inter-ramp connections (shared highlights, shadows, or clean bridges) */
  links: RampLink[];
  /** If true, the palette is a clean closed chromatic loop (like Chart #2) */
  pureCycle?: number[];
  /** Present when palette is a quantized dual-lightness-band palette (like Vinik 24 / SGB RPG palettes) */
  dualBand?: DualBandStructure;
  /** Median nearest-neighbor perceptual step */
  medianStep: number;
}

/**
 * Check if a color is an extreme dark shadow or bright highlight (or neutral anchor)
 * that artists legitimately repeat for 1-3 cells to cap/join adjacent ramps.
 * Saturated midtones NEVER qualify!
 */
export function isStretchableAnchor(color: PaletteColor): boolean {
  const L = color.oklab.L;
  const C = color.oklch.C;
  if (L <= 0.25) return true; // deep shadow / outline
  if (L >= 0.87) return true; // pure white / cream / bright yellow highlight
  if (C <= 0.032 && (L <= 0.34 || L >= 0.78)) return true; // near-extreme neutral
  return false;
}

/**
 * Evaluate the perceptual + pixel-art shading cost of stepping UP in lightness from `dark` -> `light`.
 * Lower = cleaner, more usable pixel art shading step.
 */
export function shadingStepCost(
  dark: PaletteColor,
  light: PaletteColor,
  opts: GraphOptions,
  imageGuidance?: ImageGuidanceData
): number {
  const dL = light.oklab.L - dark.oklab.L;
  const okD = oklabDist(dark.oklab, light.oklab, 1.0);
  const de00 = ciede2000(dark.cielab, light.cielab) / 100;
  let cost = 0.65 * okD + 0.35 * de00;

  const minC = Math.min(dark.oklch.C, light.oklch.C);
  const maxC = Math.max(dark.oklch.C, light.oklch.C);

  // Separate neutral/low-chroma grays & slates from vivid chromatic colors (except at very dark/light extremes!)
  const darkIsMuted = dark.oklch.C < 0.058;
  const lightIsMuted = light.oklch.C < 0.058;
  const dC = Math.abs(light.oklch.C - dark.oklch.C);
  if (darkIsMuted !== lightIsMuted && maxC > 0.09) {
    const mutedColor = darkIsMuted ? dark : light;
    const isExtreme = mutedColor.oklab.L < 0.22 || mutedColor.oklab.L > 0.88;
    if (!isExtreme) {
      cost += 0.22 + dC * 1.4;
    }
  } else if (dC > 0.075 && dark.oklab.L > 0.22 && light.oklab.L < 0.88) {
    // Penalize abrupt saturation jumps between midtones (e.g. vivid red <-> muted skin tan)
    cost += (dC - 0.075) * 1.15;
  }

  // Chromatic hue coherence & natural warm-highlight / cool-shadow hue shifting
  if (minC >= 0.038) {
    const dH = hueDiffDeg(dark.oklch.h, light.oklch.h);
    const warmTarget = 95; // OKLCH yellow
    const distDark = hueDiffDeg(dark.oklch.h, warmTarget);
    const distLight = hueDiffDeg(light.oklch.h, warmTarget);
    const shiftsWarmer = dL > 0.02 && distLight < distDark - 3;

    if (dH <= 38 || (shiftsWarmer && dH <= 58)) {
      if (opts.hueShiftPrior > 0 && shiftsWarmer) {
        cost *= 1 - 0.16 * opts.hueShiftPrior; // natural warm-up highlight shift (e.g. teal->green, plum->red)!
      } else if (opts.hueShiftPrior > 0 && dH <= 14) {
        cost *= 1 - 0.08 * opts.hueShiftPrior; // clean monochromatic step
      }
    } else if (dH <= 68) {
      cost *= 1 + 0.5 * ((dH - 38) / 30);
    } else {
      // Strong penalty for abrupt cross-hue jumps (e.g., green -> red or blue -> orange)
      cost *= 1.7 + 2.4 * ((dH - 68) / 112);
    }
  }

  // Shading slope discipline: a real shading step moves meaningfully UP in lightness, not sideways!
  const slope = okD > 1e-6 ? dL / okD : 0;
  if (slope < 0.52) {
    cost += (0.52 - slope) * 0.45;
  }

  // Image guidance: boost artist-observed shading borders & penalize never-touching pairs
  if (imageGuidance && opts.imageWeight > 0) {
    const aff = imageGuidance.affinity[dark.id]?.[light.id] ?? 0;
    const usedD = (imageGuidance.pixelCounts[dark.id] ?? 0) > 0;
    const usedL = (imageGuidance.pixelCounts[light.id] ?? 0) > 0;
    if (aff > 0) {
      cost *= 1 - 0.72 * opts.imageWeight * aff;
    } else if (usedD && usedL) {
      cost *= 1 + 0.85 * opts.imageWeight;
    }
  }

  return cost;
}

/**
 * Exact Gabriel sphere test in OKLab: true if w lies strictly inside the diametral sphere of (u, v).
 */
function isInGabrielSphere(u: OKLab, v: OKLab, w: OKLab): boolean {
  const mL = (u.L + v.L) * 0.5;
  const ma = (u.a + v.a) * 0.5;
  const mb = (u.b + v.b) * 0.5;
  const r2 = ((u.L - v.L) ** 2 + (u.a - v.a) ** 2 + (u.b - v.b) ** 2) * 0.25 - 1e-10;
  const d2 = (w.L - mL) ** 2 + (w.a - ma) ** 2 + (w.b - mb) ** 2;
  return d2 < r2;
}

function oklabCosine(a: OKLab, b: OKLab, c: OKLab): number {
  const v1L = b.L - a.L,
    v1a = b.a - a.a,
    v1b = b.b - a.b;
  const v2L = c.L - b.L,
    v2a = c.a - b.a,
    v2b = c.b - b.b;
  const m1 = Math.hypot(v1L, v1a, v1b);
  const m2 = Math.hypot(v2L, v2a, v2b);
  if (m1 < 1e-8 || m2 < 1e-8) return 0;
  return (v1L * v2L + v1a * v2a + v1b * v2b) / (m1 * m2);
}

function computeRampStats(id: number, colorIds: number[], colors: PaletteColor[]): PrimaryRamp {
  let sumA = 0;
  let sumB = 0;
  let sumC = 0;
  let chromCount = 0;
  for (const cid of colorIds) {
    const c = colors[cid];
    sumC += c.oklch.C;
    if (c.oklch.C >= 0.03) {
      sumA += c.oklab.a;
      sumB += c.oklab.b;
      chromCount++;
    }
  }
  const meanChroma = colorIds.length > 0 ? sumC / colorIds.length : 0;
  const isNeutral = meanChroma < 0.042 || chromCount === 0;
  let meanHue = -1;
  if (!isNeutral) {
    meanHue = (Math.atan2(sumB, sumA) * 180) / Math.PI;
    if (meanHue < 0) meanHue += 360;
  }
  return { id, colorIds, meanHue, meanChroma, isNeutral };
}

/**
 * Detect whether a small palette (6..16 colors) is inherently a single closed chromatic color wheel
 * (like Chart #2 in the reference image or Chromatic Loop 12), rather than parallel vertical ramps.
 */
function detectPureChromaticCycle(
  colors: PaletteColor[],
  medianNN: number,
  imageGuidance?: ImageGuidanceData
): number[] | undefined {
  const n = colors.length;
  if (n < 6 || n > 16 || imageGuidance) return undefined;

  // Almost all colors must be clearly chromatic (no neutral gray spine)
  const chromCount = colors.filter((c) => c.oklch.C >= 0.055).length;
  if (chromCount < Math.ceil(n * 0.85)) return undefined;

  // Sort by hue around the circle and check if consecutive steps are uniform & smooth!
  const byHue = [...colors].sort((a, b) => a.oklch.h - b.oklch.h);
  const stepDists: number[] = [];
  let maxHueGap = 0;
  for (let i = 0; i < n; i++) {
    const a = byHue[i];
    const b = byHue[(i + 1) % n];
    stepDists.push(oklabDist(a.oklab, b.oklab));
    const dh = hueDiffDeg(a.oklch.h, b.oklch.h);
    if (dh > maxHueGap) maxHueGap = dh;
  }
  const maxStep = Math.max(...stepDists);
  const avgStep = stepDists.reduce((s, v) => s + v, 0) / n;

  // True hue ring covers the wheel evenly (no huge gap > 72°, steps close to medianNN)
  if (maxHueGap <= 72 && maxStep <= Math.max(medianNN * 2.15, avgStep * 1.85)) {
    return byHue.map((c) => c.id);
  }
  return undefined;
}

/**
 * Detect a quantized Dual-Band Chromatic Palette (such as Vinik 24 or Super Game Boy RPG palettes),
 * where most colors cluster tightly onto two flat midtone lightness tiers (a Light Hue Band and a
 * Dark Hue Band) sharing a small set of universal highlight/shadow/neutral anchors.
 */
function detectDualBandStructure(
  colors: PaletteColor[],
  imageGuidance?: ImageGuidanceData
): DualBandStructure | undefined {
  const n = colors.length;
  if (n < 14 || n > 36 || imageGuidance) return undefined;

  // Find two tight lightness clusters using 1D sliding window of width 0.08 in OKLab L
  const sortedByL = [...colors].sort((a, b) => a.oklab.L - b.oklab.L);
  const windowW = 0.085;

  const findBestCluster = (exclude: Set<number>): PaletteColor[] => {
    let best: PaletteColor[] = [];
    for (let i = 0; i < sortedByL.length; i++) {
      if (exclude.has(sortedByL[i].id)) continue;
      const lo = sortedByL[i].oklab.L;
      const grp: PaletteColor[] = [];
      for (let j = i; j < sortedByL.length; j++) {
        if (exclude.has(sortedByL[j].id)) continue;
        if (sortedByL[j].oklab.L - lo <= windowW) grp.push(sortedByL[j]);
        else break;
      }
      if (grp.length > best.length) best = grp;
    }
    return best;
  };

  const c1 = findBestCluster(new Set());
  if (c1.length < Math.ceil(n * 0.30)) return undefined;
  const c1Set = new Set(c1.map((c) => c.id));
  const c2 = findBestCluster(c1Set);
  if (c2.length < Math.ceil(n * 0.28)) return undefined;

  // Must cover >= 68% of the palette on just two flat lightness bands, separated clearly in L!
  if (c1.length + c2.length < Math.ceil(n * 0.68)) return undefined;
  const meanL1 = c1.reduce((s, c) => s + c.oklab.L, 0) / c1.length;
  const meanL2 = c2.reduce((s, c) => s + c.oklab.L, 0) / c2.length;
  if (Math.abs(meanL1 - meanL2) < 0.11) return undefined;

  const [darkRaw, lightRaw] = meanL1 < meanL2 ? [c1, c2] : [c2, c1];
  const bandSet = new Set<number>([...darkRaw.map((c) => c.id), ...lightRaw.map((c) => c.id)]);

  // Pull pure neutrals out of the bands into the neutral anchor spine if we have dark/light anchors
  const extras = colors.filter((c) => !bandSet.has(c.id));
  const spineColors: PaletteColor[] = [...extras];

  const lightBandColors: PaletteColor[] = [];
  const darkBandColors: PaletteColor[] = [];

  // Keep at most 1 neutral per band in the spine (lowest chroma in each band) so spine bridges both bands!
  const lightestNeutral = [...lightRaw].sort((a, b) => a.oklch.C - b.oklch.C)[0];
  const darkestNeutral = [...darkRaw].sort((a, b) => a.oklch.C - b.oklch.C)[0];

  for (const c of lightRaw) {
    if (lightestNeutral && c.id === lightestNeutral.id && c.oklch.C < 0.032) {
      spineColors.push(c);
    } else {
      lightBandColors.push(c);
    }
  }
  for (const c of darkRaw) {
    if (darkestNeutral && c.id === darkestNeutral.id && c.oklch.C < 0.032) {
      spineColors.push(c);
    } else {
      darkBandColors.push(c);
    }
  }

  if (lightBandColors.length < 4 || darkBandColors.length < 4) return undefined;

  spineColors.sort((a, b) => a.oklab.L - b.oklab.L);
  // Order both chromatic bands smoothly around the hue wheel (starting at warm red/pink ~15° so warm & cool separate cleanly!)
  const hueOrder = (c: PaletteColor) => (c.oklch.h - 15 + 360) % 360;
  lightBandColors.sort((a, b) => hueOrder(a) - hueOrder(b));
  darkBandColors.sort((a, b) => hueOrder(a) - hueOrder(b));

  return {
    spine: spineColors.map((c) => c.id),
    lightBand: lightBandColors.map((c) => c.id),
    darkBand: darkBandColors.map((c) => c.id),
  };
}

/**
 * Stage 1 (Ramp-First):
 * Decompose ANY palette (optionally guided by an image) into:
 * 1. Coherent, strictly luminance-monotonic, hue-consistent Primary Shading Ramps
 * 2. Short 1-2 color Side Branches (for isolated accent colors)
 * 3. Intentional, artist-grade Inter-Ramp Links (shared highlights, shadows, or smooth bridges)
 */
export function decomposeIntoRamps(
  colors: PaletteColor[],
  partialOpts: Partial<GraphOptions> = {},
  imageGuidance?: ImageGuidanceData
): RampDecomposition {
  const opts: GraphOptions = { ...DEFAULT_GRAPH_OPTIONS, ...partialOpts };
  const n = colors.length;

  if (n === 0) {
    return { colors, ramps: [], sideBranches: [], links: [], medianStep: 0 };
  }
  if (n === 1) {
    return {
      colors,
      ramps: [computeRampStats(0, [0], colors)],
      sideBranches: [],
      links: [],
      medianStep: 0,
    };
  }

  // Precompute pairwise OKLab & shading step costs
  const pairDist: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const upCost: number[][] = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  const nnDists: number[] = [];

  for (let i = 0; i < n; i++) {
    let bestNN = Infinity;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = oklabDist(colors[i].oklab, colors[j].oklab);
      pairDist[i][j] = d;
      if (d < bestNN) bestNN = d;
      if (colors[j].oklab.L > colors[i].oklab.L + 0.008) {
        upCost[i][j] = shadingStepCost(colors[i], colors[j], opts, imageGuidance);
      }
    }
    nnDists.push(bestNN);
  }
  nnDists.sort((a, b) => a - b);
  const medianStep = nnDists[Math.floor(nnDists.length * 0.5)] || 0.15;

  // Check for pure closed chromatic loop first (e.g. Chromatic Loop 12)
  const pureCycle = detectPureChromaticCycle(colors, medianStep, imageGuidance);
  if (pureCycle) {
    return {
      colors,
      ramps: [computeRampStats(0, pureCycle, colors)],
      sideBranches: [],
      links: [],
      pureCycle,
      medianStep,
    };
  }

  // Check for quantized Dual-Band Chromatic Palette (e.g. Vinik 24 / Super Game Boy palettes)
  const dualBand = detectDualBandStructure(colors, imageGuidance);

  const assigned = new Set<number>();
  const rawRamps: number[][] = [];

  // Adaptive max step threshold & minimum lightness step calibrated to palette contrast range
  const lVals = colors.map((c) => c.oklab.L).sort((a, b) => a - b);
  const lSpan = Math.max(0.25, lVals[lVals.length - 1] - lVals[0]);
  const maxRampStep = Math.max(0.27, Math.min(0.44, medianStep * 2.75));
  const minStepDL = Math.min(0.038, Math.max(0.018, (lSpan / Math.max(8, n * 0.9)) * 0.85));

  // Helper: extract the single best trajectory-smooth monotonic ramp from `pool` (sorted by L asc)
  const peelBestRamp = (pool: number[], relaxed = false): number[] => {
    const m = pool.length;
    if (m === 0) return [];
    if (m === 1) return [pool[0]];

    const stepCap = relaxed ? maxRampStep * 1.28 : maxRampStep;
    const minSlope = relaxed ? 0.25 : 0.42;
    const minDL = relaxed ? 0.008 : minStepDL;

    // Build valid directed edges within `pool` (strictly ascending L)
    const outEdges: Array<Array<{ toIdx: number; cost: number; dL: number }>> = Array.from(
      { length: m },
      () => []
    );

    for (let i = 0; i < m; i++) {
      const u = pool[i];
      for (let j = i + 1; j < m; j++) {
        const v = pool[j];
        const dL = colors[v].oklab.L - colors[u].oklab.L;
        const okD = pairDist[u][v];
        const strongImg =
          imageGuidance && opts.imageWeight > 0.35 && (imageGuidance.affinity[u]?.[v] ?? 0) >= 0.5;

        if (!strongImg && dL < minDL) continue;
        if (dL < 0.006) continue;
        // Require genuine vertical shading progression (relaxed slightly on Pass 2 for flat-contrast palettes)
        if (!strongImg && okD > 1e-6 && dL / okD < minSlope) continue;

        const c = upCost[u][v];
        if (c > stepCap) continue;

        // Avoid huge lightness cliffs inside one ramp if shorter steps exist
        if (!relaxed && dL > 0.38 && c > medianStep * 1.9) continue;

        // Reject shortcuts that skip over an unassigned intermediate color in OKLab
        if (!strongImg) {
          let blocked = false;
          for (let k = i + 1; k < j; k++) {
            const w = pool[k];
            if (isInGabrielSphere(colors[u].oklab, colors[v].oklab, colors[w].oklab)) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
        }

        outEdges[i].push({ toIdx: j, cost: c, dL });
      }
    }

    // 2nd-order DP over (prevIdx, curIdx) so we score 3-point trajectory smoothness!
    const dp = new Map<number, { score: number; prev: number }>();
    const key = (a: number, b: number) => a * m + b;

    let bestScore = -Infinity;
    let bestEndA = -1;
    let bestEndB = -1;

    // Initialize 2-node paths
    for (let i = 0; i < m; i++) {
      for (const e of outEdges[i]) {
        const sc = 0.85 - e.cost * 2.5;
        dp.set(key(i, e.toIdx), { score: sc, prev: -1 });
        if (sc > bestScore) {
          bestScore = sc;
          bestEndA = i;
          bestEndB = e.toIdx;
        }
      }
    }

    // Extend paths in topological order (ascending L)
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < j; i++) {
        const curState = dp.get(key(i, j));
        if (!curState) continue;

        const u = pool[i];
        const v = pool[j];
        const dL1 = colors[v].oklab.L - colors[u].oklab.L;
        const dC1 = colors[v].oklch.C - colors[u].oklch.C;
        const hDelta1 =
          colors[u].oklch.C >= 0.04 && colors[v].oklch.C >= 0.04
            ? signedHueDelta(colors[u].oklch.h, colors[v].oklch.h)
            : 0;

        for (const e of outEdges[j]) {
          const w = pool[e.toIdx];
          const cos = oklabCosine(colors[u].oklab, colors[v].oklab, colors[w].oklab);
          // Reject sharp turns in OKLab space!
          if (cos < (relaxed ? -0.05 : 0.12)) continue;

          // Forbid vivid -> muted -> vivid chroma dip oscillation!
          const dC2 = colors[w].oklch.C - colors[v].oklch.C;
          if (dC1 < -0.05 && dC2 > 0.05) continue;

          // Penalize hue whiplash (e.g. shifting +30° then -30° mid-ramp)
          let huePen = 0;
          if (colors[v].oklch.C >= 0.045 && colors[w].oklch.C >= 0.045 && Math.abs(hDelta1) > 12) {
            const hDelta2 = signedHueDelta(colors[v].oklch.h, colors[w].oklch.h);
            if (Math.abs(hDelta2) > 12 && Math.sign(hDelta1) !== Math.sign(hDelta2)) {
              huePen = 0.55;
            }
          }

          // Reward uniform lightness stepping & smooth trajectory
          const stepDiff = Math.abs(e.dL - dL1);
          const stepScore =
            0.76 - e.cost * 2.7 + cos * 0.42 - huePen - stepDiff * 0.85;
          const nextScore = curState.score + stepScore;
          const nk = key(j, e.toIdx);
          const existing = dp.get(nk);
          if (!existing || nextScore > existing.score) {
            dp.set(nk, { score: nextScore, prev: i });
            if (nextScore > bestScore) {
              bestScore = nextScore;
              bestEndA = j;
              bestEndB = e.toIdx;
            }
          }
        }
      }
    }

    if (bestEndA === -1) return [pool[0]];

    const rev: number[] = [pool[bestEndB], pool[bestEndA]];
    let a = bestEndA;
    let b = bestEndB;
    while (true) {
      const st = dp.get(key(a, b));
      if (!st || st.prev === -1) break;
      rev.push(pool[st.prev]);
      b = a;
      a = st.prev;
    }
    rev.reverse();
    return rev;
  };

  // Step 1: If the palette has a dedicated neutral/cool-slate gray ramp (>= 3 low-chroma colors), extract it FIRST!
  const neutralIds = colors
    .filter((c) => c.oklch.C < 0.056 || (c.oklch.C < 0.068 && c.oklab.L < 0.44))
    .sort((a, b) => a.oklab.L - b.oklab.L)
    .map((c) => c.id);

  if (neutralIds.length >= 3) {
    const neutralRamp = peelBestRamp(neutralIds, false);
    if (neutralRamp.length >= 3) {
      rawRamps.push(neutralRamp);
      for (const id of neutralRamp) assigned.add(id);
    }
  }

  // Step 2a: Strict peeling pass for crisp high-craft monotonic ramps
  while (assigned.size < n) {
    const pool = colors
      .filter((c) => !assigned.has(c.id))
      .sort((a, b) => a.oklab.L - b.oklab.L)
      .map((c) => c.id);
    if (pool.length === 0) break;

    const ramp = peelBestRamp(pool, false);
    if (ramp.length < 2) break;
    rawRamps.push(ramp);
    for (const id of ramp) assigned.add(id);
  }

  // Step 2b: Relaxed peeling pass over remaining colors so muted/flat-contrast palettes (like Vinik 24)
  // still form real, solid multi-color ramps instead of shattering into singletons!
  while (assigned.size < n) {
    const pool = colors
      .filter((c) => !assigned.has(c.id))
      .sort((a, b) => a.oklab.L - b.oklab.L)
      .map((c) => c.id);
    if (pool.length < 2) break;

    const ramp = peelBestRamp(pool, true);
    if (ramp.length < 2) break;
    rawRamps.push(ramp);
    for (const id of ramp) assigned.add(id);
  }

  // Step 2c: Merge short 2-color fragments that cleanly extend another ramp into solid 4-6 color ramps!
  if (rawRamps.length >= 4) {
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      let bestPair: { i: number; j: number; appendToEnd: boolean; cost: number } | null = null;

      for (let i = 0; i < rawRamps.length; i++) {
        for (let j = i + 1; j < rawRamps.length; j++) {
          const minLen = Math.min(rawRamps[i].length, rawRamps[j].length);
          const sumLen = rawRamps[i].length + rawRamps[j].length;
          // Only merge when at least one side is a short fragment (<= 2) or palette fragmented badly (avg < 3)
          const avgLen = rawRamps.reduce((s, r) => s + r.length, 0) / rawRamps.length;
          if (minLen > 2 && avgLen >= 3.0) continue;
          if (sumLen > 6) continue;

          const ri = rawRamps[i];
          const rj = rawRamps[j];
          const combos: Array<{ endA: number; endB: number; appendToEnd: boolean }> = [
            { endA: ri[ri.length - 1], endB: rj[0], appendToEnd: true },
            { endA: rj[rj.length - 1], endB: ri[0], appendToEnd: false },
          ];
          for (const { endA, endB, appendToEnd } of combos) {
            const cA = colors[endA];
            const cB = colors[endB];
            const dL = cB.oklab.L - cA.oklab.L;
            if (dL < -0.025) continue;
            const dH = hueDiffDeg(cA.oklch.h, cB.oklch.h);
            if (cA.oklch.C > 0.038 && cB.oklch.C > 0.038 && dH > 48) continue;
            const dOk = oklabDist(cA.oklab, cB.oklab);
            if (dOk > Math.max(0.22, medianStep * 1.9)) continue;
            const score = dOk + (dH / 180) * 0.08 + Math.abs(Math.min(0, dL)) * 1.5;
            if (!bestPair || score < bestPair.cost) {
              bestPair = { i, j, appendToEnd, cost: score };
            }
          }
        }
      }

      if (bestPair) {
        const ri = rawRamps[bestPair.i];
        const rj = rawRamps[bestPair.j];
        rawRamps[bestPair.i] = bestPair.appendToEnd ? [...ri, ...rj] : [...rj, ...ri];
        rawRamps.splice(bestPair.j, 1);
        mergedAny = true;
      }
    }
  }

  // Step 3: Handle any remaining unassigned singletons cleanly
  const leftovers = colors
    .filter((c) => !assigned.has(c.id))
    .sort((a, b) => a.oklab.L - b.oklab.L)
    .map((c) => c.id);

  const sideBranches: SideBranch[] = [];

  // Track how many side branches attach to each parent color (cap at 1 per parent so we never form ugly '+' crosses!)
  const branchCountByParent = new Map<number, number>();

  for (const cid of leftovers) {
    const col = colors[cid];

    // Option A: Can `cid` smoothly splice into (or extend the dark/light end of) an existing ramp?
    let bestSplice: { rampIdx: number; insertAt: number; cost: number } | null = null;
    for (let rIdx = 0; rIdx < rawRamps.length; rIdx++) {
      const ramp = rawRamps[rIdx];
      let pos = 0;
      while (pos < ramp.length && colors[ramp[pos]].oklab.L < col.oklab.L) pos++;

      const prevId = pos > 0 ? ramp[pos - 1] : -1;
      const nextId = pos < ramp.length ? ramp[pos] : -1;
      const isEndpoint = prevId < 0 || nextId < 0;

      const dPrev = prevId >= 0 ? upCost[prevId][cid] : 0;
      const dNext = nextId >= 0 ? upCost[cid][nextId] : 0;
      const limit = isEndpoint ? maxRampStep * 1.18 : maxRampStep * 0.92;

      if (prevId >= 0 && (colors[cid].oklab.L - colors[prevId].oklab.L < 0.015 || dPrev > limit)) {
        continue;
      }
      if (nextId >= 0 && (colors[nextId].oklab.L - colors[cid].oklab.L < 0.015 || dNext > limit)) {
        continue;
      }
      if (prevId >= 0 && nextId >= 0) {
        const cos = oklabCosine(colors[prevId].oklab, col.oklab, colors[nextId].oklab);
        if (cos < 0.25) continue;
      } else if (isEndpoint && ramp.length >= 2) {
        const endA = prevId >= 0 ? ramp[ramp.length - 2] : ramp[1];
        const endB = prevId >= 0 ? ramp[ramp.length - 1] : ramp[0];
        const cos =
          prevId >= 0
            ? oklabCosine(colors[endA].oklab, colors[endB].oklab, col.oklab)
            : oklabCosine(col.oklab, colors[endB].oklab, colors[endA].oklab);
        if (cos < 0.15) continue;
        const dH = hueDiffDeg(col.oklch.h, colors[endB].oklch.h);
        if (col.oklch.C > 0.045 && colors[endB].oklch.C > 0.045 && dH > 55) continue;
      }

      const avgCost =
        prevId >= 0 && nextId >= 0 ? (dPrev + dNext) * 0.5 : prevId >= 0 ? dPrev : dNext;
      if (!bestSplice || avgCost < bestSplice.cost) {
        bestSplice = { rampIdx: rIdx, insertAt: pos, cost: avgCost };
      }
    }

    if (bestSplice && bestSplice.cost <= medianStep * 2.0) {
      rawRamps[bestSplice.rampIdx].splice(bestSplice.insertAt, 0, cid);
      assigned.add(cid);
      continue;
    }

    // Option B: Attach as a crisp 1-color horizontal side-branch off a parent with 0 existing branches
    let bestParent = -1;
    let bestParentRamp = -1;
    let bestCost = Infinity;
    for (let rIdx = 0; rIdx < rawRamps.length; rIdx++) {
      for (const pid of rawRamps[rIdx]) {
        const usedCnt = branchCountByParent.get(pid) ?? 0;
        if (usedCnt >= 1) continue; // strict cap: max 1 side-branch per parent color!
        const [dId, lId] = colors[cid].oklab.L <= colors[pid].oklab.L ? [cid, pid] : [pid, cid];
        const c = shadingStepCost(colors[dId], colors[lId], opts, imageGuidance);
        if (c < bestCost) {
          bestCost = c;
          bestParent = pid;
          bestParentRamp = rIdx;
        }
      }
    }

    // Option C: Force-extend the closest dark/light end of an existing ramp (e.g. pure #000000 black
    // onto the darkest shadow ramp!) so we NEVER leave orphaned 1-color ramps!
    if (bestParent >= 0) {
      const targetRamp = rawRamps[bestParentRamp];
      const isDarkerThanBot = col.oklab.L < colors[targetRamp[0]].oklab.L;
      const isLighterThanTop = col.oklab.L > colors[targetRamp[targetRamp.length - 1]].oklab.L;
      if (isDarkerThanBot) {
        targetRamp.unshift(cid);
      } else if (isLighterThanTop) {
        targetRamp.push(cid);
      } else {
        sideBranches.push({
          parentColorId: bestParent,
          parentRampId: bestParentRamp,
          colorIds: [cid],
        });
        branchCountByParent.set(bestParent, (branchCountByParent.get(bestParent) ?? 0) + 1);
      }
      assigned.add(cid);
    } else if (rawRamps.length > 0) {
      // Attach to closest ramp endpoint
      let bR = 0,
        bEnd = 'bot' as 'bot' | 'top',
        bDist = Infinity;
      for (let rIdx = 0; rIdx < rawRamps.length; rIdx++) {
        const r = rawRamps[rIdx];
        const dBot = oklabDist(col.oklab, colors[r[0]].oklab);
        const dTop = oklabDist(col.oklab, colors[r[r.length - 1]].oklab);
        if (dBot < bDist) {
          bDist = dBot;
          bR = rIdx;
          bEnd = 'bot';
        }
        if (dTop < bDist) {
          bDist = dTop;
          bR = rIdx;
          bEnd = 'top';
        }
      }
      if (bEnd === 'bot') rawRamps[bR].unshift(cid);
      else rawRamps[bR].push(cid);
      assigned.add(cid);
    } else {
      rawRamps.push([cid]);
      assigned.add(cid);
    }
  }

  // Step 4: Only demote a 2-color ramp into a horizontal side-branch if it has TINY lightness span (< 0.08)
  // AND its parent color has no existing side-branch. Real 2-shade shading ramps (dL >= 0.08) STAY vertical ramps!
  const mainRamps: number[][] = [];
  const shortCandidates: number[][] = [];
  for (const r of rawRamps) {
    const span = r.length >= 2 ? colors[r[r.length - 1]].oklab.L - colors[r[0]].oklab.L : 0;
    if (r.length <= 2 && span < 0.085 && rawRamps.length >= 2) shortCandidates.push(r);
    else mainRamps.push(r);
  }
  if (mainRamps.length === 0) {
    mainRamps.push(...shortCandidates);
    shortCandidates.length = 0;
  }

  // Re-map sideBranches parentRampId cleanly after filtering
  const colorToMainRamp = new Map<number, number>();
  mainRamps.forEach((r, idx) => r.forEach((cid) => colorToMainRamp.set(cid, idx)));

  for (const sc of shortCandidates) {
    let bestAttach: { parentId: number; rampIdx: number; order: number[]; cost: number } | null = null;
    for (let rIdx = 0; rIdx < mainRamps.length; rIdx++) {
      for (const pid of mainRamps[rIdx]) {
        if ((branchCountByParent.get(pid) ?? 0) >= 1) continue;
        for (const [endId, ordered] of [
          [sc[0], [...sc]],
          [sc[sc.length - 1], [...sc].reverse()],
        ] as Array<[number, number[]]>) {
          const [dId, lId] =
            colors[endId].oklab.L <= colors[pid].oklab.L ? [endId, pid] : [pid, endId];
          const c = shadingStepCost(colors[dId], colors[lId], opts, imageGuidance);
          if (!bestAttach || c < bestAttach.cost) {
            bestAttach = { parentId: pid, rampIdx: rIdx, order: ordered, cost: c };
          }
        }
      }
    }

    if (bestAttach && bestAttach.cost <= medianStep * 1.85) {
      sideBranches.push({
        parentColorId: bestAttach.parentId,
        parentRampId: bestAttach.rampIdx,
        colorIds: bestAttach.order,
      });
      branchCountByParent.set(bestAttach.parentId, 1);
    } else {
      const newIdx = mainRamps.length;
      mainRamps.push(sc);
      sc.forEach((cid) => colorToMainRamp.set(cid, newIdx));
    }
  }

  // Refresh parentRampId on all sideBranches
  const finalBranches: SideBranch[] = [];
  for (const sb of sideBranches) {
    const rIdx = colorToMainRamp.get(sb.parentColorId);
    if (rIdx !== undefined) {
      finalBranches.push({ ...sb, parentRampId: rIdx });
    } else {
      const newIdx = mainRamps.length;
      const sorted = [...sb.colorIds].sort((a, b) => colors[a].oklab.L - colors[b].oklab.L);
      mainRamps.push(sorted);
      sorted.forEach((cid) => colorToMainRamp.set(cid, newIdx));
    }
  }

  const ramps: PrimaryRamp[] = mainRamps.map((ids, idx) => computeRampStats(idx, ids, colors));

  // Step 5: Discover ONLY intentional, high-value Inter-Ramp Links!
  const links: RampLink[] = [];
  const linkThreshold = medianStep * (1.25 + 1.05 * opts.loopiness);

  if (ramps.length >= 2) {
    const seenPairRole = new Set<string>();

    const tryAddLink = (link: RampLink) => {
      const rKey = `${Math.min(link.fromRamp, link.toRamp)}-${Math.max(link.fromRamp, link.toRamp)}-${link.role}`;
      if (seenPairRole.has(rKey)) return;
      seenPairRole.add(rKey);
      links.push(link);
    };

    // 5a. Shared Highlight (top of ramp i -> lighter color in upper half of ramp j)
    for (const r of ramps) {
      const topId = r.colorIds[r.colorIds.length - 1];
      const topCol = colors[topId];
      let best: RampLink | null = null;

      for (const other of ramps) {
        if (other.id === r.id) continue;
        // Prefer connecting to the top 2 shades of `other` that are lighter (or equal highlight)
        const upperSlice = other.colorIds.slice(Math.max(0, other.colorIds.length - 2));
        for (const targetId of upperSlice) {
          const targetCol = colors[targetId];
          if (targetCol.oklab.L < topCol.oklab.L - 0.03) continue;
          const [dId, lId] =
            topCol.oklab.L <= targetCol.oklab.L ? [topId, targetId] : [targetId, topId];
          const c = shadingStepCost(colors[dId], colors[lId], opts, imageGuidance);
          const aff = imageGuidance?.affinity[topId]?.[targetId] ?? 0;
          // Slight preference if target is a true extreme highlight anchor (white/cream/yellow)
          const eff = isStretchableAnchor(targetCol) ? c * 0.88 : c;
          if (eff <= linkThreshold && (!best || eff < best.cost)) {
            best = {
              fromRamp: r.id,
              fromColor: topId,
              toRamp: other.id,
              toColor: targetId,
              role: 'highlight',
              cost: eff,
              imageAffinity: aff,
            };
          }
        }
      }
      if (best) tryAddLink(best);
    }

    // 5b. Shared Shadow (bottom of ramp i -> darker color in lower half of ramp j)
    for (const r of ramps) {
      const botId = r.colorIds[0];
      const botCol = colors[botId];
      let best: RampLink | null = null;

      for (const other of ramps) {
        if (other.id === r.id) continue;
        const lowerSlice = other.colorIds.slice(0, Math.min(2, other.colorIds.length));
        for (const targetId of lowerSlice) {
          const targetCol = colors[targetId];
          if (targetCol.oklab.L > botCol.oklab.L + 0.03) continue;
          const [dId, lId] =
            targetCol.oklab.L <= botCol.oklab.L ? [targetId, botId] : [botId, targetId];
          const c = shadingStepCost(colors[dId], colors[lId], opts, imageGuidance);
          const aff = imageGuidance?.affinity[botId]?.[targetId] ?? 0;
          const eff = isStretchableAnchor(targetCol) ? c * 0.88 : c;
          if (eff <= linkThreshold && (!best || eff < best.cost)) {
            best = {
              fromRamp: r.id,
              fromColor: botId,
              toRamp: other.id,
              toColor: targetId,
              role: 'shadow',
              cost: eff,
              imageAffinity: aff,
            };
          }
        }
      }
      if (best) tryAddLink(best);
    }

    // 5c. Smooth Midtone Hue-Bridge (ONLY when loopiness > 0.35 AND genuinely close / image-backed!)
    if (opts.loopiness > 0.35) {
      const bridgeThresh = medianStep * (0.95 + 0.6 * opts.loopiness);
      for (let i = 0; i < ramps.length; i++) {
        for (let j = i + 1; j < ramps.length; j++) {
          let best: RampLink | null = null;
          for (const u of ramps[i].colorIds) {
            for (const v of ramps[j].colorIds) {
              const dL = Math.abs(colors[u].oklab.L - colors[v].oklab.L);
              if (dL > 0.10) continue; // must sit at matching lightness band!
              const dH = hueDiffDeg(colors[u].oklch.h, colors[v].oklch.h);
              if (colors[u].oklch.C > 0.04 && colors[v].oklch.C > 0.04 && dH > 55) continue;
              const d = oklabDist(colors[u].oklab, colors[v].oklab);
              const aff = imageGuidance?.affinity[u]?.[v] ?? 0;
              const eff = imageGuidance && opts.imageWeight > 0 ? d * (1 - 0.65 * opts.imageWeight * aff) : d;
              if (eff <= bridgeThresh && (!best || eff < best.cost)) {
                best = {
                  fromRamp: i,
                  fromColor: u,
                  toRamp: j,
                  toColor: v,
                  role: 'bridge',
                  cost: eff,
                  imageAffinity: aff,
                };
              }
            }
          }
          if (best) tryAddLink(best);
        }
      }
    }
    // 5d. Guarantee Ramp-Level Connectivity (unless opts.allowDisconnected is true):
    // Build a Minimum Spanning Tree across the ramps so NO ramp is ever orphaned into a split island!
    if (!opts.allowDisconnected && ramps.length >= 2) {
      const parent = Array.from({ length: ramps.length }, (_, i) => i);
      const find = (x: number): number => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };
      const union = (a: number, b: number): boolean => {
        const ra = find(a);
        const rb = find(b);
        if (ra === rb) return false;
        parent[rb] = ra;
        return true;
      };

      for (const l of links) union(l.fromRamp, l.toRamp);

      // Find best natural perceptual/image-guided link between every pair of ramps
      const pairBest: RampLink[] = [];
      for (let i = 0; i < ramps.length; i++) {
        for (let j = i + 1; j < ramps.length; j++) {
          let best: RampLink | null = null;
          for (const u of ramps[i].colorIds) {
            for (const v of ramps[j].colorIds) {
              const [dId, lId] =
                colors[u].oklab.L <= colors[v].oklab.L ? [u, v] : [v, u];
              let c = shadingStepCost(colors[dId], colors[lId], opts, imageGuidance);
              const aff = imageGuidance?.affinity[u]?.[v] ?? 0;

              // Prefer natural top-highlight, bottom-shadow, or matching-lightness junctions!
              const uIsTop = u === ramps[i].colorIds[ramps[i].colorIds.length - 1];
              const uIsBot = u === ramps[i].colorIds[0];
              const vIsTop = v === ramps[j].colorIds[ramps[j].colorIds.length - 1];
              const vIsBot = v === ramps[j].colorIds[0];
              const dL = Math.abs(colors[u].oklab.L - colors[v].oklab.L);

              let role: RampLink['role'] = 'bridge';
              if ((uIsTop || vIsTop) && (colors[u].oklab.L > 0.65 || colors[v].oklab.L > 0.65)) {
                role = 'highlight';
                c *= 0.88;
              } else if ((uIsBot || vIsBot) && (colors[u].oklab.L < 0.42 || colors[v].oklab.L < 0.42)) {
                role = 'shadow';
                c *= 0.88;
              } else if (dL <= 0.12) {
                role = 'bridge';
                c *= 0.94;
              } else {
                // Non-matching midtone jump is less ideal than a clean top/bottom/same-L join
                c *= 1.25;
              }

              if (!best || c < best.cost) {
                best = {
                  fromRamp: i,
                  fromColor: u,
                  toRamp: j,
                  toColor: v,
                  role,
                  cost: c,
                  imageAffinity: aff,
                };
              }
            }
          }
          if (best) pairBest.push(best);
        }
      }

      pairBest.sort((a, b) => a.cost - b.cost);
      for (const cand of pairBest) {
        if (union(cand.fromRamp, cand.toRamp)) {
          links.push(cand);
        }
      }
    }
  }

  return {
    colors,
    ramps,
    sideBranches: finalBranches,
    links,
    dualBand,
    medianStep,
  };
}
