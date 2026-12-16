import * as fs from 'node:fs';
import * as path from 'node:path';
import { PNG } from 'pngjs';
import {
  PRESET_PALETTES,
  buildPalette,
  parsePaletteText,
  renderLayoutToBitmap,
  renderLayoutToSvg,
  requestLLMRefinement,
  runPaletteRampPipeline,
  type RawImageData,
} from './core/index';

function loadPng(filePath: string): RawImageData {
  const buf = fs.readFileSync(filePath);
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height, data: png.data };
}

function savePng(filePath: string, width: number, height: number, data: Uint8Array): void {
  const png = new PNG({ width, height });
  png.data = Buffer.from(data);
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

function printHelp(): void {
  console.log(`Palette Ramp Studio CLI
Usage:
  npm run cli -- [options]

Inputs (provide at least one):
  --preset <id>        Built-in palette (${PRESET_PALETTES.map((p) => p.id).join(', ')})
  --palette <file>     Palette file (.hex, .gpl, .pal, or hex list)
  --image <file.png>   Guiding pixel art PNG (also extracts palette if --palette omitted)

Parameters:
  --loopiness <0..1>   Loop/bridge density (default 0.55)
  --image-weight <0..1> Image guidance weight (default 0.72)
  --cell-size <px>     Swatch size in px (default 16)
  --border <px>        Outline border width in px (default 2)
  --bg <hex|transparent> Background color (default #66676e)
  --llm                Run optional LLM graph refinement (requires OPENROUTER_API_KEY or OPENAI_API_KEY)
  --model <id>         LLM model id (default google/gemini-2.5-flash)

Outputs:
  --out <file.png>     Write rendered PNG
  --svg <file.svg>     Write crisp SVG
  --json <file.json>   Write graph + layout JSON
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const getArg = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
  };

  const presetId = getArg('--preset');
  const paletteFile = getArg('--palette');
  const imageFile = getArg('--image');
  const outPng = getArg('--out');
  const outSvg = getArg('--svg');
  const outJson = getArg('--json');
  const loopiness = getArg('--loopiness') ? Number(getArg('--loopiness')) : 0.55;
  const imageWeight = getArg('--image-weight') ? Number(getArg('--image-weight')) : 0.72;
  const cellSize = getArg('--cell-size') ? Number(getArg('--cell-size')) : 16;
  const borderWidth = getArg('--border') ? Number(getArg('--border')) : 2;
  const backgroundColor = getArg('--bg') ?? '#66676e';
  const useLlm = args.includes('--llm');

  let paletteHexes: string[] | undefined;
  if (presetId) {
    const p = PRESET_PALETTES.find((x) => x.id === presetId);
    if (!p) throw new Error(`Unknown preset: ${presetId}`);
    paletteHexes = p.colors;
  } else if (paletteFile) {
    paletteHexes = parsePaletteText(fs.readFileSync(paletteFile, 'utf8'));
  }

  const image = imageFile ? loadPng(imageFile) : undefined;
  if (!paletteHexes && !image) {
    throw new Error('Provide --preset, --palette, or --image.');
  }

  let result = runPaletteRampPipeline({
    palette: paletteHexes ? buildPalette(paletteHexes) : undefined,
    image,
    graphOptions: { loopiness, imageWeight },
  });

  if (useLlm) {
    const apiKey = process.env.OPENROUTER_API_KEY ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('--llm requires OPENROUTER_API_KEY or OPENAI_API_KEY in environment.');
    }
    const endpoint = process.env.OPENROUTER_API_KEY
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
    const model = getArg('--model') ?? 'google/gemini-2.5-flash';
    console.log(`Requesting LLM refinement from ${model}...`);
    const suggestion = await requestLLMRefinement(result.graph, { endpoint, apiKey, model });
    console.log(`LLM rationale: ${suggestion.rationale}`);
    result = runPaletteRampPipeline({
      palette: result.colors,
      image,
      graphOptions: {
        loopiness,
        imageWeight,
        forcedEdges: suggestion.addEdges,
        blockedEdges: suggestion.removeEdges,
      },
    });
  }

  const m = result.bestLayout.metrics;
  console.log(
    `Colors: ${result.colors.length} | Edges: ${result.graph.edges.length} | Strategy: ${result.bestLayout.strategy} | Grid: ${m.width}x${m.height} | Stretch: ${m.stretchCells} | Bridges: ${m.bridgeCount} | FalseTouches: ${m.falseTouches} | MissingEdges: ${m.missingEdges} | LumAlign: ${(m.luminanceScore * 100).toFixed(0)}%`
  );

  if (outPng) {
    const bmp = renderLayoutToBitmap(result.bestLayout, result.colors, {
      cellSize,
      borderWidth,
      backgroundColor,
    });
    savePng(outPng, bmp.width, bmp.height, bmp.data);
    console.log(`Wrote PNG: ${outPng} (${bmp.width}x${bmp.height})`);
  }

  if (outSvg) {
    const svg = renderLayoutToSvg(result.bestLayout, result.colors, {
      cellSize,
      borderWidth,
      backgroundColor,
    });
    fs.mkdirSync(path.dirname(path.resolve(outSvg)), { recursive: true });
    fs.writeFileSync(outSvg, svg, 'utf8');
    console.log(`Wrote SVG: ${outSvg}`);
  }

  if (outJson) {
    const payload = {
      colors: result.colors.map((c) => ({ id: c.id, hex: c.hex, oklch: c.oklch })),
      edges: result.graph.edges,
      linearRamps: result.graph.linearRamps,
      layout: {
        strategy: result.bestLayout.strategy,
        width: result.bestLayout.width,
        height: result.bestLayout.height,
        cells: result.bestLayout.cells,
        metrics: result.bestLayout.metrics,
      },
    };
    fs.mkdirSync(path.dirname(path.resolve(outJson)), { recursive: true });
    fs.writeFileSync(outJson, JSON.stringify(payload, null, 2), 'utf8');
    console.log(`Wrote JSON: ${outJson}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
