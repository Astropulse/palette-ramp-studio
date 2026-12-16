import { hueDiffDeg, oklabDist } from './color';
import { decomposeIntoRamps, shadingStepCost } from './ramps';
import {
  DEFAULT_GRAPH_OPTIONS,
  type GraphOptions,
  type ImageGuidanceData,
  type PaletteColor,
  type RampEdge,
  type RampGraph,
} from './types';

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

/**
 * Stage 1 (Ramp-First):
 * Builds a clean, usable pixel-art RampGraph directly from the Ramp-First decomposition:
 * - Consecutive steps along every primary monotonic shading ramp
 * - Clean short side-branch attachments
 * - Intentional inter-ramp highlight/shadow/bridge links
 * - Plus any manual or LLM edge overrides (`forcedEdges` / `blockedEdges`)
 */
export function buildRampGraph(
  colors: PaletteColor[],
  partialOpts: Partial<GraphOptions> = {},
  imageGuidance?: ImageGuidanceData
): RampGraph {
  const opts: GraphOptions = { ...DEFAULT_GRAPH_OPTIONS, ...partialOpts };
  const n = colors.length;

  if (n <= 1) {
    return {
      colors,
      edges: [],
      linearRamps: n === 1 ? [[0]] : [],
      degrees: new Array(n).fill(0),
      medianStep: 0,
      imageGuidance,
      decomposition: decomposeIntoRamps(colors, opts, imageGuidance),
    };
  }

  const decomp = decomposeIntoRamps(colors, opts, imageGuidance);

  const blockedSet = new Set<string>(
    (opts.blockedEdges ?? []).map(([a, b]) => edgeKey(a, b))
  );
  const forcedList = (opts.forcedEdges ?? []).filter(
    ([a, b]) =>
      a >= 0 && b >= 0 && a < n && b < n && a !== b && !blockedSet.has(edgeKey(a, b))
  );

  const edges: RampEdge[] = [];
  const edgeSet = new Set<string>();
  const degrees = new Array<number>(n).fill(0);

  const addEdge = (a: number, b: number, kind: RampEdge['kind']) => {
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) return;
    const k = edgeKey(a, b);
    if (edgeSet.has(k) || blockedSet.has(k)) return;
    edgeSet.add(k);

    const [dark, light] =
      colors[a].oklab.L <= colors[b].oklab.L ? [colors[a], colors[b]] : [colors[b], colors[a]];
    const deltaE = oklabDist(dark.oklab, light.oklab);
    const deltaL = light.oklab.L - dark.oklab.L;
    const deltaH = hueDiffDeg(dark.oklch.h, light.oklch.h);
    const cost = shadingStepCost(dark, light, opts, imageGuidance);
    const imageAffinity = imageGuidance?.affinity[a]?.[b] ?? 0;

    degrees[dark.id]++;
    degrees[light.id]++;
    edges.push({
      u: dark.id,
      v: light.id,
      cost,
      deltaE,
      deltaL,
      deltaH,
      imageAffinity,
      kind,
    });
  };

  // 1. Primary ramp spine edges (or closed pure cycle)
  if (decomp.pureCycle && decomp.pureCycle.length >= 4) {
    const cyc = decomp.pureCycle;
    for (let i = 0; i < cyc.length; i++) {
      addEdge(cyc[i], cyc[(i + 1) % cyc.length], i === cyc.length - 1 ? 'loop' : 'mst');
    }
  } else {
    for (const ramp of decomp.ramps) {
      for (let i = 0; i + 1 < ramp.colorIds.length; i++) {
        addEdge(ramp.colorIds[i], ramp.colorIds[i + 1], 'mst');
      }
    }
    for (const sb of decomp.sideBranches) {
      if (sb.colorIds.length === 0) continue;
      addEdge(sb.parentColorId, sb.colorIds[0], 'mst');
      for (let i = 0; i + 1 < sb.colorIds.length; i++) {
        addEdge(sb.colorIds[i], sb.colorIds[i + 1], 'mst');
      }
    }
    // 2. Intentional inter-ramp links
    for (const link of decomp.links) {
      if (degrees[link.fromColor] >= opts.maxDegree && degrees[link.toColor] >= opts.maxDegree) {
        continue;
      }
      addEdge(link.fromColor, link.toColor, 'loop');
    }
  }

  // 3. Apply forced manual / LLM edges (and reflect inter-ramp manual edges in decomp.links!)
  const colorToRamp = new Map<number, number>();
  for (const r of decomp.ramps) {
    for (const cid of r.colorIds) colorToRamp.set(cid, r.id);
  }
  for (const [a, b] of forcedList) {
    addEdge(a, b, 'manual');
    const rA = colorToRamp.get(a);
    const rB = colorToRamp.get(b);
    if (rA !== undefined && rB !== undefined && rA !== rB) {
      const existsLink = decomp.links.some(
        (l) => edgeKey(l.fromColor, l.toColor) === edgeKey(a, b)
      );
      if (!existsLink) {
        const avgL = (colors[a].oklab.L + colors[b].oklab.L) * 0.5;
        decomp.links.push({
          fromRamp: rA,
          fromColor: a,
          toRamp: rB,
          toColor: b,
          role: avgL > 0.7 ? 'highlight' : avgL < 0.35 ? 'shadow' : 'bridge',
          cost: 0.01,
          imageAffinity: imageGuidance?.affinity[a]?.[b] ?? 0,
        });
      }
    }
  }

  // Filter decomp.links to drop any blocked by user/LLM
  decomp.links = decomp.links.filter(
    (l) => !blockedSet.has(edgeKey(l.fromColor, l.toColor))
  );

  // Human-readable linear ramps: directly the primary ramps (plus side-branch extensions)
  const linearRamps: number[][] = decomp.ramps.map((r) => [...r.colorIds]);
  for (const sb of decomp.sideBranches) {
    linearRamps.push([sb.parentColorId, ...sb.colorIds]);
  }

  return {
    colors,
    edges,
    linearRamps,
    degrees,
    medianStep: decomp.medianStep,
    imageGuidance,
    decomposition: decomp,
  };
}
