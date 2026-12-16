import type { CIELab, OKLab, OKLCH, PaletteColor, RGB } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normalizeHex(input: string): string | null {
  const s = input.trim().replace(/^#/, '').replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return (
      '#' +
      s
        .split('')
        .map((c) => c + c)
        .join('')
        .toLowerCase()
    );
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    return '#' + s.toLowerCase();
  }
  if (/^[0-9a-fA-F]{8}$/.test(s)) {
    // Strip alpha if RRGGBBAA
    return '#' + s.slice(0, 6).toLowerCase();
  }
  return null;
}

export function hexToRgb(hex: string): RGB {
  const norm = normalizeHex(hex);
  if (!norm) throw new Error(`Invalid hex color: ${hex}`);
  const n = parseInt(norm.slice(1), 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const to2 = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** Björn Ottosson's OKLab conversion (exact standard matrices). */
export function rgbToOklab(rgb: RGB): OKLab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function oklabToOklch(lab: OKLab): OKLCH {
  const C = Math.hypot(lab.a, lab.b);
  let h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L: lab.L, C, h };
}

/** sRGB -> D65 CIELAB for CIEDE2000 calculation. */
export function rgbToCielab(rgb: RGB): CIELab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/** Exact CIEDE2000 perceptual color difference (Sharma et al. 2005). */
export function ciede2000(lab1: CIELab, lab2: CIELab): number {
  const deg = Math.PI / 180;
  const rad = 180 / Math.PI;

  const C1 = Math.hypot(lab1.a, lab1.b);
  const C2 = Math.hypot(lab2.a, lab2.b);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

  const a1p = (1 + G) * lab1.a;
  const a2p = (1 + G) * lab2.a;
  const C1p = Math.hypot(a1p, lab1.b);
  const C2p = Math.hypot(a2p, lab2.b);

  const h1p = C1p === 0 ? 0 : (Math.atan2(lab1.b, a1p) * rad + 360) % 360;
  const h2p = C2p === 0 ? 0 : (Math.atan2(lab2.b, a2p) * rad + 360) % 360;

  const dLp = lab2.L - lab1.L;
  const dCp = C2p - C1p;

  let dhp = 0;
  if (C1p * C2p !== 0) {
    const diff = h2p - h1p;
    if (Math.abs(diff) <= 180) dhp = diff;
    else if (diff > 180) dhp = diff - 360;
    else dhp = diff + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * deg);

  const Lbarp = (lab1.L + lab2.L) / 2;
  const Cbarp = (C1p + C2p) / 2;

  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
    else hbarp = (h1p + h2p - 360) / 2;
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * deg) +
    0.24 * Math.cos(2 * hbarp * deg) +
    0.32 * Math.cos((3 * hbarp + 6) * deg) -
    0.2 * Math.cos((4 * hbarp - 63) * deg);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
  const L50 = Math.pow(Lbarp - 50, 2);
  const SL = 1 + (0.015 * L50) / Math.sqrt(20 + L50);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * deg) * RC;

  return Math.sqrt(
    Math.pow(dLp / SL, 2) +
      Math.pow(dCp / SC, 2) +
      Math.pow(dHp / SH, 2) +
      RT * (dCp / SC) * (dHp / SH)
  );
}

/** Perceptual OKLab Euclidean distance (typically in 0..1.1). */
export function oklabDist(a: OKLab, b: OKLab, wL = 1.0): number {
  const dL = (a.L - b.L) * wL;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/** Shortest angular difference in degrees [0..180]. */
export function hueDiffDeg(h1: number, h2: number): number {
  const d = Math.abs(((h1 - h2 + 540) % 360) - 180);
  return d;
}

/** Signed shortest angular step from h1 to h2 in (-180..180]. */
export function signedHueDelta(h1: number, h2: number): number {
  let d = ((h2 - h1 + 540) % 360) - 180;
  if (d <= -180) d += 360;
  return d;
}

export function buildPalette(hexList: string[]): PaletteColor[] {
  const seen = new Set<string>();
  const colors: PaletteColor[] = [];
  for (const raw of hexList) {
    const hex = normalizeHex(raw);
    if (!hex || seen.has(hex)) continue;
    seen.add(hex);
    const rgb = hexToRgb(hex);
    const oklab = rgbToOklab(rgb);
    const oklch = oklabToOklch(oklab);
    const cielab = rgbToCielab(rgb);
    colors.push({
      id: colors.length,
      hex,
      rgb,
      oklab,
      oklch,
      cielab,
    });
  }
  return colors;
}

/**
 * Parse flexible palette formats:
 * - Lospec .hex (one hex per line, with or without #)
 * - GIMP .gpl
 * - JASC-PAL .pal
 * - Freeform text with comma/space/newline separated hex codes
 */
export function parsePaletteText(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // GIMP Palette (.gpl)
  if (lines[0]?.startsWith('GIMP Palette')) {
    const out: string[] = [];
    for (const line of lines.slice(1)) {
      if (line.startsWith('#') || /^(Name|Columns):/i.test(line)) continue;
      const m = line.match(/^(\d+)\s+(\d+)\s+(\d+)/);
      if (m) {
        out.push(rgbToHex({ r: +m[1], g: +m[2], b: +m[3] }));
      }
    }
    return out;
  }

  // JASC-PAL (.pal)
  if (lines[0] === 'JASC-PAL') {
    const out: string[] = [];
    for (const line of lines.slice(3)) {
      const m = line.match(/^(\d+)\s+(\d+)\s+(\d+)$/);
      if (m) {
        out.push(rgbToHex({ r: +m[1], g: +m[2], b: +m[3] }));
      }
    }
    return out;
  }

  // General hex extraction
  const matches = text.match(/(?:#|0x)?[0-9a-fA-F]{6}\b/g);
  if (matches && matches.length > 0) {
    const res: string[] = [];
    for (const m of matches) {
      const h = normalizeHex(m);
      if (h) res.push(h);
    }
    return res;
  }

  // Try 3-char hexes only if no 6-char hexes found
  const shortMatches = text.match(/#[0-9a-fA-F]{3}\b/g);
  if (shortMatches) {
    return shortMatches.map((m) => normalizeHex(m)!).filter(Boolean);
  }
  return [];
}

/** Export palette colors as GIMP .gpl string. */
export function exportGpl(colors: PaletteColor[], name = 'Palette Ramp'): string {
  const lines = ['GIMP Palette', `Name: ${name}`, 'Columns: 8', '#'];
  for (const c of colors) {
    const r = String(c.rgb.r).padStart(3, ' ');
    const g = String(c.rgb.g).padStart(3, ' ');
    const b = String(c.rgb.b).padStart(3, ' ');
    lines.push(`${r} ${g} ${b}\t${c.hex}`);
  }
  return lines.join('\n') + '\n';
}
