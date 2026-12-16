import { describe, expect, it } from 'vitest';
import {
  PRESET_PALETTES,
  analyzeImageGuidance,
  buildPalette,
  buildLLMRefinementPrompt,
  ciede2000,
  exportGpl,
  extractPaletteFromImage,
  generateSyntheticSweetie16Scene,
  parseLLMRefinementResponse,
  parsePaletteText,
  renderLayoutToBitmap,
  renderLayoutToSvg,
  rgbToCielab,
  rgbToOklab,
  runPaletteRampPipeline,
} from '../src/core/index';

describe('Color math & palette parsing', () => {
  it('computes accurate OKLab lightness ordering (yellow lighter than blue)', () => {
    const yellow = rgbToOklab({ r: 255, g: 255, b: 0 });
    const blue = rgbToOklab({ r: 0, g: 0, b: 255 });
    const white = rgbToOklab({ r: 255, g: 255, b: 255 });
    const black = rgbToOklab({ r: 0, g: 0, b: 0 });
    expect(black.L).toBeCloseTo(0, 3);
    expect(white.L).toBeCloseTo(1, 3);
    expect(yellow.L).toBeGreaterThan(0.95);
    expect(blue.L).toBeLessThan(0.5);
    expect(yellow.L).toBeGreaterThan(blue.L);
  });

  it('computes CIEDE2000 symmetric & zero for identical colors', () => {
    const a = rgbToCielab({ r: 120, g: 45, b: 200 });
    const b = rgbToCielab({ r: 140, g: 60, b: 210 });
    expect(ciede2000(a, a)).toBeCloseTo(0, 6);
    expect(ciede2000(a, b)).toBeCloseTo(ciede2000(b, a), 6);
    expect(ciede2000(a, b)).toBeGreaterThan(0);
  });

  it('parses Lospec .hex, GIMP .gpl, and JASC .pal formats', () => {
    const hexParsed = parsePaletteText('140c1c\n#442434, 30346d');
    expect(hexParsed).toEqual(['#140c1c', '#442434', '#30346d']);

    const gpl = exportGpl(buildPalette(['#112233', '#aabbcc']), 'Test');
    expect(parsePaletteText(gpl)).toEqual(['#112233', '#aabbcc']);

    const pal = 'JASC-PAL\n0100\n2\n255 0 128\n16 32 48\n';
    expect(parsePaletteText(pal)).toEqual(['#ff0080', '#102030']);
  });
});

describe('Image-guided co-occurrence extraction', () => {
  it('extracts Sweetie 16 palette and detects true shading ramps from synthetic pixel art', () => {
    const img = generateSyntheticSweetie16Scene();
    const extracted = extractPaletteFromImage(img);
    expect(extracted.length).toBe(16);

    const sweetie = buildPalette(PRESET_PALETTES.find((p) => p.id === 'sweetie16')!.colors);
    const guidance = analyzeImageGuidance(img, sweetie);

    // Foliage ramp: lime(5) -> green(6) -> teal(7) -> navy(8) should have high affinity
    expect(guidance.affinity[5][6]).toBeGreaterThan(0.35);
    expect(guidance.affinity[6][7]).toBeGreaterThan(0.35);
    // Warm banner/sun ramp: gold(4) -> coral(3) -> crimson(2) -> purple(1)
    expect(guidance.affinity[4][3]).toBeGreaterThan(0.35);
    expect(guidance.affinity[3][2]).toBeGreaterThan(0.35);
    // Unrelated colors (lime foliage #5 vs crimson #2) never touch in the scene!
    expect(guidance.adjCounts[5][2]).toBe(0);
    expect(guidance.affinity[5][2]).toBe(0);
  });
});

describe('End-to-end Ramp Graph + 2D Orthogonal Grid Embedding', () => {
  for (const preset of PRESET_PALETTES) {
    it(`builds valid complete ramp layout for ${preset.name} (${preset.colors.length} colors)`, () => {
      const res = runPaletteRampPipeline({ palette: preset.colors });
      const layout = res.bestLayout;

      // Every palette color must appear as a primary node on the grid
      const placedNodes = new Set(
        layout.cells.filter((c) => c.kind === 'node' || c.kind === 'bridge').map((c) => c.colorId)
      );
      expect(placedNodes.size).toBe(res.colors.length);

      // Zero missing edges
      expect(layout.metrics.missingEdges).toBe(0);

      // Zero coordinate collisions
      const coordSet = new Set(layout.cells.map((c) => `${c.x},${c.y}`));
      expect(coordSet.size).toBe(layout.cells.length);

      // Single unified connected component (never split the palette into floating islands!)
      const cellMap = new Map(layout.cells.map((c) => [`${c.x},${c.y}`, c]));
      const seen = new Set<string>();
      const start = layout.cells[0];
      const q = [start];
      seen.add(`${start.x},${start.y}`);
      for (let i = 0; i < q.length; i++) {
        const cur = q[i];
        for (const [dx, dy] of [
          [0, -1],
          [1, 0],
          [0, 1],
          [-1, 0],
        ]) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          const nk = `${nx},${ny}`;
          if (seen.has(nk) || !cellMap.has(nk)) continue;
          const sk =
            cur.x < nx || (cur.x === nx && cur.y < ny)
              ? `${cur.x},${cur.y}|${nx},${ny}`
              : `${nx},${ny}|${cur.x},${cur.y}`;
          if (layout.seamlessPairs.has(sk)) {
            seen.add(nk);
            q.push(cellMap.get(nk)!);
          }
        }
      }
      expect(seen.size).toBe(layout.cells.length);

      // Zero brick-wall false touches across all presets
      expect(layout.metrics.falseTouches).toBe(0);

      // SVG & Bitmap render without throwing
      const svg = renderLayoutToSvg(layout, res.colors);
      expect(svg).toContain('<svg');
      const bmp = renderLayoutToBitmap(layout, res.colors);
      expect(bmp.width).toBeGreaterThan(0);
      expect(bmp.height).toBeGreaterThan(0);
      expect(bmp.data.length).toBe(bmp.width * bmp.height * 4);
    });
  }

  it('produces contained, zero-false-touch, low-stretch layouts for Vinik 24, Resurrect 64, DB32, ENDESGA 32, and Hue Loop 12', () => {
    const get = (id: string) =>
      runPaletteRampPipeline({ palette: PRESET_PALETTES.find((p) => p.id === id)!.colors }).bestLayout;

    const vinik = get('vinik24');
    expect(vinik.strategy).toBe('dual-band-crossword');
    expect(vinik.metrics.stretchCells).toBeLessThanOrEqual(1);
    expect(vinik.metrics.aspectRatio).toBeLessThanOrEqual(1.7);

    const resurrect = get('resurrect64');
    expect(resurrect.metrics.stretchCells).toBeLessThanOrEqual(4);
    expect(resurrect.metrics.aspectRatio).toBeLessThanOrEqual(1.4);

    const db32 = get('db32');
    expect(db32.metrics.stretchCells).toBeLessThanOrEqual(2);
    expect(db32.metrics.aspectRatio).toBeLessThanOrEqual(1.4);

    const endesga = get('endesga32');
    expect(endesga.metrics.stretchCells).toBeLessThanOrEqual(2);
    expect(endesga.metrics.aspectRatio).toBeLessThanOrEqual(1.4);

    const loop = get('hue-loop-12');
    expect(loop.strategy).toBe('chromatic-ring');
    expect(loop.width).toBe(4);
    expect(loop.height).toBe(4);
  });

  it('produces an image-guided layout for Sweetie 16 scene with zero missing edges', () => {
    const img = generateSyntheticSweetie16Scene();
    const sweetie = PRESET_PALETTES.find((p) => p.id === 'sweetie16')!.colors;
    const res = runPaletteRampPipeline({ palette: sweetie, image: img });
    expect(res.bestLayout.metrics.missingEdges).toBe(0);
    // Check that lime(5)-green(6) and gold(4)-coral(3) are in the graph
    const hasEdge = (a: number, b: number) =>
      res.graph.edges.some((e) => (e.u === a && e.v === b) || (e.u === b && e.v === a));
    expect(hasEdge(5, 6)).toBe(true);
    expect(hasEdge(4, 3)).toBe(true);
  });

  it('extracts and lays out up to 256 unique colors cleanly', () => {
    // 16x16 image with 256 distinct RGB colors
    const data = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 256; i++) {
      const r = ((i & 0x07) * 36) & 0xff;
      const g = (((i >> 3) & 0x07) * 36) & 0xff;
      const b = (((i >> 6) & 0x03) * 85) & 0xff;
      data[i * 4] = r;
      data[i * 4 + 1] = g;
      data[i * 4 + 2] = b;
      data[i * 4 + 3] = 255;
    }
    const extracted = extractPaletteFromImage({ width: 16, height: 16, data });
    expect(extracted.length).toBe(256);

    const res = runPaletteRampPipeline({ palette: extracted });
    expect(res.colors.length).toBe(256);
    expect(res.candidates.length).toBeGreaterThanOrEqual(4);
    const placedNodes = new Set(
      res.bestLayout.cells.filter((c) => c.kind === 'node' || c.kind === 'bridge').map((c) => c.colorId)
    );
    expect(placedNodes.size).toBe(256);
    expect(res.bestLayout.metrics.missingEdges).toBe(0);
    expect(res.bestLayout.metrics.falseTouches).toBe(0);

    // Passing more than 256 colors caps cleanly at 256
    const extra = [...extracted.map((c) => c.hex), '#010203', '#fefdfc'];
    const capped = runPaletteRampPipeline({ palette: extra });
    expect(capped.colors.length).toBe(256);
  });
});

describe('Optional LLM Refinement Seam', () => {
  it('builds structured prompt and strictly sanitizes parsed JSON response', () => {
    const res = runPaletteRampPipeline({ palette: PRESET_PALETTES[0].colors });
    const prompt = buildLLMRefinementPrompt(res.graph);
    expect(prompt).toContain('addEdges');
    expect(prompt).toContain('#140c1c');

    const parsed = parseLLMRefinementResponse(
      '```json\n{"addEdges":[[0,2],[0,2],[99,1],[3,3]],"removeEdges":[[1,4]],"layoutHint":"radial","rationale":"Connect deep shadow to navy."}\n```',
      res.colors.length
    );
    expect(parsed.addEdges).toEqual([[0, 2]]);
    expect(parsed.removeEdges).toEqual([[1, 4]]);
    expect(parsed.layoutHint).toBe('radial');
  });
});
