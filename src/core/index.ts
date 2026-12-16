export * from './types';
export * from './color';
export * from './image';
export * from './ramps';
export * from './graph';
export * from './layout';
export * from './render';
export * from './llm';
export * from './palettes';

import { buildPalette, parsePaletteText } from './color';
import { buildRampGraph } from './graph';
import { analyzeImageGuidance, extractPaletteFromImage, type RawImageData } from './image';
import { generateLayoutCandidates } from './layout';
import {
  MAX_PALETTE_COLORS,
  type GraphOptions,
  type GridLayout,
  type ImageGuidanceData,
  type LayoutOptions,
  type PaletteColor,
  type RampGraph,
} from './types';

export interface PipelineInput {
  /** Palette as hex strings, parsed text, or pre-built PaletteColor[] */
  palette?: string[] | string | PaletteColor[];
  /** Optional guiding pixel art image (if palette omitted, extracted from image) */
  image?: RawImageData;
  /** Maximum colors to include (clamped to 2..256, default 256) */
  maxColors?: number;
  graphOptions?: Partial<GraphOptions>;
  layoutOptions?: Partial<LayoutOptions>;
}

export interface PipelineResult {
  colors: PaletteColor[];
  imageGuidance?: ImageGuidanceData;
  graph: RampGraph;
  candidates: GridLayout[];
  bestLayout: GridLayout;
}

export function runPaletteRampPipeline(input: PipelineInput): PipelineResult {
  const cap = Math.max(2, Math.min(MAX_PALETTE_COLORS, Math.round(input.maxColors ?? MAX_PALETTE_COLORS)));
  let colors: PaletteColor[];
  if (input.palette) {
    if (typeof input.palette === 'string') {
      colors = buildPalette(parsePaletteText(input.palette).slice(0, cap));
    } else if (
      input.palette.length > 0 &&
      typeof input.palette[0] === 'string'
    ) {
      colors = buildPalette((input.palette as string[]).slice(0, cap));
    } else {
      const prebuilt = input.palette as PaletteColor[];
      colors = prebuilt.length > cap ? buildPalette(prebuilt.slice(0, cap).map((c) => c.hex)) : prebuilt;
    }
  } else if (input.image) {
    colors = extractPaletteFromImage(input.image, cap);
  } else {
    colors = [];
  }

  const imageGuidance =
    input.image && colors.length > 0
      ? analyzeImageGuidance(input.image, colors)
      : undefined;

  const graph = buildRampGraph(colors, input.graphOptions, imageGuidance);
  const candidates = generateLayoutCandidates(graph, input.layoutOptions);
  const bestLayout = candidates[0];

  return {
    colors,
    imageGuidance,
    graph,
    candidates,
    bestLayout,
  };
}
