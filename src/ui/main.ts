import './style.css';
import {
  PRESET_PALETTES,
  buildLLMRefinementPrompt,
  buildPalette,
  exportGpl,
  generateSyntheticSweetie16Scene,
  parseLLMRefinementResponse,
  parsePaletteText,
  renderLayoutToBitmap,
  renderLayoutToSvg,
  requestLLMRefinement,
  runPaletteRampPipeline,
  type GraphOptions,
  type GridLayout,
  type LayoutOptions,
  type PipelineResult,
  type RawImageData,
  type RenderOptions,
} from '../core/index';

interface AppState {
  presetId: string;
  paletteHexes: string[];
  image: RawImageData | null;
  imageLabel: string;
  useImagePalette: boolean;
  graphOpts: Partial<GraphOptions>;
  layoutOpts: Partial<LayoutOptions>;
  renderOpts: RenderOptions;
  forcedEdges: Array<[number, number]>;
  blockedEdges: Array<[number, number]>;
  selectedCandidateIdx: number;
  viewMode: 'ramp' | 'split' | 'graph' | 'llm';
  selectedGraphNode: number | null;
  result: PipelineResult | null;
}

const state: AppState = {
  presetId: 'db16',
  paletteHexes: [...PRESET_PALETTES[0].colors],
  image: null,
  imageLabel: '',
  useImagePalette: false,
  graphOpts: {
    loopiness: 0.55,
    hueShiftPrior: 0.35,
    imageWeight: 0.72,
    maxDegree: 4,
    pruneTriangles: true,
    allowDisconnected: false,
  },
  layoutOpts: {
    brightOnTop: true,
    preferHollowLoops: true,
    allowBridges: true,
  },
  renderOpts: {
    cellSize: 24,
    borderWidth: 2,
    padding: 14,
    backgroundColor: '#66676e',
    outlineColor: '#16161b',
    showStretchMarkers: false,
    showColorIds: false,
  },
  forcedEdges: [],
  blockedEdges: [],
  selectedCandidateIdx: 0,
  viewMode: 'ramp',
  selectedGraphNode: null,
  result: null,
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function activeLayout(): GridLayout | null {
  if (!state.result) return null;
  return state.result.candidates[state.selectedCandidateIdx] ?? state.result.bestLayout;
}

function recompute(keepCandidateIndex = false): void {
  const result = runPaletteRampPipeline({
    palette: state.image && state.useImagePalette ? undefined : state.paletteHexes,
    image: state.image ?? undefined,
    graphOptions: {
      ...state.graphOpts,
      forcedEdges: state.forcedEdges,
      blockedEdges: state.blockedEdges,
    },
    layoutOptions: state.layoutOpts,
  });

  state.result = result;
  if (!keepCandidateIndex || state.selectedCandidateIdx >= result.candidates.length) {
    state.selectedCandidateIdx = 0;
  }

  renderAll();
}

function renderAll(): void {
  const res = state.result;
  if (!res) return;
  const layout = activeLayout()!;

  // 1. Swatch strip
  $('color-count').textContent = `${res.colors.length} colors`;
  const strip = $('swatch-strip');
  strip.innerHTML = '';
  for (const c of res.colors) {
    const el = document.createElement('div');
    el.className = 'swatch-dot';
    el.style.background = c.hex;
    el.title = `#${c.id} ${c.hex} | L=${(c.oklab.L * 100).toFixed(0)} C=${(c.oklch.C * 100).toFixed(0)} H=${Math.round(c.oklch.h)}°`;
    strip.appendChild(el);
  }

  // 2. Metrics bar
  const m = layout.metrics;
  const lumPct = Math.round(m.luminanceScore * 100);
  $('metrics-bar').innerHTML = `
    <span class="metric-pill"><span class="k">Strategy</span><span class="v">${layout.strategy}</span></span>
    <span class="metric-pill"><span class="k">Grid</span><span class="v">${m.width}×${m.height}</span></span>
    <span class="metric-pill"><span class="k">Edges</span><span class="v">${res.graph.edges.length}</span></span>
    <span class="metric-pill"><span class="k">Stretch</span><span class="v">${m.stretchCells}</span></span>
    <span class="metric-pill"><span class="k">Bridges</span><span class="v ${m.bridgeCount === 0 ? 'ok' : ''}">${m.bridgeCount}</span></span>
    <span class="metric-pill"><span class="k">False Touches</span><span class="v ${m.falseTouches === 0 ? 'ok' : 'warn'}">${m.falseTouches}</span></span>
    <span class="metric-pill"><span class="k">Lum Flow</span><span class="v ${lumPct >= 80 ? 'ok' : ''}">${lumPct}%</span></span>
    ${state.image ? `<span class="metric-pill"><span class="k">Image</span><span class="v ok">Guided (${state.imageLabel})</span></span>` : ''}
  `;

  // 3. 2D Ramp Map SVG
  const svgStr = renderLayoutToSvg(layout, res.colors, state.renderOpts);
  const host = $('ramp-svg-host');
  host.innerHTML = svgStr;

  // Wire hover tooltip on SVG
  const svgEl = host.querySelector('svg');
  if (svgEl) {
    const cellMap = new Map(layout.cells.map((c) => [`${c.x},${c.y}`, c]));
    svgEl.addEventListener('mousemove', (ev) => {
      const rect = svgEl.getBoundingClientRect();
      const scaleX = svgEl.viewBox.baseVal.width / rect.width;
      const scaleY = svgEl.viewBox.baseVal.height / rect.height;
      const px = (ev.clientX - rect.left) * scaleX - (state.renderOpts.padding + state.renderOpts.borderWidth);
      const py = (ev.clientY - rect.top) * scaleY - (state.renderOpts.padding + state.renderOpts.borderWidth);
      const gx = Math.floor(px / state.renderOpts.cellSize);
      const gy = Math.floor(py / state.renderOpts.cellSize);
      const cell = cellMap.get(`${gx},${gy}`);
      if (!cell) {
        $('ramp-hover-info').textContent = 'Hover any swatch to inspect color & connections';
        return;
      }
      const col = res.colors[cell.colorId];
      const deg = res.graph.degrees[cell.colorId];
      const kindLabel =
        cell.kind === 'bridge'
          ? `2.5D Bridge (over #${cell.colorId}, under #${cell.underColorId})`
          : cell.kind === 'stretch'
            ? 'Stretched Hub Connector'
            : 'Primary Swatch';
      $('ramp-hover-info').textContent = `#${col.id} ${col.hex} · L=${(col.oklab.L * 100).toFixed(0)} H=${Math.round(col.oklch.h)}° · deg=${deg} · ${kindLabel}`;
    });
  }

  // 4. Candidate strip (deduplicated top 6 unique layouts)
  const stripEl = $('candidate-strip');
  stripEl.innerHTML = '';
  const seenSigs = new Set<string>();
  res.candidates.forEach((cand, idx) => {
    const first = cand.cells[0];
    const mid = cand.cells[Math.floor(cand.cells.length / 2)];
    const sig = `${cand.width}x${cand.height}-${cand.metrics.stretchCells}-${cand.metrics.bendCount}-${cand.metrics.falseTouches}-${cand.metrics.bridgeCount}-${first?.colorId ?? -1}@${first?.x ?? 0},${first?.y ?? 0}-${mid?.colorId ?? -1}@${mid?.x ?? 0},${mid?.y ?? 0}`;
    if (seenSigs.has(sig) && idx !== state.selectedCandidateIdx) return;
    seenSigs.add(sig);
    if (stripEl.children.length >= 6) return;

    const card = document.createElement('div');
    card.className = `cand-card ${idx === state.selectedCandidateIdx ? 'active' : ''}`;
    const thumbSvg = renderLayoutToSvg(cand, res.colors, {
      cellSize: 6,
      borderWidth: 1,
      padding: 4,
      backgroundColor: '#222632',
    });
    card.innerHTML = `
      <div class="cand-thumb">${thumbSvg}</div>
      <div class="cand-meta">
        <span class="cand-title">${idx === 0 ? '★ ' : ''}${cand.strategy}</span>
        <span class="cand-stats">${cand.width}×${cand.height} · st:${cand.metrics.stretchCells} · br:${cand.metrics.bridgeCount} · ft:${cand.metrics.falseTouches}</span>
      </div>
    `;
    card.onclick = () => {
      state.selectedCandidateIdx = idx;
      renderAll();
    };
    stripEl.appendChild(card);
  });

  // 5. Interactive Graph Editor SVG
  if (state.viewMode === 'graph' || state.viewMode === 'split') {
    renderGraphEditor();
  }

  // 6. Update LLM prompt box
  $('llm-prompt-box').textContent = buildLLMRefinementPrompt(
    res.graph,
    ($<HTMLInputElement>('llm-hint').value || '').trim() || undefined
  );
}

function renderGraphEditor(): void {
  const res = state.result;
  if (!res) return;
  const svg = document.getElementById('graph-svg') as unknown as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const W = Math.max(360, rect.width || 620);
  const H = Math.max(320, rect.height || 460);

  // Position nodes cleanly: Y by OKLab Lightness (bright top, dark bottom), X by hue / spring relaxation
  const padX = 48;
  const padY = 44;
  const pts = res.colors.map((c) => {
    // Map a/b + hue into clean horizontal spread
    const hueX = c.oklch.C < 0.03 ? 0.5 : (c.oklch.h / 360) * 0.85 + 0.075;
    return {
      id: c.id,
      x: padX + hueX * (W - padX * 2),
      y: padY + (1 - c.oklab.L) * (H - padY * 2),
    };
  });

  // Light 40-step horizontal repulsion so overlapping lightness bands separate cleanly
  for (let iter = 0; iter < 45; iter++) {
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dx = pts[j].x - pts[i].x;
        const dy = pts[j].y - pts[i].y;
        const d = Math.hypot(dx, dy) || 0.1;
        const minSep = 38;
        if (d < minSep) {
          const push = ((minSep - d) / minSep) * 4.5;
          const nx = dx / d;
          pts[i].x -= nx * push;
          pts[j].x += nx * push;
        }
      }
    }
    // Gentle spring pull along ramp edges
    for (const e of res.graph.edges) {
      const a = pts[e.u];
      const b = pts[e.v];
      const dx = b.x - a.x;
      a.x += dx * 0.02;
      b.x -= dx * 0.02;
    }
    for (const p of pts) {
      p.x = Math.max(padX, Math.min(W - padX, p.x));
    }
  }

  let html = '';
  // Draw edges
  for (const e of res.graph.edges) {
    const a = pts[e.u];
    const b = pts[e.v];
    const stroke =
      e.kind === 'manual'
        ? '#68b5ff'
        : e.kind === 'loop'
          ? '#f4b860'
          : '#9aa3ba';
    const dash = e.kind === 'loop' ? '5 3' : '';
    const w = e.imageAffinity > 0.35 ? 3.5 : 2.2;
    html += `<line class="graph-edge" data-u="${e.u}" data-v="${e.v}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ''} opacity="0.88"><title>Edge ${e.u}↔${e.v} (${e.kind}) dE=${e.deltaE.toFixed(3)}${e.imageAffinity > 0 ? ` imgAff=${e.imageAffinity.toFixed(2)}` : ''} — Click to remove</title></line>`;
  }

  // Draw nodes
  const baseR = res.colors.length > 96 ? 7 : res.colors.length > 48 ? 10 : 13;
  const fontSize = res.colors.length > 96 ? 7 : res.colors.length > 48 ? 8.5 : 10;
  for (const p of pts) {
    const col = res.colors[p.id];
    const selected = state.selectedGraphNode === p.id;
    const textCol = col.oklab.L > 0.55 ? '#111' : '#fff';
    html += `
      <g class="graph-node" data-id="${p.id}">
        <circle cx="${p.x}" cy="${p.y}" r="${selected ? baseR + 3 : baseR}" fill="${col.hex}" stroke="${selected ? '#68b5ff' : '#0c0d11'}" stroke-width="${selected ? 3.5 : 2.2}"/>
        <text x="${p.x}" y="${p.y + fontSize * 0.35}" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="700" fill="${textCol}" pointer-events="none">${p.id}</text>
      </g>
    `;
  }
  svg.innerHTML = html;

  // Bind click to remove edge
  svg.querySelectorAll('.graph-edge').forEach((el) => {
    el.addEventListener('click', () => {
      const u = Number(el.getAttribute('data-u'));
      const v = Number(el.getAttribute('data-v'));
      toggleGraphEdge(u, v, true);
    });
  });

  // Bind click on nodes to add/toggle edge
  svg.querySelectorAll('.graph-node').forEach((el) => {
    el.addEventListener('click', () => {
      const id = Number(el.getAttribute('data-id'));
      if (state.selectedGraphNode === null) {
        state.selectedGraphNode = id;
        $('graph-edit-status').textContent = `Selected #${id} (${res.colors[id].hex}) — click another node to toggle edge`;
        renderGraphEditor();
      } else if (state.selectedGraphNode === id) {
        state.selectedGraphNode = null;
        $('graph-edit-status').textContent = 'Click a node to start connecting';
        renderGraphEditor();
      } else {
        const prev = state.selectedGraphNode;
        state.selectedGraphNode = null;
        $('graph-edit-status').textContent = `Toggled edge #${prev} ↔ #${id}`;
        toggleGraphEdge(prev, id, false);
      }
    });
  });
}

function toggleGraphEdge(a: number, b: number, forceRemove: boolean): void {
  const res = state.result;
  if (!res) return;
  const k = edgeKey(a, b);
  const exists = res.graph.edges.some((e) => edgeKey(e.u, e.v) === k);

  // Clear previous manual entry for this pair
  state.forcedEdges = state.forcedEdges.filter(([u, v]) => edgeKey(u, v) !== k);
  state.blockedEdges = state.blockedEdges.filter(([u, v]) => edgeKey(u, v) !== k);

  if (exists || forceRemove) {
    state.blockedEdges.push([Math.min(a, b), Math.max(a, b)]);
  } else {
    state.forcedEdges.push([Math.min(a, b), Math.max(a, b)]);
  }
  recompute(false);
}

function setViewMode(mode: AppState['viewMode']): void {
  state.viewMode = mode;
  document.querySelectorAll('.view-tabs .tab').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-view') === mode);
  });
  $('pane-ramp').classList.toggle('hidden', mode === 'graph' || mode === 'llm');
  $('pane-graph').classList.toggle('hidden', mode !== 'graph' && mode !== 'split');
  $('pane-llm').classList.toggle('hidden', mode !== 'llm');
  if (mode === 'graph' || mode === 'split') {
    requestAnimationFrame(() => renderGraphEditor());
  }
}

function updateImagePreview(): void {
  const has = Boolean(state.image);
  $('image-empty').classList.toggle('hidden', has);
  $('image-preview-wrap').classList.toggle('hidden', !has);
  $('image-badge').textContent = has ? 'Active' : 'Optional';
  $('image-badge').className = has ? 'badge ok' : 'badge muted';

  if (state.image) {
    const cvs = $<HTMLCanvasElement>('image-preview-canvas');
    cvs.width = state.image.width;
    cvs.height = state.image.height;
    const ctx = cvs.getContext('2d')!;
    const imgData = new ImageData(
      new Uint8ClampedArray(state.image.data),
      state.image.width,
      state.image.height
    );
    ctx.putImageData(imgData, 0, 0);
    $('image-info').textContent = `${state.imageLabel} (${state.image.width}×${state.image.height})`;
  }
}

async function decodeImageFile(file: File): Promise<RawImageData> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const cvs = document.createElement('canvas');
    cvs.width = img.naturalWidth;
    cvs.height = img.naturalHeight;
    const ctx = cvs.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, cvs.width, cvs.height);
    return { width: id.width, height: id.height, data: id.data };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initUI(): void {
  // Populate preset select
  const sel = $<HTMLSelectElement>('preset-select');
  for (const p of PRESET_PALETTES) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.colors.length})`;
    sel.appendChild(opt);
  }
  sel.value = state.presetId;
  $<HTMLTextAreaElement>('palette-input').value = state.paletteHexes.join('\n');

  sel.onchange = () => {
    const p = PRESET_PALETTES.find((x) => x.id === sel.value);
    if (!p) return;
    state.presetId = p.id;
    state.paletteHexes = [...p.colors];
    state.useImagePalette = false;
    $<HTMLInputElement>('chk-use-img-pal').checked = false;
    state.forcedEdges = [];
    state.blockedEdges = [];
    $<HTMLTextAreaElement>('palette-input').value = p.colors.join('\n');
    recompute();
  };

  $('btn-apply-palette').onclick = () => {
    const hexes = parsePaletteText($<HTMLTextAreaElement>('palette-input').value);
    if (hexes.length < 2) {
      alert('Please enter at least 2 valid hex colors.');
      return;
    }
    state.paletteHexes = hexes;
    state.useImagePalette = false;
    $<HTMLInputElement>('chk-use-img-pal').checked = false;
    state.forcedEdges = [];
    state.blockedEdges = [];
    recompute();
  };

  $('btn-reset-edits').onclick = () => {
    state.forcedEdges = [];
    state.blockedEdges = [];
    recompute();
  };

  $<HTMLInputElement>('palette-file').onchange = async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.png')) {
      const raw = await decodeImageFile(file);
      const res = runPaletteRampPipeline({ image: raw });
      state.paletteHexes = res.colors.map((c) => c.hex);
      $<HTMLTextAreaElement>('palette-input').value = state.paletteHexes.join('\n');
    } else {
      const txt = await file.text();
      const hexes = parsePaletteText(txt);
      if (hexes.length > 0) {
        state.paletteHexes = hexes;
        $<HTMLTextAreaElement>('palette-input').value = hexes.join('\n');
      }
    }
    state.forcedEdges = [];
    state.blockedEdges = [];
    recompute();
  };

  // Image dropzone
  const dz = $('image-dropzone');
  const imgInput = $<HTMLInputElement>('image-file');
  dz.onclick = (e) => {
    if ((e.target as HTMLElement).closest('button, label, input')) return;
    imgInput.click();
  };
  dz.ondragover = (e) => {
    e.preventDefault();
    dz.classList.add('drag');
  };
  dz.ondragleave = () => dz.classList.remove('drag');
  dz.ondrop = async (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    const file = e.dataTransfer?.files?.[0];
    if (file) await handleImageUpload(file);
  };
  imgInput.onchange = async () => {
    const file = imgInput.files?.[0];
    if (file) await handleImageUpload(file);
  };

  async function handleImageUpload(file: File): Promise<void> {
    state.image = await decodeImageFile(file);
    state.imageLabel = file.name;
    state.useImagePalette = true;
    $<HTMLInputElement>('chk-use-img-pal').checked = true;
    state.forcedEdges = [];
    state.blockedEdges = [];
    updateImagePreview();
    recompute();
  }

  $('btn-clear-image').onclick = () => {
    state.image = null;
    state.imageLabel = '';
    state.useImagePalette = false;
    $<HTMLInputElement>('chk-use-img-pal').checked = false;
    updateImagePreview();
    recompute();
  };

  $<HTMLInputElement>('chk-use-img-pal').onchange = (e) => {
    state.useImagePalette = (e.target as HTMLInputElement).checked;
    state.forcedEdges = [];
    state.blockedEdges = [];
    recompute();
  };

  $('btn-demo-scene').onclick = () => {
    const sweetie = PRESET_PALETTES.find((p) => p.id === 'sweetie16')!;
    state.presetId = sweetie.id;
    sel.value = sweetie.id;
    state.paletteHexes = [...sweetie.colors];
    $<HTMLTextAreaElement>('palette-input').value = sweetie.colors.join('\n');
    state.image = generateSyntheticSweetie16Scene();
    state.imageLabel = 'demo-sweetie16.png';
    state.useImagePalette = false;
    $<HTMLInputElement>('chk-use-img-pal').checked = false;
    state.forcedEdges = [];
    state.blockedEdges = [];
    updateImagePreview();
    recompute();
  };

  // Sliders & checkboxes
  const bindSlider = (id: string, outId: string, fmt: (v: number) => string, apply: (v: number) => void) => {
    const inp = $<HTMLInputElement>(id);
    const out = $(outId);
    inp.oninput = () => {
      const v = Number(inp.value);
      out.textContent = fmt(v);
      apply(v);
      recompute();
    };
  };

  bindSlider('opt-img-weight', 'out-img-weight', (v) => `${v}%`, (v) => (state.graphOpts.imageWeight = v / 100));
  bindSlider('opt-loopiness', 'out-loopiness', (v) => `${v}%`, (v) => (state.graphOpts.loopiness = v / 100));
  bindSlider('opt-hueshift', 'out-hueshift', (v) => `${v}%`, (v) => (state.graphOpts.hueShiftPrior = v / 100));
  bindSlider('opt-maxdeg', 'out-maxdeg', (v) => String(v), (v) => (state.graphOpts.maxDegree = v));

  const bindCheck = (id: string, apply: (checked: boolean) => void, layoutOnly = false) => {
    $<HTMLInputElement>(id).onchange = (e) => {
      apply((e.target as HTMLInputElement).checked);
      if (layoutOnly) renderAll();
      else recompute();
    };
  };
  bindCheck('opt-bright-top', (c) => (state.layoutOpts.brightOnTop = c));
  bindCheck('opt-hollow', (c) => (state.layoutOpts.preferHollowLoops = c));
  bindCheck('opt-bridges', (c) => (state.layoutOpts.allowBridges = c));
  bindCheck('opt-triangles', (c) => (state.graphOpts.pruneTriangles = c));
  bindCheck('opt-disconnected', (c) => (state.graphOpts.allowDisconnected = c));
  bindCheck('opt-stretch-mark', (c) => (state.renderOpts.showStretchMarkers = c), true);
  bindCheck('opt-show-ids', (c) => (state.renderOpts.showColorIds = c), true);

  // Render style controls
  $<HTMLInputElement>('opt-cellsize').onchange = (e) => {
    state.renderOpts.cellSize = Math.max(4, Math.min(48, Number((e.target as HTMLInputElement).value) || 24));
    renderAll();
  };
  $<HTMLInputElement>('opt-border').onchange = (e) => {
    state.renderOpts.borderWidth = Math.max(1, Math.min(6, Number((e.target as HTMLInputElement).value) || 2));
    renderAll();
  };
  $<HTMLSelectElement>('opt-bg').onchange = (e) => {
    state.renderOpts.backgroundColor = (e.target as HTMLSelectElement).value;
    renderAll();
  };

  // Tabs
  document.querySelectorAll('.view-tabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      setViewMode(btn.getAttribute('data-view') as AppState['viewMode']);
    });
  });

  // Exports
  $('btn-export-png').onclick = () => {
    const res = state.result;
    const layout = activeLayout();
    if (!res || !layout) return;
    const bmp = renderLayoutToBitmap(layout, res.colors, state.renderOpts);
    const cvs = document.createElement('canvas');
    cvs.width = bmp.width;
    cvs.height = bmp.height;
    const ctx = cvs.getContext('2d')!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(bmp.data), bmp.width, bmp.height), 0, 0);
    cvs.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${state.presetId}-ramp.png`);
    }, 'image/png');
  };

  $('btn-export-svg').onclick = () => {
    const res = state.result;
    const layout = activeLayout();
    if (!res || !layout) return;
    const svg = renderLayoutToSvg(layout, res.colors, state.renderOpts);
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${state.presetId}-ramp.svg`);
  };

  $('btn-export-gpl').onclick = () => {
    const res = state.result;
    if (!res) return;
    // Order colors along extracted linear ramps for clean Aseprite import
    const orderedIds: number[] = [];
    const seen = new Set<number>();
    for (const ramp of res.graph.linearRamps) {
      for (const id of ramp) {
        if (!seen.has(id)) {
          seen.add(id);
          orderedIds.push(id);
        }
      }
    }
    for (const c of res.colors) {
      if (!seen.has(c.id)) orderedIds.push(c.id);
    }
    const orderedColors = buildPalette(orderedIds.map((id) => res.colors[id].hex));
    const gpl = exportGpl(orderedColors, `${state.presetId} Ramps`);
    downloadBlob(new Blob([gpl], { type: 'text/plain' }), `${state.presetId}-ramps.gpl`);
  };

  $('btn-export-json').onclick = () => {
    const res = state.result;
    const layout = activeLayout();
    if (!res || !layout) return;
    const payload = {
      colors: res.colors.map((c) => ({ id: c.id, hex: c.hex, oklch: c.oklch })),
      edges: res.graph.edges,
      linearRamps: res.graph.linearRamps,
      layout: {
        strategy: layout.strategy,
        width: layout.width,
        height: layout.height,
        cells: layout.cells,
        metrics: layout.metrics,
      },
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `${state.presetId}-ramp.json`
    );
  };

  // LLM Refinement controls
  const savedKey = localStorage.getItem('palette_ramp_llm_key');
  if (savedKey) $<HTMLInputElement>('llm-apikey').value = savedKey;

  $('llm-hint').oninput = () => {
    if (state.result) {
      $('llm-prompt-box').textContent = buildLLMRefinementPrompt(
        state.result.graph,
        ($<HTMLInputElement>('llm-hint').value || '').trim() || undefined
      );
    }
  };

  $('btn-llm-copy').onclick = async () => {
    await navigator.clipboard.writeText($<HTMLTextAreaElement>('llm-prompt-box').value);
    $('btn-llm-copy').textContent = 'Copied!';
    setTimeout(() => ($('btn-llm-copy').textContent = 'Copy Prompt'), 1400);
  };

  const applySuggestion = (sugg: ReturnType<typeof parseLLMRefinementResponse>) => {
    for (const pair of sugg.addEdges) {
      const k = edgeKey(pair[0], pair[1]);
      state.blockedEdges = state.blockedEdges.filter(([u, v]) => edgeKey(u, v) !== k);
      if (!state.forcedEdges.some(([u, v]) => edgeKey(u, v) === k)) {
        state.forcedEdges.push(pair);
      }
    }
    for (const pair of sugg.removeEdges) {
      const k = edgeKey(pair[0], pair[1]);
      state.forcedEdges = state.forcedEdges.filter(([u, v]) => edgeKey(u, v) !== k);
      if (!state.blockedEdges.some(([u, v]) => edgeKey(u, v) === k)) {
        state.blockedEdges.push(pair);
      }
    }
    recompute();
    setViewMode('split');
  };

  $('btn-llm-apply').onclick = () => {
    const res = state.result;
    if (!res) return;
    const status = $('llm-status');
    try {
      const raw = $<HTMLTextAreaElement>('llm-reply-box').value;
      const sugg = parseLLMRefinementResponse(raw, res.colors.length);
      status.className = 'llm-status';
      status.textContent = `Applied +${sugg.addEdges.length} / -${sugg.removeEdges.length} edges.\n${sugg.rationale}`;
      applySuggestion(sugg);
    } catch (err) {
      status.className = 'llm-status error';
      status.textContent = err instanceof Error ? err.message : String(err);
    }
  };

  $('btn-llm-run').onclick = async () => {
    const res = state.result;
    if (!res) return;
    const endpoint = $<HTMLInputElement>('llm-endpoint').value.trim();
    const model = $<HTMLInputElement>('llm-model').value.trim();
    const apiKey = $<HTMLInputElement>('llm-apikey').value.trim();
    const hint = $<HTMLInputElement>('llm-hint').value.trim();
    const status = $('llm-status');

    if (!apiKey) {
      status.className = 'llm-status error';
      status.textContent = 'Please enter an API key (or use Option B copy/paste).';
      return;
    }
    localStorage.setItem('palette_ramp_llm_key', apiKey);
    status.className = 'llm-status';
    status.textContent = `Calling ${model}...`;
    try {
      const sugg = await requestLLMRefinement(res.graph, { endpoint, apiKey, model }, hint || undefined);
      status.textContent = `Applied +${sugg.addEdges.length} / -${sugg.removeEdges.length} edges.\n${sugg.rationale}`;
      applySuggestion(sugg);
    } catch (err) {
      status.className = 'llm-status error';
      status.textContent = err instanceof Error ? err.message : String(err);
    }
  };

  window.addEventListener('resize', () => {
    if (state.viewMode === 'graph' || state.viewMode === 'split') renderGraphEditor();
  });

  recompute();
}

initUI();
