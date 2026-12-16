import { hexToRgb } from './color';
import { seamKey } from './layout';
import {
  DEFAULT_RENDER_OPTIONS,
  type GridCell,
  type GridLayout,
  type PaletteColor,
  type RenderOptions,
} from './types';

function posKey(x: number, y: number): string {
  return `${x},${y}`;
}

/**
 * Determine which sides (top, right, bottom, left) of a cell should draw a dark border line.
 * - Outer silhouette edges always get a border.
 * - Non-seamless adjacent cells get a dark divider line.
 * - Bridges draw dark borders parallel to `overAxis` so the top ramp visually crosses over the under ramp!
 */
function getCellBorders(
  cell: GridCell,
  cellMap: Map<string, GridCell>,
  seamlessPairs: Set<string>
): { top: boolean; right: boolean; bottom: boolean; left: boolean } {
  if (cell.kind === 'bridge') {
    if (cell.overAxis === 'H') {
      // Horizontal ramp on top: draw top & bottom occlusion borders, merge left & right!
      return { top: true, bottom: true, left: false, right: false };
    } else {
      // Vertical ramp on top: draw left & right occlusion borders, merge top & bottom!
      return { top: false, bottom: false, left: true, right: true };
    }
  }

  const checkSide = (nx: number, ny: number, dirAxis: 'H' | 'V'): boolean => {
    const nb = cellMap.get(posKey(nx, ny));
    if (!nb) return true; // exposed to background -> outer outline!
    if (nb.kind === 'bridge') {
      // If neighbor is a bridge whose TOP ramp aligns with us, seamless; if we pass UNDER it, draw occlusion border!
      return nb.overAxis !== dirAxis;
    }
    return !seamlessPairs.has(seamKey(cell.x, cell.y, nx, ny));
  };

  return {
    top: checkSide(cell.x, cell.y - 1, 'V'),
    bottom: checkSide(cell.x, cell.y + 1, 'V'),
    left: checkSide(cell.x - 1, cell.y, 'H'),
    right: checkSide(cell.x + 1, cell.y, 'H'),
  };
}

/**
 * Render a GridLayout to a crisp, pixel-art-accurate SVG string.
 */
export function renderLayoutToSvg(
  layout: GridLayout,
  colors: PaletteColor[],
  partialOpts: Partial<RenderOptions> = {}
): string {
  const opts: RenderOptions = { ...DEFAULT_RENDER_OPTIONS, ...partialOpts };
  const S = opts.cellSize;
  const B = opts.borderWidth;
  const P = opts.padding;

  const totalW = Math.max(1, layout.width) * S + P * 2 + B * 2;
  const totalH = Math.max(1, layout.height) * S + P * 2 + B * 2;

  const cellMap = new Map<string, GridCell>();
  for (const c of layout.cells) cellMap.set(posKey(c.x, c.y), c);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" shape-rendering="crispEdges">`
  );

  if (opts.backgroundColor !== 'transparent') {
    parts.push(`<rect width="${totalW}" height="${totalH}" fill="${opts.backgroundColor}"/>`);
  }

  const ox = P + B;
  const oy = P + B;

  // Pass 1: Outer dark silhouette expansion (gives crisp square pixel corners around the entire shape!)
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    parts.push(
      `<rect x="${x - B}" y="${y - B}" width="${S + B * 2}" height="${S + B * 2}" fill="${opts.outlineColor}"/>`
    );
  }

  // Pass 2: Swatch fills
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    const hex = colors[cell.colorId]?.hex ?? '#ff00ff';
    parts.push(`<rect x="${x}" y="${y}" width="${S}" height="${S}" fill="${hex}"/>`);

    // Subtle visual cue for stretched connectors (studio inspection mode)
    if (opts.showStretchMarkers && cell.kind === 'stretch') {
      const m = Math.max(2, Math.floor(S * 0.3));
      const dotColor = colors[cell.colorId].oklab.L > 0.55 ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.45)';
      parts.push(
        `<rect x="${x + Math.floor((S - m) / 2)}" y="${y + Math.floor((S - m) / 2)}" width="${m}" height="${m}" fill="${dotColor}"/>`
      );
    }
  }

  // Pass 3: Internal divider lines (between non-connected touching cells) & 2.5D bridge occlusion borders
  const halfB = Math.max(1, Math.floor(B / 2));
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    const borders = getCellBorders(cell, cellMap, layout.seamlessPairs);
    const thick = cell.kind === 'bridge' ? B : halfB;

    // Only need internal dividers where an adjacent cell exists (outer border already drawn in Pass 1!)
    const drawInternal = (
      side: boolean,
      nx: number,
      ny: number,
      rx: number,
      ry: number,
      rw: number,
      rh: number
    ) => {
      if (!side) return;
      if (cell.kind !== 'bridge' && !cellMap.has(posKey(nx, ny))) return;
      parts.push(`<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="${opts.outlineColor}"/>`);
    };

    drawInternal(borders.top, cell.x, cell.y - 1, x, y, S, thick);
    drawInternal(borders.bottom, cell.x, cell.y + 1, x, y + S - thick, S, thick);
    drawInternal(borders.left, cell.x - 1, cell.y, x, y, thick, S);
    drawInternal(borders.right, cell.x + 1, cell.y, x + S - thick, y, thick, S);

    if (opts.showColorIds && cell.kind === 'node') {
      const textCol = colors[cell.colorId].oklab.L > 0.55 ? '#111' : '#fff';
      parts.push(
        `<text x="${x + S / 2}" y="${y + S / 2 + 3}" font-family="monospace" font-size="${Math.max(8, Math.floor(S * 0.45))}" text-anchor="middle" fill="${textCol}">${cell.colorId}</text>`
      );
    }
  }

  parts.push('</svg>');
  return parts.join('\n');
}

export interface RenderedBitmap {
  width: number;
  height: number;
  data: Uint8Array; // RGBA
}

/**
 * Render a GridLayout directly to an exact RGBA pixel buffer (works identically in Node PNG export
 * and browser Canvas without any browser/native dependencies!).
 */
export function renderLayoutToBitmap(
  layout: GridLayout,
  colors: PaletteColor[],
  partialOpts: Partial<RenderOptions> = {}
): RenderedBitmap {
  const opts: RenderOptions = { ...DEFAULT_RENDER_OPTIONS, ...partialOpts };
  const S = opts.cellSize;
  const B = opts.borderWidth;
  const P = opts.padding;

  const width = Math.max(1, layout.width) * S + P * 2 + B * 2;
  const height = Math.max(1, layout.height) * S + P * 2 + B * 2;
  const data = new Uint8Array(width * height * 4);

  const fillRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    r: number,
    g: number,
    b: number,
    a = 255
  ) => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(width, Math.floor(rx + rw));
    const y1 = Math.min(height, Math.floor(ry + rh));
    for (let y = y0; y < y1; y++) {
      let off = (y * width + x0) * 4;
      for (let x = x0; x < x1; x++) {
        data[off] = r;
        data[off + 1] = g;
        data[off + 2] = b;
        data[off + 3] = a;
        off += 4;
      }
    }
  };

  if (opts.backgroundColor !== 'transparent') {
    const bg = hexToRgb(opts.backgroundColor);
    fillRect(0, 0, width, height, bg.r, bg.g, bg.b, 255);
  }

  const outline = hexToRgb(opts.outlineColor);
  const cellMap = new Map<string, GridCell>();
  for (const c of layout.cells) cellMap.set(posKey(c.x, c.y), c);

  const ox = P + B;
  const oy = P + B;

  // Pass 1: Outer silhouette outline
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    fillRect(x - B, y - B, S + B * 2, S + B * 2, outline.r, outline.g, outline.b, 255);
  }

  // Pass 2: Swatch fills
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    const col = colors[cell.colorId]?.rgb ?? { r: 255, g: 0, b: 255 };
    fillRect(x, y, S, S, col.r, col.g, col.b, 255);

    if (opts.showStretchMarkers && cell.kind === 'stretch') {
      const m = Math.max(2, Math.floor(S * 0.28));
      const mx = x + Math.floor((S - m) / 2);
      const my = y + Math.floor((S - m) / 2);
      const dark = colors[cell.colorId].oklab.L > 0.55;
      fillRect(mx, my, m, m, dark ? 25 : 240, dark ? 25 : 240, dark ? 30 : 245, 255);
    }
  }

  // Pass 3: Internal divider lines & bridge occlusion borders
  const halfB = Math.max(1, Math.floor(B / 2));
  for (const cell of layout.cells) {
    const x = ox + cell.x * S;
    const y = oy + cell.y * S;
    const borders = getCellBorders(cell, cellMap, layout.seamlessPairs);
    const thick = cell.kind === 'bridge' ? B : halfB;

    if (borders.top && (cell.kind === 'bridge' || cellMap.has(posKey(cell.x, cell.y - 1)))) {
      fillRect(x, y, S, thick, outline.r, outline.g, outline.b, 255);
    }
    if (borders.bottom && (cell.kind === 'bridge' || cellMap.has(posKey(cell.x, cell.y + 1)))) {
      fillRect(x, y + S - thick, S, thick, outline.r, outline.g, outline.b, 255);
    }
    if (borders.left && (cell.kind === 'bridge' || cellMap.has(posKey(cell.x - 1, cell.y)))) {
      fillRect(x, y, thick, S, outline.r, outline.g, outline.b, 255);
    }
    if (borders.right && (cell.kind === 'bridge' || cellMap.has(posKey(cell.x + 1, cell.y)))) {
      fillRect(x + S - thick, y, thick, S, outline.r, outline.g, outline.b, 255);
    }
  }

  return { width, height, data };
}
