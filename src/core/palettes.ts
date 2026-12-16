import { hexToRgb } from './color';
import type { RawImageData } from './image';

export interface PresetPalette {
  id: string;
  name: string;
  author: string;
  description: string;
  colors: string[];
}

export const PRESET_PALETTES: PresetPalette[] = [
  {
    id: 'db16',
    name: 'DawnBringer 16',
    author: 'DawnBringer',
    description: 'Classic 16-color general-purpose pixel art palette with shared shadow & warm highlight hubs.',
    colors: [
      '#140c1c', '#442434', '#30346d', '#4e4a4e',
      '#854c30', '#346524', '#d04648', '#757161',
      '#597dce', '#d27d2c', '#8595a1', '#6daa2c',
      '#d2aa99', '#6dc2ca', '#dad45e', '#deeed6',
    ],
  },
  {
    id: 'db32',
    name: 'DawnBringer 32',
    author: 'DawnBringer',
    description: 'Iconic 32-color palette with rich interconnected warm/cool ramps and shared neutral bridges.',
    colors: [
      '#000000', '#222034', '#45283c', '#663931',
      '#8f563b', '#df7126', '#d9a066', '#eec39a',
      '#fbf236', '#99e550', '#6abe30', '#37946e',
      '#4b692f', '#524b24', '#323c39', '#3f3f74',
      '#306082', '#5b6ee1', '#639bff', '#5fcde4',
      '#cbdbfc', '#ffffff', '#9badb7', '#847e87',
      '#696a6a', '#595652', '#76428a', '#ac3232',
      '#d95763', '#d77bba', '#8f974a', '#8a6f30',
    ],
  },
  {
    id: 'endesga32',
    name: 'ENDESGA 32',
    author: 'ENDESGA',
    description: 'Vibrant hue-shifted 32-color palette with strong warm/cool branching loops.',
    colors: [
      '#be4a2f', '#d77643', '#ead4aa', '#e4a672',
      '#b86f50', '#733e39', '#3e2731', '#a22633',
      '#e43b44', '#f77622', '#feae34', '#fee761',
      '#63c74d', '#3e8948', '#265c42', '#193c3e',
      '#124e89', '#0099db', '#2ce8f5', '#ffffff',
      '#c0cbdc', '#8b9bb4', '#5a6988', '#3a4466',
      '#262b44', '#181425', '#ff0044', '#68386c',
      '#b55088', '#f6757a', '#e8b796', '#c28569',
    ],
  },
  {
    id: 'sweetie16',
    name: 'Sweetie 16',
    author: 'GrafxKid',
    description: 'Punchy, ultra-clean 16-color palette ideal for crisp loops and branches.',
    colors: [
      '#1a1c2c', '#5d275d', '#b13e53', '#ef7d57',
      '#ffcd75', '#a7f070', '#38b764', '#257179',
      '#29366f', '#3b5dc9', '#41a6f6', '#73eff7',
      '#f4f4f4', '#94b0c2', '#566c86', '#333c57',
    ],
  },
  {
    id: 'pico8',
    name: 'PICO-8',
    author: 'Lexaloffle',
    description: 'Beloved 16-color fantasy console palette with non-linear color cycling ramps.',
    colors: [
      '#000000', '#1d2b53', '#7e2553', '#008751',
      '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
      '#ff004d', '#ffa300', '#ffec27', '#00e436',
      '#29adff', '#83769c', '#ff77a8', '#ffccaa',
    ],
  },
  {
    id: 'vinik24',
    name: 'Vinik 24',
    author: 'Vinik',
    description: '24-color RPG palette with intertwined earthy greens, warm reds, and twilight purples.',
    colors: [
      '#000000', '#6f6776', '#9a9a97', '#c5ccb8',
      '#8b5580', '#c38890', '#a593a5', '#666092',
      '#9a4f50', '#c28d75', '#7ca1c0', '#416aa3',
      '#8d6268', '#be955c', '#68aca9', '#387080',
      '#6e6962', '#93a167', '#6eaa78', '#557064',
      '#9d9f7f', '#7e9e99', '#5d6872', '#433455',
    ],
  },
  {
    id: 'nyx8',
    name: 'Nyx8',
    author: 'Javier Guerrero',
    description: 'Compact 8-color moody ramp from warm ivory to deep indigo-violet.',
    colors: [
      '#08141e', '#0f2a3f', '#20394f', '#f6d6bd',
      '#c3a38a', '#997577', '#816271', '#4e495f',
    ],
  },
  {
    id: 'oil6',
    name: 'Oil 6',
    author: 'GrafxKid',
    description: 'Tight 6-color single hue-shifted ramp from buttercream to midnight plum.',
    colors: [
      '#fbf5ef', '#f2d3ab', '#c69fa5', '#8b6d9c', '#494d7e', '#272744',
    ],
  },
  {
    id: 'hue-loop-12',
    name: 'Chromatic Loop 12',
    author: 'Built-in Test',
    description: '12-color closed chromatic loop palette testing ring/cycle embedding.',
    colors: [
      '#fff46b', '#ffb547', '#f05b46', '#b82c5c',
      '#68245c', '#352654', '#26447a', '#26789c',
      '#30ad9e', '#58cc74', '#a5e058', '#d9eb5b',
    ],
  },
  {
    id: 'resurrect64',
    name: 'Resurrect 64',
    author: 'Kerrie Lake',
    description: 'Full 64-color versatile master palette testing large-scale multi-loop embedding.',
    colors: [
      '#2e222f', '#3e3546', '#625565', '#966c6c', '#ab947a', '#694f62', '#7f708a', '#9babb2',
      '#c7dcd0', '#ffffff', '#6e2727', '#b33831', '#ea4f36', '#f57d4a', '#ae2334', '#e83b3b',
      '#fb6b1d', '#f79617', '#f9c22b', '#7a3045', '#9e4539', '#cd683d', '#e6904e', '#fbb954',
      '#4c3e24', '#676633', '#a2a947', '#d5e04b', '#fbff86', '#165a4c', '#239063', '#1ebc73',
      '#91db69', '#cddf6c', '#313638', '#374e4a', '#547e64', '#92a984', '#b2ba90', '#0b5e65',
      '#0b8a8f', '#0eaf9b', '#30e1b9', '#8ff8e2', '#323353', '#484a77', '#4d65b4', '#4d9be6',
      '#8fd3ff', '#45293f', '#6b3e75', '#905ea9', '#a884f3', '#eaaded', '#753c54', '#a24b6f',
      '#cf657f', '#ed8099', '#831c5d', '#c32454', '#f04f78', '#f68181', '#fca790', '#fdcbb0',
    ],
  },
];

/**
 * Generate a rich synthetic pixel-art test scene using Sweetie 16 where specific materials
 * (a sunset sky, a green hill with shaded foliage, a warm-shaded knight/crystal, and a deep sea)
 * demonstrate how Image-Guided Mode extracts the artist's actual shading ramps!
 */
export function generateSyntheticSweetie16Scene(): RawImageData {
  const pal = PRESET_PALETTES.find((p) => p.id === 'sweetie16')!.colors.map(hexToRgb);
  // Indices in Sweetie 16:
  // 0:#1a1c2c (near-black) 1:#5d275d (dark purple) 2:#b13e53 (crimson) 3:#ef7d57 (coral-orange)
  // 4:#ffcd75 (gold) 5:#a7f070 (lime) 6:#38b764 (green) 7:#257179 (teal)
  // 8:#29366f (navy) 9:#3b5dc9 (royal blue) 10:#41a6f6 (sky) 11:#73eff7 (cyan)
  // 12:#f4f4f4 (white) 13:#94b0c2 (light steel) 14:#566c86 (mid slate) 15:#333c57 (dark slate)

  const W = 96;
  const H = 64;
  const data = new Uint8Array(W * H * 4);

  const setPx = (x: number, y: number, idx: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const c = pal[idx];
    const off = (y * W + x) * 4;
    data[off] = c.r;
    data[off + 1] = c.g;
    data[off + 2] = c.b;
    data[off + 3] = 255;
  };

  // 1. Sky gradient (top-to-bottom): navy -> royal blue -> sky -> cyan -> white sun glow
  for (let y = 0; y < 38; y++) {
    const skyRamp = [8, 9, 10, 11];
    const band = Math.min(3, Math.floor((y / 38) * 4));
    for (let x = 0; x < W; x++) setPx(x, y, skyRamp[band]);
  }

  // 2. Warm glowing orb / sun (white -> gold -> coral -> crimson -> dark purple halo)
  const cx = 72,
    cy = 13;
  for (let y = 0; y < 30; y++) {
    for (let x = 48; x < W; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d < 3.5) setPx(x, y, 12);
      else if (d < 6) setPx(x, y, 4);
      else if (d < 8.5) setPx(x, y, 3);
      else if (d < 11) setPx(x, y, 2);
      else if (d < 13) setPx(x, y, 1);
    }
  }

  // 3. Rolling foliage hills (lime -> green -> teal -> dark navy shadow -> near-black)
  for (let x = 0; x < W; x++) {
    const hillY = Math.round(35 + Math.sin(x * 0.08) * 6);
    for (let y = hillY; y < H; y++) {
      const depth = y - hillY;
      if (depth < 4) setPx(x, y, 5);
      else if (depth < 10) setPx(x, y, 6);
      else if (depth < 17) setPx(x, y, 7);
      else if (depth < 23) setPx(x, y, 8);
      else setPx(x, y, 0);
    }
  }

  // 4. Shaded stone tower on left (white -> light steel -> mid slate -> dark slate -> near-black)
  for (let y = 14; y < 52; y++) {
    for (let x = 14; x < 34; x++) {
      const dx = x - 14;
      if (dx === 0 || dx === 19 || y === 14) {
        setPx(x, y, 0); // outline
      } else if (dx < 4) {
        setPx(x, y, 12);
      } else if (dx < 8) {
        setPx(x, y, 13);
      } else if (dx < 13) {
        setPx(x, y, 14);
      } else if (dx < 17) {
        setPx(x, y, 15);
      } else {
        setPx(x, y, 0);
      }
    }
  }

  // 5. Red banner hanging from tower (gold -> coral -> crimson -> purple -> near-black)
  for (let y = 22; y < 44; y++) {
    for (let x = 22; x < 30; x++) {
      const t = (y - 22) / 22;
      if (t < 0.2) setPx(x, y, 4);
      else if (t < 0.45) setPx(x, y, 3);
      else if (t < 0.72) setPx(x, y, 2);
      else if (t < 0.9) setPx(x, y, 1);
      else setPx(x, y, 0);
    }
  }

  return { width: W, height: H, data };
}
