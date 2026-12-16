export interface RGB {
  r: number; // 0-255
  g: number; // 0-255
  b: number; // 0-255
}

export interface OKLab {
  L: number; // 0..1
  a: number; // ~ -0.4..0.4
  b: number; // ~ -0.4..0.4
}

export interface OKLCH {
  L: number; // 0..1
  C: number; // >= 0
  h: number; // 0..360 degrees
}

export interface CIELab {
  L: number;
  a: number;
  b: number;
}

export interface PaletteColor {
  id: number;
  hex: string; // #rrggbb lowercase
  rgb: RGB;
  oklab: OKLab;
  oklch: OKLCH;
  cielab: CIELab;
  name?: string;
}

export interface ImageGuidanceData {
  width: number;
  height: number;
  pixelCounts: number[]; // count of pixels per color id
  /** Symmetric raw 4-conn + weighted 8-conn adjacency count between colors i, j */
  adjCounts: number[][];
  /** Normalized Ochiai / cosine boundary affinity in [0, 1] */
  ochiai: number[][];
  /** Normalized PMI in [0, 1] (clamped non-negative) */
  npmi: number[][];
  /** 3-pixel gradient sandwich evidence: count of A-B-C runs where (i,j) is adjacent */
  gradientSupport: number[][];
  /** Combined image edge affinity score in [0, 1] */
  affinity: number[][];
}

export interface RampEdge {
  u: number; // color id (lower L or lower id)
  v: number; // color id (higher L or higher id)
  /** Combined edge cost (lower = stronger ramp link) */
  cost: number;
  /** Perceptual distance in OKLab */
  deltaE: number;
  /** Signed luminance delta L_v - L_u */
  deltaL: number;
  /** Hue difference in degrees [0..180] */
  deltaH: number;
  /** Image guidance affinity [0..1] if image provided */
  imageAffinity: number;
  /** Edge classification */
  kind: 'mst' | 'loop' | 'manual' | 'llm';
}

import type { RampDecomposition } from './ramps';

export interface RampGraph {
  colors: PaletteColor[];
  edges: RampEdge[];
  /** Extracted human-readable linear ramps (sequences of color ids from dark to light) */
  linearRamps: number[][];
  /** Node degrees */
  degrees: number[];
  /** Median MST perceptual distance (useful scale reference) */
  medianStep: number;
  /** Optional image guidance summary */
  imageGuidance?: ImageGuidanceData;
  /** Structured Ramp-First decomposition (primary shading ramps, side branches, intentional links) */
  decomposition?: RampDecomposition;
}

export interface GraphOptions {
  /** 0 = pure MST tree (no loops), 1 = rich interconnected loops (default 0.55) */
  loopiness: number;
  /** Weight of hue-shift aesthetic prior [0..1] (default 0.35) */
  hueShiftPrior: number;
  /** Weight of image co-occurrence guidance when an image is provided [0..1] (default 0.7) */
  imageWeight: number;
  /** Maximum degree per node in the ramp graph (default 4, up to 6 for stretched hubs) */
  maxDegree: number;
  /** Beta parameter for beta-skeleton collinearity pruning (default 1.25; 1.0 = Gabriel) */
  beta: number;
  /** Drop 3-cycles (triangles) to keep grid-friendly bipartite loops (default true) */
  pruneTriangles: boolean;
  /** Allow splitting into disconnected components if palette has huge gaps (default false) */
  allowDisconnected: boolean;
  /** Manual / LLM edge overrides */
  forcedEdges?: Array<[number, number]>;
  blockedEdges?: Array<[number, number]>;
}

export type CellKind = 'node' | 'stretch' | 'bridge';

export interface GridCell {
  x: number;
  y: number;
  kind: CellKind;
  colorId: number;
  /** For bridges: the color passing underneath, and which axis is on top */
  underColorId?: number;
  overAxis?: 'H' | 'V';
}

export interface RealizedEdge {
  u: number;
  v: number;
  /** Whether this edge passes through a 2.5D bridge */
  usesBridge: boolean;
  /** Number of stretched cells used to realize this edge */
  stretchCount: number;
}

export interface LayoutMetrics {
  width: number;
  height: number;
  area: number;
  occupiedCells: number;
  stretchCells: number;
  bridgeCount: number;
  bendCount: number;
  falseTouches: number;
  missingEdges: number;
  luminanceScore: number; // 0..1 (1 = perfectly monotonic top-to-bottom light-to-dark)
  aspectRatio: number;
  totalEnergy: number; // lower is better
}

export type LayoutStrategyName =
  | 'columnar'
  | 'radial'
  | 'cycle-first'
  | 'hybrid-best';

export interface GridLayout {
  strategy: string;
  width: number;
  height: number;
  cells: GridCell[];
  /** Set of realized undirected edge keys "min-max" that are explicitly connected across touching cells */
  realizedEdges: RealizedEdge[];
  /** Explicit per-cell-pair seam connections: key "x1,y1|x2,y2" -> true if seamless (no dark divider) */
  seamlessPairs: Set<string>;
  metrics: LayoutMetrics;
}

export interface LayoutOptions {
  /** Prefer bright colors at top (default true) */
  brightOnTop: boolean;
  /** Allow 2.5D over/under bridges when planar routing is blocked/too long (default true) */
  allowBridges: boolean;
  /** Max stretched cells allowed per connector edge (default 18) */
  maxStretchPerEdge: number;
  /** Prefer 1-cell empty gaps inside loops (default true) */
  preferHollowLoops: boolean;
  /** Number of SA polish iterations per candidate (default 250) */
  polishIterations: number;
}

export interface RenderOptions {
  cellSize: number;
  borderWidth: number;
  padding: number;
  backgroundColor: string; // hex or 'transparent'
  outlineColor: string;
  showStretchMarkers?: boolean;
  showColorIds?: boolean;
}

export interface LLMRefinementSuggestion {
  addEdges: Array<[number, number]>;
  removeEdges: Array<[number, number]>;
  preferredHubs?: number[];
  layoutHint?: LayoutStrategyName;
  rationale: string;
}

export const MAX_PALETTE_COLORS = 256;

export const DEFAULT_GRAPH_OPTIONS: GraphOptions = {
  loopiness: 0.55,
  hueShiftPrior: 0.35,
  imageWeight: 0.72,
  maxDegree: 4,
  beta: 1.25,
  pruneTriangles: true,
  allowDisconnected: false,
};

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
  brightOnTop: true,
  allowBridges: true,
  maxStretchPerEdge: 18,
  preferHollowLoops: true,
  polishIterations: 250,
};

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  cellSize: 16,
  borderWidth: 2,
  padding: 12,
  backgroundColor: '#66676e',
  outlineColor: '#16161b',
  showStretchMarkers: false,
  showColorIds: false,
};
