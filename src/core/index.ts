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
import type {
  GraphOptions,
  GridLayout,
  ImageGuidanceData,
  LayoutOptions,
  PaletteColor,
  RampGraph,
} from './types';

export interface PipelineInput {
  /** Palette as hex strings, parsed text, or pre-built PaletteColor[] */
  palette?: string[] | string | PaletteColor[];
  /** Optional guiding pixel art image (if palette omitted, extracted from image) */
  image?: RawImageData;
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
  let colors: PaletteColor[];
  if (input.palette) {
    if (typeof input.palette === 'string') {
      colors = buildPalette(parsePaletteText(input.palette));
    } else if (
      input.palette.length > 0 &&
      typeof input.palette[0] === 'string'
    ) {
      colors = buildPalette(input.palette as string[]);
    } else {
      colors = input.palette as PaletteColor[];
    }
  } else if (input.image) {
    colors = extractPaletteFromImage(input.image);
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
