import type { LLMRefinementSuggestion, RampGraph } from './types';

/**
 * Build a concise, token-efficient prompt asking an LLM to act as a senior pixel artist
 * and refine the semantic ramp graph edges (which colors belong on the same shading ramp,
 * which shared shadows/highlights should branch or close loops, and which false bridges to drop).
 *
 * The LLM NEVER invents 2D grid coordinates — it only edits the clean graph topology,
 * which our deterministic Stage 2 orthogonal embedder then renders collision-free!
 */
export function buildLLMRefinementPrompt(graph: RampGraph, contextHint?: string): string {
  const colorLines = graph.colors.map((c) => {
    const L = (c.oklab.L * 100).toFixed(1);
    const C = (c.oklch.C * 100).toFixed(1);
    const H = Math.round(c.oklch.h);
    const px = graph.imageGuidance ? ` px=${graph.imageGuidance.pixelCounts[c.id] ?? 0}` : '';
    return `  ${c.id}: ${c.hex} (L=${L} C=${C} H=${H}°${px})`;
  });

  const edgeLines = graph.edges.map((e) => {
    const imgStr =
      graph.imageGuidance && e.imageAffinity > 0
        ? ` imgAff=${e.imageAffinity.toFixed(2)}`
        : '';
    return `  [${e.u}, ${e.v}] (${e.kind}, dE=${e.deltaE.toFixed(3)}, dL=${e.deltaL.toFixed(2)}${imgStr})`;
  });

  const rampLines = graph.linearRamps
    .slice(0, 12)
    .map((r, i) => `  Ramp ${i + 1}: ${r.join(' -> ')}`);

  return `You are an expert pixel artist organizing a color palette into an interlocking 2D pixel-art palette ramp graph (like DawnBringer, Arne, or Lospec ramp charts).

${contextHint ? `Context: ${contextHint}\n` : ''}Palette colors (id: hex, OKLCH Lightness 0-100, Chroma, Hue 0-360°):
${colorLines.join('\n')}

Current algorithmically extracted ramp edges [dark_id, light_id]:
${edgeLines.join('\n')}

Extracted monotonic ramps (dark -> light):
${rampLines.join('\n')}

Your task:
Review the graph topology like a pixel artist. Suggest ONLY high-value semantic refinements:
- Remove edges that connect unrelated materials/hues awkwardly or create unnecessary clutter.
- Add edges where a shared highlight (cream/yellow/white), shared shadow (deep purple/navy/charcoal), or hue-shifted shading step clearly belongs.
- Keep node degrees <= 4 (except major shared dark/light hubs) and avoid 3-color triangles so the graph embeds cleanly on a 2D orthogonal pixel grid.
- Suggest the best overall layout style: "columnar", "radial", "cycle-first", or "hybrid-best".

Respond with ONLY valid JSON matching this schema (no markdown fences):
{
  "addEdges": [[idA, idB]],
  "removeEdges": [[idA, idB]],
  "preferredHubs": [id],
  "layoutHint": "hybrid-best",
  "rationale": "1-3 concise sentences explaining the artistic palette structure."
}`;
}

/**
 * Parse and strictly validate an LLM JSON response against the palette size.
 */
export function parseLLMRefinementResponse(
  rawText: string,
  colorCount: number
): LLMRefinementSuggestion {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // Extract first JSON object if wrapped in commentary
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Could not find a JSON object in the LLM response.');
  }

  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;

  const sanitizeEdges = (val: unknown): Array<[number, number]> => {
    if (!Array.isArray(val)) return [];
    const out: Array<[number, number]> = [];
    const seen = new Set<string>();
    for (const item of val) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const a = Number(item[0]);
      const b = Number(item[1]);
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        b < 0 ||
        a >= colorCount ||
        b >= colorCount ||
        a === b
      ) {
        continue;
      }
      const k = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push([Math.min(a, b), Math.max(a, b)]);
      }
    }
    return out;
  };

  const validHints = new Set(['columnar', 'radial', 'cycle-first', 'hybrid-best']);
  const layoutHint =
    typeof parsed.layoutHint === 'string' && validHints.has(parsed.layoutHint)
      ? (parsed.layoutHint as LLMRefinementSuggestion['layoutHint'])
      : 'hybrid-best';

  const preferredHubs = Array.isArray(parsed.preferredHubs)
    ? parsed.preferredHubs
        .map(Number)
        .filter((id) => Number.isInteger(id) && id >= 0 && id < colorCount)
    : undefined;

  return {
    addEdges: sanitizeEdges(parsed.addEdges),
    removeEdges: sanitizeEdges(parsed.removeEdges),
    preferredHubs,
    layoutHint,
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale : 'Applied LLM edge refinements.',
  };
}

export interface LLMClientConfig {
  endpoint: string; // e.g. https://openrouter.ai/api/v1/chat/completions
  apiKey: string;
  model: string; // e.g. google/gemini-2.5-flash or anthropic/claude-sonnet-4
}

/**
 * Call any OpenAI-compatible chat completions API (OpenRouter, OpenAI, local Ollama/LM Studio)
 * to refine a ramp graph semantically.
 */
export async function requestLLMRefinement(
  graph: RampGraph,
  config: LLMClientConfig,
  contextHint?: string
): Promise<LLMRefinementSuggestion> {
  const prompt = buildLLMRefinementPrompt(graph, contextHint);
  const res = await fetch(config.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'You are a pixel art color theory assistant. Always reply with strictly valid JSON only.',
        },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`LLM API error ${res.status}: ${errText.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('LLM returned an empty response.');
  }
  return parseLLMRefinementResponse(content, graph.colors.length);
}
