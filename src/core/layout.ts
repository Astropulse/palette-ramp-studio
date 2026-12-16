import { hueDiffDeg } from './color';
import {
  decomposeIntoRamps,
  isStretchableAnchor,
  type DualBandStructure,
  type PrimaryRamp,
  type RampDecomposition,
  type RampLink,
  type SideBranch,
} from './ramps';
import {
  DEFAULT_LAYOUT_OPTIONS,
  type GridCell,
  type GridLayout,
  type LayoutMetrics,
  type LayoutOptions,
  type RampGraph,
  type RealizedEdge,
} from './types';

function posKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function seamKey(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 < x2 || (x1 === x2 && y1 < y2)) return `${x1},${y1}|${x2},${y2}`;
  return `${x2},${y2}|${x1},${y1}`;
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

const DX4 = [0, 1, 0, -1] as const;
const DY4 = [-1, 0, 1, 0] as const;

class GridBoard {
  cells = new Map<string, GridCell>();
  colorCells = new Map<number, Array<{ x: number; y: number }>>();
  seamlessPairs = new Set<string>();
  realizedEdgeMap = new Map<string, RealizedEdge>();

  get(x: number, y: number): GridCell | undefined {
    return this.cells.get(posKey(x, y));
  }

  has(x: number, y: number): boolean {
    return this.cells.has(posKey(x, y));
  }

  setCell(cell: GridCell): void {
    const k = posKey(cell.x, cell.y);
    const prev = this.cells.get(k);
    if (prev) this.removeFromColorIndex(prev.colorId, cell.x, cell.y);
    this.cells.set(k, cell);
    let arr = this.colorCells.get(cell.colorId);
    if (!arr) {
      arr = [];
      this.colorCells.set(cell.colorId, arr);
    }
    if (!arr.some((p) => p.x === cell.x && p.y === cell.y)) {
      arr.push({ x: cell.x, y: cell.y });
    }
  }

  private removeFromColorIndex(cid: number, x: number, y: number): void {
    const arr = this.colorCells.get(cid);
    if (!arr) return;
    const idx = arr.findIndex((p) => p.x === x && p.y === y);
    if (idx >= 0) arr.splice(idx, 1);
  }

  addSeam(x1: number, y1: number, x2: number, y2: number): void {
    this.seamlessPairs.add(seamKey(x1, y1, x2, y2));
  }

  hasSeam(x1: number, y1: number, x2: number, y2: number): boolean {
    return this.seamlessPairs.has(seamKey(x1, y1, x2, y2));
  }

  markEdge(u: number, v: number, stretchCount = 0, usesBridge = false): void {
    this.realizedEdgeMap.set(edgeKey(u, v), {
      u: Math.min(u, v),
      v: Math.max(u, v),
      usesBridge,
      stretchCount,
    });
  }

  countForeignTouches(x: number, y: number, allowed: Set<number>): number {
    let bad = 0;
    for (let d = 0; d < 4; d++) {
      const nb = this.get(x + DX4[d], y + DY4[d]);
      if (nb && !allowed.has(nb.colorId)) bad++;
    }
    return bad;
  }

  bounds(): { minX: number; maxX: number; minY: number; maxY: number; w: number; h: number } {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const c of this.cells.values()) {
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
    if (!Number.isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0, w: 0, h: 0 };
    return { minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  clone(): GridBoard {
    const b = new GridBoard();
    for (const c of this.cells.values()) b.setCell({ ...c });
    for (const s of this.seamlessPairs) b.seamlessPairs.add(s);
    for (const [k, v] of this.realizedEdgeMap) b.realizedEdgeMap.set(k, { ...v });
    return b;
  }
}

// ============================================================================
// ARCHETYPE 1: Optimal Dual-Band Hollow-Window Crossword (Quantized 2-Tier Palettes like Vinik 24!)
//
// Evaluates crisp 1-cell-ribbon hollow-window architectural frames (2-window, 3-window, and
// 2-window + vertical rung) where:
//   - The central vertical spine runs strictly brightest-on-top -> darkest-on-bottom (0 stretch!)
//   - Upper/top bar holds light-band colors, lower/bottom bar holds dark-band colors
//   - Deterministic Simulated Annealing + 2-opt steepest descent minimizes perceptual OKLab seam
//     distances, worst-case hue jumps, and vertical lightness inversions — guaranteeing EVERY
//     adjacent color pair forms a real, smooth, artist-usable shading ramp with ZERO clashes!
// ============================================================================
function buildDualBandCrossword(
  decomp: RampDecomposition,
  opts: LayoutOptions
): GridBoard | null {
  const db: DualBandStructure | undefined = decomp.dualBand;
  if (!db) return null;

  const colors = decomp.colors;
  // Spine ordered brightest -> darkest (top -> bottom if brightOnTop)
  const spine = opts.brightOnTop ? [...db.spine].reverse() : [...db.spine];
  const lightSet = new Set<number>(db.lightBand);
  const darkSet = new Set<number>(db.darkBand);
  const chromIds = [...db.lightBand, ...db.darkBand];
  const K = chromIds.length;
  if (spine.length < 2 || K < 6) return null;

  interface FrameSlot {
    x: number;
    y: number;
    fixedColor?: number; // spine node or extreme anchor stretch
    isStretch?: boolean;
    tier: 'top' | 'mid' | 'bot' | 'spine';
  }
  interface FrameTemplate {
    name: string;
    slots: FrameSlot[];
    edges: Array<[number, number]>; // slot index pairs (must be orthogonal Manhattan 1!)
    width: number;
    height: number;
    stretchCount: number;
  }

  // Helper: build orthogonal edges automatically from adjacent cells (preserving hollow windows!)
  const makeTemplate = (
    name: string,
    rawSlots: FrameSlot[],
    stretchCount: number
  ): FrameTemplate | null => {
    const posToIdx = new Map<string, number>();
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (let i = 0; i < rawSlots.length; i++) {
      const s = rawSlots[i];
      const k = posKey(s.x, s.y);
      if (posToIdx.has(k)) return null;
      posToIdx.set(k, i);
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
    // Check NO 2x2 solid blocks (preserve airy 1-cell ribbons!)
    for (const s of rawSlots) {
      if (
        posToIdx.has(posKey(s.x + 1, s.y)) &&
        posToIdx.has(posKey(s.x, s.y + 1)) &&
        posToIdx.has(posKey(s.x + 1, s.y + 1))
      ) {
        return null;
      }
    }
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < rawSlots.length; i++) {
      const s = rawSlots[i];
      const rIdx = posToIdx.get(posKey(s.x + 1, s.y));
      if (rIdx !== undefined) edges.push([i, rIdx]);
      const dIdx = posToIdx.get(posKey(s.x, s.y + 1));
      if (dIdx !== undefined) edges.push([i, dIdx]);
    }
    // Verify single connected component!
    const adj: number[][] = Array.from({ length: rawSlots.length }, () => []);
    for (const [u, v] of edges) {
      adj[u].push(v);
      adj[v].push(u);
    }
    const vis = new Set<number>([0]);
    const q = [0];
    for (let i = 0; i < q.length; i++) {
      for (const nb of adj[q[i]]) {
        if (!vis.has(nb)) {
          vis.add(nb);
          q.push(nb);
        }
      }
    }
    if (vis.size !== rawSlots.length) return null;

    return {
      name,
      slots: rawSlots,
      edges,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
      stretchCount,
    };
  };

  // Candidate anchor row `boxH` on the spine: the dark-midtone or deep-shadow intersection row
  // Spine runs y = 0 .. spine.length - 1 at x = 0 (we normalize x later)
  const meanDarkL = db.darkBand.reduce((s, id) => s + colors[id].oklab.L, 0) / Math.max(1, db.darkBand.length);
  const candidateBoxHs = new Set<number>();
  for (let i = 2; i < spine.length; i++) {
    const L = colors[spine[i]].oklab.L;
    // Allow either the dark-midtone gray (L~0.52) OR deep shadow (L~0.36) as bottom bar hub
    if (L <= meanDarkL + 0.08 && L >= 0.15) candidateBoxHs.add(i);
  }
  if (candidateBoxHs.size === 0) candidateBoxHs.add(Math.min(spine.length - 1, 3));

  const templates: FrameTemplate[] = [];

  for (const boxH of candidateBoxHs) {
    const sideH = boxH - 1;
    if (sideH < 1 || sideH > 4) continue;

    // Build vertical spine helper (at x = 0, y = 0 .. spine.length - 1)
    const makeSpine = (): FrameSlot[] =>
      spine.map((cid, y) => ({ x: 0, y, fixedColor: cid, tier: 'spine' }));

    // ---- Family A: Double-Window Frame (left width wL, right width wR) ----
    for (let wL = 2; wL <= 5; wL++) {
      for (let wR = 2; wR <= 5; wR++) {
        const cap = 2 * wL + sideH + 2 * wR + sideH;
        const diff = K - cap;
        if (diff < -1 || diff > 2) continue;

        const slots: FrameSlot[] = [...makeSpine()];
        // Top bar left (-wL .. -1) and right (1 .. wR)
        for (let x = -wL; x <= -1; x++) slots.push({ x, y: 0, tier: 'top' });
        for (let x = 1; x <= wR; x++) slots.push({ x, y: 0, tier: 'top' });
        // Left & right walls (y = 1 .. sideH)
        for (let y = 1; y <= sideH; y++) slots.push({ x: -wL, y, tier: 'mid' });
        for (let y = 1; y <= sideH; y++) slots.push({ x: wR, y, tier: 'mid' });
        // Bottom bar left (-wL .. -1) and right (1 .. wR)
        for (let x = -wL; x <= -1; x++) slots.push({ x, y: boxH, tier: 'bot' });
        for (let x = 1; x <= wR; x++) slots.push({ x, y: boxH, tier: 'bot' });

        if (diff === 0) {
          const t = makeTemplate(`2win-${wL}-${wR}-h${boxH}`, slots, 0);
          if (t) templates.push(t);
        } else if (diff === -1) {
          // 1 extreme stretch on spine[boxH] at (1, boxH) or (-1, boxH)
          for (const sx of [-1, 1]) {
            const s2 = slots.map((sl) =>
              sl.x === sx && sl.y === boxH
                ? { ...sl, fixedColor: spine[boxH], isStretch: true, tier: 'spine' as const }
                : { ...sl }
            );
            const t = makeTemplate(`2win-${wL}-${wR}-h${boxH}-s${sx}`, s2, 1);
            if (t) templates.push(t);
          }
        } else if (diff === 1 || diff === 2) {
          // Clean 1-cell vertical tail below outer corners (dark accent!)
          const s2 = [...slots];
          s2.push({ x: -wL, y: boxH + 1, tier: 'bot' });
          if (diff === 2) s2.push({ x: wR, y: boxH + 1, tier: 'bot' });
          const t = makeTemplate(`2win-${wL}-${wR}-h${boxH}-t${diff}`, s2, 0);
          if (t) templates.push(t);
        }
      }
    }

    // ---- Family B: Triple-Window Frame (e.g., 1 Left window + 2 Right windows, or 2 Left + 1 Right!) ----
    // Ideal when one half of the spectrum splits into two sub-ramps (e.g. Green->Teal + Aqua->Blue)!
    for (const mirror of [1, -1]) {
      for (let wSingle = 2; wSingle <= 4; wSingle++) {
        for (let r1 = 2; r1 <= 3; r1++) {
          for (let r2 = 2; r2 <= 3; r2++) {
            const wDouble = r1 + r2;
            const fullCap = 2 * wSingle + sideH + 2 * wDouble + 2 * sideH;
            const diff = K - fullCap;

            // Variant B1: Complete 3-window frame (0 or 1 extreme stretch)
            if (diff === 0 || diff === -1) {
              const slots: FrameSlot[] = [...makeSpine()];
              // Single side (-mirror * 1 .. -mirror * wSingle)
              for (let d = 1; d <= wSingle; d++) {
                slots.push({ x: -mirror * d, y: 0, tier: 'top' });
                slots.push({ x: -mirror * d, y: boxH, tier: 'bot' });
              }
              for (let y = 1; y <= sideH; y++) {
                slots.push({ x: -mirror * wSingle, y, tier: 'mid' });
              }
              // Double side (mirror * 1 .. mirror * wDouble) with inner rung at mirror * r1
              for (let d = 1; d <= wDouble; d++) {
                slots.push({ x: mirror * d, y: 0, tier: 'top' });
                slots.push({ x: mirror * d, y: boxH, tier: 'bot' });
              }
              for (let y = 1; y <= sideH; y++) {
                slots.push({ x: mirror * r1, y, tier: 'mid' });
                slots.push({ x: mirror * wDouble, y, tier: 'mid' });
              }

              if (diff === 0) {
                const t = makeTemplate(`3win-${mirror}-${wSingle}-${r1}-${r2}-h${boxH}`, slots, 0);
                if (t) templates.push(t);
              } else {
                // 1 extreme stretch on spine[boxH] adjacent to spine!
                const s2 = slots.map((sl) =>
                  sl.x === mirror && sl.y === boxH
                    ? { ...sl, fixedColor: spine[boxH], isStretch: true, tier: 'spine' as const }
                    : { ...sl }
                );
                const t = makeTemplate(`3win-${mirror}-${wSingle}-${r1}-${r2}-h${boxH}-s1`, s2, 1);
                if (t) templates.push(t);
              }
            }

            // Variant B2: 2-window + clean open hanging rung (removes 1 bottom segment between inner & outer rung -> EXACT 0-stretch fit!)
            // E.g. for Vinik 24: wSingle=3, r1=2, r2=2, sideH=2 -> fullCap=20, drop 1 bottom cell -> 19 EXACT!
            if (fullCap - 1 === K && r2 === 2) {
              for (const dropD of [r1 + 1, 1]) {
                const slots: FrameSlot[] = [...makeSpine()];
                for (let d = 1; d <= wSingle; d++) {
                  slots.push({ x: -mirror * d, y: 0, tier: 'top' });
                  slots.push({ x: -mirror * d, y: boxH, tier: 'bot' });
                }
                for (let y = 1; y <= sideH; y++) {
                  slots.push({ x: -mirror * wSingle, y, tier: 'mid' });
                }
                for (let d = 1; d <= wDouble; d++) {
                  slots.push({ x: mirror * d, y: 0, tier: 'top' });
                  if (d !== dropD) slots.push({ x: mirror * d, y: boxH, tier: 'bot' });
                }
                for (let y = 1; y <= sideH; y++) {
                  slots.push({ x: mirror * r1, y, tier: 'mid' });
                  slots.push({ x: mirror * wDouble, y, tier: 'mid' });
                }
                const t = makeTemplate(`3win-open-${mirror}-${wSingle}-${r1}-${r2}-d${dropD}-h${boxH}`, slots, 0);
                if (t) templates.push(t);
              }
            }
          }
        }
      }
    }
  }

  if (templates.length === 0) return null;

  // Precompute pairwise perceptual seam cost between all palette colors
  const n = colors.length;
  const pairDist: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const pairHuePen: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const ci = colors[i],
        cj = colors[j];
      const dOk = Math.hypot(
        ci.oklab.L - cj.oklab.L,
        ci.oklab.a - cj.oklab.a,
        ci.oklab.b - cj.oklab.b
      );
      pairDist[i][j] = pairDist[j][i] = dOk;

      // Hue clash penalty when BOTH colors have noticeable chroma!
      const minC = Math.min(ci.oklch.C, cj.oklch.C);
      let hp = 0;
      if (minC > 0.035) {
        const dh = hueDiffDeg(ci.oklch.h, cj.oklch.h);
        if (dh > 62) hp = (dh - 62) * (minC / 0.06) * 1.4;
      }
      pairHuePen[i][j] = pairHuePen[j][i] = hp;
    }
  }

  // Deterministic Mulberry32 PRNG for reproducible global optimization
  const makeRng = (seed: number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  let bestGlobal: { template: FrameTemplate; assign: number[]; energy: number } | null = null;

  for (let tIdx = 0; tIdx < templates.length; tIdx++) {
    const tpl = templates[tIdx];
    const freeIndices: number[] = [];
    const assign = new Array<number>(tpl.slots.length).fill(-1);
    for (let i = 0; i < tpl.slots.length; i++) {
      if (tpl.slots[i].fixedColor !== undefined) {
        assign[i] = tpl.slots[i].fixedColor!;
      } else {
        freeIndices.push(i);
      }
    }
    if (freeIndices.length !== K) continue;

    // Build slot adjacency + vertical direction metadata for ultra-fast evaluation
    const edges = tpl.edges;
    const edgeVert = edges.map(([u, v]) => {
      const su = tpl.slots[u],
        sv = tpl.slots[v];
      if (su.y === sv.y) return 0;
      return su.y < sv.y ? 1 : -1; // 1 means u is strictly ABOVE v
    });

    // Tier preference cost for a slot holding color `cid`
    const slotTierCost = (slotIdx: number, cid: number): number => {
      const tier = tpl.slots[slotIdx].tier;
      if (tier === 'top') return darkSet.has(cid) ? 55.0 : 0;
      if (tier === 'bot') return lightSet.has(cid) ? 55.0 : 0;
      return 0;
    };

    const evalAssign = (arr: number[]): number => {
      let sumE = 0;
      let maxD = 0;
      for (let e = 0; e < edges.length; e++) {
        const [u, v] = edges[e];
        const cu = arr[u],
          cv = arr[v];
        if (cu === cv) continue;
        const d = pairDist[cu][cv];
        if (d > maxD) maxD = d;
        sumE += d * d * 120 + Math.max(0, d - 0.22) * 190 + pairHuePen[cu][cv];

        // Monotonic vertical lightness check: upper cell must be >= lower cell (within small tolerance)
        const dir = edgeVert[e];
        if (dir !== 0) {
          const Ltop = dir > 0 ? colors[cu].oklab.L : colors[cv].oklab.L;
          const Lbot = dir > 0 ? colors[cv].oklab.L : colors[cu].oklab.L;
          const inv = opts.brightOnTop ? Lbot - Ltop : Ltop - Lbot;
          if (inv > 0.04) sumE += (inv - 0.04) * 320;
        }
      }
      // Tier placement discipline (top row = light band, bottom bar = dark band)
      for (let i = 0; i < freeIndices.length; i++) {
        const si = freeIndices[i];
        sumE += slotTierCost(si, arr[si]);
      }
      // Minimax term: punish the single worst seam heavily so ZERO color clashes survive!
      sumE += maxD * maxD * 420;
      return sumE;
    };

    // Initial placement: top/upper free slots get lightBand, bottom/lower free slots get darkBand
    const freeSorted = [...freeIndices].sort((a, b) => tpl.slots[a].y - tpl.slots[b].y || tpl.slots[a].x - tpl.slots[b].x);
    const orderedColors = [...db.lightBand, ...db.darkBand];
    for (let i = 0; i < freeSorted.length; i++) {
      assign[freeSorted[i]] = orderedColors[i];
    }

    // Run 2 quick SA restarts + exact 2-opt steepest-descent polish (deterministic, ~2ms!)
    let bestTplAssign = [...assign];
    let bestTplE = evalAssign(assign);

    for (let restart = 0; restart < 2; restart++) {
      const rng = makeRng(1337 + tIdx * 97 + restart * 7919);
      const cur = [...assign];
      if (restart === 1) {
        // Shuffle within upper & lower halves for diverse basin exploration
        for (let i = freeIndices.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          const si = freeIndices[i],
            sj = freeIndices[j];
          const tmp = cur[si];
          cur[si] = cur[sj];
          cur[sj] = tmp;
        }
      }
      let curE = evalAssign(cur);
      const iters = 7500;
      for (let it = 0; it < iters; it++) {
        const T = 18.0 * Math.pow(0.015, it / iters);
        const a = freeIndices[Math.floor(rng() * freeIndices.length)];
        const b = freeIndices[Math.floor(rng() * freeIndices.length)];
        if (a === b) continue;
        const tmp = cur[a];
        cur[a] = cur[b];
        cur[b] = tmp;
        const nextE = evalAssign(cur);
        const dE = nextE - curE;
        if (dE <= 0 || rng() < Math.exp(-dE / T)) {
          curE = nextE;
          if (curE < bestTplE) {
            bestTplE = curE;
            bestTplAssign = [...cur];
          }
        } else {
          cur[b] = cur[a];
          cur[a] = tmp;
        }
      }
    }

    // Exact 2-opt local polish until local minimum!
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < freeIndices.length; i++) {
        for (let j = i + 1; j < freeIndices.length; j++) {
          const a = freeIndices[i],
            b = freeIndices[j];
          const tmp = bestTplAssign[a];
          bestTplAssign[a] = bestTplAssign[b];
          bestTplAssign[b] = tmp;
          const e = evalAssign(bestTplAssign);
          if (e < bestTplE - 1e-6) {
            bestTplE = e;
            improved = true;
          } else {
            bestTplAssign[b] = bestTplAssign[a];
            bestTplAssign[a] = tmp;
          }
        }
      }
    }

    // Count dangling non-spine leaf slots (deg === 1) so clean closed hollow windows beat dangling nubs
    const degArr = new Array<number>(tpl.slots.length).fill(0);
    for (const [u, v] of edges) {
      degArr[u]++;
      degArr[v]++;
    }
    let danglingChromLeaves = 0;
    for (let i = 0; i < tpl.slots.length; i++) {
      if (tpl.slots[i].tier !== 'spine' && degArr[i] === 1) danglingChromLeaves++;
    }

    // Compare across templates using MEAN seam energy (normalized by edge count!) + minimax worst seam,
    // so closed multi-window frames with extra clean seams beat sparser frames with dangling tails!
    const evalCrossTemplate = (arr: number[]): number => {
      let edgeSum = 0;
      let maxD = 0;
      let maxHp = 0;
      let tierPen = 0;
      for (let e = 0; e < edges.length; e++) {
        const [u, v] = edges[e];
        const cu = arr[u],
          cv = arr[v];
        if (cu === cv) continue;
        const d = pairDist[cu][cv];
        const hp = pairHuePen[cu][cv];
        if (d > maxD) maxD = d;
        if (hp > maxHp) maxHp = hp;
        edgeSum += d * d * 120 + Math.max(0, d - 0.22) * 190 + hp;
        const dir = edgeVert[e];
        if (dir !== 0) {
          const Ltop = dir > 0 ? colors[cu].oklab.L : colors[cv].oklab.L;
          const Lbot = dir > 0 ? colors[cv].oklab.L : colors[cu].oklab.L;
          const inv = opts.brightOnTop ? Lbot - Ltop : Ltop - Lbot;
          if (inv > 0.04) tierPen += (inv - 0.04) * 320;
        }
      }
      for (let i = 0; i < freeIndices.length; i++) {
        const si = freeIndices[i];
        tierPen += slotTierCost(si, arr[si]);
      }
      const meanEdge = edgeSum / Math.max(1, edges.length);
      return meanEdge * 22.0 + maxD * maxD * 520 + maxHp * 1.5 + tierPen;
    };

    const ar = Math.max(tpl.width, tpl.height) / Math.max(1, Math.min(tpl.width, tpl.height));
    const totalTplScore =
      evalCrossTemplate(bestTplAssign) +
      danglingChromLeaves * 10.0 +
      tpl.stretchCount * 14.0 +
      Math.max(0, ar - 1.35) * 28.0 +
      tpl.width * tpl.height * 0.35;

    if (!bestGlobal || totalTplScore < bestGlobal.energy) {
      bestGlobal = { template: tpl, assign: bestTplAssign, energy: totalTplScore };
    }
  }

  if (!bestGlobal) return null;

  // Materialize winning template into GridBoard
  const board = new GridBoard();
  const { template, assign } = bestGlobal;
  for (let i = 0; i < template.slots.length; i++) {
    const s = template.slots[i];
    board.setCell({
      x: s.x,
      y: s.y,
      kind: s.isStretch ? 'stretch' : 'node',
      colorId: assign[i],
    });
  }
  for (const [u, v] of template.edges) {
    const su = template.slots[u],
      sv = template.slots[v];
    board.addSeam(su.x, su.y, sv.x, sv.y);
    if (assign[u] !== assign[v]) {
      board.markEdge(assign[u], assign[v], 0, false);
    }
  }
  return board;
}

// ============================================================================
// ARCHETYPE 2: True 2D Orthogonal Crossword Embedder (Beam Search!)
//
// Places solid, straight shading ramps on BOTH Horizontal and Vertical axes into all 4 quadrants
// around a central spine, keeping strict 1-cell airy hollow separation (falseTouches === 0),
// zero midtone stretching, at most 1-2 extreme hub cells for loop closures, and steering growth
// into a contained, mostly-square silhouette!
// ============================================================================
function buildCrossword2D(
  decomp: RampDecomposition,
  opts: LayoutOptions,
  seedRampIdx: number,
  seedAxis: 'V' | 'H'
): GridBoard | null {
  const ramps = decomp.ramps;
  const colors = decomp.colors;
  const m = ramps.length;
  if (m === 0) return null;

  // Build ramp-to-ramp link list (including color pairs)
  const colorToRamp = new Map<number, number>();
  for (const r of ramps) {
    for (const cid of r.colorIds) colorToRamp.set(cid, r.id);
  }

  const rampLinks = new Map<number, Array<{ otherRamp: number; myColor: number; otherColor: number; role: RampLink['role']; cost: number }>>();
  for (const r of ramps) rampLinks.set(r.id, []);
  for (const l of decomp.links) {
    rampLinks.get(l.fromRamp)?.push({
      otherRamp: l.toRamp,
      myColor: l.fromColor,
      otherColor: l.toColor,
      role: l.role,
      cost: l.cost,
    });
    rampLinks.get(l.toRamp)?.push({
      otherRamp: l.fromRamp,
      myColor: l.toColor,
      otherColor: l.fromColor,
      role: l.role,
      cost: l.cost,
    });
  }

  // Also allow finding fallback best perceptual connections between placed ramps and a target ramp
  const bestFallbackLinks = (placedRampIds: Set<number>, targetRamp: PrimaryRamp, maxPairs = 1) => {
    const pairs: Array<{ anchorColor: number; myColor: number; cost: number }> = [];
    for (const rId of placedRampIds) {
      const r = ramps[rId];
      for (const a of r.colorIds) {
        for (const b of targetRamp.colorIds) {
          const ca = colors[a],
            cb = colors[b];
          const d = Math.hypot(
            ca.oklab.L - cb.oklab.L,
            ca.oklab.a - cb.oklab.a,
            ca.oklab.b - cb.oklab.b
          );
          pairs.push({ anchorColor: a, myColor: b, cost: d });
        }
      }
    }
    pairs.sort((x, y) => x.cost - y.cost);
    const out: Array<{ anchorColor: number; myColor: number; cost: number }> = [];
    const seenAnchors = new Set<number>();
    for (const p of pairs) {
      if (seenAnchors.has(p.anchorColor)) continue;
      seenAnchors.add(p.anchorColor);
      out.push(p);
      if (out.length >= maxPairs) break;
    }
    return out;
  };
  const bestFallbackLink = (placedRampIds: Set<number>, targetRamp: PrimaryRamp) =>
    bestFallbackLinks(placedRampIds, targetRamp, 1)[0] ?? null;

  interface BeamState {
    board: GridBoard;
    placedRamps: Set<number>;
    rampAxes: Map<number, 'H' | 'V'>;
    score: number;
  }

  // Initialize beam with seed ramp placed straight at origin (0, 0)
  const seedRamp = ramps[Math.min(seedRampIdx, m - 1)];
  const seedIds = opts.brightOnTop ? [...seedRamp.colorIds].reverse() : [...seedRamp.colorIds];
  const initBoard = new GridBoard();
  for (let i = 0; i < seedIds.length; i++) {
    const x = seedAxis === 'H' ? i : 0;
    const y = seedAxis === 'V' ? i : 0;
    initBoard.setCell({ x, y, kind: 'node', colorId: seedIds[i] });
    if (i > 0) {
      initBoard.addSeam(seedAxis === 'H' ? i - 1 : 0, seedAxis === 'V' ? i - 1 : 0, x, y);
      initBoard.markEdge(seedIds[i - 1], seedIds[i], 0, false);
    }
  }

  let beam: BeamState[] = [
    {
      board: initBoard,
      placedRamps: new Set([seedRamp.id]),
      rampAxes: new Map([[seedRamp.id, seedAxis]]),
      score: 0,
    },
  ];

  const linkPairSet = new Set<string>(decomp.links.map((l) => edgeKey(l.fromColor, l.toColor)));

  // Try placing a single ramp `R` anchored at `anchorPos` (`anchorColor`) with `joinColor` inside `R`
  const generateRampPlacements = (
    state: BeamState,
    ramp: PrimaryRamp,
    anchorColor: number,
    joinColor: number
  ): Array<{ board: GridBoard; axis: 'H' | 'V'; deltaScore: number }> => {
    const board = state.board;
    const anchorPos = board.colorCells.get(anchorColor)?.[0];
    if (!anchorPos) return [];

    // Order ramp colors brightest -> darkest
    const ordered = opts.brightOnTop ? [...ramp.colorIds].reverse() : [...ramp.colorIds];
    const joinIdx = ordered.indexOf(joinColor);
    if (joinIdx < 0) return [];

    const results: Array<{ board: GridBoard; axis: 'H' | 'V'; deltaScore: number }> = [];

    // Helper: validate & commit a coordinate list for `ordered` (plus optional 1-2 cell lead-out of anchorColor!)
    const tryCommit = (
      leadCells: Array<{ x: number; y: number }>,
      nodeCoords: Array<{ x: number; y: number }>,
      attachToIdx: number, // index in `ordered` that connects to the end of leadCells (or anchorPos if leadCells empty)
      axis: 'H' | 'V',
      basePen: number
    ) => {
      const occ = new Set<string>();
      const allPts = [...leadCells, ...nodeCoords];
      for (const p of allPts) {
        const k = posKey(p.x, p.y);
        if (board.has(p.x, p.y) || occ.has(k)) return;
        occ.add(k);
      }

      // Count unwanted touches against EXISTING board AND within our own new cells!
      // A touch against an existing board cell is ONLY allowed if:
      //   - it's the anchor connection (leadCells[0] or nodeCoords[attachToIdx] touching anchorPos), OR
      //   - it's a REAL link closing a loop cleanly (nodeCoords[i] touching a linked color on board)!
      let badTouches = 0;
      let closedLoops = 0;
      const loopSeams: Array<{ x1: number; y1: number; x2: number; y2: number; u: number; v: number }> = [];

      // Check lead cells
      for (let i = 0; i < leadCells.length; i++) {
        const p = leadCells[i];
        const prevP = i === 0 ? anchorPos : leadCells[i - 1];
        const nextP = i + 1 < leadCells.length ? leadCells[i + 1] : nodeCoords[attachToIdx];
        for (let d = 0; d < 4; d++) {
          const nx = p.x + DX4[d];
          const ny = p.y + DY4[d];
          if ((nx === prevP.x && ny === prevP.y) || (nx === nextP.x && ny === nextP.y)) continue;
          if (board.has(nx, ny) || occ.has(posKey(nx, ny))) badTouches++;
        }
      }

      // Check node cells
      for (let i = 0; i < nodeCoords.length; i++) {
        const p = nodeCoords[i];
        const cid = ordered[i];
        const prevNode = i > 0 ? nodeCoords[i - 1] : null;
        const nextNode = i + 1 < nodeCoords.length ? nodeCoords[i + 1] : null;
        const attachPrev =
          i === attachToIdx
            ? leadCells.length > 0
              ? leadCells[leadCells.length - 1]
              : anchorPos
            : null;

        for (let d = 0; d < 4; d++) {
          const nx = p.x + DX4[d];
          const ny = p.y + DY4[d];
          if (prevNode && nx === prevNode.x && ny === prevNode.y) continue;
          if (nextNode && nx === nextNode.x && ny === nextNode.y) continue;
          if (attachPrev && nx === attachPrev.x && ny === attachPrev.y) continue;

          if (occ.has(posKey(nx, ny))) {
            badTouches++;
            continue;
          }
          const nb = board.get(nx, ny);
          if (nb) {
            // Check if this is a legitimate perceptual loop closure!
            if (linkPairSet.has(edgeKey(cid, nb.colorId))) {
              closedLoops++;
              loopSeams.push({ x1: p.x, y1: p.y, x2: nx, y2: ny, u: cid, v: nb.colorId });
            } else {
              badTouches++;
            }
          }
        }
      }

      // STRICT 0-FALSE-TOUCH DISCIPLINE! (Prevents brick walls!)
      if (badTouches > 0) return;

      const nb = board.clone();
      let prevX = anchorPos.x;
      let prevY = anchorPos.y;
      for (const lp of leadCells) {
        nb.setCell({ x: lp.x, y: lp.y, kind: 'stretch', colorId: anchorColor });
        nb.addSeam(prevX, prevY, lp.x, lp.y);
        prevX = lp.x;
        prevY = lp.y;
      }

      for (let i = 0; i < nodeCoords.length; i++) {
        nb.setCell({ x: nodeCoords[i].x, y: nodeCoords[i].y, kind: 'node', colorId: ordered[i] });
        if (i > 0) {
          nb.addSeam(nodeCoords[i - 1].x, nodeCoords[i - 1].y, nodeCoords[i].x, nodeCoords[i].y);
          nb.markEdge(ordered[i - 1], ordered[i], 0, false);
        }
      }

      // Attach lead/anchor to `attachToIdx`
      nb.addSeam(prevX, prevY, nodeCoords[attachToIdx].x, nodeCoords[attachToIdx].y);
      nb.markEdge(anchorColor, ordered[attachToIdx], leadCells.length, false);

      // Apply any 0-stretch closed loops!
      for (const ls of loopSeams) {
        nb.addSeam(ls.x1, ls.y1, ls.x2, ls.y2);
        nb.markEdge(ls.u, ls.v, 0, false);
      }

      // Evaluate incremental geometric quality (squareness, compactness, low stretch, loop closures!)
      const bnd = nb.bounds();
      const ar = Math.max(bnd.w, bnd.h) / Math.max(1, Math.min(bnd.w, bnd.h));
      const area = bnd.w * bnd.h;
      const empty = Math.max(0, area - nb.cells.size);

      // Bonus for staying bright-top -> dark-bottom when placed vertically AND across vertical attach seams!
      let lumBonus = 0;
      if (axis === 'V' && nodeCoords.length >= 2) {
        const dy = nodeCoords[nodeCoords.length - 1].y - nodeCoords[0].y;
        lumBonus += dy > 0 ? -5.0 : 14.0;
      }
      // Check vertical luminance direction at the attachment seam itself (never put darker color NORTH of lighter!)
      const attachNodePt = nodeCoords[attachToIdx];
      const attachFromPt = leadCells.length > 0 ? leadCells[leadCells.length - 1] : anchorPos;
      if (attachNodePt.y !== attachFromPt.y) {
        const dL = colors[ordered[attachToIdx]].oklab.L - colors[anchorColor].oklab.L;
        if (Math.abs(dL) >= 0.08) {
          const isNodeAbove = attachNodePt.y < attachFromPt.y;
          const ok = opts.brightOnTop ? (isNodeAbove ? dL > 0 : dL < 0) : isNodeAbove ? dL < 0 : dL > 0;
          lumBonus += ok ? -2.0 : 14.0;
        }
      }

      // Strongly discourage midtone stretching so zero-stretch endpoint & L-fold placements win!
      const stretchPen =
        leadCells.length * (isStretchableAnchor(colors[anchorColor]) ? 5.0 : 28.0);

      const deltaScore =
        basePen +
        stretchPen +
        lumBonus -
        closedLoops * 22.0 +
        Math.max(bnd.w, bnd.h) * 2.4 +
        Math.abs(bnd.w - bnd.h) * 2.2 +
        Math.max(0, ar - 1.3) * 16.0 +
        empty * 0.35;

      results.push({ board: nb, axis, deltaScore });
    };

    // ---- Placement Family A: Straight Outward Arm (0 stretch! East, West, North, South) ----
    // Works when `joinColor` is an endpoint (top or bottom of `ordered`)!
    const isTop = joinIdx === 0;
    const isBot = joinIdx === ordered.length - 1;

    if (isTop || isBot) {
      // Walk outward from anchor along each of the 4 cardinal directions
      for (let d = 0; d < 4; d++) {
        const dx = DX4[d];
        const dy = DY4[d];
        const coords: Array<{ x: number; y: number }> = new Array(ordered.length);
        for (let step = 0; step < ordered.length; step++) {
          const idx = isTop ? step : ordered.length - 1 - step;
          coords[idx] = { x: anchorPos.x + dx * (step + 1), y: anchorPos.y + dy * (step + 1) };
        }
        const axis: 'H' | 'V' = dx !== 0 ? 'H' : 'V';
        tryCommit([], coords, joinIdx, axis, 0);
      }

      // ---- Placement Family B: Clean 1-Corner Step-Out Parallel Ramp (0 stretch!! Chart #4/#8 style!) ----
      // Step 2 cells perpendicularly (creating a crisp 1-cell hollow window!), then run the rest straight!
      if (ordered.length >= 3) {
        for (const stepDir of [1, 3] as const) {
          // Step East or West 2 cells, then turn South (if isTop) or North (if isBot)
          const dx = DX4[stepDir];
          const dy = isTop ? 1 : -1;
          const coords: Array<{ x: number; y: number }> = new Array(ordered.length);
          for (let step = 0; step < ordered.length; step++) {
            const idx = isTop ? step : ordered.length - 1 - step;
            if (step < 2) {
              coords[idx] = { x: anchorPos.x + dx * (step + 1), y: anchorPos.y };
            } else {
              coords[idx] = {
                x: anchorPos.x + dx * 2,
                y: anchorPos.y + dy * (step - 1),
              };
            }
          }
          tryCommit([], coords, joinIdx, 'V', 1.5);
        }
        for (const stepDir of [0, 2] as const) {
          // Step North or South 2 cells, then turn East or West
          const dy = DY4[stepDir];
          for (const turnX of [-1, 1]) {
            const coords: Array<{ x: number; y: number }> = new Array(ordered.length);
            for (let step = 0; step < ordered.length; step++) {
              const idx = isTop ? step : ordered.length - 1 - step;
              if (step < 2) {
                coords[idx] = { x: anchorPos.x, y: anchorPos.y + dy * (step + 1) };
              } else {
                coords[idx] = {
                  x: anchorPos.x + turnX * (step - 1),
                  y: anchorPos.y + dy * 2,
                };
              }
            }
            tryCommit([], coords, joinIdx, 'H', 2.0);
          }
        }
      }

      // ---- Placement Family D: Zero-Stretch 90-Degree L-Fold (Loop-Closing Bend! Ref Charts #1/#3/#6/#8!) ----
      // Walk `bendAt` steps (3..len-2) outward, then turn 90 degrees to wrap compactly & close hollow loops!
      if (ordered.length >= 5) {
        for (let d1 = 0; d1 < 4; d1++) {
          const dx1 = DX4[d1],
            dy1 = DY4[d1];
          const turnDirs = dx1 !== 0 ? [0, 2] : [1, 3];
          for (let bendAt = 3; bendAt <= ordered.length - 2; bendAt++) {
            for (const d2 of turnDirs) {
              const dx2 = DX4[d2],
                dy2 = DY4[d2];
              const coords: Array<{ x: number; y: number }> = new Array(ordered.length);
              for (let step = 0; step < ordered.length; step++) {
                const idx = isTop ? step : ordered.length - 1 - step;
                if (step < bendAt) {
                  coords[idx] = {
                    x: anchorPos.x + dx1 * (step + 1),
                    y: anchorPos.y + dy1 * (step + 1),
                  };
                } else {
                  const turnStep = step - (bendAt - 1);
                  coords[idx] = {
                    x: anchorPos.x + dx1 * bendAt + dx2 * turnStep,
                    y: anchorPos.y + dy1 * bendAt + dy2 * turnStep,
                  };
                }
              }
              const axis: 'H' | 'V' = dy1 !== 0 || dy2 !== 0 ? 'V' : 'H';
              tryCommit([], coords, joinIdx, axis, 2.2);
            }
          }
        }
      }
    }

    // ---- Placement Family C: Parallel Offset with 1-Cell Hub Bridge (Chart #3 style!) ----
    // Works for ANY `joinIdx` (top, middle, or bottom!) — keeps `ramp` 100% straight with a crisp 1-cell hollow gap!
    // Try lead=1 (and lead=2 on extreme anchors if 1 is blocked)
    const leadMax = isStretchableAnchor(colors[anchorColor]) ? 2 : 1;
    for (let lead = 1; lead <= leadMax; lead++) {
      // Horizontal lead East/West -> Vertical straight ramp centered at `joinIdx`
      for (const sx of [-1, 1]) {
        const leads: Array<{ x: number; y: number }> = [];
        for (let s = 1; s <= lead; s++) leads.push({ x: anchorPos.x + sx * s, y: anchorPos.y });
        const colX = anchorPos.x + sx * (lead + 1);
        const coords: Array<{ x: number; y: number }> = ordered.map((_, idx) => ({
          x: colX,
          y: anchorPos.y + (idx - joinIdx),
        }));
        tryCommit(leads, coords, joinIdx, 'V', 0.5);
      }
      // Vertical lead North/South -> Horizontal straight ramp centered at `joinIdx`
      for (const sy of [-1, 1]) {
        const leads: Array<{ x: number; y: number }> = [];
        for (let s = 1; s <= lead; s++) leads.push({ x: anchorPos.x, y: anchorPos.y + sy * s });
        const rowY = anchorPos.y + sy * (lead + 1);
        for (const dirX of [1, -1]) {
          const coords: Array<{ x: number; y: number }> = ordered.map((_, idx) => ({
            x: anchorPos.x + dirX * (idx - joinIdx),
            y: rowY,
          }));
          tryCommit(leads, coords, joinIdx, 'H', 1.2);
        }
      }
    }

    // Sort best first and keep top diverse candidates
    results.sort((a, b) => a.deltaScore - b.deltaScore);
    return results.slice(0, 8);
  };

  // Helper: attach any side branches belonging to `rampId` immediately (luminance-aware direction order!)
  const sideBranchesByRamp = new Map<number, SideBranch[]>();
  for (const sb of decomp.sideBranches) {
    const arr = sideBranchesByRamp.get(sb.parentRampId) ?? [];
    arr.push(sb);
    sideBranchesByRamp.set(sb.parentRampId, arr);
  }

  const attachSideBranchesForRamp = (board: GridBoard, rampId: number): boolean => {
    const sbs = sideBranchesByRamp.get(rampId);
    if (!sbs || sbs.length === 0) return true;

    // Backtrack jointly over all side branches on this ramp (usually 1-2) to pick the
    // minimum-vertical-inversion placement (prevents sibling branches from blocking each other!)
    type PlacedPts = { sb: SideBranch; pPos: { x: number; y: number }; pts: Array<{ x: number; y: number }>; invCost: number };
    let bestCombo: PlacedPts[] | null = null;
    let bestCost = Infinity;

    const enumerateOptions = (b: GridBoard, sb: SideBranch): PlacedPts[] => {
      const pPos = b.colorCells.get(sb.parentColorId)?.[0];
      if (!pPos) return [];
      const dL = colors[sb.colorIds[0]].oklab.L - colors[sb.parentColorId].oklab.L;
      const dirCost = (d: number): number => {
        if (Math.abs(dL) < 0.05) return d === 1 || d === 3 ? 0 : 1;
        const wantUp = opts.brightOnTop ? dL > 0 : dL < 0;
        if (wantUp) return d === 0 ? 0 : d === 1 || d === 3 ? 2 : 25;
        return d === 2 ? 0 : d === 1 || d === 3 ? 2 : 25;
      };
      const dirs = [0, 1, 2, 3].sort((a, b2) => dirCost(a) - dirCost(b2));
      const candidates: Array<{ pts: Array<{ x: number; y: number }>; invCost: number }> = [];
      for (const d of dirs) {
        const dx = DX4[d],
          dy = DY4[d];
        const pts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < sb.colorIds.length; i++) {
          pts.push({ x: pPos.x + dx * (i + 1), y: pPos.y + dy * (i + 1) });
        }
        candidates.push({ pts, invCost: dirCost(d) });
      }
      if (sb.colorIds.length >= 2) {
        for (const d1 of dirs) {
          const dx1 = DX4[d1],
            dy1 = DY4[d1];
          const turns = dx1 !== 0 ? [2, 0] : [1, 3];
          for (const d2 of turns) {
            const dx2 = DX4[d2],
              dy2 = DY4[d2];
            const pts: Array<{ x: number; y: number }> = [{ x: pPos.x + dx1, y: pPos.y + dy1 }];
            for (let i = 1; i < sb.colorIds.length; i++) {
              pts.push({ x: pPos.x + dx1 + dx2 * i, y: pPos.y + dy1 + dy2 * i });
            }
            candidates.push({ pts, invCost: dirCost(d1) + 1.5 });
          }
        }
      }

      const valid: PlacedPts[] = [];
      for (const cand of candidates) {
        let ok = true;
        const localOcc = new Set<string>();
        for (let i = 0; i < cand.pts.length; i++) {
          const p = cand.pts[i];
          const k = posKey(p.x, p.y);
          if (b.has(p.x, p.y) || localOcc.has(k)) {
            ok = false;
            break;
          }
          localOcc.add(k);
          const allowed = new Set<number>(i === 0 ? [sb.parentColorId] : [sb.colorIds[i - 1]]);
          if (b.countForeignTouches(p.x, p.y, allowed) > 0) {
            ok = false;
            break;
          }
        }
        if (ok) valid.push({ sb, pPos, pts: cand.pts, invCost: cand.invCost });
      }
      return valid;
    };

    const dfs = (idx: number, curBoard: GridBoard, chosen: PlacedPts[], accCost: number) => {
      if (accCost >= bestCost) return;
      if (idx === sbs.length) {
        bestCost = accCost;
        bestCombo = [...chosen];
        return;
      }
      const optsForIdx = enumerateOptions(curBoard, sbs[idx]);
      for (const opt of optsForIdx) {
        const nb = curBoard.clone();
        let px = opt.pPos.x,
          py = opt.pPos.y,
          pid = opt.sb.parentColorId;
        for (let i = 0; i < opt.pts.length; i++) {
          nb.setCell({ x: opt.pts[i].x, y: opt.pts[i].y, kind: 'node', colorId: opt.sb.colorIds[i] });
          nb.addSeam(px, py, opt.pts[i].x, opt.pts[i].y);
          nb.markEdge(pid, opt.sb.colorIds[i], 0, false);
          px = opt.pts[i].x;
          py = opt.pts[i].y;
          pid = opt.sb.colorIds[i];
        }
        chosen.push(opt);
        dfs(idx + 1, nb, chosen, accCost + opt.invCost);
        chosen.pop();
      }
    };

    dfs(0, board, [], 0);
    if (!bestCombo) return false;
    for (const opt of bestCombo as PlacedPts[]) {
      let px = opt.pPos.x,
        py = opt.pPos.y,
        pid = opt.sb.parentColorId;
      for (let i = 0; i < opt.pts.length; i++) {
        board.setCell({ x: opt.pts[i].x, y: opt.pts[i].y, kind: 'node', colorId: opt.sb.colorIds[i] });
        board.addSeam(px, py, opt.pts[i].x, opt.pts[i].y);
        board.markEdge(pid, opt.sb.colorIds[i], 0, false);
        px = opt.pts[i].x;
        py = opt.pts[i].y;
        pid = opt.sb.colorIds[i];
      }
    }
    return true;
  };

  // Attach any side branches belonging to the seed ramp immediately!
  if (!attachSideBranchesForRamp(beam[0].board, seedRamp.id)) return null;

  // Beam search over all remaining ramps!
  const beamWidth = m <= 6 ? 16 : m <= 14 ? 14 : m <= 20 ? 8 : 5;

  for (let step = 1; step < m; step++) {
    const nextBeam: BeamState[] = [];

    for (const st of beam) {
      // Pick the single best unplaced ramp connected to st.placedRamps (strongest link first, longer ramps first)
      let chosenRamp: PrimaryRamp | null = null;
      let candidateLinks: Array<{ anchorColor: number; joinColor: number; cost: number }> = [];

      let bestLinkScore = Infinity;
      for (const r of ramps) {
        if (st.placedRamps.has(r.id)) continue;
        const linksToPlaced = (rampLinks.get(r.id) ?? []).filter((l) =>
          st.placedRamps.has(l.otherRamp)
        );
        if (linksToPlaced.length === 0) continue;
        linksToPlaced.sort((a, b) => a.cost - b.cost);
        const sc = linksToPlaced[0].cost - r.colorIds.length * 0.04;
        if (sc < bestLinkScore) {
          bestLinkScore = sc;
          chosenRamp = r;
          candidateLinks = linksToPlaced.slice(0, 3).map((l) => ({
            anchorColor: l.otherColor,
            joinColor: l.myColor,
            cost: l.cost,
          }));
        }
      }

      if (!chosenRamp) {
        chosenRamp = ramps.find((r) => !st.placedRamps.has(r.id)) ?? null;
        if (!chosenRamp) continue;
        const fb = bestFallbackLink(st.placedRamps, chosenRamp);
        if (fb) candidateLinks = [{ anchorColor: fb.anchorColor, joinColor: fb.myColor, cost: fb.cost }];
      }

      // ALWAYS also include the best zero-stretch ENDPOINT links (darkest & lightest ends of chosenRamp)
      // so ramps can attach cleanly at their bright/dark tips instead of forcing midtone stretches!
      const seenPair = new Set<string>(candidateLinks.map((c) => `${c.anchorColor}:${c.joinColor}`));
      const endpoints =
        chosenRamp.colorIds.length >= 2
          ? [chosenRamp.colorIds[0], chosenRamp.colorIds[chosenRamp.colorIds.length - 1]]
          : [chosenRamp.colorIds[0]];
      for (const ep of endpoints) {
        let bestAnch = -1;
        let bestD = Infinity;
        for (const rId of st.placedRamps) {
          for (const anc of ramps[rId].colorIds) {
            const ca = colors[anc],
              ce = colors[ep];
            const d = Math.hypot(
              ca.oklab.L - ce.oklab.L,
              ca.oklab.a - ce.oklab.a,
              ca.oklab.b - ce.oklab.b
            );
            if (d < bestD) {
              bestD = d;
              bestAnch = anc;
            }
          }
        }
        if (bestAnch >= 0 && bestD <= 0.36 && !seenPair.has(`${bestAnch}:${ep}`)) {
          seenPair.add(`${bestAnch}:${ep}`);
          candidateLinks.push({ anchorColor: bestAnch, joinColor: ep, cost: bestD });
        }
      }

      const expansions: Array<{ board: GridBoard; axis: 'H' | 'V'; deltaScore: number }> = [];
      for (const cl of candidateLinks) {
        const rawExps = generateRampPlacements(st, chosenRamp, cl.anchorColor, cl.joinColor);
        for (const exp of rawExps) {
          // Immediately attach this ramp's side branches so they are NEVER boxed in later!
          if (attachSideBranchesForRamp(exp.board, chosenRamp.id)) {
            expansions.push(exp);
          }
        }
      }

      // If strict 0-touch expansions failed from primary link, try exposed perimeter fallback anchors
      if (expansions.length === 0) {
        const exposedPairs: Array<{ anchorColor: number; myColor: number; cost: number }> = [];
        for (const rId of st.placedRamps) {
          for (const anc of ramps[rId].colorIds) {
            const p = st.board.colorCells.get(anc)?.[0];
            if (!p) continue;
            // Only consider anchors that have at least one open orthogonal neighbor
            let hasOpen = false;
            for (let d = 0; d < 4; d++) {
              if (!st.board.has(p.x + DX4[d], p.y + DY4[d])) {
                hasOpen = true;
                break;
              }
            }
            if (!hasOpen) continue;
            const ca = colors[anc];
            for (const b of chosenRamp.colorIds) {
              const cb = colors[b];
              const dist = Math.hypot(
                ca.oklab.L - cb.oklab.L,
                ca.oklab.a - cb.oklab.a,
                ca.oklab.b - cb.oklab.b
              );
              exposedPairs.push({ anchorColor: anc, myColor: b, cost: dist });
            }
          }
        }
        exposedPairs.sort((x, y) => x.cost - y.cost);
        const triedAnchors = new Set<number>();
        const maxFallbackTries = m > 14 ? 28 : 4;
        for (const fb of exposedPairs) {
          if (triedAnchors.has(fb.anchorColor)) continue;
          triedAnchors.add(fb.anchorColor);
          for (const exp of generateRampPlacements(st, chosenRamp, fb.anchorColor, fb.myColor)) {
            if (attachSideBranchesForRamp(exp.board, chosenRamp.id)) {
              expansions.push(exp);
            }
          }
          if (expansions.length > 0 || triedAnchors.size >= maxFallbackTries) break;
        }
      }

      expansions.sort((a, b) => a.deltaScore - b.deltaScore);
      for (const exp of expansions.slice(0, 5)) {
        const np = new Set(st.placedRamps);
        np.add(chosenRamp.id);
        const na = new Map(st.rampAxes);
        na.set(chosenRamp.id, exp.axis);
        nextBeam.push({
          board: exp.board,
          placedRamps: np,
          rampAxes: na,
          score: exp.deltaScore,
        });
      }
    }

    if (nextBeam.length === 0) return null;

    // Deduplicate identical silhouettes and keep top `beamWidth`
    nextBeam.sort((a, b) => a.score - b.score);
    const seenSig = new Set<string>();
    beam = [];
    for (const cand of nextBeam) {
      const bnd = cand.board.bounds();
      const sig = `${bnd.w}x${bnd.h}:${cand.board.cells.size}:${Math.round(cand.score * 2)}`;
      if (seenSig.has(sig)) continue;
      seenSig.add(sig);
      beam.push(cand);
      if (beam.length >= beamWidth) break;
    }
  }

  // Pick winning complete board from beam and close any clean 1-2 cell extreme-anchor loops!
  for (const winner of beam) {
    const board = winner.board.clone();

    // Optional clean short loop-closing pass: if an official link sits within 1-2 empty cells
    // AND can close cleanly with an extreme anchor color and ZERO false touches, close the loop!
    for (const l of decomp.links) {
      if (board.realizedEdgeMap.has(edgeKey(l.fromColor, l.toColor))) continue;
      const pA = board.colorCells.get(l.fromColor)?.[0];
      const pB = board.colorCells.get(l.toColor)?.[0];
      if (!pA || !pB) continue;
      const man = Math.abs(pA.x - pB.x) + Math.abs(pA.y - pB.y);
      if (man === 1) {
        board.addSeam(pA.x, pA.y, pB.x, pB.y);
        board.markEdge(l.fromColor, l.toColor, 0, false);
        continue;
      }
      if (man > 3) continue; // strict max 2 stretched cells!
      const anchA = isStretchableAnchor(colors[l.fromColor]);
      const anchB = isStretchableAnchor(colors[l.toColor]);
      if (!anchA && !anchB) continue;
      const stretchId = anchA ? l.fromColor : l.toColor;

      // Try both L-paths
      for (const horizFirst of [true, false]) {
        const pts: Array<{ x: number; y: number }> = [];
        let cx = pA.x,
          cy = pA.y;
        const sx = Math.sign(pB.x - pA.x),
          sy = Math.sign(pB.y - pA.y);
        const goX = () => {
          while (cx !== pB.x) {
            cx += sx;
            if (cx === pB.x && cy === pB.y) break;
            pts.push({ x: cx, y: cy });
          }
        };
        const goY = () => {
          while (cy !== pB.y) {
            cy += sy;
            if (cx === pB.x && cy === pB.y) break;
            pts.push({ x: cx, y: cy });
          }
        };
        if (horizFirst) {
          goX();
          goY();
        } else {
          goY();
          goX();
        }
        const allowed = new Set<number>([l.fromColor, l.toColor]);
        if (
          pts.length > 0 &&
          pts.length <= 2 &&
          pts.every((pt) => !board.has(pt.x, pt.y) && board.countForeignTouches(pt.x, pt.y, allowed) === 0)
        ) {
          let px = pA.x,
            py = pA.y;
          for (const pt of pts) {
            board.setCell({ x: pt.x, y: pt.y, kind: 'stretch', colorId: stretchId });
            board.addSeam(px, py, pt.x, pt.y);
            px = pt.x;
            py = pt.y;
          }
          board.addSeam(px, py, pB.x, pB.y);
          board.markEdge(l.fromColor, l.toColor, pts.length, false);
          break;
        }
      }
    }

    return board;
  }

  return null;
}

// ============================================================================
// ARCHETYPE 3: Hollow-Loop Architectural Columns (Great for 12-16 color palettes like Sweetie 16, DB16, PICO-8!)
// ============================================================================
function orderRampsHorizontally(
  ramps: PrimaryRamp[],
  links: RampLink[],
  preferNeutralCenter: boolean,
  greedyLinks = false
): PrimaryRamp[] {
  const m = ramps.length;
  if (m <= 1) return [...ramps];

  const linkW: number[][] = Array.from({ length: m }, () => new Array(m).fill(0));
  for (const l of links) {
    const w = l.role === 'bridge' ? 1.8 : 2.6;
    linkW[l.fromRamp][l.toRamp] += w;
    linkW[l.toRamp][l.fromRamp] += w;
  }

  const pairScore = (i: number, j: number): number => {
    let sc = linkW[i][j] * 14.0;
    const ri = ramps[i];
    const rj = ramps[j];
    if (!ri.isNeutral && !rj.isNeutral) {
      const dh = hueDiffDeg(ri.meanHue, rj.meanHue);
      sc += Math.max(0, (90 - dh) / 90) * 1.8;
    } else if (ri.isNeutral !== rj.isNeutral) {
      sc += 0.4;
    }
    return sc;
  };

  if (m <= 11 && !greedyLinks) {
    const full = 1 << m;
    const dp = new Float64Array(full * m).fill(-1e9);
    const parent = new Int8Array(full * m).fill(-1);

    for (let i = 0; i < m; i++) {
      let startBias = 0;
      if (!preferNeutralCenter && ramps[i].isNeutral) startBias = 0.6;
      else if (!ramps[i].isNeutral && ramps[i].meanHue >= 200 && ramps[i].meanHue <= 280) {
        startBias = 0.3;
      }
      dp[(1 << i) * m + i] = startBias;
    }

    for (let mask = 1; mask < full; mask++) {
      const pop = popcount(mask);
      for (let last = 0; last < m; last++) {
        if (!(mask & (1 << last))) continue;
        const cur = dp[mask * m + last];
        if (cur <= -1e8) continue;

        for (let nxt = 0; nxt < m; nxt++) {
          if (mask & (1 << nxt)) continue;
          const nmask = mask | (1 << nxt);
          let gain = pairScore(last, nxt);
          if (preferNeutralCenter && ramps[nxt].isNeutral) {
            gain += Math.abs(pop - Math.floor(m / 2)) === 0 ? 1.2 : 0;
          }
          const cand = cur + gain;
          const idx = nmask * m + nxt;
          if (cand > dp[idx]) {
            dp[idx] = cand;
            parent[idx] = last;
          }
        }
      }
    }

    let bestEnd = 0;
    let bestVal = -1e9;
    const lastMask = full - 1;
    for (let i = 0; i < m; i++) {
      if (dp[lastMask * m + i] > bestVal) {
        bestVal = dp[lastMask * m + i];
        bestEnd = i;
      }
    }

    const order: number[] = [];
    let mask = lastMask;
    let cur = bestEnd;
    while (cur !== -1) {
      order.push(cur);
      const prev = parent[mask * m + cur];
      mask ^= 1 << cur;
      cur = prev;
    }
    order.reverse();
    return order.map((i) => ramps[i]);
  }

  if (greedyLinks) {
    // Greedy link-chaining order (works cleanly for large 12..40 ramp palettes)
    const used = new Set<number>();
    let cur = ramps.findIndex((r) => r.isNeutral);
    if (cur < 0) {
      cur = Array.from({ length: m }, (_, i) => i).reduce((best, i) =>
        ramps[i].colorIds.length > ramps[best].colorIds.length ? i : best
      );
    }
    const seq: number[] = [cur];
    used.add(cur);
    while (seq.length < m) {
      let bestNext = -1;
      let bestSc = -Infinity;
      for (let i = 0; i < m; i++) {
        if (used.has(i)) continue;
        const sc = pairScore(cur, i);
        if (sc > bestSc) {
          bestSc = sc;
          bestNext = i;
        }
      }
      seq.push(bestNext);
      used.add(bestNext);
      cur = bestNext;
    }
    return seq.map((i) => ramps[i]);
  }

  const neutrals = Array.from({ length: m }, (_, i) => i).filter((i) => ramps[i].isNeutral);
  const chromas = Array.from({ length: m }, (_, i) => i)
    .filter((i) => !ramps[i].isNeutral)
    .sort((a, b) => ramps[a].meanHue - ramps[b].meanHue);

  if (preferNeutralCenter && neutrals.length > 0) {
    const mid = Math.floor(chromas.length / 2);
    return [...chromas.slice(0, mid), ...neutrals, ...chromas.slice(mid)].map((i) => ramps[i]);
  }
  return [...neutrals, ...chromas].map((i) => ramps[i]);
}

function popcount(x: number): number {
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

function unifyComponents(board: GridBoard, decomp: RampDecomposition): void {
  const colors = decomp.colors;
  const linkPairSet = new Set<string>(decomp.links.map((l) => edgeKey(l.fromColor, l.toColor)));

  const getSeamlessComponents = (): Array<Array<GridCell>> => {
    const visited = new Set<string>();
    const comps: Array<Array<GridCell>> = [];
    for (const cell of board.cells.values()) {
      const startK = posKey(cell.x, cell.y);
      if (visited.has(startK)) continue;
      const comp: GridCell[] = [];
      const q: GridCell[] = [cell];
      visited.add(startK);
      for (let i = 0; i < q.length; i++) {
        const cur = q[i];
        comp.push(cur);
        for (let d = 0; d < 4; d++) {
          const nx = cur.x + DX4[d],
            ny = cur.y + DY4[d];
          const nk = posKey(nx, ny);
          if (visited.has(nk)) continue;
          const nb = board.get(nx, ny);
          if (nb && board.hasSeam(cur.x, cur.y, nx, ny)) {
            visited.add(nk);
            q.push(nb);
          }
        }
      }
      comps.push(comp);
    }
    return comps;
  };

  const evalLPath = (
    pA: { x: number; y: number },
    cA: number,
    pB: { x: number; y: number },
    cB: number,
    horizFirst: boolean
  ): { path: Array<{ x: number; y: number }>; badTouches: number } | null => {
    const pts: Array<{ x: number; y: number }> = [];
    let cx = pA.x,
      cy = pA.y;
    const sx = Math.sign(pB.x - pA.x),
      sy = Math.sign(pB.y - pA.y);
    const goX = () => {
      while (cx !== pB.x) {
        cx += sx;
        if (cx === pB.x && cy === pB.y) break;
        pts.push({ x: cx, y: cy });
      }
    };
    const goY = () => {
      while (cy !== pB.y) {
        cy += sy;
        if (cx === pB.x && cy === pB.y) break;
        pts.push({ x: cx, y: cy });
      }
    };
    if (horizFirst) {
      goX();
      goY();
    } else {
      goY();
      goX();
    }
    const allowed = new Set<number>([cA, cB]);
    let badTouches = 0;
    for (const pt of pts) {
      if (board.has(pt.x, pt.y)) return null;
      badTouches += board.countForeignTouches(pt.x, pt.y, allowed);
    }
    return { path: pts, badTouches };
  };

  let guard = 0;
  while (guard++ < decomp.ramps.length + 6) {
    const comps = getSeamlessComponents();
    if (comps.length <= 1) break;
    comps.sort((a, b) => b.length - a.length);
    const mainComp = comps[0];

    let bestJoin: {
      cellA: GridCell;
      cellB: GridCell;
      stretchColor: number;
      path: Array<{ x: number; y: number }>;
      score: number;
    } | null = null;

    for (let ci = 1; ci < comps.length; ci++) {
      for (const a of mainComp) {
        if (a.kind !== 'node') continue;
        for (const b of comps[ci]) {
          if (b.kind !== 'node') continue;
          const man = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
          if (man > 5) continue;
          const colA = colors[a.colorId],
            colB = colors[b.colorId];
          const dOk = Math.hypot(
            colA.oklab.L - colB.oklab.L,
            colA.oklab.a - colB.oklab.a,
            colA.oklab.b - colB.oklab.b
          );
          const anchA = isStretchableAnchor(colA),
            anchB = isStretchableAnchor(colB);
          const stretchColor = anchA
            ? a.colorId
            : anchB
              ? b.colorId
              : colA.oklch.C <= colB.oklch.C
                ? a.colorId
                : b.colorId;
          const paths =
            man === 1
              ? [{ path: [] as Array<{ x: number; y: number }>, badTouches: 0 }]
              : [
                  evalLPath(a, a.colorId, b, b.colorId, true),
                  evalLPath(a, a.colorId, b, b.colorId, false),
                ].filter(
                  (x): x is { path: Array<{ x: number; y: number }>; badTouches: number } =>
                    x !== null
                );

          for (const cand of paths) {
            if (cand.path.length > 3) continue;
            const score =
              cand.path.length * (isStretchableAnchor(colors[stretchColor]) ? 2.5 : 8.0) +
              cand.badTouches * 45.0 +
              dOk * 18.0 -
              (linkPairSet.has(edgeKey(a.colorId, b.colorId)) ? 10.0 : 0);
            if (!bestJoin || score < bestJoin.score) {
              bestJoin = { cellA: a, cellB: b, stretchColor, path: cand.path, score };
            }
          }
        }
      }
    }

    if (bestJoin) {
      let px = bestJoin.cellA.x,
        py = bestJoin.cellA.y;
      for (const pt of bestJoin.path) {
        board.setCell({ x: pt.x, y: pt.y, kind: 'stretch', colorId: bestJoin.stretchColor });
        board.addSeam(px, py, pt.x, pt.y);
        px = pt.x;
        py = pt.y;
      }
      board.addSeam(px, py, bestJoin.cellB.x, bestJoin.cellB.y);
      board.markEdge(bestJoin.cellA.colorId, bestJoin.cellB.colorId, bestJoin.path.length, false);
    } else {
      break;
    }
  }
}

function buildHollowColumns(
  decomp: RampDecomposition,
  opts: LayoutOptions,
  preferNeutralCenter: boolean,
  greedyLinks = false,
  rowCount = 1,
  presortedRamps?: PrimaryRamp[]
): GridBoard {
  const board = new GridBoard();
  const colors = decomp.colors;
  const orderedRamps =
    presortedRamps ?? orderRampsHorizontally(decomp.ramps, decomp.links, preferNeutralCenter, greedyLinks);
  const m = orderedRamps.length;
  if (m === 0) return board;

  if (rowCount > 1 && m >= rowCount * 3) {
    // Multi-tier stacked hollow rows for large palettes (alternating vertical polarity so shadows meet shadows!)
    const perRow = Math.ceil(m / rowCount);
    let yCursor = 0;
    for (let rIdx = 0; rIdx < rowCount; rIdx++) {
      const slice = orderedRamps.slice(rIdx * perRow, (rIdx + 1) * perRow);
      if (slice.length === 0) continue;
      const sliceIds = new Set(slice.map((r) => r.id));
      const subDecomp: RampDecomposition = {
        ...decomp,
        ramps: slice,
        sideBranches: decomp.sideBranches.filter((sb) => sliceIds.has(sb.parentRampId)),
        links: decomp.links.filter((l) => sliceIds.has(l.fromRamp) && sliceIds.has(l.toRamp)),
      };
      // Alternate brightOnTop between stacked tiers so touching boundaries match in luminance (dark-to-dark / light-to-light)
      const tierOpts: LayoutOptions = rIdx % 2 === 1 ? { ...opts, brightOnTop: !opts.brightOnTop } : opts;
      const rowBoard = buildHollowColumns(subDecomp, tierOpts, false, false, 1, slice);
      const bnd = rowBoard.bounds();
      const shiftX = -bnd.minX;
      const shiftY = yCursor - bnd.minY;
      for (const cell of rowBoard.cells.values()) {
        board.setCell({
          ...cell,
          x: cell.x + shiftX,
          y: cell.y + shiftY,
        });
      }
      for (const sk of rowBoard.seamlessPairs) {
        const [a, b] = sk.split('|');
        const [ax, ay] = a.split(',').map(Number);
        const [bx, by] = b.split(',').map(Number);
        board.addSeam(ax + shiftX, ay + shiftY, bx + shiftX, by + shiftY);
      }
      for (const re of rowBoard.realizedEdgeMap.values()) {
        board.markEdge(re.u, re.v, re.stretchCount, re.usesBridge);
      }
      yCursor += bnd.h + 1;
    }
    unifyComponents(board, decomp);
    return board;
  }

  const rampToCol = new Map<number, number>();
  orderedRamps.forEach((r, colIdx) => rampToCol.set(r.id, colIdx));

  const colColors: number[][] = orderedRamps.map((r) =>
    opts.brightOnTop ? [...r.colorIds].reverse() : [...r.colorIds]
  );

  const maxLen = Math.max(...colColors.map((c) => c.length));
  const refH = Math.max(maxLen, 5);
  const targetY = (cid: number) =>
    Math.round((opts.brightOnTop ? 1 - colors[cid].oklab.L : colors[cid].oklab.L) * (refH - 1));

  const yTop: number[] = colColors.map((ids) => {
    let s = 0;
    for (let i = 0; i < ids.length; i++) s += targetY(ids[i]) - i;
    return Math.round(s / ids.length);
  });

  interface AdjLink {
    colA: number;
    idxA: number;
    colorA: number;
    colB: number;
    idxB: number;
    colorB: number;
    role: RampLink['role'];
  }
  const adjLinks: AdjLink[] = [];
  for (const l of decomp.links) {
    const cA = rampToCol.get(l.fromRamp),
      cB = rampToCol.get(l.toRamp);
    if (cA === undefined || cB === undefined || Math.abs(cA - cB) !== 1) continue;
    const lc = Math.min(cA, cB),
      rc = Math.max(cA, cB);
    const lCol = cA === lc ? l.fromColor : l.toColor;
    const rCol = cA === lc ? l.toColor : l.fromColor;
    const iL = colColors[lc].indexOf(lCol),
      iR = colColors[rc].indexOf(rCol);
    if (iL >= 0 && iR >= 0) {
      adjLinks.push({ colA: lc, idxA: iL, colorA: lCol, colB: rc, idxB: iR, colorB: rCol, role: l.role });
    }
  }

  for (let sweep = 0; sweep < 20; sweep++) {
    for (let k = 0; k < m; k++) {
      let bestY = yTop[k],
        bestCost = Infinity;
      for (let candY = yTop[k] - 3; candY <= yTop[k] + 3; candY++) {
        let cost = 0;
        for (let i = 0; i < colColors[k].length; i++) {
          const d = candY + i - targetY(colColors[k][i]);
          cost += d * d * 0.75;
        }
        for (const al of adjLinks) {
          if (al.colA !== k && al.colB !== k) continue;
          const yA = (al.colA === k ? candY : yTop[al.colA]) + al.idxA;
          const yB = (al.colB === k ? candY : yTop[al.colB]) + al.idxB;
          cost += Math.abs(yA - yB) * (al.role === 'bridge' ? 5.0 : 3.5);
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestY = candY;
        }
      }
      yTop[k] = bestY;
    }
  }

  const branchesByCol = new Map<number, SideBranch[]>();
  for (const sb of decomp.sideBranches) {
    const col = rampToCol.get(sb.parentRampId);
    if (col === undefined) continue;
    if (!branchesByCol.has(col)) branchesByCol.set(col, []);
    branchesByCol.get(col)!.push(sb);
  }

  const colX: number[] = new Array(m).fill(0);
  for (let k = 1; k < m; k++) {
    const prevBr = branchesByCol.get(k - 1) ?? [];
    let extra = 0;
    if (k - 1 > 0 && prevBr.length > 0) {
      for (const pb of prevBr) {
        const py = yTop[k - 1] + colColors[k - 1].indexOf(pb.parentColorId);
        if (py >= yTop[k] - 1 && py <= yTop[k] + colColors[k].length) {
          extra = Math.max(extra, pb.colorIds.length);
        }
      }
    }
    colX[k] = colX[k - 1] + 2 + extra;
  }

  const placedPos = new Map<number, { x: number; y: number }>();
  for (let k = 0; k < m; k++) {
    const x = colX[k];
    for (let i = 0; i < colColors[k].length; i++) {
      const y = yTop[k] + i;
      const cid = colColors[k][i];
      board.setCell({ x, y, kind: 'node', colorId: cid });
      placedPos.set(cid, { x, y });
      if (i > 0) {
        board.addSeam(x, y - 1, x, y);
        board.markEdge(colColors[k][i - 1], cid, 0, false);
      }
    }
  }

  // Place side branches cleanly
  for (let k = 0; k < m; k++) {
    for (const sb of branchesByCol.get(k) ?? []) {
      const pPos = placedPos.get(sb.parentColorId);
      if (!pPos) continue;
      const tryDirs = k === 0 ? [-1, 1] : k === m - 1 ? [1, -1] : [1, -1];
      let okDir: number | null = null;
      for (const dx of tryDirs) {
        let ok = true;
        for (let i = 0; i < sb.colorIds.length; i++) {
          const tx = pPos.x + dx * (i + 1);
          const allowed = new Set<number>(i === 0 ? [sb.parentColorId] : [sb.colorIds[i - 1]]);
          if (board.has(tx, pPos.y) || board.countForeignTouches(tx, pPos.y, allowed) > 0) {
            ok = false;
            break;
          }
        }
        if (ok) {
          okDir = dx;
          break;
        }
      }
      if (okDir !== null) {
        let px = pPos.x,
          pid = sb.parentColorId;
        for (let i = 0; i < sb.colorIds.length; i++) {
          const tx = pPos.x + okDir * (i + 1);
          board.setCell({ x: tx, y: pPos.y, kind: 'node', colorId: sb.colorIds[i] });
          placedPos.set(sb.colorIds[i], { x: tx, y: pPos.y });
          board.addSeam(px, pPos.y, tx, pPos.y);
          board.markEdge(pid, sb.colorIds[i], 0, false);
          px = tx;
          pid = sb.colorIds[i];
        }
      }
    }
  }

  // Connect adjacent columns with short crisp bridges (max 2-3 cells, extreme preferred!)
  for (const al of adjLinks) {
    const pA = placedPos.get(al.colorA),
      pB = placedPos.get(al.colorB);
    if (!pA || !pB) continue;
    const man = Math.abs(pA.x - pB.x) + Math.abs(pA.y - pB.y) - 1;
    const colA = colors[al.colorA],
      colB = colors[al.colorB];
    const isExt = isStretchableAnchor(colA) || isStretchableAnchor(colB);
    const maxC = al.role === 'bridge' ? 1 : isExt ? 3 : 2;
    if (man <= 0 || man > maxC) continue;

    const stretchId =
      al.role === 'highlight'
        ? colA.oklab.L >= colB.oklab.L
          ? al.colorA
          : al.colorB
        : al.role === 'shadow'
          ? colA.oklab.L <= colB.oklab.L
            ? al.colorA
            : al.colorB
          : colA.oklch.C <= colB.oklch.C
            ? al.colorA
            : al.colorB;

    const allowed = new Set<number>([al.colorA, al.colorB, stretchId]);
    for (const horizFirst of [true, false]) {
      const pts: Array<{ x: number; y: number }> = [];
      let cx = pA.x,
        cy = pA.y;
      const sx = Math.sign(pB.x - pA.x),
        sy = Math.sign(pB.y - pA.y);
      const goX = () => {
        while (cx !== pB.x) {
          cx += sx;
          if (cx === pB.x && cy === pB.y) break;
          pts.push({ x: cx, y: cy });
        }
      };
      const goY = () => {
        while (cy !== pB.y) {
          cy += sy;
          if (cx === pB.x && cy === pB.y) break;
          pts.push({ x: cx, y: cy });
        }
      };
      if (horizFirst) {
        goX();
        goY();
      } else {
        goY();
        goX();
      }
      if (
        pts.length > 0 &&
        pts.length <= maxC &&
        pts.every((pt) => !board.has(pt.x, pt.y) && board.countForeignTouches(pt.x, pt.y, allowed) === 0)
      ) {
        let px = pA.x,
          py = pA.y;
        for (const pt of pts) {
          board.setCell({ x: pt.x, y: pt.y, kind: 'stretch', colorId: stretchId });
          board.addSeam(px, py, pt.x, pt.y);
          px = pt.x;
          py = pt.y;
        }
        board.addSeam(px, py, pB.x, pB.y);
        board.markEdge(al.colorA, al.colorB, pts.length, false);
        break;
      }
    }
  }

  unifyComponents(board, decomp);
  return board;
}

// ============================================================================
// ARCHETYPE 4: Pure Chromatic Ring (Chart #2 / Chromatic Loop 12!)
// ============================================================================
function buildPureCycleRing(decomp: RampDecomposition, opts: LayoutOptions): GridBoard | null {
  const cycle = decomp.pureCycle;
  if (!cycle || cycle.length < 4) return null;

  const board = new GridBoard();
  const colors = decomp.colors;
  let brightIdx = 0;
  for (let i = 1; i < cycle.length; i++) {
    if (
      opts.brightOnTop
        ? colors[cycle[i]].oklab.L > colors[cycle[brightIdx]].oklab.L
        : colors[cycle[i]].oklab.L < colors[cycle[brightIdx]].oklab.L
    ) {
      brightIdx = i;
    }
  }
  const rot = [...cycle.slice(brightIdx), ...cycle.slice(0, brightIdx)];
  const k = rot.length;
  const needsStretch = k % 2 === 1 ? 1 : k === 4 ? 4 : k === 6 ? 2 : 0;
  const perimeter = k + needsStretch;
  const halfP = perimeter / 2 + 2;
  const W = Math.max(3, Math.ceil(halfP / 2));
  const H = Math.max(3, halfP - W);

  const perimPts: Array<{ x: number; y: number }> = [];
  for (let x = 0; x < W; x++) perimPts.push({ x, y: 0 });
  for (let y = 1; y < H; y++) perimPts.push({ x: W - 1, y });
  for (let x = W - 2; x >= 0; x--) perimPts.push({ x, y: H - 1 });
  for (let y = H - 2; y >= 1; y--) perimPts.push({ x: 0, y });

  let darkIdx = 0;
  for (let i = 1; i < rot.length; i++) {
    if (colors[rot[i]].oklab.L < colors[rot[darkIdx]].oklab.L) darkIdx = i;
  }
  const slots: Array<{ cid: number; isStretch: boolean }> = [];
  let rem = needsStretch;
  for (let i = 0; i < rot.length; i++) {
    slots.push({ cid: rot[i], isStretch: false });
    if (rem > 0 && i === darkIdx) {
      while (rem > 0) {
        slots.push({ cid: rot[i], isStretch: true });
        rem--;
      }
    }
  }

  for (let i = 0; i < perimPts.length; i++) {
    board.setCell({
      x: perimPts[i].x,
      y: perimPts[i].y,
      kind: slots[i].isStretch ? 'stretch' : 'node',
      colorId: slots[i].cid,
    });
  }
  for (let i = 0; i < perimPts.length; i++) {
    const a = perimPts[i],
      b = perimPts[(i + 1) % perimPts.length];
    board.addSeam(a.x, a.y, b.x, b.y);
    if (slots[i].cid !== slots[(i + 1) % perimPts.length].cid) {
      board.markEdge(slots[i].cid, slots[(i + 1) % perimPts.length].cid, 0, false);
    }
  }
  return board;
}

// ============================================================================
// Finalize & Score Layouts (Strict 0-False-Touch Airy Ribbons + Square Containment + Low Stretch!)
// ============================================================================
function finalizeLayout(
  board: GridBoard,
  graph: RampGraph,
  strategy: string,
  opts: LayoutOptions
): GridLayout {
  const bnd = board.bounds();
  const width = Math.max(1, bnd.w);
  const height = Math.max(1, bnd.h);

  const cells: GridCell[] = [];
  const normMap = new Map<string, GridCell>();
  for (const c of board.cells.values()) {
    const nc: GridCell = { ...c, x: c.x - bnd.minX, y: c.y - bnd.minY };
    cells.push(nc);
    normMap.set(posKey(nc.x, nc.y), nc);
  }

  const seamlessPairs = new Set<string>();
  for (const s of board.seamlessPairs) {
    const [a, b] = s.split('|');
    const [x1, y1] = a.split(',').map(Number);
    const [x2, y2] = b.split(',').map(Number);
    seamlessPairs.add(seamKey(x1 - bnd.minX, y1 - bnd.minY, x2 - bnd.minX, y2 - bnd.minY));
  }

  let stretchCells = 0;
  let weightedStretch = 0;
  let bridgeCount = 0;
  let bendCount = 0;
  let falseTouches = 0;
  const nodePos = new Map<number, { x: number; y: number }>();

  for (const c of cells) {
    if (c.kind === 'stretch') {
      stretchCells++;
      weightedStretch += isStretchableAnchor(graph.colors[c.colorId]) ? 4.0 : 16.0;
    }
    if (c.kind === 'bridge') bridgeCount++;
    if (c.kind === 'node') nodePos.set(c.colorId, { x: c.x, y: c.y });

    const n = seamlessPairs.has(seamKey(c.x, c.y, c.x, c.y - 1));
    const s = seamlessPairs.has(seamKey(c.x, c.y, c.x, c.y + 1));
    const e = seamlessPairs.has(seamKey(c.x, c.y, c.x + 1, c.y));
    const w = seamlessPairs.has(seamKey(c.x, c.y, c.x - 1, c.y));
    const deg = (n ? 1 : 0) + (s ? 1 : 0) + (e ? 1 : 0) + (w ? 1 : 0);
    if (deg === 2 && !((n && s) || (e && w))) bendCount++;

    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
    ]) {
      const nb = normMap.get(posKey(c.x + dx, c.y + dy));
      if (!nb || c.kind === 'bridge' || nb.kind === 'bridge') continue;
      if (!seamlessPairs.has(seamKey(c.x, c.y, nb.x, nb.y))) {
        falseTouches++;
      }
    }
  }

  // Count connected components via seamlessPairs
  const visitedComp = new Set<string>();
  let componentCount = 0;
  for (const c of cells) {
    const sk = posKey(c.x, c.y);
    if (visitedComp.has(sk)) continue;
    componentCount++;
    const q = [c];
    visitedComp.add(sk);
    for (let i = 0; i < q.length; i++) {
      const cur = q[i];
      for (let d = 0; d < 4; d++) {
        const nx = cur.x + DX4[d],
          ny = cur.y + DY4[d];
        const nk = posKey(nx, ny);
        if (visitedComp.has(nk)) continue;
        const nb = normMap.get(nk);
        if (nb && seamlessPairs.has(seamKey(cur.x, cur.y, nx, ny))) {
          visitedComp.add(nk);
          q.push(nb);
        }
      }
    }
  }

  // Vertical luminance monotonicity check across primary ramps AND vertical inter-ramp seams!
  let lumTotal = 0;
  let lumAligned = 0;
  if (strategy !== 'dual-band-crossword' && strategy !== 'chromatic-ring') {
    for (const c of cells) {
      const nb = normMap.get(posKey(c.x, c.y + 1));
      if (!nb || c.colorId === nb.colorId) continue;
      if (!seamlessPairs.has(seamKey(c.x, c.y, nb.x, nb.y))) continue;
      const dL = graph.colors[c.colorId].oklab.L - graph.colors[nb.colorId].oklab.L;
      if (Math.abs(dL) < 0.06) continue;
      lumTotal++;
      if (opts.brightOnTop ? dL > 0 : dL < 0) lumAligned++;
    }
  }
  const luminanceScore = lumTotal > 0 ? lumAligned / lumTotal : 1.0;

  // Missing colors check (hard invariant!)
  const missingColors = Math.max(0, graph.colors.length - nodePos.size);

  // Count missing spine edges (exempt dual-band which builds its own exact chromatic ring + spine!)
  let missingSpine = missingColors;
  if (strategy !== 'dual-band-crossword') {
    const spineEdges = graph.edges.filter((e) => e.kind === 'mst' || e.kind === 'manual');
    for (const e of spineEdges) {
      if (!board.realizedEdgeMap.has(edgeKey(e.u, e.v))) missingSpine++;
    }
    // For pure chromatic cycles, ALL cycle edges (including closing wrap-around) are required!
    const pureCycle = graph.decomposition?.pureCycle;
    if (pureCycle && pureCycle.length >= 4) {
      for (let i = 0; i < pureCycle.length; i++) {
        const u = pureCycle[i];
        const v = pureCycle[(i + 1) % pureCycle.length];
        if (!board.realizedEdgeMap.has(edgeKey(u, v))) missingSpine++;
      }
    }
  }

  // Seam color clash penalty
  let seamClashPen = 0;
  for (const re of board.realizedEdgeMap.values()) {
    const cu = graph.colors[re.u],
      cv = graph.colors[re.v];
    const dOk = Math.hypot(
      cu.oklab.L - cv.oklab.L,
      cu.oklab.a - cv.oklab.a,
      cu.oklab.b - cv.oklab.b
    );
    if (dOk > 0.36) seamClashPen += (dOk - 0.36) * 65.0;
  }

  const area = width * height;
  const aspectRatio = Math.max(width, height) / Math.max(1, Math.min(width, height));
  const isMultiRamp = (graph.decomposition?.ramps.length ?? 2) >= 2 && graph.colors.length >= 10;
  const aspectPen = isMultiRamp
    ? Math.max(0, aspectRatio - 1.32) * 32.0 + Math.max(0, aspectRatio - 1.8) * 55.0
    : 0;

  const emptyCells = Math.max(0, area - cells.length);
  const realizedBonus = board.realizedEdgeMap.size * 3.5;

  const totalEnergy =
    missingSpine * 500 +
    Math.max(0, componentCount - 1) * 500 +
    falseTouches * 52 +
    seamClashPen +
    weightedStretch +
    bendCount * 1.6 +
    bridgeCount * 20 +
    (isMultiRamp ? emptyCells * 0.45 : 0) +
    area * 0.25 -
    realizedBonus +
    (1 - luminanceScore) * 36.0 +
    aspectPen;

  const metrics: LayoutMetrics = {
    width,
    height,
    area,
    occupiedCells: cells.length,
    stretchCells,
    bridgeCount,
    bendCount,
    falseTouches,
    missingEdges: missingSpine,
    luminanceScore,
    aspectRatio,
    totalEnergy,
  };

  return {
    strategy,
    width,
    height,
    cells,
    realizedEdges: [...board.realizedEdgeMap.values()],
    seamlessPairs,
    metrics,
  };
}

export function generateLayoutCandidates(
  graph: RampGraph,
  partialOpts: Partial<LayoutOptions> = {}
): GridLayout[] {
  const opts: LayoutOptions = { ...DEFAULT_LAYOUT_OPTIONS, ...partialOpts };
  if (graph.colors.length === 0) {
    return [finalizeLayout(new GridBoard(), graph, 'empty', opts)];
  }

  const decomp: RampDecomposition =
    graph.decomposition ?? decomposeIntoRamps(graph.colors, {}, graph.imageGuidance);

  const candidates: GridLayout[] = [];

  // 1. Pure Chromatic Ring (when palette is a clean closed hue wheel)
  if (decomp.pureCycle) {
    const ring = buildPureCycleRing(decomp, opts);
    if (ring) candidates.push(finalizeLayout(ring, graph, 'chromatic-ring', opts));
  }

  // 2. Dual-Band Hollow Crossword (quantized 2-tier palettes like Vinik 24!)
  if (decomp.dualBand) {
    const dbBoard = buildDualBandCrossword(decomp, opts);
    if (dbBoard) candidates.push(finalizeLayout(dbBoard, graph, 'dual-band-crossword', opts));
  }

  // 3. True 2D Orthogonal Crossword Beam Search (horizontal + vertical ramps, 0 false touches, square growth!)
  if (decomp.ramps.length >= 2) {
    // Pick top 3 seed ramps: longest ramp, neutral spine, and highest-link-degree ramp
    const linkDeg = new Array<number>(decomp.ramps.length).fill(0);
    for (const l of decomp.links) {
      linkDeg[l.fromRamp]++;
      linkDeg[l.toRamp]++;
    }
    const seedIndices = new Set<number>();
    const longestIdx = decomp.ramps.reduce(
      (b, r, i) => (r.colorIds.length > decomp.ramps[b].colorIds.length ? i : b),
      0
    );
    const neutralIdx = decomp.ramps.findIndex((r) => r.isNeutral);
    const hubIdx = linkDeg.reduce((b, d, i) => (d > linkDeg[b] ? i : b), 0);
    seedIndices.add(longestIdx);
    if (neutralIdx >= 0) seedIndices.add(neutralIdx);
    seedIndices.add(hubIdx);

    const seedList = graph.colors.length > 96 ? [...seedIndices].slice(0, 2) : [...seedIndices];
    let variantNum = 0;
    for (const sIdx of seedList) {
      variantNum++;
      const cwV = buildCrossword2D(decomp, opts, sIdx, 'V');
      if (cwV) candidates.push(finalizeLayout(cwV, graph, `crossword-2d-v${variantNum}`, opts));
      const cwH = buildCrossword2D(decomp, opts, sIdx, 'H');
      if (cwH) candidates.push(finalizeLayout(cwH, graph, `crossword-2d-h${variantNum}`, opts));
    }
  }

  // 4. Airy Hollow-Loop Architectural Columns (zero brick walls, crisp 1-cell hollow windows!)
  candidates.push(
    finalizeLayout(buildHollowColumns(decomp, opts, false), graph, 'hollow-columns', opts)
  );
  if (decomp.ramps.length >= 3 && decomp.ramps.some((r) => r.isNeutral)) {
    candidates.push(
      finalizeLayout(buildHollowColumns(decomp, opts, true), graph, 'hollow-neutral-center', opts)
    );
  }
  if (decomp.ramps.length >= 12) {
    candidates.push(
      finalizeLayout(buildHollowColumns(decomp, opts, false, true), graph, 'hollow-linked', opts)
    );
    const tiered = finalizeLayout(buildHollowColumns(decomp, opts, false, false, 2), graph, 'hollow-tiered-2', opts);
    if (tiered.metrics.totalEnergy < 400) {
      candidates.push(tiered);
    }
  }

  candidates.sort((a, b) => a.metrics.totalEnergy - b.metrics.totalEnergy);
  return candidates;
}

export function computeBestLayout(
  graph: RampGraph,
  partialOpts: Partial<LayoutOptions> = {}
): GridLayout {
  return generateLayoutCandidates(graph, partialOpts)[0];
}
