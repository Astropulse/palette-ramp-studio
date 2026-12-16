# Palette Ramp Studio

Generate interlocking 2D pixel-art palette ramps (DawnBringer / Arne / Lospec style) from **any color palette**, optionally guided by a **pixel art image** that uses that palette.

**Try it live in your browser (free, no signup):** [retrodiffusion.ai/tools/palette-ramp-maker](https://retrodiffusion.ai/tools/palette-ramp-maker)

![Interlocking 2D palette ramps generated for DawnBringer 16/32, ENDESGA 32, Sweetie 16, PICO-8, Vinik 24, Nyx8, Oil 6, Chromatic Loop 12, and Resurrect 64](docs/preview-contact-sheet.png)

Built as a **zero-dependency pure TypeScript core** (`src/core/`) so palette directories (such as [Lospec](https://lospec.com/palette-list)), pixel editors, web apps, and scripts can embed, fork, or improve it under the MIT license.

## Features

- **Stage 1 — Perceptual + Image-Guided Ramp Graph (`src/core/graph.ts`, `src/core/ramps.ts`, `src/core/image.ts`)**
  - Converts colors into **OKLab / OKLCH** and **CIEDE2000** for perceptually accurate lightness and hue transitions.
  - Applies a tunable pixel-art **hue-shift prior** (warm-shifted highlights, cool-shifted shadows).
  - Decomposes palettes into primary shading ramps, side branches, and loop/bridge edges via **$\beta$-skeleton collinearity filtering** and **3-cycle triangle pruning** (keeping grid-friendly bipartite loops).
  - **Optional Image Guidance:** Extracts 4-connected & diagonal 8-connected pixel adjacency, normalized **Ochiai / NPMI affinity**, and run-length compressed **3-band monotonic gradient support** to uncover the artist's actual shading ramps while suppressing ubiquitous background/outline borders.
- **Stage 2 — 2D Orthogonal Grid Embedder (`src/core/layout.ts`)**
  - Evaluates multiple complementary topology strategies (**Columnar**, **Radial Hub-First**, **Cycle-First Hollow Ring**) with cycle-aware branch steering and port-preservation guards.
  - Routes loop closures with **weighted orthogonal A\*** using **stretched hub/extreme connector bars** (matching how artists stretch shared dark shadows or bright highlights to resolve unequal ramp lengths) and optional **2.5D over/under bridges** for non-planar graphs.
  - Runs **Safe Grid Unzipping** (`expandFalseTouches`) + **2D Grid Compaction** (`compactBoard`) to eliminate false touches and keep crisp 1-cell hollow loop interiors.
- **Zero-Dependency Renderers (`src/core/render.ts`)**
  - `renderLayoutToSvg`: crisp `shape-rendering="crispEdges"` SVG with seamless connected seams, outer silhouette outline, and 2.5D bridge occlusion borders.
  - `renderLayoutToBitmap`: exact RGBA pixel buffer (`Uint8Array`) that works identically in browsers (`ImageData` / `<canvas>`) and Node.js (`pngjs`, `sharp`, etc.).
- **Interactive Web Studio (`index.html`, `src/ui/`)**
  - Drop `.hex`, `.gpl`, `.pal`, or `.png` palettes and guiding pixel art sprites.
  - Switch between **2D Ramp Map**, **Split View**, **Interactive Graph Editor** (click nodes/edges to edit live), and optional **Hybrid LLM** refinement (OpenRouter/OpenAI API or zero-API copy/paste JSON).
  - Export pixel-perfect **PNG**, **SVG**, **JSON**, and ramp-ordered **`.gpl`** (Aseprite/GIMP).

## Using the Core Engine in Your Own App (e.g. Lospec / Web / Node)

Everything under `src/core/` is pure TypeScript with **zero runtime dependencies** (browser, Deno, Bun, and Node compatible):

```ts
import {
  runPaletteRampPipeline,
  renderLayoutToSvg,
  renderLayoutToBitmap,
  exportGpl,
} from './src/core/index';

const result = runPaletteRampPipeline({
  palette: [
    '#140c1c', '#442434', '#30346d', '#4e4a4e',
    '#854c30', '#346524', '#d04648', '#757161',
    '#597dce', '#d27d2c', '#8595a1', '#6daa2c',
    '#d2aa99', '#6dc2ca', '#dad45e', '#deeed6',
  ],
  graphOptions: {
    loopiness: 0.55,
    hueShiftPrior: 0.35,
    maxDegree: 4,
    pruneTriangles: true,
  },
  layoutOptions: {
    brightOnTop: true,
    preferHollowLoops: true,
    allowBridges: true,
  },
});

// Crisp SVG string (great for web palette pages!)
const svg = renderLayoutToSvg(result.bestLayout, result.colors, {
  cellSize: 20,
  borderWidth: 2,
  padding: 12,
  backgroundColor: 'transparent',
});

// Or exact RGBA pixel buffer (works in Canvas or Node PNG encoders)
const bitmap = renderLayoutToBitmap(result.bestLayout, result.colors, {
  cellSize: 16,
  borderWidth: 2,
});

// Or ramp-ordered .gpl palette for Aseprite / GIMP
const gpl = exportGpl(result.colors, 'My Palette Ramps');
```

## Quick Start

```bash
npm install
npm run dev        # Launch interactive web studio on http://localhost:5173
npm test           # Run unit tests (17 tests across 6..64 color palettes + image guidance)
npm run bench      # Render contact sheet of all built-in palettes to output/bench/
npm run build      # Typecheck + production bundle
```

## CLI Usage

```bash
# Palette-only
npm run cli -- --preset db32 --out output/db32.png --svg output/db32.svg

# Image-guided (extracts palette automatically if --palette/--preset omitted)
npm run cli -- --image sprite.png --out output/ramp.png --json output/ramp.json

# Optional LLM hybrid refinement (requires OPENROUTER_API_KEY or OPENAI_API_KEY)
npm run cli -- --preset db16 --llm --out output/db16-llm.png
```

## Contributing

Issues, palette edge cases, layout heuristics, and pull requests are very welcome! If you find a palette where the ramp graph or 2D embedding can be improved, please open an issue with the hex list (and ideally a hand-drawn reference ramp) — `tests/core.test.ts` and `tests/benchmark.ts` make it easy to benchmark layout improvements across 6-to-64-color palettes.

## License

[MIT](LICENSE) — created by [Astropulse](https://github.com/Astropulse) for [Retro Diffusion](https://retrodiffusion.ai/tools/palette-ramp-maker) and the pixel art community.
